import hashlib
import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import (
    ColumnElement,
    String,
    and_,
    case,
    cast,
    distinct,
    exists,
    func,
    or_,
    select,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased
from starlette import status

from app.adapters.disbursement import (
    DisbursementAdapter,
    DisbursementInstruction,
    DisbursementProviderCapabilities,
    ProviderLookupStatus,
    VerifiedLineEvidence,
)
from app.adapters.disbursement.paystack import paystack_transfer_reference
from app.adapters.disbursement.provider import DisbursementUnavailableError, provider_text
from app.adapters.payments.paystack import PaystackRejectedError
from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.db.integrity import integrity_constraint_name
from app.models.audit import AuditEvent
from app.models.disbursement import (
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
    PayoutBatch,
    PayoutBatchApprovalMode,
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutBatchStatus,
    PayoutLineReconciliationEvent,
    PayoutProviderEvent,
    PayoutProviderEventProcessingAttempt,
    PayoutRecoveryOffset,
    PayoutSubmissionAttempt,
    PayoutSubmissionClaimAction,
    PayoutSubmissionIntent,
    PayoutSubmissionIntentState,
    PayoutSubmissionObservation,
    PayoutSubmissionObservationOutcome,
)
from app.models.payee import (
    Payee,
    PayeeBankAccount,
    PayeeBankAccountPayoutVerification,
    PayeeBankAccountVersion,
    PayeeVersion,
)
from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
)
from app.models.trip_analytics import FraudFlag
from app.models.user import User
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.fraud_assessments import load_current_successful_assessment
from app.services.fraud_holds import (
    fraud_hold_active_clause,
    lock_driver_fraud_scopes,
    lock_fraud_hold_scope,
    lock_fraud_hold_scopes,
)
from app.services.payout_balances import (
    TripMoneyPosition,
    allocate_payout_recovery,
    lock_driver_money_scope,
    trip_money_position,
    trip_money_positions,
)
from app.services.payout_rule_serialization import database_clock
from app.services.route_replay import route_replay_config_fingerprint
from app.services.unexpected_errors import report_unexpected

DISBURSEMENT_CLAIM_LEASE = timedelta(minutes=2)
FINAL_DISBURSEMENT_GATE_VERSION = "payout_final_authorization_v1"
# REQ-353: a submit the provider definitively refused. Errors from the
# destination resolver are raised before any provider call, so they count too.
PROVIDER_REFUSED = "provider_refused"
_REFUSING_DESTINATION_ERRORS = frozenset(
    {"PAYOUT_DESTINATION_INSTRUCTION_INVALID", "PAYOUT_DESTINATION_AUTHORITY_INVALID"}
)
AUTOMATIC_CHECK_REASON = "Checked automatically"


@dataclass(frozen=True, slots=True)
class ClaimedDisbursementIntent:
    intent_id: UUID
    batch_id: UUID
    line_id: UUID
    generation: int
    claim_token: UUID
    action: PayoutSubmissionClaimAction
    idempotency_key: str
    instruction: dict[str, str]
    instruction_fingerprint: str


@dataclass(frozen=True, slots=True)
class DisbursementClaimObservation:
    outcome: PayoutSubmissionObservationOutcome
    provider_submission_reference: str | None = None
    provider_transfer_reference: str | None = None
    error_code: str | None = None
    provider_message: str | None = None


def _error(code: str, message: str, *, http_status: int = status.HTTP_409_CONFLICT) -> AppError:
    return AppError(code, message, status_code=http_status)


def _reason(value: str) -> str:
    reason = value.strip()
    if not 3 <= len(reason) <= 500:
        raise _error(
            "PAYOUT_REASON_INVALID",
            "Give a reason between 3 and 500 characters",
            http_status=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    return reason


def _canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def _fingerprint(value: object) -> str:
    return hashlib.sha256(_canonical(value)).hexdigest()


def _line_idempotency_key(
    *,
    batch_id: UUID,
    instruction_fingerprint: str,
    predecessor_line_id: UUID | None,
) -> str:
    authority: dict[str, str] = {
        "scope": (
            "cardvert-payout-line-v1"
            if predecessor_line_id is None
            else "cardvert-payout-replacement-line-v1"
        ),
        "batch_id": str(batch_id),
        "instruction_fingerprint": instruction_fingerprint,
    }
    if predecessor_line_id is not None:
        authority["predecessor_line_id"] = str(predecessor_line_id)
    return _fingerprint(authority)


async def create_payout_batch_draft(
    session: AsyncSession,
    *,
    currency: str,
    actor_user_id: UUID,
    reason: str,
    request_id: UUID | None = None,
) -> PayoutBatch:
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_PREPARE)
    reason = _reason(reason)
    normalized = currency.strip().upper()
    if len(normalized) != 3 or not normalized.isalpha():
        raise _error(
            "PAYOUT_BATCH_CURRENCY_INVALID",
            "Currency must be a three-letter code",
            http_status=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    if request_id is not None:
        existing = await session.get(PayoutBatch, request_id)
        if existing is not None:
            if existing.created_by_user_id != actor_user_id or existing.currency != normalized:
                raise _error("PAYOUT_DRAFT_RETRY_CONFLICT", "This draft reference cannot be reused")
            return existing
    batch = PayoutBatch(
        id=request_id or uuid4(),
        status=PayoutBatchStatus.DRAFT,
        currency=normalized,
        total_amount=Decimal("0"),
        created_by_user_id=actor_user_id,
    )
    try:
        async with session.begin_nested():
            session.add(batch)
            await session.flush()
    except IntegrityError as exc:
        if request_id is None or integrity_constraint_name(exc) != "payout_batches_pkey":
            raise
        raise _error(
            "PAYOUT_DRAFT_RETRY_CONFLICT", "This draft reference cannot be reused"
        ) from exc
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_batch.created",
        entity_type="payout_batch",
        entity_id=str(batch.id),
        metadata={"currency": normalized, "reason": reason},
    )
    return batch


async def _frozen_payee_authority(
    session: AsyncSession, entry: EarningsLedgerEntry, payee: Payee
) -> tuple[PayeeVersion, PayeeBankAccountVersion]:
    payee_version = await session.scalar(
        select(PayeeVersion)
        .where(PayeeVersion.payee_id == payee.id)
        .order_by(PayeeVersion.version.desc())
        .limit(1)
    )
    account_version = await session.scalar(
        select(PayeeBankAccountVersion)
        .join(PayeeBankAccount, PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id)
        .where(PayeeBankAccount.payee_id == payee.id)
        .order_by(PayeeBankAccountVersion.version.desc())
        .limit(1)
    )
    verified = (
        account_version is not None
        and payee_version is not None
        and account_version.payee_version_id == payee_version.id
        and await session.scalar(
            select(PayeeBankAccountPayoutVerification.id).where(
                PayeeBankAccountPayoutVerification.bank_account_version_id == account_version.id
            )
        )
        is not None
    )
    return payee_authority_from(payee_version, account_version, verified=verified)


def payee_authority_from(
    payee_version: PayeeVersion | None,
    account_version: PayeeBankAccountVersion | None,
    *,
    verified: bool,
) -> tuple[PayeeVersion, PayeeBankAccountVersion]:
    """The payee's current version and its current checked bank account, or
    the refusal (one rule for Pay, the automatic run and the To pay read)."""
    if payee_version is None or account_version is None:
        raise _error(
            "PAYOUT_BANK_ACCOUNT_MISSING",
            "The payee has no verified bank-account version",
        )
    if account_version.payee_version_id != payee_version.id:
        raise _error(
            "PAYOUT_PAYEE_VERSION_STALE",
            "The verified account does not bind the current payee version",
        )
    if not verified:
        raise _error(
            "PAYOUT_BANK_ACCOUNT_UNVERIFIED",
            "The current bank-account version has no authorized payout verification",
        )
    return payee_version, account_version


async def frozen_payee_authorities(
    session: AsyncSession, payee_ids: set[UUID]
) -> dict[UUID, tuple[PayeeVersion, PayeeBankAccountVersion] | None]:
    """`_frozen_payee_authority` for many payees in three reads, without
    locks: each payee's authority, or None where Pay would refuse it."""
    if not payee_ids:
        return {}
    payee_versions = {
        row.payee_id: row
        for row in await session.scalars(
            select(PayeeVersion)
            .where(PayeeVersion.payee_id.in_(payee_ids))
            .order_by(PayeeVersion.payee_id, PayeeVersion.version.desc())
            .distinct(PayeeVersion.payee_id)
        )
    }
    account_versions = {
        payee_id: version
        for payee_id, version in (
            await session.execute(
                select(PayeeBankAccount.payee_id, PayeeBankAccountVersion)
                .join(
                    PayeeBankAccount, PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id
                )
                .where(PayeeBankAccount.payee_id.in_(payee_ids))
                .order_by(PayeeBankAccount.payee_id, PayeeBankAccountVersion.version.desc())
                .distinct(PayeeBankAccount.payee_id)
            )
        ).tuples()
    }
    verified = set(
        await session.scalars(
            select(PayeeBankAccountPayoutVerification.bank_account_version_id).where(
                PayeeBankAccountPayoutVerification.bank_account_version_id.in_(
                    [version.id for version in account_versions.values()]
                )
            )
        )
    )
    authorities: dict[UUID, tuple[PayeeVersion, PayeeBankAccountVersion] | None] = {}
    for payee_id in payee_ids:
        account_version = account_versions.get(payee_id)
        try:
            authorities[payee_id] = payee_authority_from(
                payee_versions.get(payee_id),
                account_version,
                verified=account_version is not None and account_version.id in verified,
            )
        except AppError:
            authorities[payee_id] = None
    return authorities


def build_frozen_payout_line(
    *,
    batch_id: UUID,
    entry: EarningsLedgerEntry,
    payee_version: PayeeVersion,
    account_version: PayeeBankAccountVersion,
    amount: Decimal | None = None,
) -> PayoutBatchLine:
    """Freeze one ledger credit into a reserved line (manual and automatic batches)."""
    amount = entry.amount if amount is None else amount
    if not Decimal("0.00") < amount <= entry.amount:
        raise _error("PAYOUT_AMOUNT_INVALID", "The payout must fit its source credit")
    instruction = {
        "ledger_entry_id": str(entry.id),
        "payee_version_id": str(payee_version.id),
        "bank_account_version_id": str(account_version.id),
        "amount": f"{amount:.2f}",
        "currency": entry.currency,
    }
    instruction_fingerprint = _fingerprint(instruction)
    return PayoutBatchLine(
        batch_id=batch_id,
        ledger_entry_id=entry.id,
        payee_version_id=payee_version.id,
        bank_account_version_id=account_version.id,
        amount=amount,
        currency=entry.currency,
        instruction=instruction,
        instruction_fingerprint=instruction_fingerprint,
        idempotency_key=_line_idempotency_key(
            batch_id=batch_id,
            instruction_fingerprint=instruction_fingerprint,
            predecessor_line_id=None,
        ),
        status=PayoutBatchLineStatus.RESERVED,
        reservation_active=True,
    )


def freeze_batch_instruction_set(batch: PayoutBatch, lines: list[PayoutBatchLine]) -> None:
    batch.total_amount = sum((line.amount for line in lines), Decimal("0"))
    batch.instruction_set_fingerprint = _fingerprint(
        {
            "currency": batch.currency,
            "total_amount": f"{batch.total_amount:.2f}",
            "line_fingerprints": sorted(line.instruction_fingerprint for line in lines),
        }
    )


async def reserve_payout_batch(  # noqa: C901
    session: AsyncSession,
    *,
    batch_id: UUID,
    ledger_entry_ids: tuple[UUID, ...],
    actor_user_id: UUID,
    reason: str,
) -> tuple[PayoutBatch | None, tuple[PayoutBatchLine, ...]]:
    # Preserve the admin-first lock order even when the caller has pending rows
    # whose foreign keys would otherwise be autoflushed before authorization.
    with session.no_autoflush:
        await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_PREPARE)
    reason = _reason(reason)
    offsets = list(
        (
            await session.scalars(
                select(PayoutRecoveryOffset).where(
                    PayoutRecoveryOffset.request_id == batch_id,
                )
            )
        ).all()
    )
    if any(offset.actor_user_id != actor_user_id for offset in offsets):
        raise _error(
            "PAYOUT_DRAFT_RETRY_CONFLICT", "This recovery reference belongs to another action"
        )
    replay_batch = await session.get(PayoutBatch, batch_id) if offsets else None
    if offsets and replay_batch is None:
        if set(ledger_entry_ids) != {offset.funding_entry_id for offset in offsets}:
            raise _error(
                "PAYOUT_DRAFT_RETRY_CONFLICT", "This recovery reference has a different selection"
            )
    if offsets and set(ledger_entry_ids) == {offset.funding_entry_id for offset in offsets}:
        if replay_batch is None:
            return None, ()
        if replay_batch.status == "draft" and replay_batch.created_by_user_id == actor_user_id:
            await session.delete(replay_batch)
            await session.flush()
            return None, ()
    if offsets:
        if replay_batch is not None and replay_batch.status == "draft":
            raise _error(
                "PAYOUT_DRAFT_RETRY_CONFLICT", "This recovery reference has a different selection"
            )
    # Check existence without locking; the fraud-scope -> batch lock order below stays intact.
    if await session.scalar(select(PayoutBatch.id).where(PayoutBatch.id == batch_id)) is None:
        raise _error(
            "PAYOUT_BATCH_NOT_FOUND",
            "Payout batch was not found",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    if not ledger_entry_ids or len(set(ledger_entry_ids)) != len(ledger_entry_ids):
        raise _error(
            "PAYOUT_BATCH_ENTRIES_INVALID",
            "Select one or more distinct ledger entries",
            http_status=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    stubs = (
        await session.execute(
            select(
                EarningsLedgerEntry.id,
                EarningsLedgerEntry.trip_session_id,
                EarningsLedgerEntry.driver_profile_id,
                EarningsLedgerEntry.currency,
            ).where(EarningsLedgerEntry.id.in_(ledger_entry_ids))
        )
    ).all()
    if len(stubs) != len(ledger_entry_ids) or any(row.trip_session_id is None for row in stubs):
        raise _error("PAYOUT_ENTRY_INELIGIBLE", "Every selected entry must belong to a trip")
    for trip_id in sorted({row.trip_session_id for row in stubs}, key=str):
        await lock_fraud_hold_scope(session, trip_id)
    batch = await session.scalar(
        select(PayoutBatch)
        .where(PayoutBatch.id == batch_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if batch is None:
        raise _error(
            "PAYOUT_BATCH_NOT_FOUND",
            "Payout batch was not found",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    if batch.created_by_user_id != actor_user_id:
        raise _error(
            "PAYOUT_BATCH_MAKER_REQUIRED",
            "Only the batch maker can reserve it",
            http_status=status.HTTP_403_FORBIDDEN,
        )
    if batch.status != PayoutBatchStatus.DRAFT:
        _, existing_lines = await _locked_batch_with_lines(session, batch_id)
        if (
            {line.ledger_entry_id for line in existing_lines}
            | {offset.funding_entry_id for offset in offsets}
        ) == set(ledger_entry_ids):
            _assert_frozen(batch, existing_lines)
            return batch, existing_lines
        raise _error("PAYOUT_BATCH_NOT_DRAFT", "Only a draft batch can be reserved")

    for driver_profile_id, currency in sorted(
        {(row.driver_profile_id, row.currency) for row in stubs},
        key=lambda item: (str(item[0]), item[1]),
    ):
        await lock_driver_money_scope(
            session,
            driver_profile_id=driver_profile_id,
            currency=currency,
        )

    entries = list(
        (
            await session.scalars(
                select(EarningsLedgerEntry)
                .where(EarningsLedgerEntry.id.in_(ledger_entry_ids))
                .order_by(EarningsLedgerEntry.id)
                .with_for_update()
            )
        ).all()
    )
    active_reservation = await session.scalar(
        select(PayoutBatchLine.id)
        .where(
            PayoutBatchLine.ledger_entry_id.in_([entry.id for entry in entries]),
            PayoutBatchLine.reservation_active.is_(True),
        )
        .limit(1)
    )
    if active_reservation is not None:
        raise _error(
            "PAYOUT_ENTRY_ALREADY_RESERVED",
            "A selected ledger entry already has an active payout reservation",
        )
    failed_history = await session.scalar(
        select(PayoutBatchLine.id)
        .where(
            PayoutBatchLine.ledger_entry_id.in_([entry.id for entry in entries]),
            PayoutBatchLine.status == PayoutBatchLineStatus.FAILED.value,
        )
        .limit(1)
    )
    if failed_history is not None:
        raise _error(
            "PAYOUT_REPLACEMENT_REQUIRED",
            "A terminally failed payout must use the governed replacement flow",
        )
    payees = list(
        (
            await session.scalars(
                select(Payee)
                .where(
                    Payee.payee_type == "driver",
                    Payee.subject_id.in_({entry.driver_profile_id for entry in entries}),
                )
                .order_by(Payee.id)
                .with_for_update()
            )
        ).all()
    )
    payees_by_subject = {(payee.subject_id, payee.tenant_id): payee for payee in payees}
    lines: list[PayoutBatchLine] = []
    remaining_by_trip: dict[UUID, Decimal] = {}
    await session.flush()
    for entry in entries:
        assert entry.trip_session_id is not None  # Checked on the locked source stubs.
        held = await session.scalar(
            select(func.count(FraudFlag.id)).where(
                FraudFlag.trip_session_id == entry.trip_session_id,
                fraud_hold_active_clause(),
            )
        )
        if held:
            raise _error("PAYOUT_ENTRY_HELD", "A selected ledger entry has an active fraud hold")
        assessment = await load_current_successful_assessment(
            session, trip_id=entry.trip_session_id, settings=get_settings(), lock_rows=True
        )
        if not assessment.current:
            raise _error(
                "PAYOUT_ASSESSMENT_NOT_CURRENT",
                "A selected entry lacks a current successful fraud assessment",
            )
        if (
            entry.status != EarningsLedgerEntryStatus.AVAILABLE
            or entry.entry_type == EarningsLedgerEntryType.REVERSAL
            or entry.amount <= 0
            or entry.currency != batch.currency
        ):
            raise _error(
                "PAYOUT_ENTRY_INELIGIBLE",
                "Every selected entry must be positive, available, payable, and in batch currency",
            )
        payee = payees_by_subject.get((entry.driver_profile_id, entry.driver_user_id))
        if payee is None:
            raise _error("PAYOUT_PAYEE_MISSING", "The ledger entry has no pilot payee")
        payee_version, account_version = await _frozen_payee_authority(session, entry, payee)
        if entry.trip_session_id not in remaining_by_trip:
            position = await trip_money_position(
                session,
                trip_session_id=entry.trip_session_id,
                currency=entry.currency,
            )
            remaining_by_trip[entry.trip_session_id] = position.batch_payable
        amount = min(entry.amount, remaining_by_trip[entry.trip_session_id])
        if amount <= 0:
            raise _error("PAYOUT_ENTRY_INELIGIBLE", "This trip has no unpaid cash authority")
        remaining_by_trip[entry.trip_session_id] -= amount
        amount = await allocate_payout_recovery(
            session, entry=entry, payable=amount, request_id=batch.id, actor_user_id=actor_user_id
        )
        if amount == 0:
            continue
        lines.append(
            build_frozen_payout_line(
                batch_id=batch.id,
                entry=entry,
                payee_version=payee_version,
                account_version=account_version,
                amount=amount,
            )
        )
    if not lines:
        await session.delete(batch)
        await session.flush()
        return None, ()
    try:
        async with session.begin_nested():
            session.add_all(lines)
            freeze_batch_instruction_set(batch, lines)
            batch.status = PayoutBatchStatus.RESERVED
            await session.flush()
    except IntegrityError as exc:
        constraint = integrity_constraint_name(exc)
        if constraint != "uq_payout_batch_lines_active_ledger_entry":
            raise
        raise _error(
            "PAYOUT_ENTRY_ALREADY_RESERVED",
            "A selected ledger entry already has an active payout reservation",
        ) from exc
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_batch.reserved",
        entity_type="payout_batch",
        entity_id=str(batch.id),
        metadata={"line_count": len(lines), "currency": batch.currency, "reason": reason},
    )
    return batch, tuple(lines)


async def _locked_batch_with_lines(
    session: AsyncSession, batch_id: UUID
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...]]:
    batch = await session.scalar(
        select(PayoutBatch).where(PayoutBatch.id == batch_id).with_for_update()
    )
    if batch is None:
        raise _error(
            "PAYOUT_BATCH_NOT_FOUND",
            "Payout batch was not found",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    lines = tuple(
        (
            await session.scalars(
                select(PayoutBatchLine)
                .where(PayoutBatchLine.batch_id == batch.id)
                .order_by(PayoutBatchLine.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    return batch, lines


def _assert_frozen(batch: PayoutBatch, lines: tuple[PayoutBatchLine, ...]) -> None:
    if not lines:
        raise _error("PAYOUT_BATCH_EMPTY", "A payout batch cannot be empty")
    for line in lines:
        if line.instruction_fingerprint != _fingerprint(line.instruction):
            raise _error("PAYOUT_INSTRUCTION_CHANGED", "A frozen payout instruction changed")
        expected_instruction = {
            "ledger_entry_id": str(line.ledger_entry_id),
            "payee_version_id": str(line.payee_version_id),
            "bank_account_version_id": str(line.bank_account_version_id),
            "amount": f"{line.amount:.2f}",
            "currency": line.currency,
        }
        expected_idempotency = _line_idempotency_key(
            batch_id=batch.id,
            instruction_fingerprint=line.instruction_fingerprint,
            predecessor_line_id=line.predecessor_line_id,
        )
        if (
            line.instruction != expected_instruction
            or line.idempotency_key != expected_idempotency
            or line.currency != batch.currency
        ):
            raise _error("PAYOUT_INSTRUCTION_CHANGED", "A frozen payout instruction changed")
    total = sum((line.amount for line in lines), Decimal("0"))
    expected = _fingerprint(
        {
            "currency": batch.currency,
            "total_amount": f"{total:.2f}",
            "line_fingerprints": sorted(line.instruction_fingerprint for line in lines),
        }
    )
    if total != batch.total_amount or expected != batch.instruction_set_fingerprint:
        raise _error("PAYOUT_BATCH_CHANGED", "The frozen payout batch snapshot changed")


def _refuse_automatic_batch(batch: PayoutBatch) -> None:
    if batch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value:
        raise _error(
            "PAYOUT_BATCH_AUTOMATIC",
            "Cardvert approved and queued this batch automatically; no person approves or sends it",
        )


async def approve_payout_batch(
    session: AsyncSession, *, batch_id: UUID, actor_user_id: UUID, reason: str
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...]]:
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_APPROVE)
    reason = _reason(reason)
    batch, lines = await _locked_batch_with_lines(session, batch_id)
    _refuse_automatic_batch(batch)
    if batch.status != PayoutBatchStatus.RESERVED:
        raise _error("PAYOUT_BATCH_NOT_RESERVED", "Only a reserved batch can be approved")
    _assert_frozen(batch, lines)
    if batch.approved_by_user_id is not None:
        if batch.approved_by_user_id != actor_user_id:
            raise _error(
                "PAYOUT_BATCH_APPROVAL_CONFLICT",
                "The batch was already approved by another admin",
            )
        return batch, lines
    batch.approved_by_user_id = actor_user_id
    batch.approved_at = datetime.now(UTC)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_batch.approved",
        entity_type="payout_batch",
        entity_id=str(batch.id),
        metadata={"maker_user_id": str(batch.created_by_user_id), "reason": reason},
    )
    return batch, lines


async def submit_payout_batch(
    session: AsyncSession,
    *,
    batch_id: UUID,
    actor_user_id: UUID,
    adapter: DisbursementAdapter,
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...]]:
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_PREPARE)
    batch, lines = await _locked_batch_with_lines(session, batch_id)
    _refuse_automatic_batch(batch)
    if batch.status not in {PayoutBatchStatus.RESERVED, PayoutBatchStatus.SUBMITTED}:
        raise _error("PAYOUT_BATCH_NOT_RESERVED", "The batch is not ready for submission")
    if batch.approved_by_user_id is None or batch.approved_at is None:
        raise _error("PAYOUT_BATCH_NOT_APPROVED", "An admin must approve the batch")
    _assert_frozen(batch, lines)
    capabilities = _submission_capabilities(adapter)
    existing = {
        intent.payout_batch_line_id: intent
        for intent in (
            await session.scalars(
                select(PayoutSubmissionIntent).where(
                    PayoutSubmissionIntent.payout_batch_line_id.in_([line.id for line in lines])
                )
            )
        ).all()
    }
    created = 0
    for line in lines:
        intent = existing.get(line.id)
        if intent is not None:
            if (
                intent.provider_name != capabilities.provider_name
                or intent.idempotency_key != line.idempotency_key
                or intent.instruction != line.instruction
                or intent.instruction_fingerprint != line.instruction_fingerprint
            ):
                raise _error(
                    "PAYOUT_SUBMISSION_INTENT_CONFLICT",
                    "The durable payout submission intent conflicts with the frozen line",
                )
            continue
        if line.status != PayoutBatchLineStatus.RESERVED:
            raise _error(
                "PAYOUT_SUBMISSION_INTENT_MISSING",
                "A provider-visible payout line has no durable submission intent",
            )
        session.add(
            PayoutSubmissionIntent(
                payout_batch_line_id=line.id,
                provider_name=capabilities.provider_name,
                idempotency_key=line.idempotency_key,
                instruction=dict(line.instruction),
                instruction_fingerprint=line.instruction_fingerprint,
                requested_by_user_id=actor_user_id,
            )
        )
        created += 1
    await session.flush()
    if created:
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="admin.payout_batch.submission_queued",
            entity_type="payout_batch",
            entity_id=str(batch.id),
            metadata={"line_count": created},
        )
    return batch, lines


def _submission_capabilities(
    adapter: DisbursementAdapter,
) -> DisbursementProviderCapabilities:
    capabilities = adapter.capabilities
    if not (
        capabilities.provider_name
        and capabilities.lookup_by_idempotency_key
        and capabilities.semantic_same_key_idempotency
    ):
        raise _error(
            "DISBURSEMENT_PROVIDER_UNAVAILABLE",
            "Automated disbursement requires same-key idempotency and durable-key lookup",
            http_status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    return capabilities


def _aware_utc(value: datetime) -> datetime:
    return (value.replace(tzinfo=UTC) if value.tzinfo is None else value).astimezone(UTC)


def _iso(value: datetime | None) -> str | None:
    return _aware_utc(value).isoformat() if value is not None else None


def _final_gate_config_state(settings: Settings) -> dict[str, object]:
    return {
        "route_analytics_formula_version": settings.route_analytics_formula_version,
        "route_replay_detector_version": settings.route_replay_detector_version,
        "route_replay_config_fingerprint": route_replay_config_fingerprint(settings),
        "fraud_assessment_formula_version": settings.fraud_assessment_formula_version,
    }


async def _final_payout_authority(  # noqa: C901
    session: AsyncSession,
    *,
    batch: PayoutBatch,
    lines: tuple[PayoutBatchLine, ...],
    intents_by_line: dict[UUID, PayoutSubmissionIntent],
    current_intent: PayoutSubmissionIntent,
    provider_name: str,
    settings: Settings,
    automatic_clean_check: bool = True,
) -> dict[str, object]:
    if batch.status not in {
        PayoutBatchStatus.RESERVED.value,
        PayoutBatchStatus.SUBMITTED.value,
        PayoutBatchStatus.RECONCILED.value,
    }:
        raise _error(
            "PAYOUT_BATCH_NOT_SUBMITTABLE",
            "The payout batch no longer has unresolved provider work",
        )
    automatic = batch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value
    if automatic:
        if (
            batch.created_by_user_id != CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID
            or batch.approved_by_user_id is not None
            or batch.approved_at is None
            or batch.automatic_run_id is None
        ):
            raise _error(
                "PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID",
                "The batch no longer has valid automatic approval",
            )
    elif batch.approved_by_user_id is None or batch.approved_at is None:
        raise _error(
            "PAYOUT_BATCH_APPROVAL_REQUIRED",
            "The batch no longer has valid admin approval",
        )
    _assert_frozen(batch, lines)

    candidates: list[tuple[PayoutBatchLine, PayoutSubmissionIntent]] = []
    for line in lines:
        intent = intents_by_line.get(line.id)
        if line.status != PayoutBatchLineStatus.RESERVED.value:
            # A line voided before it was ever sent (a correction on its trip)
            # is finished with a cancelled intent; the rest of the run still
            # goes out.
            cancelled_before_sending = (
                line.status == PayoutBatchLineStatus.VOID.value
                and intent is not None
                and intent.state == PayoutSubmissionIntentState.CANCELLED.value
            )
            if (
                intent is not None
                and intent.state != PayoutSubmissionIntentState.RESOLVED.value
                and not cancelled_before_sending
            ):
                raise _error(
                    "PAYOUT_SUBMISSION_INTENT_CONFLICT",
                    "A provider-final payout line has unresolved submission authority",
                )
            continue
        if (
            intent is None
            or intent.state == PayoutSubmissionIntentState.RESOLVED.value
            or not line.reservation_active
            or line.provider_transfer_reference is not None
        ):
            raise _error(
                "PAYOUT_SUBMISSION_INTENT_MISSING",
                "Every unresolved payout line requires one active durable intent",
            )
        if (
            intent.provider_name != provider_name
            or intent.idempotency_key != line.idempotency_key
            or intent.instruction != line.instruction
            or intent.instruction_fingerprint != line.instruction_fingerprint
        ):
            raise _error(
                "PAYOUT_SUBMISSION_INTENT_CONFLICT",
                "A durable payout intent no longer matches its frozen line",
            )
        candidates.append((line, intent))
    if not candidates or all(intent.id != current_intent.id for _, intent in candidates):
        raise _error(
            "PAYOUT_SUBMISSION_INTENT_CONFLICT",
            "The claimed payout intent is not in the complete unresolved batch set",
        )
    # REQ-388 (D204): every line above still matches its frozen instruction; the
    # money checks below cover the payment being sent. Each transfer is one
    # ledger entry on one trip, and the trip check counts every reservation on
    # that trip, so a blocked payment holds back no other payment of the Pay.
    candidates = [item for item in candidates if item[1].id == current_intent.id]

    ledger_ids = tuple(line.ledger_entry_id for line, _ in candidates)
    ledger_stubs = list(
        (
            await session.execute(
                select(
                    EarningsLedgerEntry.id,
                    EarningsLedgerEntry.trip_session_id,
                    EarningsLedgerEntry.driver_profile_id,
                    EarningsLedgerEntry.currency,
                )
                .where(EarningsLedgerEntry.id.in_(ledger_ids))
                .order_by(EarningsLedgerEntry.id)
            )
        ).all()
    )
    if len(ledger_stubs) != len(ledger_ids) or any(
        stub.trip_session_id is None for stub in ledger_stubs
    ):
        raise _error(
            "PAYOUT_LEDGER_NOT_AVAILABLE",
            "Every unresolved payout line must retain available trip-ledger authority",
        )

    ordered_trip_ids = await lock_fraud_hold_scopes(
        session,
        (stub.trip_session_id for stub in ledger_stubs if stub.trip_session_id is not None),
    )
    driver_scopes = sorted(
        {(stub.driver_profile_id, stub.currency) for stub in ledger_stubs},
        key=lambda item: (str(item[0]), item[1]),
    )
    for driver_profile_id, currency in driver_scopes:
        await lock_driver_money_scope(
            session,
            driver_profile_id=driver_profile_id,
            currency=currency,
        )

    ledgers = tuple(
        (
            await session.scalars(
                select(EarningsLedgerEntry)
                .where(EarningsLedgerEntry.id.in_(ledger_ids))
                .order_by(EarningsLedgerEntry.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    ledgers_by_id = {entry.id: entry for entry in ledgers}
    ledger_authorities: list[dict[str, object]] = []
    for line, intent in candidates:
        entry = ledgers_by_id.get(line.ledger_entry_id)
        if (
            entry is None
            or entry.status != EarningsLedgerEntryStatus.AVAILABLE.value
            or entry.entry_type == EarningsLedgerEntryType.REVERSAL.value
            or entry.amount <= 0
            or not Decimal("0.00") < line.amount <= entry.amount
            or entry.currency != line.currency
            or entry.trip_session_id is None
        ):
            raise _error(
                "PAYOUT_LEDGER_NOT_AVAILABLE",
                "An unresolved payout line no longer has its frozen available ledger credit",
            )
        ledger_authorities.append(
            {
                "line_id": str(line.id),
                "intent_id": str(intent.id),
                "ledger_entry_id": str(entry.id),
                "trip_session_id": str(entry.trip_session_id),
                "driver_profile_id": str(entry.driver_profile_id),
                "entry_type": entry.entry_type,
                "status": entry.status,
                "amount": f"{entry.amount:.2f}",
                "currency": entry.currency,
                "reservation_active": line.reservation_active,
                "instruction_fingerprint": line.instruction_fingerprint,
            }
        )

    trip_authorities: list[dict[str, object]] = []
    for trip_id in ordered_trip_ids:
        position = await trip_money_position(
            session, trip_session_id=trip_id, currency=batch.currency
        )
        if position.reserved + position.in_flight > position.unpaid_authority:
            raise _error(
                "PAYOUT_TRIP_AMOUNT_CHANGED",
                "A trip adjustment changed the payable amount; rebuild the unsent payout",
            )
        active_hold = bool(
            await session.scalar(
                select(FraudFlag.id)
                .where(
                    FraudFlag.trip_session_id == trip_id,
                    fraud_hold_active_clause(),
                )
                .order_by(FraudFlag.id)
                .limit(1)
            )
        )
        if active_hold:
            raise _error(
                "PAYOUT_ENTRY_HELD",
                "An unresolved payout entry has an active fraud hold",
            )
        authority = await load_current_successful_assessment(
            session,
            trip_id=trip_id,
            settings=settings,
            lock_rows=True,
        )
        assessment = authority.assessment
        analytics = authority.analytics
        signature = authority.route_replay_signature
        if not authority.current or assessment is None or analytics is None or signature is None:
            raise _error(
                "PAYOUT_ASSESSMENT_NOT_CURRENT",
                "An unresolved payout entry lacks a current successful fraud assessment",
            )
        trip_authorities.append(
            {
                "trip_session_id": str(trip_id),
                "assessment_current": True,
                "fraud_hold_active": False,
                "assessment_id": str(assessment.id),
                "assessment_status": assessment.status,
                "assessment_formula_version": assessment.formula_version,
                "assessment_source_analytics_fingerprint": (
                    assessment.source_analytics_fingerprint
                ),
                "assessment_inputs_fingerprint": assessment.inputs_fingerprint,
                "assessment_flags_count": assessment.flags_count,
                "assessment_flags_updated_through": _iso(assessment.flags_updated_through),
                "assessment_assessed_at": _iso(assessment.assessed_at),
                "assessment_updated_at": _iso(assessment.updated_at),
                "analytics_id": str(analytics.id),
                "analytics_formula_version": analytics.formula_version,
                "analytics_computed_at": _iso(analytics.computed_at),
                "analytics_updated_at": _iso(analytics.updated_at),
                "route_replay_signature_id": str(signature.id),
                "route_replay_status": signature.status,
                "route_replay_detector_version": signature.detector_version,
                "route_replay_config_fingerprint": (signature.detector_config_fingerprint),
                "route_replay_source_analytics_fingerprint": (
                    signature.source_analytics_fingerprint
                ),
                "route_replay_computed_at": _iso(signature.computed_at),
                "route_replay_updated_at": _iso(signature.updated_at),
                "flag_watermarks": [
                    {
                        "flag_id": str(flag.id),
                        "status": flag.status,
                        "updated_at": _iso(flag.updated_at),
                    }
                    for flag in authority.flags
                ],
            }
        )

    automatic_authority: dict[str, object] = {}
    if automatic and automatic_clean_check:
        from app.services.automatic_payouts import automatic_final_clean_authority

        automatic_authority = await automatic_final_clean_authority(
            session,
            batch=batch,
            trip_ids=ordered_trip_ids,
            driver_profile_ids=tuple(driver for driver, _ in driver_scopes),
        )
    config_state = _final_gate_config_state(settings)
    return {
        **automatic_authority,
        "final_gate_version": FINAL_DISBURSEMENT_GATE_VERSION,
        "final_gate_config": config_state,
        "final_gate_config_fingerprint": _fingerprint(config_state),
        "batch_id": str(batch.id),
        "batch_instruction_set_fingerprint": batch.instruction_set_fingerprint,
        "candidate_line_ids": [str(line.id) for line, _ in candidates],
        "candidate_intent_ids": [str(intent.id) for _, intent in candidates],
        "ledger_authorities": ledger_authorities,
        "trip_authorities": trip_authorities,
    }


async def find_due_payout_submission_intent_ids(
    session: AsyncSession, *, limit: int = 100, settings: Settings | None = None
) -> tuple[UUID, ...]:
    event_entity_id = AuditEvent.entity_id
    last_failure_at = (
        select(func.max(AuditEvent.created_at))
        .where(
            AuditEvent.action == "worker.payout_submission.failed",
            AuditEvent.entity_type == "payout_submission_intent",
            event_entity_id == cast(PayoutSubmissionIntent.id, String),
        )
        .correlate(PayoutSubmissionIntent)
        .scalar_subquery()
    )
    last_visit_at = case(
        (last_failure_at > PayoutSubmissionIntent.updated_at, last_failure_at),
        else_=PayoutSubmissionIntent.updated_at,
    )
    due = or_(
        PayoutSubmissionIntent.state.in_(
            [
                PayoutSubmissionIntentState.PENDING.value,
                PayoutSubmissionIntentState.QUERY_ONLY.value,
            ]
        ),
        (PayoutSubmissionIntent.state == PayoutSubmissionIntentState.CLAIMED.value)
        & (PayoutSubmissionIntent.claim_expires_at <= func.now()),
    )
    # Batch C: while automatic payouts are blocked (paused, switched off or the
    # system actor changed) their unsent intents would be skipped without a
    # visit and could starve every other due intent, so they are left out here.
    # Lookups (claimed/query_only) on automatic intents stay due.
    from app.services.automatic_payouts import automatic_submission_blocker

    if await automatic_submission_blocker(session, lock=False):
        due = due & ~(
            (PayoutSubmissionIntent.state == PayoutSubmissionIntentState.PENDING.value)
            & PayoutSubmissionIntent.payout_batch_line_id.in_(
                select(PayoutBatchLine.id)
                .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
                .where(PayoutBatch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value)
            )
        )
    return tuple(
        (
            await session.scalars(
                select(PayoutSubmissionIntent.id)
                .where(due)
                .order_by(
                    last_visit_at,
                    PayoutSubmissionIntent.id,
                )
                .limit(limit)
            )
        ).all()
    )


async def claim_payout_submission_intent(  # noqa: C901
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    intent_id: UUID,
    adapter: DisbursementAdapter,
    settings: Settings | None = None,
) -> ClaimedDisbursementIntent | None:
    capabilities = _submission_capabilities(adapter)
    settings = settings or get_settings()
    async with sessionmaker() as session:
        stub = (
            await session.execute(
                select(
                    PayoutSubmissionIntent.payout_batch_line_id,
                    PayoutBatchLine.batch_id,
                    PayoutBatch.created_by_user_id,
                    PayoutBatch.approved_by_user_id,
                    PayoutSubmissionIntent.requested_by_user_id,
                    PayoutBatch.approval_mode,
                    PayoutBatch.automatic_run_id,
                )
                .join(
                    PayoutBatchLine,
                    PayoutBatchLine.id == PayoutSubmissionIntent.payout_batch_line_id,
                )
                .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
                .where(PayoutSubmissionIntent.id == intent_id)
            )
        ).one_or_none()
        if stub is None:
            return None
        requester_ids = set(
            await session.scalars(
                select(PayoutSubmissionIntent.requested_by_user_id)
                .join(
                    PayoutBatchLine,
                    PayoutBatchLine.id == PayoutSubmissionIntent.payout_batch_line_id,
                )
                .where(PayoutBatchLine.batch_id == stub.batch_id)
            )
        )
        automatic = stub.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value
        automatic_blocker: str | None = None
        if automatic:
            # Batch C: the system actor is disabled by design, so it replaces the
            # active-admin check with its own integrity and switch checks. The
            # control row is taken FOR SHARE here, before any fraud-hold scope,
            # matching the run's control -> fraud-hold lock order.
            from app.services.automatic_payouts import automatic_submission_blocker

            if requester_ids != {CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID} or (
                stub.created_by_user_id != CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID
            ):
                # Written with the system actor when the payment is created, so
                # this is a changed record, not a member of staff losing access.
                raise _error(
                    "PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID",
                    "The automatic payout authority is not the Cardvert system actor",
                )
            automatic_blocker = await automatic_submission_blocker(session)
            admin_ids: set[UUID] = set()
        else:
            # REQ-346: the preparer and requester must still hold payouts.prepare
            # and the approver payouts.approve (a run stops if they lose Finance).
            admin_ids = requester_ids | {stub.created_by_user_id}
            if stub.approved_by_user_id is not None:
                admin_ids.add(stub.approved_by_user_id)
        required_capabilities: dict[UUID, list[Capability]] = {}
        for admin_id in admin_ids:
            needed = []
            if admin_id in requester_ids or admin_id == stub.created_by_user_id:
                needed.append(Capability.PAYOUTS_PREPARE)
            if admin_id == stub.approved_by_user_id:
                needed.append(Capability.PAYOUTS_APPROVE)
            required_capabilities[admin_id] = needed
        # Batch authority must still be active before any new provider effect, but
        # a lookup only records what an earlier authorized submission already did.
        # A lost response leaves the line without a transfer reference, so neither
        # the webhook nor an admin poll can find it; the lookup is the only way to
        # reconcile it after staff turnover. The refusal is therefore deferred
        # until the action is known and raised only for SUBMIT.
        inactive_authority_ids: list[UUID] = []
        inactive_authority_error: AppError | None = None
        for admin_id in sorted(admin_ids, key=str):
            try:
                for capability in required_capabilities[admin_id]:
                    await require_active_admin(session, admin_id, capability=capability)
            except AppError as exc:
                inactive_authority_ids.append(admin_id)
                inactive_authority_error = inactive_authority_error or exc
        trip_rows = (
            await session.execute(
                select(EarningsLedgerEntry.trip_session_id, EarningsLedgerEntry.driver_profile_id)
                .join(
                    PayoutBatchLine,
                    PayoutBatchLine.ledger_entry_id == EarningsLedgerEntry.id,
                )
                .where(
                    PayoutBatchLine.batch_id == stub.batch_id,
                    EarningsLedgerEntry.trip_session_id.is_not(None),
                )
                .distinct()
            )
        ).all()
        trip_ids = tuple(row.trip_session_id for row in trip_rows)
        if automatic:
            # Same control -> driver key -> trip order as the run; a dispute
            # on any of the driver's trips must precede or follow this
            # committed submission authorization.
            await lock_driver_fraud_scopes(session, (row.driver_profile_id for row in trip_rows))
        await lock_fraud_hold_scopes(session, trip_ids)
        batch, lines = await _locked_batch_with_lines(session, stub.batch_id)
        if (
            batch.created_by_user_id != stub.created_by_user_id
            or batch.approved_by_user_id != stub.approved_by_user_id
            or batch.approval_mode != stub.approval_mode
            or batch.automatic_run_id != stub.automatic_run_id
        ):
            raise _error(
                "PAYOUT_BATCH_AUTHORITY_CHANGED",
                "The payout batch approval authority changed during final authorization",
            )
        intents = tuple(
            (
                await session.scalars(
                    select(PayoutSubmissionIntent)
                    .where(
                        PayoutSubmissionIntent.payout_batch_line_id.in_([line.id for line in lines])
                    )
                    .order_by(PayoutSubmissionIntent.payout_batch_line_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        intents_by_line = {intent.payout_batch_line_id: intent for intent in intents}
        intent = next((item for item in intents if item.id == intent_id), None)
        if intent is None:
            return None
        if {item.requested_by_user_id for item in intents} != requester_ids:
            raise _error(
                "PAYOUT_BATCH_AUTHORITY_CHANGED",
                "The payout request authority changed during final authorization",
            )
        line = next(item for item in lines if item.id == intent.payout_batch_line_id)
        if (
            intent.state == PayoutSubmissionIntentState.RESOLVED.value
            or line.status != PayoutBatchLineStatus.RESERVED.value
        ):
            return None
        if intent.provider_name != capabilities.provider_name:
            raise _error(
                "DISBURSEMENT_PROVIDER_CHANGED",
                "The configured provider does not own this durable submission intent",
                http_status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        claim_checked_at = _aware_utc(await session.scalar(select(func.now())))
        if intent.state == PayoutSubmissionIntentState.CLAIMED.value:
            if (
                intent.claim_expires_at is not None
                and _aware_utc(intent.claim_expires_at) > claim_checked_at
            ):
                return None
            action = PayoutSubmissionClaimAction.QUERY
        elif intent.state == PayoutSubmissionIntentState.QUERY_ONLY.value:
            action = PayoutSubmissionClaimAction.QUERY
        elif intent.state == PayoutSubmissionIntentState.PENDING.value:
            action = PayoutSubmissionClaimAction.SUBMIT
        else:
            return None
        if action == PayoutSubmissionClaimAction.SUBMIT and inactive_authority_error is not None:
            # REQ-346 round 3 A13(3): the person who paid no longer holds
            # Finance. Payments of this run never handed to the provider are
            # cancelled, so the pay is reachable again by a current Finance
            # login; one that may have reached the provider keeps waiting.
            if await _cancel_never_sent_lines(
                session,
                batch=batch,
                lines=lines,
                intents_by_line=intents_by_line,
                inactive_ids=inactive_authority_ids,
            ):
                await session.commit()
                return None
            raise inactive_authority_error
        if action == PayoutSubmissionClaimAction.SUBMIT and automatic_blocker is not None:
            if automatic_blocker == "actor_invalid":
                raise _error(
                    "PAYOUT_AUTOMATIC_ACTOR_INVALID",
                    "The Cardvert automatic payout identity was changed; nothing is sent",
                    http_status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            # Paused: the payment waits unsent.
            return None
        if action == PayoutSubmissionClaimAction.SUBMIT:
            attempted = await _send_attempted(session, intent.id)
            if not attempted and await _trip_flag_blocks(session, line=line, automatic=automatic):
                await _release_unattempted_line(
                    session, batch=batch, lines=lines, line=line, intent=intent, reason="trip_held"
                )
                await session.commit()
                return None
            final_authority = await _final_payout_authority(
                session,
                batch=batch,
                lines=lines,
                intents_by_line=intents_by_line,
                current_intent=intent,
                provider_name=capabilities.provider_name,
                settings=settings,
                automatic_clean_check=action == PayoutSubmissionClaimAction.SUBMIT,
            )
            if not attempted and await _bank_account_replaced(session, line=line):
                await _release_unattempted_line(
                    session,
                    batch=batch,
                    lines=lines,
                    line=line,
                    intent=intent,
                    reason="bank_account_replaced",
                )
                await session.commit()
                return None
        else:
            _assert_frozen(batch, lines)
            if (
                intent.instruction != line.instruction
                or intent.instruction_fingerprint != line.instruction_fingerprint
                or intent.idempotency_key != line.idempotency_key
            ):
                raise _error(
                    "PAYOUT_SUBMISSION_INTENT_CONFLICT",
                    "Provider lookup must use the frozen payout instruction",
                )
            final_authority = {
                "final_gate_version": FINAL_DISBURSEMENT_GATE_VERSION,
                "claim_scope": "provider_lookup_only",
                "batch_id": str(batch.id),
                "batch_instruction_set_fingerprint": (batch.instruction_set_fingerprint),
                "candidate_line_ids": [str(line.id)],
                "candidate_intent_ids": [str(intent.id)],
            }
        authorized_at = _aware_utc(await session.scalar(select(func.now())))
        claim_token = uuid4()
        intent.state = PayoutSubmissionIntentState.CLAIMED.value
        intent.generation += 1
        intent.claim_token = claim_token
        intent.claim_action = action.value
        intent.claim_expires_at = authorized_at + DISBURSEMENT_CLAIM_LEASE
        attempt = PayoutSubmissionAttempt(
            intent_id=intent.id,
            generation=intent.generation,
            claim_token=claim_token,
            action=action.value,
            idempotency_key=intent.idempotency_key,
            instruction_fingerprint=intent.instruction_fingerprint,
        )
        session.add(attempt)
        await create_audit_event(
            session,
            actor_user_id=intent.requested_by_user_id,
            action="worker.payout_submission.authorized",
            entity_type="payout_submission_intent",
            entity_id=str(intent.id),
            metadata={
                **final_authority,
                "authorized_at": authorized_at.isoformat(),
                "claim_generation": intent.generation,
                "claim_action": action.value,
                "claim_expires_at": intent.claim_expires_at.isoformat(),
                "inactive_batch_authority_user_ids": [str(item) for item in inactive_authority_ids],
            },
        )
        await session.commit()
        return ClaimedDisbursementIntent(
            intent_id=intent.id,
            batch_id=batch.id,
            line_id=line.id,
            generation=intent.generation,
            claim_token=claim_token,
            action=action,
            idempotency_key=intent.idempotency_key,
            instruction={str(key): str(value) for key, value in intent.instruction.items()},
            instruction_fingerprint=intent.instruction_fingerprint,
        )


async def _send_attempted(session: AsyncSession, intent_id: UUID) -> bool:
    """Whether any send or lookup was ever claimed for this intent. Only a
    payment with no attempt can have made no provider call (REQ-388)."""
    return (
        await session.scalar(
            select(PayoutSubmissionAttempt.id)
            .where(PayoutSubmissionAttempt.intent_id == intent_id)
            .limit(1)
        )
    ) is not None


async def _trip_flag_blocks(
    session: AsyncSession, *, line: PayoutBatchLine, automatic: bool
) -> bool:
    """The line's trip may not be paid now: an active hold for a payment made by
    a person; any flag for an automatic one (its clean rule). The caller holds
    the trip's hold lock."""
    trip_id = await session.scalar(
        select(EarningsLedgerEntry.trip_session_id).where(
            EarningsLedgerEntry.id == line.ledger_entry_id
        )
    )
    flags = select(FraudFlag.id).where(FraudFlag.trip_session_id == trip_id)
    if not automatic:
        flags = flags.where(fraud_hold_active_clause())
    return (await session.scalar(flags.limit(1))) is not None


async def _bank_account_replaced(session: AsyncSession, *, line: PayoutBatchLine) -> bool:
    """Whether the payee now has a newer bank-account version than the one
    frozen into the line (any newer version, checked or not; REQ-388). Locks the
    payee row first, as Retry does after its ledger lock and as an account
    replacement does, so a replacement commits before this read or waits until
    the claim commits: the committed claim is the cut-off."""
    payee_id = await session.scalar(
        select(Payee.id)
        .where(
            Payee.id
            == select(PayeeVersion.payee_id)
            .where(PayeeVersion.id == line.payee_version_id)
            .scalar_subquery()
        )
        .with_for_update()
    )
    newest = await session.scalar(
        select(PayeeBankAccountVersion.id)
        .join(PayeeBankAccount, PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id)
        .where(PayeeBankAccount.payee_id == payee_id)
        .order_by(PayeeBankAccountVersion.version.desc())
        .limit(1)
    )
    return newest != line.bank_account_version_id


async def _release_unattempted_line(
    session: AsyncSession,
    *,
    batch: PayoutBatch,
    lines: tuple[PayoutBatchLine, ...],
    line: PayoutBatchLine,
    intent: PayoutSubmissionIntent,
    reason: str,
) -> None:
    """Send a payment no send was ever attempted for back to To pay: its
    reservation ends and its pay stays available (REQ-388). Callers hold the
    batch, line and intent locks and have checked there is no attempt."""
    cancelled_at = _aware_utc(await database_clock(session))
    if not _cancel_uncalled_line(line, intent, cancelled_at=cancelled_at):
        raise RuntimeError("Only a queued payment can be released")
    batch.status = _derive_batch_status(lines)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=None,
        action="worker.payout_submission.cancelled",
        entity_type="payout_batch",
        entity_id=str(batch.id),
        metadata={"reason": reason, "line_ids": [str(line.id)]},
    )


async def _cancel_never_sent_lines(
    session: AsyncSession,
    *,
    batch: PayoutBatch,
    lines: tuple[PayoutBatchLine, ...],
    intents_by_line: dict[UUID, PayoutSubmissionIntent],
    inactive_ids: list[UUID],
) -> bool:
    """Cancel the batch's lines whose intent was never claimed (no attempt at
    all, so no provider call can have happened). Callers hold the batch, line
    and intent locks."""
    attempted = set(
        await session.scalars(
            select(PayoutSubmissionAttempt.intent_id).where(
                PayoutSubmissionAttempt.intent_id.in_(
                    [intent.id for intent in intents_by_line.values()]
                )
            )
        )
    )
    cancelled_at = _aware_utc(await database_clock(session))
    cancelled = [
        line
        for line in lines
        if (intent := intents_by_line.get(line.id)) is not None
        and intent.id not in attempted
        and _cancel_uncalled_line(line, intent, cancelled_at=cancelled_at)
    ]
    if not cancelled:
        return False
    batch.status = _derive_batch_status(lines)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=None,
        action="worker.payout_submission.cancelled",
        entity_type="payout_batch",
        entity_id=str(batch.id),
        metadata={
            "reason": "payer_no_longer_authorized",
            "line_ids": [str(line.id) for line in cancelled],
            "inactive_batch_authority_user_ids": [str(item) for item in inactive_ids],
        },
    )
    return True


def _clear_disbursement_claim(intent: PayoutSubmissionIntent) -> None:
    intent.claim_token = None
    intent.claim_action = None
    intent.claim_expires_at = None


async def _latest_submit_refusal(session: AsyncSession, intent_id: UUID) -> str | None:
    """The provider's message ("" when it gave none) if the intent's latest
    submit was refused; None otherwise."""
    row = (
        await session.execute(
            select(
                PayoutSubmissionObservation.error_code, PayoutSubmissionObservation.provider_message
            )
            .join(
                PayoutSubmissionAttempt,
                PayoutSubmissionAttempt.id == PayoutSubmissionObservation.attempt_id,
            )
            .where(
                PayoutSubmissionObservation.intent_id == intent_id,
                PayoutSubmissionAttempt.action == PayoutSubmissionClaimAction.SUBMIT.value,
            )
            .order_by(PayoutSubmissionObservation.generation.desc())
            .limit(1)
        )
    ).one_or_none()
    if row is None or row.error_code != PROVIDER_REFUSED:
        return None
    return row.provider_message or ""


async def _record_refused_payment(
    session: AsyncSession,
    *,
    batch: PayoutBatch,
    lines: tuple[PayoutBatchLine, ...],
    line: PayoutBatchLine,
    message: str | None,
) -> None:
    """Audit the ended payment and tell Finance: one "Couldn't be sent" alert
    per pay run and provider message, so many lines refused for one cause make
    one row. The automatic run makes one batch per driver, so its alert is keyed
    by the run; a staff Pay is keyed by its batch and names the driver when it
    paid one line."""
    from app.models.disbursement import PayoutAutomaticAlertKind
    from app.services.automatic_payouts import raise_alert

    await create_audit_event(
        session,
        actor_user_id=None,
        action="worker.payout_submission.cancelled",
        entity_type="payout_batch",
        entity_id=str(batch.id),
        metadata={"reason": PROVIDER_REFUSED, "line_ids": [str(line.id)]},
    )
    run_id = batch.automatic_run_id
    await raise_alert(
        session,
        kind=PayoutAutomaticAlertKind.SUBMISSION_BLOCKED,
        dedupe=(PROVIDER_REFUSED, run_id or batch.id, message or ""),
        detail={"error_code": PROVIDER_REFUSED, "message": message},
        run_id=run_id,
        batch_id=None if run_id else batch.id,
        line_id=line.id if run_id is None and len(lines) == 1 else None,
    )


def _submission_observation_fingerprint(
    claim: ClaimedDisbursementIntent,
    observation: DisbursementClaimObservation,
) -> str:
    return _fingerprint(
        {
            "intent_id": str(claim.intent_id),
            "generation": claim.generation,
            "claim_token": str(claim.claim_token),
            "idempotency_key": claim.idempotency_key,
            "instruction_fingerprint": claim.instruction_fingerprint,
            "outcome": observation.outcome.value,
            "provider_submission_reference": observation.provider_submission_reference,
            "provider_transfer_reference": observation.provider_transfer_reference,
            "error_code": observation.error_code,
        }
    )


def _provider_reference_lock_id(provider_transfer_reference: str) -> int:
    raw = hashlib.sha256(provider_transfer_reference.encode()).digest()[:8]
    return int.from_bytes(raw, byteorder="big", signed=True)


async def _resolve_payout_submission_claim(  # noqa: C901
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    claim: ClaimedDisbursementIntent,
    observation: DisbursementClaimObservation,
) -> str:
    async with sessionmaker() as session:
        requester_id = await session.scalar(
            select(PayoutSubmissionIntent.requested_by_user_id).where(
                PayoutSubmissionIntent.id == claim.intent_id
            )
        )
        if requester_id is None:
            return "stale"
        # Match claim's user-before-batch order without reauthorizing recovery.
        await session.execute(
            select(User.id)
            .where(User.id == requester_id)
            .with_for_update(read=True, key_share=True)
        )
        batch, lines = await _locked_batch_with_lines(session, claim.batch_id)
        intent = await session.scalar(
            select(PayoutSubmissionIntent)
            .where(PayoutSubmissionIntent.id == claim.intent_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if intent is None or intent.requested_by_user_id != requester_id:
            return "stale"
        now = _aware_utc(await session.scalar(select(func.now())))
        if (
            intent.state != PayoutSubmissionIntentState.CLAIMED.value
            or intent.generation != claim.generation
            or intent.claim_token != claim.claim_token
            or intent.claim_action != claim.action.value
            or intent.claim_expires_at is None
            or _aware_utc(intent.claim_expires_at) <= now
        ):
            return "stale"
        attempt = await session.scalar(
            select(PayoutSubmissionAttempt).where(
                PayoutSubmissionAttempt.intent_id == claim.intent_id,
                PayoutSubmissionAttempt.generation == claim.generation,
                PayoutSubmissionAttempt.claim_token == claim.claim_token,
            )
        )
        if attempt is None:
            raise RuntimeError("A committed disbursement claim has no durable attempt")
        line = next(item for item in lines if item.id == intent.payout_batch_line_id)
        final_observation = observation
        resolved = observation.outcome in {
            PayoutSubmissionObservationOutcome.SUBMITTED,
            PayoutSubmissionObservationOutcome.FOUND,
        }
        if resolved:
            provider_reference = observation.provider_transfer_reference
            if not provider_reference or not observation.provider_submission_reference:
                resolved = False
                final_observation = DisbursementClaimObservation(
                    outcome=PayoutSubmissionObservationOutcome.UNKNOWN,
                    error_code="provider_response_invalid",
                )
            else:
                if session.bind is not None:
                    await session.execute(
                        select(
                            func.pg_advisory_xact_lock(
                                _provider_reference_lock_id(provider_reference)
                            )
                        )
                    )
                conflicting_line_id = await session.scalar(
                    select(PayoutBatchLine.id).where(
                        PayoutBatchLine.provider_transfer_reference == provider_reference,
                        PayoutBatchLine.id != line.id,
                    )
                )
                if conflicting_line_id is not None:
                    resolved = False
                    final_observation = DisbursementClaimObservation(
                        outcome=observation.outcome,
                        provider_submission_reference=(observation.provider_submission_reference),
                        provider_transfer_reference=provider_reference,
                        error_code="provider_transfer_reference_duplicate",
                    )
        observed_at = now
        session.add(
            PayoutSubmissionObservation(
                attempt_id=attempt.id,
                intent_id=intent.id,
                generation=intent.generation,
                idempotency_key=intent.idempotency_key,
                instruction_fingerprint=intent.instruction_fingerprint,
                outcome=final_observation.outcome.value,
                provider_submission_reference=(final_observation.provider_submission_reference),
                provider_transfer_reference=final_observation.provider_transfer_reference,
                evidence_fingerprint=_submission_observation_fingerprint(claim, final_observation),
                error_code=final_observation.error_code,
                provider_message=final_observation.provider_message,
                observed_at=observed_at,
            )
        )
        first_provider_resolution = batch.submitted_at is None
        refusal: str | None = None
        if final_observation.outcome == PayoutSubmissionObservationOutcome.NOT_FOUND:
            refusal = await _latest_submit_refusal(session, intent.id)
        ended = refusal is not None and _cancel_uncalled_line(
            line, intent, cancelled_at=observed_at, provider_refused=True
        )
        if ended:
            # REQ-353: the provider refused the submit and now says the transfer
            # does not exist, so nothing was sent: the pay goes back to be paid.
            batch.status = _derive_batch_status(lines).value
        elif resolved:
            intent.state = PayoutSubmissionIntentState.RESOLVED.value
            intent.provider_submission_reference = final_observation.provider_submission_reference
            intent.provider_transfer_reference = final_observation.provider_transfer_reference
            intent.resolved_at = observed_at
            line.provider_transfer_reference = final_observation.provider_transfer_reference
            line.status = PayoutBatchLineStatus.SUBMITTED.value
            batch.provider_submission_reference = (
                batch.provider_submission_reference
                or final_observation.provider_submission_reference
            )
            batch.submitted_at = batch.submitted_at or observed_at
            batch.status = _derive_batch_status(lines).value
        elif final_observation.outcome == PayoutSubmissionObservationOutcome.NOT_FOUND:
            intent.state = PayoutSubmissionIntentState.PENDING.value
        else:
            intent.state = PayoutSubmissionIntentState.QUERY_ONLY.value
        _clear_disbursement_claim(intent)
        await session.flush()
        if ended:
            await _record_refused_payment(
                session, batch=batch, lines=lines, line=line, message=refusal or None
            )
        if resolved and first_provider_resolution:
            await create_audit_event(
                session,
                actor_user_id=intent.requested_by_user_id,
                action="admin.payout_batch.submitted",
                entity_type="payout_batch",
                entity_id=str(batch.id),
                metadata={"line_count": len(lines)},
            )
        await session.commit()
        return intent.state


async def process_payout_submission_intent(
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    intent_id: UUID,
    adapter: DisbursementAdapter,
    settings: Settings | None = None,
) -> str:
    claim = await claim_payout_submission_intent(
        sessionmaker,
        intent_id=intent_id,
        adapter=adapter,
        settings=settings,
    )
    if claim is None:
        return "skipped"
    if claim.action == PayoutSubmissionClaimAction.SUBMIT:
        try:
            receipt = await adapter.submit_batch(
                batch_id=str(claim.batch_id),
                instructions=(
                    DisbursementInstruction(
                        line_id=str(claim.line_id),
                        idempotency_key=claim.idempotency_key,
                        instruction=claim.instruction,
                        instruction_fingerprint=claim.instruction_fingerprint,
                    ),
                ),
            )
            provider_transfer_reference = receipt.line_references.get(str(claim.line_id))
            if (
                not receipt.provider_reference
                or set(receipt.line_references) != {str(claim.line_id)}
                or not provider_transfer_reference
            ):
                raise ValueError("Provider did not return the claimed line reference")
            observation = DisbursementClaimObservation(
                outcome=PayoutSubmissionObservationOutcome.SUBMITTED,
                provider_submission_reference=receipt.provider_reference,
                provider_transfer_reference=provider_transfer_reference,
            )
        except Exception as exc:
            refused = isinstance(exc, PaystackRejectedError) or (
                isinstance(exc, AppError) and exc.code in _REFUSING_DESTINATION_ERRORS
            )
            observation = DisbursementClaimObservation(
                outcome=PayoutSubmissionObservationOutcome.UNKNOWN,
                error_code=PROVIDER_REFUSED if refused else type(exc).__name__.lower(),
                provider_message=provider_text(getattr(exc, "provider_message", None))
                if refused
                else None,
            )
            # Only the class name is kept above, so anything else is reported in full.
            report_unexpected(exc, expected_codes=_REFUSING_DESTINATION_ERRORS)
    else:
        try:
            lookup = await adapter.lookup_line(
                idempotency_key=claim.idempotency_key,
                instruction_fingerprint=claim.instruction_fingerprint,
            )
            if lookup.status == ProviderLookupStatus.FOUND:
                observation = DisbursementClaimObservation(
                    outcome=PayoutSubmissionObservationOutcome.FOUND,
                    provider_submission_reference=lookup.provider_submission_reference,
                    provider_transfer_reference=lookup.provider_transfer_reference,
                )
            elif lookup.status == ProviderLookupStatus.NOT_FOUND:
                observation = DisbursementClaimObservation(
                    outcome=PayoutSubmissionObservationOutcome.NOT_FOUND
                )
            else:
                observation = DisbursementClaimObservation(
                    outcome=PayoutSubmissionObservationOutcome.UNKNOWN
                )
        except Exception as exc:
            observation = DisbursementClaimObservation(
                outcome=PayoutSubmissionObservationOutcome.UNKNOWN,
                error_code=type(exc).__name__.lower(),
            )
            report_unexpected(exc, expected_codes=frozenset())
    return await _resolve_payout_submission_claim(
        sessionmaker,
        claim=claim,
        observation=observation,
    )


def _derive_batch_status(lines: tuple[PayoutBatchLine, ...]) -> PayoutBatchStatus:
    statuses = {line.status for line in lines}
    if statuses == {PayoutBatchLineStatus.SUCCEEDED}:
        return PayoutBatchStatus.COMPLETED
    if statuses == {PayoutBatchLineStatus.FAILED}:
        return PayoutBatchStatus.FAILED
    if PayoutBatchLineStatus.SUBMITTED in statuses:
        return PayoutBatchStatus.SUBMITTED
    if statuses == {PayoutBatchLineStatus.VOID}:
        return PayoutBatchStatus.VOID
    return PayoutBatchStatus.RECONCILED


def _chain_root_id(
    line: PayoutBatchLine,
    lines_by_id: dict[UUID, PayoutBatchLine],
) -> UUID:
    current = line
    seen: set[UUID] = set()
    while current.predecessor_line_id is not None:
        if current.id in seen:
            raise RuntimeError("Payout replacement chain contains a cycle")
        seen.add(current.id)
        predecessor = lines_by_id.get(current.predecessor_line_id)
        if predecessor is None:
            raise RuntimeError("Payout replacement chain lost its predecessor")
        current = predecessor
    return current.id


async def _locked_ledger_chain(
    session: AsyncSession,
    *,
    ledger_entry_id: UUID,
) -> tuple[
    dict[UUID, PayoutBatch], tuple[PayoutBatchLine, ...], dict[UUID, PayoutSubmissionIntent]
]:
    batch_ids = tuple(
        await session.scalars(
            select(PayoutBatchLine.batch_id)
            .where(PayoutBatchLine.ledger_entry_id == ledger_entry_id)
            .distinct()
        )
    )
    batches = tuple(
        (
            await session.scalars(
                select(PayoutBatch)
                .where(PayoutBatch.id.in_(batch_ids))
                .order_by(PayoutBatch.id)
                .with_for_update()
            )
        ).all()
    )
    lines = tuple(
        (
            await session.scalars(
                select(PayoutBatchLine)
                .where(PayoutBatchLine.batch_id.in_(batch_ids))
                .order_by(PayoutBatchLine.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    intents = (
        tuple(
            (
                await session.scalars(
                    select(PayoutSubmissionIntent)
                    .where(
                        PayoutSubmissionIntent.payout_batch_line_id.in_([line.id for line in lines])
                    )
                    .order_by(PayoutSubmissionIntent.payout_batch_line_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        if lines
        else ()
    )
    return (
        {batch.id: batch for batch in batches},
        lines,
        {intent.payout_batch_line_id: intent for intent in intents},
    )


async def lock_payout_chains(
    session: AsyncSession,
    *,
    trip_ids: tuple[UUID, ...],
) -> tuple[
    dict[UUID, PayoutBatch],
    tuple[PayoutBatchLine, ...],
    dict[UUID, PayoutSubmissionIntent],
]:
    """Lock payout chain authority before the shared driver and ledger scopes."""
    batch_ids = tuple(
        await session.scalars(
            select(PayoutBatchLine.batch_id)
            .join(
                EarningsLedgerEntry,
                EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id,
            )
            .where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
            .distinct()
        )
    )
    if not batch_ids:
        return {}, (), {}
    batches = tuple(
        (
            await session.scalars(
                select(PayoutBatch)
                .where(PayoutBatch.id.in_(batch_ids))
                .order_by(PayoutBatch.id)
                .with_for_update()
            )
        ).all()
    )
    lines = tuple(
        (
            await session.scalars(
                select(PayoutBatchLine)
                .where(PayoutBatchLine.batch_id.in_(batch_ids))
                .order_by(PayoutBatchLine.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    intents = tuple(
        (
            await session.scalars(
                select(PayoutSubmissionIntent)
                .where(PayoutSubmissionIntent.payout_batch_line_id.in_([line.id for line in lines]))
                .order_by(PayoutSubmissionIntent.payout_batch_line_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    return (
        {batch.id: batch for batch in batches},
        lines,
        {intent.payout_batch_line_id: intent for intent in intents},
    )


def _cancel_uncalled_line(
    line: PayoutBatchLine,
    intent: PayoutSubmissionIntent | None,
    *,
    cancelled_at: datetime,
    provider_refused: bool = False,
) -> bool:
    """Void a reserved line nothing was sent for. A claimed intent qualifies only
    with `provider_refused`: the caller holds that claim's lookup, which found no
    transfer after the provider refused the latest submit (REQ-353)."""
    if line.status != PayoutBatchLineStatus.RESERVED.value:
        return False
    if intent is not None:
        allowed = (
            PayoutSubmissionIntentState.CLAIMED.value
            if provider_refused
            else PayoutSubmissionIntentState.PENDING.value
        )
        if intent.state != allowed:
            return False
        intent.state = PayoutSubmissionIntentState.CANCELLED.value
        intent.resolved_at = cancelled_at
    line.status = PayoutBatchLineStatus.VOID.value
    line.reservation_active = False
    line.reconciled_at = cancelled_at
    return True


async def _converge_line_cash(
    session: AsyncSession,
    *,
    line: PayoutBatchLine,
    ledger: EarningsLedgerEntry,
    chain_lines: tuple[PayoutBatchLine, ...],
    intents_by_line: dict[UUID, PayoutSubmissionIntent],
    outcome: PayoutBatchLineStatus,
    resolved_at: datetime,
) -> None:
    if outcome != PayoutBatchLineStatus.SUCCEEDED:
        return
    for child in chain_lines:
        if child.id != line.id and child.reservation_active:
            _cancel_uncalled_line(child, intents_by_line.get(child.id), cancelled_at=resolved_at)
    succeeded = [item for item in chain_lines if item.status == "succeeded"]
    if len(succeeded) > 1:
        from app.models.disbursement import PayoutAutomaticAlertKind
        from app.services.automatic_payouts import raise_alert

        await raise_alert(
            session,
            kind=PayoutAutomaticAlertKind.DUPLICATE_PAYMENT,
            dedupe=("duplicate_cash", *sorted((item.id for item in succeeded), key=str)),
            detail={
                "succeeded_line_ids": [str(item.id) for item in succeeded],
                "total_verified_cash": str(
                    sum((item.amount for item in succeeded), Decimal("0.00"))
                ),
            },
            line_id=line.id,
            ledger_entry_id=ledger.id,
            driver_profile_id=ledger.driver_profile_id,
            amount=line.amount,
            currency=ledger.currency,
        )


async def cancel_uncalled_trip_payouts(
    session: AsyncSession,
    *,
    trip_id: UUID,
    chain_authority,
    resolved_at: datetime,
) -> None:
    batches, lines, intents = chain_authority
    trip_entries = set(
        await session.scalars(
            select(EarningsLedgerEntry.id).where(
                EarningsLedgerEntry.trip_session_id == trip_id,
            )
        )
    )
    for line in lines:
        if line.ledger_entry_id in trip_entries and line.reservation_active:
            _cancel_uncalled_line(line, intents.get(line.id), cancelled_at=resolved_at)
    for batch_id, batch in batches.items():
        batch.status = _derive_batch_status(
            tuple(line for line in lines if line.batch_id == batch_id)
        )
    await session.flush()


async def _apply_verified_line_evidence(  # noqa: C901
    session: AsyncSession,
    *,
    evidence: VerifiedLineEvidence,
    source: str,
    actor_user_id: UUID | None,
    reason: str | None = None,
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...], PayoutLineReconciliationEvent]:
    if source not in {"webhook", "poll"}:
        raise ValueError("Unknown provider evidence source")
    if source == "webhook" and actor_user_id is not None:
        raise ValueError("Webhook evidence must use the system actor")
    if source == "poll" and actor_user_id is None and reason != AUTOMATIC_CHECK_REASON:
        raise ValueError("Poll evidence must use an authenticated admin actor")
    if source == "poll" and actor_user_id is not None:
        await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_PREPARE)
        reason = _reason(reason or "")
    stub = (
        await session.execute(
            select(
                PayoutBatchLine.id,
                PayoutBatchLine.batch_id,
                PayoutBatchLine.ledger_entry_id,
                EarningsLedgerEntry.trip_session_id,
            )
            .where(
                PayoutBatchLine.provider_transfer_reference == evidence.provider_transfer_reference
            )
            .join(
                EarningsLedgerEntry,
                EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id,
            )
        )
    ).one_or_none()
    if stub is None:
        raise _error(
            "PAYOUT_PROVIDER_LINE_NOT_FOUND",
            "The verified provider reference is not bound to a payout line",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    if stub.trip_session_id is not None:
        await lock_fraud_hold_scopes(session, (stub.trip_session_id,))
    batches_by_id, locked_lines, intents_by_line = await _locked_ledger_chain(
        session,
        ledger_entry_id=stub.ledger_entry_id,
    )
    batch = batches_by_id[stub.batch_id]
    lines = tuple(item for item in locked_lines if item.batch_id == stub.batch_id)
    chain_lines = tuple(
        item for item in locked_lines if item.ledger_entry_id == stub.ledger_entry_id
    )
    line = next(item for item in chain_lines if item.id == stub.id)
    intent = intents_by_line.get(line.id)
    if intent is not None and intent.provider_name == "paystack":
        if (
            evidence.provider_reference != paystack_transfer_reference(line.idempotency_key)
            or evidence.amount != f"{line.amount:.2f}"
            or evidence.currency != line.currency
        ):
            raise _error(
                "PAYOUT_PROVIDER_EVIDENCE_MISMATCH",
                "Verified Paystack evidence does not match the frozen payout instruction",
            )
    if line.status not in {
        PayoutBatchLineStatus.SUBMITTED,
        PayoutBatchLineStatus.FAILED,
        PayoutBatchLineStatus.SUCCEEDED,
    }:
        raise _error("PAYOUT_LINE_NOT_SUBMITTED", "The payout line is not reconcilable")
    if source == "poll":
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="admin.payout_line.reconciled",
            entity_type="payout_batch_line",
            entity_id=str(line.id),
            metadata={"reason": reason, "outcome": evidence.outcome},
        )
    existing_event = await session.scalar(
        select(PayoutLineReconciliationEvent).where(
            PayoutLineReconciliationEvent.provider_event_id == evidence.provider_event_id
        )
    )
    if existing_event is not None:
        if (
            existing_event.line_id != line.id
            or existing_event.outcome != evidence.outcome
            or existing_event.evidence_fingerprint != evidence.evidence_fingerprint
        ):
            raise _error(
                "PAYOUT_PROVIDER_EVENT_REPLAY_CONFLICT",
                "The provider event ID was replayed with conflicting evidence",
            )
        if existing_event.failure_reason is None and evidence.outcome == "failed":
            # REQ-353: Paystack's failure webhook has no reason; a later lookup of
            # the same event may. Fill it once; a stored reason is never replaced.
            existing_event.failure_reason = provider_text(evidence.failure_reason)
        return batch, lines, existing_event

    occurred_at = _aware_utc(evidence.occurred_at)
    last_evidence_at = (
        _aware_utc(line.last_provider_evidence_at)
        if line.last_provider_evidence_at is not None
        else None
    )
    applied = False
    resolved_at = datetime.now(UTC)
    ledger: EarningsLedgerEntry | None = None
    is_reversal = evidence.provider_event_type == "transfer.reversed"
    if (line.status != PayoutBatchLineStatus.SUCCEEDED or is_reversal) and (
        last_evidence_at is None or occurred_at >= last_evidence_at
    ):
        ledger_authority = (
            await session.execute(
                select(
                    EarningsLedgerEntry.driver_profile_id,
                    EarningsLedgerEntry.currency,
                ).where(EarningsLedgerEntry.id == line.ledger_entry_id)
            )
        ).one_or_none()
        if ledger_authority is None:
            raise _error(
                "PAYOUT_LEDGER_FINALITY_CONFLICT",
                "The payout ledger entry no longer exists",
            )
        await lock_driver_money_scope(
            session,
            driver_profile_id=ledger_authority.driver_profile_id,
            currency=ledger_authority.currency,
        )
        ledger = await session.scalar(
            select(EarningsLedgerEntry)
            .where(EarningsLedgerEntry.id == line.ledger_entry_id)
            .with_for_update()
        )
        if evidence.outcome == PayoutBatchLineStatus.SUCCEEDED:
            if ledger is None or ledger.status not in {
                EarningsLedgerEntryStatus.AVAILABLE,
                EarningsLedgerEntryStatus.PAID,
            }:
                raise _error(
                    "PAYOUT_LEDGER_FINALITY_CONFLICT",
                    "The payout ledger entry is not available for cash-paid finality",
                )
            ledger.status = EarningsLedgerEntryStatus.PAID.value
            line.status = PayoutBatchLineStatus.SUCCEEDED.value
            line.reservation_active = False
            line.reconciled_by_user_id = actor_user_id
            line.reconciled_at = resolved_at
            applied = True
        elif evidence.outcome == PayoutBatchLineStatus.FAILED:
            other_succeeded = any(
                item.id != line.id and item.status == PayoutBatchLineStatus.SUCCEEDED.value
                for item in chain_lines
            )
            if ledger is None:
                raise _error(
                    "PAYOUT_LEDGER_FINALITY_CONFLICT",
                    "The payout ledger entry no longer exists",
                )
            if (
                ledger.status == EarningsLedgerEntryStatus.PAID.value
                and not other_succeeded
                and not is_reversal
            ):
                raise _error(
                    "PAYOUT_PAID_HISTORY_IMMUTABLE",
                    "Verified cash-paid history cannot be changed by failure evidence",
                )
            if is_reversal and not other_succeeded:
                ledger.status = EarningsLedgerEntryStatus.AVAILABLE.value
            if line.status != PayoutBatchLineStatus.FAILED.value:
                line.status = PayoutBatchLineStatus.FAILED.value
                line.reservation_active = False
                line.reconciled_by_user_id = actor_user_id
                line.reconciled_at = resolved_at
                applied = True
        else:
            raise _error(
                "PAYOUT_PROVIDER_OUTCOME_INVALID",
                "Verified provider evidence has an unsupported outcome",
                http_status=status.HTTP_422_UNPROCESSABLE_CONTENT,
            )
    if last_evidence_at is None or occurred_at > last_evidence_at:
        line.last_provider_evidence_at = occurred_at
    event = PayoutLineReconciliationEvent(
        line_id=line.id,
        provider_event_id=evidence.provider_event_id,
        source=source,
        outcome=evidence.outcome,
        evidence_fingerprint=evidence.evidence_fingerprint,
        provider_occurred_at=occurred_at,
        applied=applied,
        failure_reason=provider_text(evidence.failure_reason)
        if evidence.outcome == PayoutBatchLineStatus.FAILED
        else None,
        reconciled_by_user_id=actor_user_id,
    )
    session.add(event)
    if applied:
        if ledger is None:
            raise RuntimeError("Verified payout evidence lost its ledger lock")
        await _converge_line_cash(
            session,
            line=line,
            ledger=ledger,
            chain_lines=chain_lines,
            intents_by_line=intents_by_line,
            outcome=PayoutBatchLineStatus(evidence.outcome),
            resolved_at=resolved_at,
        )
        await session.flush()
    for batch_id, chain_batch in batches_by_id.items():
        batch_lines = tuple(item for item in locked_lines if item.batch_id == batch_id)
        chain_batch.status = _derive_batch_status(batch_lines)
    await session.flush()
    if applied:
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="provider.payout_line.reconciled",
            entity_type="payout_batch_line",
            entity_id=str(line.id),
            metadata={"source": source, "outcome": evidence.outcome},
        )
    return batch, lines, event


async def reconcile_payout_webhook(
    session: AsyncSession,
    *,
    payload: bytes,
    signature: str,
    adapter: DisbursementAdapter,
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...], PayoutLineReconciliationEvent]:
    try:
        evidence = await adapter.verify_webhook(payload=payload, signature=signature)
    except DisbursementUnavailableError as exc:
        raise _error(
            "DISBURSEMENT_PROVIDER_UNAVAILABLE",
            "Provider webhook verification is not configured",
            http_status=status.HTTP_503_SERVICE_UNAVAILABLE,
        ) from exc
    except ValueError as exc:
        raise _error(
            "DISBURSEMENT_WEBHOOK_INVALID",
            "Provider webhook verification failed",
            http_status=status.HTTP_401_UNAUTHORIZED,
        ) from exc
    return await _apply_verified_line_evidence(
        session, evidence=evidence, source="webhook", actor_user_id=None
    )


async def ingest_payout_provider_webhook(
    session: AsyncSession,
    *,
    payload: bytes,
    signature: str,
    adapter: DisbursementAdapter,
) -> tuple[PayoutProviderEvent, bool]:
    """Authenticate and persist transfer evidence without changing money state."""

    try:
        evidence = await adapter.verify_webhook(payload=payload, signature=signature)
    except DisbursementUnavailableError as exc:
        raise _error(
            "DISBURSEMENT_PROVIDER_UNAVAILABLE",
            "Provider webhook verification is not configured",
            http_status=status.HTTP_503_SERVICE_UNAVAILABLE,
        ) from exc
    except ValueError as exc:
        raise _error(
            "DISBURSEMENT_WEBHOOK_INVALID",
            "Provider webhook verification failed",
            http_status=status.HTTP_401_UNAUTHORIZED,
        ) from exc
    provider = adapter.capabilities.provider_name.strip().lower()
    try:
        fingerprint_is_hex = len(evidence.evidence_fingerprint) == 64 and bool(
            int(evidence.evidence_fingerprint, 16) >= 0
        )
    except ValueError:
        fingerprint_is_hex = False
    if (
        not provider
        or not evidence.provider_event_id.strip()
        or len(evidence.provider_event_id) > 255
        or not evidence.provider_transfer_reference.strip()
        or len(evidence.provider_transfer_reference) > 255
        or evidence.outcome not in {"succeeded", "failed"}
        or not evidence.provider_event_type
        or len(evidence.provider_event_type) > 64
        or not evidence.provider_reference
        or len(evidence.provider_reference) > 100
        or evidence.amount is None
        or Decimal(evidence.amount) <= 0
        or evidence.currency is None
        or len(evidence.currency) != 3
        or evidence.occurred_at.tzinfo is None
        or evidence.occurred_at.utcoffset() is None
        or not fingerprint_is_hex
    ):
        raise _error(
            "DISBURSEMENT_WEBHOOK_INVALID",
            "Verified provider evidence is incomplete or malformed",
            http_status=status.HTTP_400_BAD_REQUEST,
        )

    def exact_match(candidate: PayoutProviderEvent) -> bool:
        return (
            candidate.provider == provider
            and candidate.provider_event_type == evidence.provider_event_type
            and candidate.provider_transfer_reference == evidence.provider_transfer_reference
            and candidate.provider_reference == evidence.provider_reference
            and Decimal(candidate.amount) == Decimal(evidence.amount)
            and candidate.currency == evidence.currency
            and candidate.outcome == evidence.outcome
            and candidate.evidence_fingerprint == evidence.evidence_fingerprint
        )

    existing = await session.scalar(
        select(PayoutProviderEvent).where(
            PayoutProviderEvent.provider == provider,
            PayoutProviderEvent.provider_event_id == evidence.provider_event_id,
        )
    )
    if existing is not None:
        if exact_match(existing):
            return existing, False
        raise _error(
            "DISBURSEMENT_EVENT_IDENTITY_CONFLICT",
            "Provider transfer event identity belongs to different evidence",
        )
    event = PayoutProviderEvent(
        provider=provider,
        provider_event_id=evidence.provider_event_id,
        provider_event_type=evidence.provider_event_type,
        provider_transfer_reference=evidence.provider_transfer_reference,
        provider_reference=evidence.provider_reference,
        amount=Decimal(evidence.amount),
        currency=evidence.currency,
        outcome=evidence.outcome,
        provider_occurred_at=evidence.occurred_at,
        evidence_fingerprint=evidence.evidence_fingerprint,
        failure_reason=provider_text(evidence.failure_reason),
        received_at=datetime.now(UTC),
    )
    try:
        async with session.begin_nested():
            session.add(event)
            await session.flush()
    except IntegrityError as exc:
        concurrent = await session.scalar(
            select(PayoutProviderEvent).where(
                PayoutProviderEvent.provider == provider,
                PayoutProviderEvent.provider_event_id == evidence.provider_event_id,
            )
        )
        if concurrent is not None and exact_match(concurrent):
            return concurrent, False
        raise _error(
            "DISBURSEMENT_EVENT_IDENTITY_CONFLICT",
            "Provider transfer event identity is already recorded",
        ) from exc
    return event, True


async def process_payout_provider_event(
    session: AsyncSession, *, event_id: UUID
) -> PayoutProviderEventProcessingAttempt:
    event = await session.scalar(
        select(PayoutProviderEvent).where(PayoutProviderEvent.id == event_id).with_for_update()
    )
    if event is None:
        raise _error(
            "DISBURSEMENT_EVENT_NOT_FOUND",
            "Provider transfer event was not found",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    completed = await session.scalar(
        select(PayoutProviderEventProcessingAttempt)
        .where(
            PayoutProviderEventProcessingAttempt.provider_event_id == event.id,
            PayoutProviderEventProcessingAttempt.outcome == "processed",
        )
        .order_by(PayoutProviderEventProcessingAttempt.attempt_number.desc())
        .limit(1)
    )
    if completed is not None:
        return completed
    attempt_number = (
        int(
            await session.scalar(
                select(
                    func.coalesce(func.max(PayoutProviderEventProcessingAttempt.attempt_number), 0)
                ).where(PayoutProviderEventProcessingAttempt.provider_event_id == event.id)
            )
            or 0
        )
        + 1
    )
    evidence = VerifiedLineEvidence(
        provider_transfer_reference=event.provider_transfer_reference,
        provider_event_id=event.provider_event_id,
        outcome=event.outcome,
        occurred_at=event.provider_occurred_at,
        evidence_fingerprint=event.evidence_fingerprint,
        provider_reference=event.provider_reference,
        amount=f"{event.amount:.2f}",
        currency=event.currency,
        provider_event_type=event.provider_event_type,
        failure_reason=event.failure_reason,
    )
    _, _, reconciliation = await _apply_verified_line_evidence(
        session, evidence=evidence, source="webhook", actor_user_id=None
    )
    attempt = PayoutProviderEventProcessingAttempt(
        provider_event_id=event.id,
        attempt_number=attempt_number,
        outcome="processed",
        error_code=None,
        reconciliation_event_id=reconciliation.id,
        processed_at=datetime.now(UTC),
    )
    session.add(attempt)
    await session.flush()
    return attempt


async def record_payout_provider_event_failure(
    session: AsyncSession, *, event_id: UUID, error_code: str
) -> PayoutProviderEventProcessingAttempt:
    event = await session.scalar(
        select(PayoutProviderEvent).where(PayoutProviderEvent.id == event_id).with_for_update()
    )
    if event is None:
        raise _error(
            "DISBURSEMENT_EVENT_NOT_FOUND",
            "Provider transfer event was not found",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    attempt_number = (
        int(
            await session.scalar(
                select(
                    func.coalesce(func.max(PayoutProviderEventProcessingAttempt.attempt_number), 0)
                ).where(PayoutProviderEventProcessingAttempt.provider_event_id == event.id)
            )
            or 0
        )
        + 1
    )
    attempt = PayoutProviderEventProcessingAttempt(
        provider_event_id=event.id,
        attempt_number=attempt_number,
        outcome="failed",
        error_code=error_code[:128],
        reconciliation_event_id=None,
        processed_at=datetime.now(UTC),
    )
    session.add(attempt)
    await session.flush()
    return attempt


async def poll_payout_line(
    session: AsyncSession,
    *,
    line_id: UUID,
    actor_user_id: UUID,
    adapter: DisbursementAdapter,
    reason: str,
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...], PayoutLineReconciliationEvent]:
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_PREPARE)
    return await _poll_and_apply(
        session,
        line_id=line_id,
        actor_user_id=actor_user_id,
        adapter=adapter,
        reason=_reason(reason),
    )


async def check_payout_line_automatically(
    session: AsyncSession, *, line_id: UUID, adapter: DisbursementAdapter
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...], PayoutLineReconciliationEvent]:
    """ "Check now" with no staff member: the hourly stuck-payment check (REQ-353)."""
    return await _poll_and_apply(
        session,
        line_id=line_id,
        actor_user_id=None,
        adapter=adapter,
        reason=AUTOMATIC_CHECK_REASON,
    )


async def _poll_and_apply(
    session: AsyncSession,
    *,
    line_id: UUID,
    actor_user_id: UUID | None,
    adapter: DisbursementAdapter,
    reason: str,
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...], PayoutLineReconciliationEvent]:
    if session.new or session.dirty or session.deleted:
        raise RuntimeError("Provider polling requires a clean database unit of work")
    authority = (
        await session.execute(
            select(
                PayoutBatchLine.provider_transfer_reference,
                PayoutBatch.created_by_user_id,
                PayoutBatch.approved_by_user_id,
            )
            .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
            .where(PayoutBatchLine.id == line_id)
        )
    ).one_or_none()
    if authority is None or authority.provider_transfer_reference is None:
        raise _error(
            "PAYOUT_PROVIDER_LINE_NOT_FOUND",
            "The payout line has no provider reference",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    provider_transfer_reference = authority.provider_transfer_reference
    await session.rollback()
    try:
        evidence = await adapter.poll_line(provider_transfer_reference=provider_transfer_reference)
    except DisbursementUnavailableError as exc:
        raise _error(
            "DISBURSEMENT_PROVIDER_UNAVAILABLE",
            "Authenticated provider polling is not configured",
            http_status=status.HTTP_503_SERVICE_UNAVAILABLE,
        ) from exc
    except ValueError as exc:
        raise _error(
            "DISBURSEMENT_POLL_FAILED",
            "Authenticated provider polling failed",
            http_status=status.HTTP_502_BAD_GATEWAY,
        ) from exc
    return await _apply_verified_line_evidence(
        session,
        evidence=evidence,
        source="poll",
        actor_user_id=actor_user_id,
        reason=reason,
    )


async def retry_failed_payout_line(  # noqa: C901
    session: AsyncSession,
    *,
    line_id: UUID,
    actor_user_id: UUID,
    adapter: DisbursementAdapter,
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...]]:
    """Send one provider-verified failed payment again, approved and queued in
    one step, to the driver's current checked bank account, same or new
    (REQ-346 round 3, D183). One retry per failure: the unique predecessor.
    A successor cancelled before it was ever sent does not use the retry; the
    new payment chains from it."""
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_PREPARE)
    stub = (
        await session.execute(
            select(PayoutBatchLine.batch_id, EarningsLedgerEntry.trip_session_id)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id)
            .where(PayoutBatchLine.id == line_id)
        )
    ).one_or_none()
    if stub is None:
        raise _error(
            "PAYOUT_LINE_NOT_FOUND",
            "Payout line was not found",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    if stub.trip_session_id is not None:
        await lock_fraud_hold_scopes(session, (stub.trip_session_id,))
    _, lines = await _locked_batch_with_lines(session, stub.batch_id)
    predecessor = next(line for line in lines if line.id == line_id)
    if (
        predecessor.status != PayoutBatchLineStatus.FAILED.value
        or predecessor.reservation_active
        or stub.trip_session_id is None
    ):
        raise _error("PAYOUT_LINE_NOT_FAILED", "Only a payment the bank returned can be retried")
    _submission_capabilities(adapter)
    tail = predecessor
    while True:
        child = await session.scalar(
            select(PayoutBatchLine)
            .where(PayoutBatchLine.predecessor_line_id == tail.id)
            .with_for_update()
        )
        if child is None:
            break
        if child.status != PayoutBatchLineStatus.VOID.value:
            raise _error("PAYOUT_LINE_ALREADY_RETRIED", "This payment was already sent again")
        tail = child
    entry_stub = (
        await session.execute(
            select(EarningsLedgerEntry.driver_profile_id, EarningsLedgerEntry.currency).where(
                EarningsLedgerEntry.id == predecessor.ledger_entry_id
            )
        )
    ).one()
    await lock_driver_money_scope(
        session, driver_profile_id=entry_stub.driver_profile_id, currency=entry_stub.currency
    )
    entry = await session.scalar(
        select(EarningsLedgerEntry)
        .where(EarningsLedgerEntry.id == predecessor.ledger_entry_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if (
        entry is None
        or entry.status != EarningsLedgerEntryStatus.AVAILABLE.value
        or entry.entry_type == EarningsLedgerEntryType.REVERSAL.value
        or not Decimal("0.00") < predecessor.amount <= entry.amount
        or entry.currency != predecessor.currency
        or entry.trip_session_id is None
    ):
        raise _error(
            "PAYOUT_REPLACEMENT_CONFLICT",
            "A failed payout no longer has its original available ledger authority",
        )
    assessment = await load_current_successful_assessment(
        session, trip_id=entry.trip_session_id, settings=get_settings(), lock_rows=True
    )
    if not assessment.current:
        raise _error(
            "PAYOUT_ASSESSMENT_NOT_CURRENT",
            "A replacement entry lacks a current successful fraud assessment",
        )
    payee = await session.scalar(
        select(Payee)
        .where(
            Payee.payee_type == "driver",
            Payee.subject_id == entry.driver_profile_id,
            Payee.tenant_id == entry.driver_user_id,
        )
        .with_for_update()
    )
    if payee is None:
        raise _error("PAYOUT_PAYEE_MISSING", "The ledger entry has no pilot payee")
    await session.execute(
        select(PayeeBankAccount.id)
        .where(PayeeBankAccount.payee_id == payee.id)
        .order_by(PayeeBankAccount.id)
        .with_for_update()
    )
    held = await session.scalar(
        select(FraudFlag.id)
        .where(FraudFlag.trip_session_id == entry.trip_session_id, fraud_hold_active_clause())
        .limit(1)
    )
    if held is not None:
        raise _error("PAYOUT_ENTRY_HELD", "A failed payout now has an active fraud hold")
    payee_version, account_version = await _frozen_payee_authority(session, entry, payee)
    position = await trip_money_position(
        session, trip_session_id=entry.trip_session_id, currency=entry.currency
    )
    amount = min(predecessor.amount, position.batch_payable)
    if amount <= 0:
        raise _error("PAYOUT_ENTRY_INELIGIBLE", "This trip has no unpaid cash authority")
    replacement = PayoutBatch(
        id=uuid4(),
        status=PayoutBatchStatus.RESERVED.value,
        currency=entry.currency,
        total_amount=Decimal("0.00"),
        created_by_user_id=actor_user_id,
    )
    instruction = {
        "ledger_entry_id": str(entry.id),
        "payee_version_id": str(payee_version.id),
        "bank_account_version_id": str(account_version.id),
        "amount": f"{amount:.2f}",
        "currency": entry.currency,
    }
    instruction_fingerprint = _fingerprint(instruction)
    line = PayoutBatchLine(
        batch_id=replacement.id,
        ledger_entry_id=entry.id,
        predecessor_line_id=tail.id,
        payee_version_id=payee_version.id,
        bank_account_version_id=account_version.id,
        amount=amount,
        currency=entry.currency,
        instruction=instruction,
        instruction_fingerprint=instruction_fingerprint,
        idempotency_key=_line_idempotency_key(
            batch_id=replacement.id,
            instruction_fingerprint=instruction_fingerprint,
            predecessor_line_id=tail.id,
        ),
        status=PayoutBatchLineStatus.RESERVED.value,
        reservation_active=True,
    )
    freeze_batch_instruction_set(replacement, [line])
    try:
        async with session.begin_nested():
            session.add(replacement)
            await session.flush()
            session.add(line)
            await session.flush()
    except IntegrityError as exc:
        constraint = integrity_constraint_name(exc)
        if constraint not in {
            "uq_payout_batch_lines_active_ledger_entry",
            "uq_payout_batch_lines_predecessor",
        }:
            raise
        raise _error("PAYOUT_LINE_ALREADY_RETRIED", "This payment was already sent again") from exc
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_batch.replacement_reserved",
        entity_type="payout_batch",
        entity_id=str(replacement.id),
        metadata={
            "reason": PAY_REASON,
            "predecessor_batch_id": str(predecessor.batch_id),
            "line_id": str(predecessor.id),
            "predecessor_line_ids": [str(tail.id)],
            "line_count": 1,
        },
    )
    await approve_payout_batch(
        session, batch_id=replacement.id, actor_user_id=actor_user_id, reason=PAY_REASON
    )
    batch, queued = await submit_payout_batch(
        session, batch_id=replacement.id, actor_user_id=actor_user_id, adapter=adapter
    )
    await _close_failed_payment_alerts(session, line_id=predecessor.id, actor_user_id=actor_user_id)
    return batch, queued


async def _close_failed_payment_alerts(
    session: AsyncSession, *, line_id: UUID, actor_user_id: UUID
) -> None:
    from app.models.disbursement import PayoutAutomaticAlert, PayoutAutomaticAlertKind

    alerts = (
        await session.scalars(
            select(PayoutAutomaticAlert)
            .where(
                PayoutAutomaticAlert.line_id == line_id,
                PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.FAILED_PAYMENT.value,
                PayoutAutomaticAlert.resolved_at.is_(None),
            )
            .with_for_update()
        )
    ).all()
    for alert in alerts:
        alert.resolved_by_user_id = actor_user_id
        alert.resolved_at = datetime.now(UTC)
        alert.resolution_note = "Sent again"
        await session.flush()
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="admin.payout_automatic_alert.resolved",
            entity_type="payout_automatic_alert",
            entity_id=str(alert.id),
            metadata={"kind": alert.kind, "note": "Sent again"},
        )


def failed_payment_clause() -> ColumnElement[bool]:
    """A failed payment waiting for Finance (PayoutBatchLine rows): the bank
    returned it, its pay is still unpaid, and its retry is unused (no later
    payment for the same pay except ones cancelled before sending). One rule
    for the `failed_payments` source, the Overview, Problems and the alert scan
    (REQ-346 round 3 A3)."""
    later = aliased(PayoutBatchLine)
    return and_(
        PayoutBatchLine.status == PayoutBatchLineStatus.FAILED.value,
        PayoutBatchLine.reservation_active.is_(False),
        exists()
        .where(
            EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id,
            EarningsLedgerEntry.status == EarningsLedgerEntryStatus.AVAILABLE.value,
        )
        .correlate_except(EarningsLedgerEntry),
        ~exists()
        .where(
            later.ledger_entry_id == PayoutBatchLine.ledger_entry_id,
            later.id != PayoutBatchLine.id,
            later.created_at > PayoutBatchLine.created_at,
            later.status != PayoutBatchLineStatus.VOID.value,
        )
        .correlate_except(later),
    )


async def failed_payment_retry_amounts(session: AsyncSession) -> dict[UUID, Decimal]:
    """Rule A3 in full: each failed payment waiting for Finance, with what
    Retry would send now. That is the payment's amount capped at its trip's
    unpaid pay, as `retry_failed_payout_line` caps it; a failed payment whose
    trip has no unpaid pay left (a correction took it) is not waiting. The
    `failed_payments` source, the Overview, Problems and the alert scan all
    read this. A fixed number of reads, whatever the number of payments."""
    rows = (
        await session.execute(
            select(
                PayoutBatchLine.id,
                PayoutBatchLine.amount,
                EarningsLedgerEntry.trip_session_id,
                EarningsLedgerEntry.currency,
            )
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id)
            .where(failed_payment_clause(), EarningsLedgerEntry.trip_session_id.is_not(None))
        )
    ).all()
    if not rows:
        return {}
    trip_ids = {trip_id for _, _, trip_id, _ in rows}
    entries = list(
        await session.scalars(
            select(EarningsLedgerEntry).where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
        )
    )
    positions = await trip_money_positions(session, entries)
    amounts: dict[UUID, Decimal] = {}
    for line_id, amount, trip_id, currency in rows:
        payable = positions.get((trip_id, currency), TripMoneyPosition()).batch_payable
        retry = min(Decimal(amount), payable)
        if retry > 0:
            amounts[line_id] = retry
    return amounts


PAY_REASON = "Paid by Finance"


async def _paid_driver_count(session: AsyncSession, lines: Sequence[PayoutBatchLine]) -> int:
    """The drivers these payments go to: the stored lines' own, never the request's."""
    if not lines:
        return 0
    return int(
        await session.scalar(
            select(func.count(distinct(EarningsLedgerEntry.driver_profile_id))).where(
                EarningsLedgerEntry.id.in_([line.ledger_entry_id for line in lines])
            )
        )
        or 0
    )


async def _pay_replay(
    session: AsyncSession,
    *,
    request_id: UUID,
    ledger_entry_ids: tuple[UUID, ...],
    expected_total: Decimal,
    currency: str,
    actor_user_id: UUID,
) -> dict | None:
    """The first result of an earlier Pay with this request id, or None. The
    same request is the same person, entries, currency and confirmed total;
    anything else reusing the id is refused."""
    batch = await session.get(PayoutBatch, request_id)
    offsets = list(
        (
            await session.scalars(
                select(PayoutRecoveryOffset).where(PayoutRecoveryOffset.request_id == request_id)
            )
        ).all()
    )
    if (batch is None or batch.status == PayoutBatchStatus.DRAFT) and not offsets:
        return None
    lines = (
        list(
            (
                await session.scalars(
                    select(PayoutBatchLine).where(PayoutBatchLine.batch_id == batch.id)
                )
            ).all()
        )
        if batch is not None
        else []
    )
    selection = {line.ledger_entry_id for line in lines} | {
        offset.funding_entry_id for offset in offsets
    }
    owners = {offset.actor_user_id for offset in offsets} | (
        {batch.created_by_user_id} if batch is not None else set()
    )
    if owners != {actor_user_id} or selection != set(ledger_entry_ids):
        raise _error("PAYOUT_DRAFT_RETRY_CONFLICT", "This payment reference cannot be reused")
    if batch is None:
        result = {
            "line_count": 0,
            "driver_count": 0,
            "total_amount": Decimal("0.00"),
            "currency": offsets[0].currency,
            "queued": False,
        }
    else:
        result = {
            "line_count": len(lines),
            "driver_count": await _paid_driver_count(session, lines),
            "total_amount": batch.total_amount,
            "currency": batch.currency,
            "queued": True,
        }
    if result["currency"] != currency.strip().upper() or result["total_amount"] != expected_total:
        raise _error("PAYOUT_DRAFT_RETRY_CONFLICT", "This payment reference cannot be reused")
    return result


async def pay_driver_entries(
    session: AsyncSession,
    *,
    request_id: UUID,
    ledger_entry_ids: tuple[UUID, ...],
    expected_total: Decimal,
    currency: str,
    actor_user_id: UUID,
    adapter: DisbursementAdapter,
) -> dict:
    """Pay the confirmed entries in one transaction: create, reserve, approve
    and queue (REQ-346 round 3 A1, D183). The net amount must equal what the
    person confirmed; any refusal leaves nothing saved. An exact replay of the
    request id returns the first result before any other check."""
    replay = await _pay_replay(
        session,
        request_id=request_id,
        ledger_entry_ids=ledger_entry_ids,
        expected_total=expected_total,
        currency=currency,
        actor_user_id=actor_user_id,
    )
    if replay is not None:
        return replay
    if not ledger_entry_ids or len(set(ledger_entry_ids)) != len(ledger_entry_ids):
        raise _error(
            "PAYOUT_BATCH_ENTRIES_INVALID",
            "Select one or more distinct ledger entries",
            http_status=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    normalized = currency.strip().upper()
    currencies = set(
        await session.scalars(
            select(EarningsLedgerEntry.currency).where(EarningsLedgerEntry.id.in_(ledger_entry_ids))
        )
    )
    if currencies - {normalized}:
        raise _error(
            "PAYOUT_CURRENCY_MIXED",
            "Pay one currency at a time",
            http_status=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    _submission_capabilities(adapter)
    with session.no_autoflush:
        await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_APPROVE)
    batch = await create_payout_batch_draft(
        session,
        currency=normalized,
        actor_user_id=actor_user_id,
        reason=PAY_REASON,
        request_id=request_id,
    )
    reserved, lines = await reserve_payout_batch(
        session,
        batch_id=batch.id,
        ledger_entry_ids=ledger_entry_ids,
        actor_user_id=actor_user_id,
        reason=PAY_REASON,
    )
    total = reserved.total_amount if reserved is not None else Decimal("0.00")
    if total != expected_total:
        raise _error(
            "PAYOUT_AMOUNT_CHANGED", "The amount to pay changed. The list is up to date again."
        )
    if reserved is None:
        return {
            "line_count": 0,
            "driver_count": 0,
            "total_amount": total,
            "currency": normalized,
            "queued": False,
        }
    await approve_payout_batch(
        session, batch_id=reserved.id, actor_user_id=actor_user_id, reason=PAY_REASON
    )
    await submit_payout_batch(
        session, batch_id=reserved.id, actor_user_id=actor_user_id, adapter=adapter
    )
    return {
        "line_count": len(lines),
        "driver_count": await _paid_driver_count(session, lines),
        "total_amount": total,
        "currency": normalized,
        "queued": True,
    }


async def void_payout_batch(
    session: AsyncSession, *, batch_id: UUID, actor_user_id: UUID
) -> tuple[PayoutBatch, tuple[PayoutBatchLine, ...]]:
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_PREPARE)
    batch, lines = await _locked_batch_with_lines(session, batch_id)
    submission_intents = int(
        await session.scalar(
            select(func.count(PayoutSubmissionIntent.id)).where(
                PayoutSubmissionIntent.payout_batch_line_id.in_([line.id for line in lines])
            )
        )
        or 0
    )
    if (
        batch.status != PayoutBatchStatus.RESERVED
        or any(
            line.status != PayoutBatchLineStatus.RESERVED
            or line.provider_transfer_reference is not None
            for line in lines
        )
        or submission_intents
    ):
        raise _error(
            "PAYOUT_BATCH_VOID_UNSAFE",
            "Only a pre-provider reserved batch can be voided",
        )
    ledger_entries = list(
        (
            await session.scalars(
                select(EarningsLedgerEntry)
                .where(EarningsLedgerEntry.id.in_([line.ledger_entry_id for line in lines]))
                .order_by(EarningsLedgerEntry.id)
                .with_for_update()
            )
        ).all()
    )
    if len(ledger_entries) != len(lines) or any(
        entry.status != EarningsLedgerEntryStatus.AVAILABLE for entry in ledger_entries
    ):
        raise _error(
            "PAYOUT_BATCH_VOID_UNSAFE",
            "The batch contains a provider-final or cash-final ledger entry",
        )
    for line in lines:
        line.status = PayoutBatchLineStatus.VOID
        line.reservation_active = False
    batch.status = PayoutBatchStatus.VOID
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_batch.voided",
        entity_type="payout_batch",
        entity_id=str(batch.id),
        metadata={"released_line_count": len(lines)},
    )
    return batch, lines
