"""Sending driver pay: queueing transfers, the provider claim and its final check,
provider evidence, and Finance's Pay.

One line is one transfer for one driver's jobs, to one payee (D231, D235);
`payout_selection` decides what is in it.
"""

import hashlib
import json
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import String, case, cast, exists, func, or_, select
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
from app.core import clock
from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.db.integrity import integrity_constraint_name
from app.models.audit import AuditEvent
from app.models.disbursement import (
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
    PayoutAutomaticAlertKind,
    PayoutBatch,
    PayoutBatchApprovalMode,
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutBatchStatus,
    PayoutLineEntry,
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
    PayoutVoidReason,
)
from app.models.fraud_dispute import FraudDispute, FraudDisputeStatus
from app.models.payee import Payee, PayeeBankAccount, PayeeBankAccountVersion, PayeeVersion
from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
)
from app.models.trip_analytics import FraudFlag
from app.models.user import User
from app.schemas.disbursements import PayRow
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.fraud_assessments import CurrentFraudAssessment, load_current_assessments
from app.services.fraud_holds import hold_active, lock_driver_fraud_scopes, lock_fraud_hold_scopes
from app.services.payout_balances import ZERO, lock_driver_money_scope, trip_money_positions
from app.services.payout_lines import (
    LockedPayments,
    derive_batch_status,
    lock_batches,
    lock_payout_trips,
    lock_trip_payments,
    relabel_trips,
    void_lines,
)
from app.services.payout_selection import DriverPay, lock_ready_driver_pay, take_debts
from app.services.route_replay import route_replay_config_fingerprint
from app.services.unexpected_errors import report_unexpected

DISBURSEMENT_CLAIM_LEASE = timedelta(minutes=2)
# How long after the last send the provider's "not found" becomes final.
NOT_FOUND_IS_FINAL_AFTER = timedelta(hours=24)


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


def _entries_fingerprint(parts: Iterable[tuple[UUID, Decimal]]) -> str:
    return _fingerprint(sorted([str(entry_id), f"{amount:.2f}"] for entry_id, amount in parts))


def _line_instruction(
    line: PayoutBatchLine, parts: Iterable[tuple[UUID, Decimal]]
) -> dict[str, str]:
    return {
        "entries_fingerprint": _entries_fingerprint(parts),
        "payee_version_id": str(line.payee_version_id),
        "bank_account_version_id": str(line.bank_account_version_id),
        "amount": f"{line.amount:.2f}",
        "currency": line.currency,
    }


def _line_idempotency_key(line: PayoutBatchLine) -> str:
    return _fingerprint(
        {
            "scope": "cardvert-payout-line-v1",
            "batch_id": str(line.batch_id),
            "instruction_fingerprint": line.instruction_fingerprint,
        }
    )


def _instruction_set_fingerprint(batch: PayoutBatch, lines: Iterable[PayoutBatchLine]) -> str:
    return _fingerprint(
        {
            "currency": batch.currency,
            "total_amount": f"{batch.total_amount:.2f}",
            "line_fingerprints": sorted(line.instruction_fingerprint for line in lines),
        }
    )


async def queue_driver_payments(
    session: AsyncSession,
    *,
    batch: PayoutBatch,
    pays: Sequence[DriverPay],
    provider_name: str,
    lagos_week_start: date | None = None,
) -> list[PayoutBatchLine]:
    """Take what each payee owes back out of this pay, then freeze and queue one
    transfer per `DriverPay` with the rest. A batch with nothing left to send is not saved.
    Callers hold the locks of `lock_ready_driver_pay`; the batch names who approved it."""
    lines: list[PayoutBatchLine] = []
    parts: list[PayoutLineEntry] = []
    offsets: list[PayoutRecoveryOffset] = []
    changed_trips: set[UUID] = set()
    for pay in pays:
        paid = take_debts(pay.entries, pay.debts)
        for part in paid:
            assert part.entry.trip_session_id is not None  # Chosen by its trip.
            for trip_id, amount in part.offsets:
                changed_trips |= {trip_id, part.entry.trip_session_id}
                offsets.append(
                    PayoutRecoveryOffset(
                        id=uuid4(),
                        source_trip_id=trip_id,
                        funding_entry_id=part.entry.id,
                        driver_profile_id=pay.driver_profile_id,
                        amount=amount,
                        currency=pay.currency,
                        request_id=batch.id,
                        actor_user_id=batch.approved_by_user_id,
                        automatic_run_id=batch.automatic_run_id,
                        request_sha256=batch.request_sha256,
                    )
                )
        sent = [(part.entry.id, part.cash) for part in paid if part.cash > 0]
        if not sent:
            continue
        line = PayoutBatchLine(
            id=uuid4(),
            batch_id=batch.id,
            driver_profile_id=pay.driver_profile_id,
            lagos_week_start=lagos_week_start,
            payee_id=pay.payee_version.payee_id,
            payee_version_id=pay.payee_version.id,
            bank_account_version_id=pay.account_version.id,
            amount=sum((amount for _, amount in sent), ZERO),
            currency=pay.currency,
            status=PayoutBatchLineStatus.RESERVED.value,
            reservation_active=True,
        )
        line.instruction = _line_instruction(line, sent)
        line.instruction_fingerprint = _fingerprint(line.instruction)
        line.idempotency_key = _line_idempotency_key(line)
        lines.append(line)
        parts += [
            PayoutLineEntry(line_id=line.id, ledger_entry_id=entry_id, amount=amount)
            for entry_id, amount in sent
        ]
    if lines:
        batch.total_amount = sum((line.amount for line in lines), ZERO)
        batch.instruction_set_fingerprint = _instruction_set_fingerprint(batch, lines)
        session.add(batch)
        await session.flush()
        session.add_all(lines)
        await session.flush()
        session.add_all(parts)
        session.add_all(
            PayoutSubmissionIntent(
                payout_batch_line_id=line.id,
                provider_name=provider_name,
                idempotency_key=line.idempotency_key,
                instruction=dict(line.instruction),
                instruction_fingerprint=line.instruction_fingerprint,
                requested_by_user_id=batch.created_by_user_id,
            )
            for line in lines
        )
    session.add_all(offsets)
    await session.flush()
    for offset in offsets:
        await create_audit_event(
            session,
            actor_user_id=batch.created_by_user_id,
            action="admin.payout.recovery_offset"
            if batch.automatic_run_id is None
            else "system.payout.recovery_offset",
            entity_type="payout_recovery_offset",
            entity_id=str(offset.id),
            metadata={
                "source_trip_id": str(offset.source_trip_id),
                "funding_entry_id": str(offset.funding_entry_id),
                "amount": f"{offset.amount:.2f}",
                "currency": offset.currency,
                "request_id": str(offset.request_id),
            },
        )
    if changed_trips:
        await relabel_trips(session, changed_trips)
    return lines


def _assert_frozen(payments: LockedPayments, batch: PayoutBatch) -> None:
    lines = payments.batch_lines(batch.id)
    if not all(
        line.instruction
        == _line_instruction(
            line, ((part.ledger_entry_id, part.amount) for part in payments.parts[line.id])
        )
        and line.instruction_fingerprint == _fingerprint(line.instruction)
        and line.idempotency_key == _line_idempotency_key(line)
        and line.currency == batch.currency
        for line in lines
    ):
        raise _error("PAYOUT_INSTRUCTION_CHANGED", "A frozen payout instruction changed")
    if (
        sum((line.amount for line in lines), ZERO) != batch.total_amount
        or _instruction_set_fingerprint(batch, lines) != batch.instruction_set_fingerprint
    ):
        raise _error("PAYOUT_BATCH_CHANGED", "The frozen payout batch snapshot changed")


def _final_gate_config_state(settings: Settings) -> dict[str, object]:
    return {
        "route_analytics_formula_version": settings.route_analytics_formula_version,
        "route_replay_detector_version": settings.route_replay_detector_version,
        "route_replay_config_fingerprint": route_replay_config_fingerprint(settings),
        "fraud_assessment_formula_version": settings.fraud_assessment_formula_version,
    }


# What makes a payment wrong as it stands. One nothing was ever sent for is voided and
# its pay is free again; one that was tried is refused and waits (D204, D231).
_VOIDS_UNSENT = {
    "PAYOUT_LEDGER_NOT_AVAILABLE": PayoutVoidReason.TRIP_CHANGED,
    "PAYOUT_TRIP_AMOUNT_CHANGED": PayoutVoidReason.TRIP_CHANGED,
    "PAYOUT_ENTRY_HELD": PayoutVoidReason.TRIP_CHANGED,
    "PAYOUT_AUTOMATIC_NOT_CLEAN": PayoutVoidReason.TRIP_CHANGED,
    "PAYOUT_ASSESSMENT_NOT_CURRENT": PayoutVoidReason.TRIP_CHANGED,
    "PAYOUT_BANK_ACCOUNT_REPLACED": PayoutVoidReason.ACCOUNT_REPLACED,
}


def _assert_approved(batch: PayoutBatch) -> None:
    if batch.status not in {
        PayoutBatchStatus.RESERVED.value,
        PayoutBatchStatus.SUBMITTED.value,
        PayoutBatchStatus.RECONCILED.value,
    }:
        raise _error(
            "PAYOUT_BATCH_NOT_SUBMITTABLE",
            "The payout batch no longer has unresolved provider work",
        )
    if batch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value:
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


async def _final_payout_authority(
    session: AsyncSession,
    *,
    payments: LockedPayments,
    line: PayoutBatchLine,
    settings: Settings,
) -> dict[str, object]:
    """Whether the payment may be sent as it stands, by the rule that chose its pay
    (`payout_selection`): every entry is still released pay, every trip still owes what
    is waiting on it and has no hold, and the driver has no open dispute. Refuses, or
    returns what was checked for the audit. Callers hold the driver's fraud lock, the
    trips and the batch."""
    batch = payments.batches[line.batch_id]
    intent = payments.intents[line.id]
    automatic = batch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value
    _assert_approved(batch)
    _assert_frozen(payments, batch)

    await lock_driver_money_scope(session, driver_profile_id=line.driver_profile_id)
    trip_ids = payments.trips[line.id]
    entries = {
        entry.id: entry
        for entry in await session.scalars(
            select(EarningsLedgerEntry)
            .where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
            .order_by(EarningsLedgerEntry.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }
    ledger_authorities: list[dict[str, object]] = []
    for part in payments.parts[line.id]:
        entry = entries[part.ledger_entry_id]
        if (
            entry.status
            not in {EarningsLedgerEntryStatus.AVAILABLE.value, EarningsLedgerEntryStatus.PAID.value}
            or entry.entry_type == EarningsLedgerEntryType.REVERSAL.value
            or part.amount > entry.amount
            or entry.currency != line.currency
            or entry.driver_profile_id != line.driver_profile_id
        ):
            raise _error(
                "PAYOUT_LEDGER_NOT_AVAILABLE",
                "The payment holds an entry that is no longer released pay",
            )
        ledger_authorities.append(
            {
                "ledger_entry_id": str(entry.id),
                "trip_session_id": str(entry.trip_session_id),
                "entry_type": entry.entry_type,
                "status": entry.status,
                "amount": f"{part.amount:.2f}",
            }
        )
    positions = await trip_money_positions(session, list(entries.values()))
    if any(
        position.reserved + position.in_flight > position.unpaid_authority
        for (_, currency), position in positions.items()
        if currency == line.currency
    ):
        raise _error(
            "PAYOUT_TRIP_AMOUNT_CHANGED",
            "The payment is more than its trips are owed now",
        )
    flags = list(
        await session.scalars(
            select(FraudFlag.status).where(FraudFlag.trip_session_id.in_(trip_ids))
        )
    )
    if any(hold_active(flag_status) for flag_status in flags):
        raise _error("PAYOUT_ENTRY_HELD", "A trip in the payment has an active fraud hold")
    # A review flag that was dismissed keeps new pay for a person, but a payment already
    # tried is sent again as it was: nobody else could pay it.
    if automatic and flags and line.id not in payments.attempted:
        raise _error(
            "PAYOUT_AUTOMATIC_NOT_CLEAN", "A trip in this automatic payout has a review flag"
        )
    assessments = await load_current_assessments(session, trip_ids=trip_ids, settings=settings)
    if not all(authority.current for authority in assessments.values()):
        raise _error(
            "PAYOUT_ASSESSMENT_NOT_CURRENT",
            "A trip in the payment lacks a current successful fraud assessment",
        )
    if await session.scalar(
        select(FraudDispute.id)
        .where(
            FraudDispute.driver_profile_id == line.driver_profile_id,
            FraudDispute.status == FraudDisputeStatus.OPEN.value,
        )
        .limit(1)
    ):
        raise _error(
            "PAYOUT_DRIVER_DISPUTE_OPEN", "The driver has an open dispute; the payment waits"
        )
    if line.id not in payments.attempted and await _bank_account_replaced(session, line=line):
        raise _error(
            "PAYOUT_BANK_ACCOUNT_REPLACED", "There is a newer bank account than the payment's"
        )
    config_state = _final_gate_config_state(settings)
    return {
        "final_gate_version": FINAL_DISBURSEMENT_GATE_VERSION,
        "final_gate_config": config_state,
        "final_gate_config_fingerprint": _fingerprint(config_state),
        "approval_mode": batch.approval_mode,
        "automatic_run_id": str(batch.automatic_run_id) if batch.automatic_run_id else None,
        "batch_id": str(batch.id),
        "batch_instruction_set_fingerprint": batch.instruction_set_fingerprint,
        "line_id": str(line.id),
        "intent_id": str(intent.id),
        "driver_profile_id": str(line.driver_profile_id),
        "ledger_authorities": ledger_authorities,
        "trip_authorities": [
            _trip_authority(trip_id, assessments[trip_id]) for trip_id in sorted(trip_ids, key=str)
        ],
    }


def _trip_authority(trip_id: UUID, authority: CurrentFraudAssessment) -> dict[str, object]:
    assessment = authority.assessment
    analytics = authority.analytics
    signature = authority.route_replay_signature
    # A current assessment rests on all three.
    assert assessment is not None and analytics is not None and signature is not None
    return {
        "trip_session_id": str(trip_id),
        "assessment_current": True,
        "fraud_hold_active": False,
        "assessment_id": str(assessment.id),
        "assessment_status": assessment.status,
        "assessment_formula_version": assessment.formula_version,
        "assessment_source_analytics_fingerprint": assessment.source_analytics_fingerprint,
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
        "route_replay_config_fingerprint": signature.detector_config_fingerprint,
        "route_replay_source_analytics_fingerprint": signature.source_analytics_fingerprint,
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


async def _line_trip_ids(session: AsyncSession, line_id: UUID) -> set[UUID]:
    """The trips a transfer pays; they never change."""
    return {
        trip_id
        for trip_id in await session.scalars(
            select(EarningsLedgerEntry.trip_session_id)
            .join(PayoutLineEntry, PayoutLineEntry.ledger_entry_id == EarningsLedgerEntry.id)
            .where(PayoutLineEntry.line_id == line_id)
        )
        if trip_id is not None
    }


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
                    PayoutBatchLine.id.label("line_id"),
                    PayoutBatchLine.batch_id,
                    PayoutBatchLine.driver_profile_id,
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
        required_capabilities: dict[UUID, set[Capability]] = {}
        automatic_blocker: str | None = None
        if stub.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value:
            # Batch C: the system actor is disabled by design, so it replaces the
            # active-admin check with its own integrity and switch checks. The
            # control row is taken FOR SHARE here, before any fraud scope,
            # matching the run's lock order.
            from app.services.automatic_payouts import automatic_submission_blocker

            if {stub.requested_by_user_id, stub.created_by_user_id} != {
                CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID
            }:
                # Written with the system actor when the payment is created, so
                # this is a changed record, not a member of staff losing access.
                raise _error(
                    "PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID",
                    "The automatic payout authority is not the Cardvert system actor",
                )
            automatic_blocker = await automatic_submission_blocker(session)
        else:
            # REQ-346: the preparer and requester must still hold payouts.prepare
            # and the approver payouts.approve (a run stops if they lose Finance).
            for admin_id in (stub.requested_by_user_id, stub.created_by_user_id):
                required_capabilities[admin_id] = {Capability.PAYOUTS_PREPARE}
            if stub.approved_by_user_id is not None:
                required_capabilities.setdefault(stub.approved_by_user_id, set()).add(
                    Capability.PAYOUTS_APPROVE
                )
        # Batch authority must still be active before any new provider effect, but
        # a lookup only records what an earlier authorized submission already did.
        # A lost response leaves the line without a transfer reference, so neither
        # the webhook nor an admin poll can find it; the lookup is the only way to
        # reconcile it after staff turnover. The refusal is therefore deferred
        # until the action is known and raised only for SUBMIT.
        inactive_authority_ids: list[UUID] = []
        inactive_authority_error: AppError | None = None
        for admin_id in sorted(required_capabilities, key=str):
            try:
                for capability in sorted(required_capabilities[admin_id]):
                    await require_active_admin(session, admin_id, capability=capability)
            except AppError as exc:
                inactive_authority_ids.append(admin_id)
                inactive_authority_error = inactive_authority_error or exc
        # A dispute on any of the driver's trips comes before or after this
        # committed submission authorization.
        await lock_driver_fraud_scopes(session, (stub.driver_profile_id,))
        await lock_fraud_hold_scopes(session, await _line_trip_ids(session, stub.line_id))
        payments = await lock_batches(session, (stub.batch_id,))
        batch = payments.batches[stub.batch_id]
        line = payments.lines[stub.line_id]
        intent = payments.intents[line.id]
        if (
            batch.created_by_user_id != stub.created_by_user_id
            or batch.approved_by_user_id != stub.approved_by_user_id
            or batch.approval_mode != stub.approval_mode
            or batch.automatic_run_id != stub.automatic_run_id
            or intent.requested_by_user_id != stub.requested_by_user_id
        ):
            raise _error(
                "PAYOUT_BATCH_AUTHORITY_CHANGED",
                "The payout batch approval authority changed during final authorization",
            )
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
        unsent = line.id not in payments.attempted
        if action == PayoutSubmissionClaimAction.SUBMIT and inactive_authority_error is not None:
            # REQ-346 round 3 A13(3): the person who paid no longer holds
            # Finance. A payment never handed to the provider is voided, so the
            # pay is reachable again by a current Finance login; one that may
            # have reached the provider keeps waiting.
            if not unsent:
                raise inactive_authority_error
            await void_lines(
                session,
                payments,
                [line],
                PayoutVoidReason.APPROVAL_LOST,
                detail={
                    "inactive_batch_authority_user_ids": [
                        str(item) for item in inactive_authority_ids
                    ]
                },
            )
            await session.commit()
            return None
        if action == PayoutSubmissionClaimAction.SUBMIT and automatic_blocker is not None:
            if automatic_blocker == "actor_invalid":
                raise _error(
                    "PAYOUT_AUTOMATIC_ACTOR_INVALID",
                    "The Cardvert automatic payout identity was changed; nothing is sent",
                    http_status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            # Paused: the payment waits unsent.
            return None
        if (
            intent.instruction != line.instruction
            or intent.instruction_fingerprint != line.instruction_fingerprint
            or intent.idempotency_key != line.idempotency_key
        ):
            raise _error(
                "PAYOUT_SUBMISSION_INTENT_CONFLICT",
                "The durable payout intent no longer matches its frozen line",
            )
        if action == PayoutSubmissionClaimAction.SUBMIT:
            try:
                final_authority = await _final_payout_authority(
                    session, payments=payments, line=line, settings=settings
                )
            except AppError as exc:
                void_reason = _VOIDS_UNSENT.get(exc.code)
                if not unsent:
                    # Only the provider's "not found" makes a tried payment pending again.
                    # More than its trips are owed now, it can never be sent as it stands.
                    # Once that answer is a day old and was given again, a person decides.
                    if exc.code != "PAYOUT_TRIP_AMOUNT_CHANGED":
                        raise
                    sent_at, asked_at = await _last_sent_and_asked(session, intent.id)
                    final_at = sent_at + NOT_FOUND_IS_FINAL_AFTER
                    if claim_checked_at < final_at:
                        raise
                    if asked_at < final_at:
                        action = PayoutSubmissionClaimAction.QUERY
                    void_reason = PayoutVoidReason.CANCELLED
                if void_reason is None:
                    raise
                if action == PayoutSubmissionClaimAction.SUBMIT:
                    await void_lines(
                        session,
                        payments,
                        [line],
                        void_reason,
                        detail={"error_code": exc.code},
                    )
                    await session.commit()
                    return None
        if action == PayoutSubmissionClaimAction.QUERY:
            _assert_frozen(payments, batch)
            final_authority = {
                "final_gate_version": FINAL_DISBURSEMENT_GATE_VERSION,
                "claim_scope": "provider_lookup_only",
                "batch_id": str(batch.id),
                "batch_instruction_set_fingerprint": batch.instruction_set_fingerprint,
                "line_id": str(line.id),
                "intent_id": str(intent.id),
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


async def _last_sent_and_asked(session: AsyncSession, intent_id: UUID) -> tuple[datetime, datetime]:
    """When a tried payment was last sent, and last sent or looked up."""
    sent_at, asked_at = (
        await session.execute(
            select(
                func.max(PayoutSubmissionAttempt.created_at).filter(
                    PayoutSubmissionAttempt.action == PayoutSubmissionClaimAction.SUBMIT.value
                ),
                func.max(PayoutSubmissionAttempt.created_at),
            ).where(PayoutSubmissionAttempt.intent_id == intent_id)
        )
    ).one()
    return _aware_utc(sent_at), _aware_utc(asked_at)


async def _bank_account_replaced(session: AsyncSession, *, line: PayoutBatchLine) -> bool:
    """Whether the payee now has a newer bank-account version than the one
    frozen into the line (any newer version, checked or not; REQ-388). Locks the
    payee row first, as an account replacement does, so a replacement commits
    before this read or waits until the claim commits: the committed claim is the
    cut-off."""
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


async def _alert_refused_payment(
    session: AsyncSession, *, payments: LockedPayments, line: PayoutBatchLine, message: str
) -> None:
    """Tell Finance the payment ended: one "Couldn't be sent" alert per pay run and
    provider message, so many payments refused for one cause make one row. The automatic
    run makes one batch per driver, so its alert is keyed by the run; a staff Pay is
    keyed by its batch and names the driver when it made one payment."""
    from app.services.automatic_payouts import raise_alert

    batch = payments.batches[line.batch_id]
    run_id = batch.automatic_run_id
    await raise_alert(
        session,
        kind=PayoutAutomaticAlertKind.SUBMISSION_BLOCKED,
        dedupe=(PROVIDER_REFUSED, run_id or batch.id, message),
        detail={"error_code": PROVIDER_REFUSED, "message": message or None},
        run_id=run_id,
        batch_id=None if run_id else batch.id,
        line_id=line.id if run_id is None and len(payments.batch_lines(batch.id)) == 1 else None,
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
        if observation.outcome == PayoutSubmissionObservationOutcome.NOT_FOUND:
            # The payment may be voided below, which frees its trips.
            await lock_fraud_hold_scopes(session, await _line_trip_ids(session, claim.line_id))
        payments = await lock_batches(session, (claim.batch_id,))
        batch = payments.batches[claim.batch_id]
        line = payments.lines[claim.line_id]
        intent = payments.intents[claim.line_id]
        if intent.requested_by_user_id != requester_id:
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
        await session.flush()
        _clear_disbursement_claim(intent)
        if refusal is not None:
            # REQ-353: the provider refused the submit and now says the transfer
            # does not exist, so nothing was sent: the pay goes back to be paid.
            await void_lines(
                session,
                payments,
                [line],
                PayoutVoidReason.PROVIDER_REFUSED,
                detail={"message": refusal or None},
            )
            await _alert_refused_payment(session, payments=payments, line=line, message=refusal)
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
            batch.status = derive_batch_status(payments.batch_lines(batch.id))
        elif final_observation.outcome == PayoutSubmissionObservationOutcome.NOT_FOUND:
            intent.state = PayoutSubmissionIntentState.PENDING.value
        else:
            intent.state = PayoutSubmissionIntentState.QUERY_ONLY.value
        await session.flush()
        if resolved and first_provider_resolution:
            await create_audit_event(
                session,
                actor_user_id=intent.requested_by_user_id,
                action="admin.payout_batch.submitted",
                entity_type="payout_batch",
                entity_id=str(batch.id),
                metadata={"line_count": len(payments.batch_lines(batch.id))},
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


async def _apply_verified_line_evidence(  # noqa: C901
    session: AsyncSession,
    *,
    evidence: VerifiedLineEvidence,
    source: str,
    actor_user_id: UUID | None,
    reason: str | None = None,
) -> tuple[PayoutBatchLine, PayoutLineReconciliationEvent]:
    if source not in {"webhook", "poll"}:
        raise ValueError("Unknown provider evidence source")
    if source == "webhook" and actor_user_id is not None:
        raise ValueError("Webhook evidence must use the system actor")
    if source == "poll" and actor_user_id is None and reason != AUTOMATIC_CHECK_REASON:
        raise ValueError("Poll evidence must use an authenticated admin actor")
    if source == "poll" and actor_user_id is not None:
        await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_PREPARE)
        reason = _reason(reason or "")
    # The provider took back a transfer it had reported as sent.
    outcome = (
        "reversed" if evidence.provider_event_type == "transfer.reversed" else evidence.outcome
    )
    if outcome not in {"succeeded", "failed", "reversed"}:
        raise _error(
            "PAYOUT_PROVIDER_OUTCOME_INVALID",
            "Verified provider evidence has an unsupported outcome",
            http_status=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    line_id = await session.scalar(
        select(PayoutBatchLine.id).where(
            PayoutBatchLine.provider_transfer_reference == evidence.provider_transfer_reference
        )
    )
    if line_id is None:
        raise _error(
            "PAYOUT_PROVIDER_LINE_NOT_FOUND",
            "The verified provider reference is not bound to a payout line",
            http_status=status.HTTP_404_NOT_FOUND,
        )
    trip_ids = await _line_trip_ids(session, line_id)
    await lock_payout_trips(session, trip_ids)
    payments = await lock_trip_payments(session, trip_ids)
    line = payments.lines[line_id]
    if payments.intents[line.id].provider_name == "paystack":
        if (
            evidence.provider_reference != paystack_transfer_reference(line.idempotency_key)
            or evidence.amount != f"{line.amount:.2f}"
            or evidence.currency != line.currency
        ):
            raise _error(
                "PAYOUT_PROVIDER_EVIDENCE_MISMATCH",
                "Verified Paystack evidence does not match the frozen payout instruction",
            )
    if source == "poll":
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="admin.payout_line.reconciled",
            entity_type="payout_batch_line",
            entity_id=str(line.id),
            metadata={"reason": reason, "outcome": outcome},
        )
    existing_event = await session.scalar(
        select(PayoutLineReconciliationEvent).where(
            PayoutLineReconciliationEvent.provider_event_id == evidence.provider_event_id
        )
    )
    if existing_event is not None:
        if (
            existing_event.line_id != line.id
            or existing_event.outcome != outcome
            or existing_event.evidence_fingerprint != evidence.evidence_fingerprint
        ):
            raise _error(
                "PAYOUT_PROVIDER_EVENT_REPLAY_CONFLICT",
                "The provider event ID was replayed with conflicting evidence",
            )
        if existing_event.failure_reason is None and outcome != "succeeded":
            # REQ-353: Paystack's failure webhook has no reason; a later lookup of
            # the same event may. Fill it once; a stored reason is never replaced.
            existing_event.failure_reason = provider_text(evidence.failure_reason)
        return line, existing_event

    occurred_at = _aware_utc(evidence.occurred_at)
    last_evidence_at = line.last_provider_evidence_at
    in_order = last_evidence_at is None or occurred_at >= _aware_utc(last_evidence_at)
    # Only a reversal undoes a success; a success may still follow a failure.
    applied = (
        in_order
        and {
            "succeeded": line.status != PayoutBatchLineStatus.SUCCEEDED.value,
            "failed": line.status == PayoutBatchLineStatus.SUBMITTED.value,
            "reversed": line.status != PayoutBatchLineStatus.FAILED.value,
        }[outcome]
    )
    event = PayoutLineReconciliationEvent(
        id=uuid4(),
        line_id=line.id,
        provider_event_id=evidence.provider_event_id,
        source=source,
        outcome=outcome,
        evidence_fingerprint=evidence.evidence_fingerprint,
        provider_occurred_at=occurred_at,
        applied=applied,
        failure_reason=provider_text(evidence.failure_reason) if outcome != "succeeded" else None,
        reconciled_by_user_id=actor_user_id,
    )
    session.add(event)
    # The line's guard looks for a reversal's event before it undoes a success.
    await session.flush()
    if last_evidence_at is None or occurred_at > _aware_utc(last_evidence_at):
        line.last_provider_evidence_at = occurred_at
    if not applied:
        await session.flush()
        return line, event
    await lock_driver_money_scope(session, driver_profile_id=line.driver_profile_id)
    if line.status == PayoutBatchLineStatus.SUCCEEDED.value:
        line.reversal_event_id = event.id
    line.status = (
        PayoutBatchLineStatus.SUCCEEDED.value
        if outcome == "succeeded"
        else PayoutBatchLineStatus.FAILED.value
    )
    line.reservation_active = False
    line.reconciled_by_user_id = actor_user_id
    line.reconciled_at = datetime.now(UTC)
    payments.batches[line.batch_id].status = derive_batch_status(
        payments.batch_lines(line.batch_id)
    )
    await session.flush()
    if outcome == "succeeded":
        await _settle_success(session, payments, line)
    await relabel_trips(session, trip_ids)
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="provider.payout_line.reconciled",
        entity_type="payout_batch_line",
        entity_id=str(line.id),
        metadata={"source": source, "outcome": outcome},
    )
    return line, event


async def _settle_success(
    session: AsyncSession, payments: LockedPayments, line: PayoutBatchLine
) -> None:
    """After a success: void unsent payments its trips no longer cover, and tell Finance
    when a trip got more than it is owed through more than one payment. The excess is a
    debt on that trip."""
    trip_ids = payments.trips[line.id]
    entries = list(
        await session.scalars(
            select(EarningsLedgerEntry).where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
        )
    )
    positions = {
        trip_id: position
        for (trip_id, currency), position in (await trip_money_positions(session, entries)).items()
        if currency == line.currency
    }
    uncovered = {
        trip_id
        for trip_id, position in positions.items()
        if position.reserved + position.in_flight > position.unpaid_authority
    }
    await void_lines(
        session, payments, payments.unsent(uncovered), PayoutVoidReason.EARLIER_PAYMENT_SUCCEEDED
    )
    overpaid = {trip_id for trip_id, position in positions.items() if position.debt > 0}
    succeeded = [
        other
        for other in payments.lines.values()
        if other.status == PayoutBatchLineStatus.SUCCEEDED.value
        and not payments.trips[other.id].isdisjoint(overpaid)
    ]
    twice = {
        trip_id
        for trip_id in overpaid
        if sum(trip_id in payments.trips[other.id] for other in succeeded) > 1
    }
    if not twice:
        return
    from app.services.automatic_payouts import raise_alert

    line_ids = sorted(str(other.id) for other in succeeded)
    await raise_alert(
        session,
        kind=PayoutAutomaticAlertKind.DUPLICATE_PAYMENT,
        dedupe=("duplicate_cash", *line_ids),
        detail={
            "succeeded_line_ids": line_ids,
            "trip_session_ids": sorted(str(trip_id) for trip_id in twice),
        },
        line_id=line.id,
        driver_profile_id=line.driver_profile_id,
        amount=sum((positions[trip_id].debt for trip_id in twice), ZERO),
        currency=line.currency,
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
    _, reconciliation = await _apply_verified_line_evidence(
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
) -> tuple[PayoutBatchLine, PayoutLineReconciliationEvent]:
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
) -> tuple[PayoutBatchLine, PayoutLineReconciliationEvent]:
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
) -> tuple[PayoutBatchLine, PayoutLineReconciliationEvent]:
    if session.new or session.dirty or session.deleted:
        raise RuntimeError("Provider polling requires a clean database unit of work")
    provider_transfer_reference = await session.scalar(
        select(PayoutBatchLine.provider_transfer_reference).where(PayoutBatchLine.id == line_id)
    )
    if provider_transfer_reference is None:
        raise _error(
            "PAYOUT_PROVIDER_LINE_NOT_FOUND",
            "The payout line has no provider reference",
            http_status=status.HTTP_404_NOT_FOUND,
        )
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


async def failed_payments_waiting(session: AsyncSession) -> dict[UUID, Decimal]:
    """The failed payments waiting for Finance, with how much of each is still owed: the
    bank returned it, and none of that pay went into a later payment except a voided
    one. One rule for the `failed_payments` source, the Overview, Problems and the alert
    scan (REQ-346 round 3 A3). A fixed number of reads."""
    later = aliased(PayoutBatchLine)
    later_part = aliased(PayoutLineEntry)
    rows = (
        await session.execute(
            select(
                PayoutBatchLine.id,
                PayoutLineEntry.amount,
                EarningsLedgerEntry.trip_session_id,
                EarningsLedgerEntry.currency,
            )
            .join(PayoutLineEntry, PayoutLineEntry.line_id == PayoutBatchLine.id)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutLineEntry.ledger_entry_id)
            .where(
                PayoutBatchLine.status == PayoutBatchLineStatus.FAILED.value,
                ~exists()
                .where(
                    later_part.ledger_entry_id == PayoutLineEntry.ledger_entry_id,
                    later.id == later_part.line_id,
                    later.id != PayoutBatchLine.id,
                    later.created_at > PayoutBatchLine.created_at,
                    later.status != PayoutBatchLineStatus.VOID.value,
                )
                .correlate_except(later, later_part),
            )
            .order_by(PayoutBatchLine.id, PayoutLineEntry.ledger_entry_id)
        )
    ).tuples()
    parts = list(rows)
    if not parts:
        return {}
    entries = list(
        await session.scalars(
            select(EarningsLedgerEntry).where(
                EarningsLedgerEntry.trip_session_id.in_({trip_id for _, _, trip_id, _ in parts})
            )
        )
    )
    left = {
        scope: position.batch_payable
        for scope, position in (await trip_money_positions(session, entries)).items()
    }
    owed: dict[UUID, Decimal] = {}
    for line_id, amount, trip_id, currency in parts:
        assert trip_id is not None  # Only a trip's pay is ever put in a line.
        share = min(amount, left[(trip_id, currency)])
        if share > 0:
            left[(trip_id, currency)] -= share
            owed[line_id] = owed.get(line_id, ZERO) + share
    return owed


def _pay_request_sha256(rows: Sequence[PayRow], *, currency: str, actor_user_id: UUID) -> str:
    return _fingerprint(
        {
            "person": str(actor_user_id),
            "currency": currency,
            "rows": sorted(
                [
                    str(row.driver_profile_id),
                    str(row.payee_id),
                    str(row.bank_account_version_id),
                    f"{row.amount:.2f}",
                ]
                for row in rows
            ),
        }
    )


async def _pay_replay(
    session: AsyncSession, *, request_id: UUID, request_sha256: str, currency: str
) -> dict | None:
    """The first result of an earlier Pay with this request id, or None. Anything but the
    same person, rows and currency reusing the id is refused."""
    recorded = {
        *await session.scalars(
            select(PayoutBatch.request_sha256).where(PayoutBatch.id == request_id)
        ),
        # Pay that all went to a debt has no batch.
        *await session.scalars(
            select(PayoutRecoveryOffset.request_sha256).where(
                PayoutRecoveryOffset.request_id == request_id
            )
        ),
    }
    if not recorded:
        return None
    if recorded != {request_sha256}:
        raise _error("PAYOUT_REQUEST_REUSED", "This payment reference cannot be reused")
    lines = await session.scalars(
        select(PayoutBatchLine).where(PayoutBatchLine.batch_id == request_id)
    )
    return _pay_result(lines.all(), currency=currency)


def _pay_result(lines: Sequence[PayoutBatchLine], *, currency: str) -> dict:
    return {
        "transfer_count": len(lines),
        "total_amount": sum((line.amount for line in lines), ZERO),
        "currency": currency,
        "queued": bool(lines),
    }


async def pay_drivers(
    session: AsyncSession,
    *,
    request_id: UUID,
    rows: Sequence[PayRow],
    currency: str,
    actor_user_id: UUID,
    adapter: DisbursementAdapter,
) -> dict:
    """Send each chosen To pay row in one transfer, approved and queued in one transaction
    (D183, D231, D235). Every row must still be what the person confirmed: its payee, its
    account and its amount. Any refusal leaves nothing saved. An exact replay of the
    request id returns the first result before any other check."""
    currency = currency.strip().upper()
    request_sha256 = _pay_request_sha256(rows, currency=currency, actor_user_id=actor_user_id)

    async def replay() -> dict | None:
        return await _pay_replay(
            session, request_id=request_id, request_sha256=request_sha256, currency=currency
        )

    if (first := await replay()) is not None:
        return first
    chosen = {(row.driver_profile_id, row.payee_id): row for row in rows}
    if not rows or len(chosen) != len(rows):
        raise _error(
            "PAYOUT_ROWS_INVALID",
            "Select one or more different payments",
            http_status=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    capabilities = _submission_capabilities(adapter)
    for capability in (Capability.PAYOUTS_APPROVE, Capability.PAYOUTS_PREPARE):
        await require_active_admin(session, actor_user_id, capability=capability)
    driver_ids = {row.driver_profile_id for row in rows}
    await lock_driver_fraud_scopes(session, driver_ids)
    # The same request may have finished while this one waited.
    if (first := await replay()) is not None:
        return first
    now = clock.now()
    ready = {
        (pay.driver_profile_id, pay.payee_version.payee_id): pay
        for pay in await lock_ready_driver_pay(
            session, driver_ids, now=now, settings=get_settings()
        )
        if pay.currency == currency
    }
    pays = [ready[key] for key in chosen if key in ready]
    if {
        (pay.driver_profile_id, pay.payee_version.payee_id, pay.account_version.id, pay.amount)
        for pay in pays
    } != {(*key, row.bank_account_version_id, row.amount) for key, row in chosen.items()}:
        raise _error(
            "PAYOUT_AMOUNT_CHANGED", "The amount to pay changed. The list is up to date again."
        )
    batch = PayoutBatch(
        id=request_id,
        status=PayoutBatchStatus.RESERVED.value,
        currency=currency,
        created_by_user_id=actor_user_id,
        approved_by_user_id=actor_user_id,
        approved_at=now,
        request_sha256=request_sha256,
    )
    try:
        lines = await queue_driver_payments(
            session, batch=batch, pays=pays, provider_name=capabilities.provider_name
        )
    except IntegrityError as exc:
        if integrity_constraint_name(exc) != "payout_batches_pkey":
            raise
        raise _error("PAYOUT_REQUEST_REUSED", "This payment reference cannot be reused") from exc
    if lines:
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="admin.payout_batch.approved",
            entity_type="payout_batch",
            entity_id=str(batch.id),
            metadata={
                "transfer_count": len(lines),
                "total_amount": f"{batch.total_amount:.2f}",
                "currency": currency,
            },
        )
    return _pay_result(lines, currency=currency)
