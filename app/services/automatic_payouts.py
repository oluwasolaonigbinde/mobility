"""Automatic payout approval with safeguards (D39(c), Batch C).

Cardvert prepares, approves and queues payouts for provably clean trip
earnings without a person, then the existing submission sweep, provider
evidence and recovery paths take over unchanged. Anything not provably clean
stays on the manual path. Payouts run daily without a monetary run limit;
Finance can pause them at any time.

Lock order: control row -> exclusive fraud reconciliation gate -> sorted
fraud-hold scopes -> batches/lines/
intents -> driver money scopes -> ledger rows -> payees. The system actor is read
without a lock; pause/resume lock the acting admin before the control row.
"""

import hashlib
import json
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import cast as type_cast
from uuid import UUID, uuid4

from sqlalchemy import ColumnElement, Text, and_, case, cast, exists, func, select, tuple_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from starlette import status

from app.adapters.disbursement import DisbursementAdapter
from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import (
    HEALTH_CHECKS_BY_DEPARTMENT,
    Capability,
    StaffDepartment,
    alert_capability,
    alert_department,
    department_refusal,
)
from app.db.integrity import integrity_constraint_name
from app.models.audit import AuditEvent
from app.models.disbursement import (
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL,
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_NAME,
    PayoutAutomaticAlert,
    PayoutAutomaticAlertKind,
    PayoutAutomaticControl,
    PayoutAutomaticRun,
    PayoutBatch,
    PayoutBatchApprovalMode,
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutBatchStatus,
    PayoutLineReconciliationEvent,
    PayoutSubmissionAttempt,
    PayoutSubmissionIntent,
    PayoutSubmissionIntentState,
    PayoutSubmissionObservation,
)
from app.models.fraud_dispute import FraudDispute, FraudDisputeStatus
from app.models.notification import NotificationType
from app.models.payee import Payee
from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
    PayoutCalculation,
    PayoutCalculationStatus,
)
from app.models.trip import TripSession, TripSessionStatus
from app.models.trip_analytics import FraudFlag
from app.models.user import User, UserRole, UserStatus
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.disbursements import (
    _cancel_uncalled_line,
    _derive_batch_status,
    _frozen_payee_authority,
    _locked_batch_with_lines,
    _submission_capabilities,
    build_frozen_payout_line,
    failed_payment_retry_amounts,
    freeze_batch_instruction_set,
)
from app.services.fraud_assessments import load_current_successful_assessment
from app.services.fraud_holds import (
    fraud_hold_active_clause,
    lock_driver_fraud_scopes,
    lock_fraud_hold_scopes,
)
from app.services.notifications import create_active_admin_notices
from app.services.payout_balances import (
    allocate_payout_recovery,
    lock_driver_money_scope,
    trip_money_position,
)
from app.services.payout_eligibility import lagos_week_start, lagos_weeks
from app.services.payout_operations import _outcome
from app.services.payouts.common import lagos_day_for, lagos_day_utc_range, trip_can_still_earn
from app.services.payouts.ledger import TripPosition, counted_calculations, trip_positions

AUTOMATIC_CURRENCY = "NGN"
# Separate admission and scan-work bounds: excluded rows do not use admission
# places; the durable cursor moves past residual exclusions on later periods.
MAX_CANDIDATES_PER_RUN = 200
MAX_ENTRIES_SCANNED_PER_RUN = 200
CONTROL_ID = 1
REASON_MIN, REASON_MAX = 3, 500


def _error(code: str, message: str, http_status: int = status.HTTP_409_CONFLICT) -> AppError:
    return AppError(code, message, status_code=http_status)


def _key(*parts: object) -> str:
    return hashlib.sha256(":".join(str(part) for part in parts).encode()).hexdigest()


def _money(value: object) -> Decimal:
    return Decimal(str(value)).quantize(Decimal("0.01"))


# --- settings, switch and system actor ---------------------------------------


def period_key_for(moment: datetime) -> str:
    return lagos_day_for(moment).isoformat()


async def load_control(
    session: AsyncSession, *, lock: str | None = None
) -> PayoutAutomaticControl | None:
    query = select(PayoutAutomaticControl).where(PayoutAutomaticControl.id == CONTROL_ID)
    if lock == "update":
        query = query.with_for_update()
    elif lock == "share":
        query = query.with_for_update(read=True)
    return await session.scalar(query.execution_options(populate_existing=True))


async def actor_integrity_problem(
    session: AsyncSession, control: PayoutAutomaticControl | None
) -> str | None:
    """Why the system actor cannot act, or None. Never creates either row (R8)."""
    if control is None:
        return "control_missing"
    actor = await session.get(User, CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID, populate_existing=True)
    if actor is None:
        return "actor_missing"
    if (
        actor.email != CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL
        or actor.full_name != CARDVERT_AUTOMATIC_PAYOUT_ACTOR_NAME
        or actor.role != UserRole.ADMIN.value
        or actor.status != UserStatus.DISABLED.value
        or hashlib.sha256(actor.password_hash.encode()).hexdigest()
        != control.actor_password_fingerprint
    ):
        return "actor_changed"
    return None


async def automatic_submission_blocker(session: AsyncSession, *, lock: bool = True) -> str | None:
    """Why an automatic SUBMIT claim must not happen now (control row FOR SHARE)."""
    control = await load_control(session, lock="share" if lock else None)
    if await actor_integrity_problem(session, control) is not None:
        return "actor_invalid"
    if control is not None and control.paused:
        return "paused"
    return None


def _settings_fingerprint() -> str:
    return hashlib.sha256(
        json.dumps(
            {
                "frequency": "daily",
                "currency": AUTOMATIC_CURRENCY,
                "clean_rule": "weekly-pay-clean-v1",
            },
            sort_keys=True,
        ).encode()
    ).hexdigest()


# --- alerts ------------------------------------------------------------------


async def raise_alert(
    session: AsyncSession,
    *,
    kind: PayoutAutomaticAlertKind,
    dedupe: tuple[object, ...],
    detail: dict[str, object],
    run_id: UUID | None = None,
    batch_id: UUID | None = None,
    line_id: UUID | None = None,
    ledger_entry_id: UUID | None = None,
    driver_profile_id: UUID | None = None,
    lagos_week_start: date | None = None,
    amount: Decimal | None = None,
    currency: str = AUTOMATIC_CURRENCY,
) -> PayoutAutomaticAlert | None:
    """Create one alert per dedupe key and tell active admins; None if it exists."""
    dedupe_key = _key("cardvert-automatic-payout-alert-v1", kind.value, *dedupe)
    if await session.scalar(
        select(PayoutAutomaticAlert.id).where(PayoutAutomaticAlert.dedupe_key == dedupe_key)
    ):
        return None
    alert = PayoutAutomaticAlert(
        id=uuid4(),
        kind=kind.value,
        dedupe_key=dedupe_key,
        run_id=run_id,
        batch_id=batch_id,
        line_id=line_id,
        ledger_entry_id=ledger_entry_id,
        driver_profile_id=driver_profile_id,
        lagos_week_start=lagos_week_start,
        amount=amount,
        currency=currency if amount is not None else None,
        detail=detail,
    )
    try:
        async with session.begin_nested():
            session.add(alert)
            await session.flush()
    except IntegrityError as exc:
        if integrity_constraint_name(exc) != "uq_payout_automatic_alerts_dedupe_key":
            raise
        return None
    await create_active_admin_notices(
        session,
        type_key=NotificationType.PAYOUT_AUTOMATIC_ALERT,
        event_key=f"payout-automatic-alert:v1:{alert.id}",
        payload={"alert_id": str(alert.id), "kind": alert.kind},
        department=alert_department(alert.kind, (alert.detail or {}).get("check")),
    )
    actor_id = await session.scalar(
        select(User.id).where(User.id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID)
    )
    await create_audit_event(
        session,
        actor_user_id=actor_id,
        action="system.payout_automatic_alert.created",
        entity_type="payout_automatic_alert",
        entity_id=str(alert.id),
        metadata={"kind": alert.kind},
    )
    return alert


async def close_alert(
    session: AsyncSession, alert: PayoutAutomaticAlert, *, actor_user_id: UUID, note: str
) -> None:
    alert.resolved_by_user_id = actor_user_id
    alert.resolved_at = datetime.now(UTC)
    alert.resolution_note = note
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_automatic_alert.resolved",
        entity_type="payout_automatic_alert",
        entity_id=str(alert.id),
        metadata={"kind": alert.kind, "note": note},
    )


async def scan_unpriced_trip_alerts(session: AsyncSession, *, now: datetime) -> int:
    """Tell Finance once about each sealed trip still unpriced after a day: it
    holds the driver's later pay of that week (D230). Closed when it is priced."""
    unpriced = await session.scalars(
        select(TripSession)
        .where(
            TripSession.status == TripSessionStatus.SEALED.value,
            TripSession.sealed_at <= now - timedelta(hours=24),
            trip_can_still_earn(),
        )
        .order_by(TripSession.sealed_at, TripSession.id)
    )
    created = 0
    for trip in unpriced:
        created += bool(
            await raise_alert(
                session,
                kind=PayoutAutomaticAlertKind.UNPRICED_TRIP,
                dedupe=(trip.id,),
                detail={
                    "trip_session_id": str(trip.id),
                    "trip_started_at": trip.started_at.isoformat(),
                },
                driver_profile_id=trip.driver_profile_id,
            )
        )
    priced = await session.scalars(
        select(PayoutAutomaticAlert)
        .join(
            TripSession,
            cast(TripSession.id, Text)
            == PayoutAutomaticAlert.detail["trip_session_id"].as_string(),
        )
        .where(
            PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.UNPRICED_TRIP.value,
            PayoutAutomaticAlert.resolved_at.is_(None),
            ~trip_can_still_earn(),
        )
        .with_for_update(of=PayoutAutomaticAlert)
    )
    for alert in priced:
        await close_alert(
            session, alert, actor_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID, note="Pay worked out"
        )
    return created


async def scan_automatic_payout_alerts(session: AsyncSession, *, limit: int = 200) -> int:
    """Detect failures and duplicates on automatic batches from existing rows.

    Read-only over reconciliation state; runs even while paused or switched off.
    """
    automatic_line_ids = (
        select(PayoutBatchLine.id)
        .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
        .where(PayoutBatch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value)
    )
    created = 0
    waiting = list(await failed_payment_retry_amounts(session))
    failed = (
        await session.execute(
            select(PayoutBatchLine, EarningsLedgerEntry.driver_profile_id)
            .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id)
            .where(
                PayoutBatch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value,
                PayoutBatchLine.id.in_(waiting),
                ~exists().where(
                    PayoutAutomaticAlert.line_id == PayoutBatchLine.id,
                    PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.FAILED_PAYMENT.value,
                ),
            )
            .order_by(PayoutBatchLine.id)
            .limit(limit)
        )
    ).all()
    for line, driver_profile_id in failed:
        created += bool(
            await raise_alert(
                session,
                kind=PayoutAutomaticAlertKind.FAILED_PAYMENT,
                dedupe=(line.id,),
                detail={"provider_transfer_reference": line.provider_transfer_reference},
                batch_id=line.batch_id,
                line_id=line.id,
                ledger_entry_id=line.ledger_entry_id,
                driver_profile_id=driver_profile_id,
                amount=line.amount,
            )
        )
    duplicate_totals = (
        select(
            PayoutBatchLine.ledger_entry_id.label("credit_id"),
            func.sum(PayoutBatchLine.amount).label("cash"),
        )
        .where(PayoutBatchLine.status == "succeeded")
        .group_by(PayoutBatchLine.ledger_entry_id)
        .having(func.count(PayoutBatchLine.id) > 1)
        .subquery()
    )
    duplicate_credits = await session.scalars(
        select(duplicate_totals.c.credit_id)
        .where(
            ~exists().where(
                PayoutAutomaticAlert.ledger_entry_id == duplicate_totals.c.credit_id,
                PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.DUPLICATE_PAYMENT.value,
                PayoutAutomaticAlert.detail["total_verified_cash"].as_string()
                == cast(duplicate_totals.c.cash, Text),
            )
        )
        .order_by(duplicate_totals.c.credit_id)
        .limit(limit)
    )
    for credit_id in duplicate_credits:
        succeeded = list(
            (
                await session.scalars(
                    select(PayoutBatchLine)
                    .where(
                        PayoutBatchLine.ledger_entry_id == credit_id,
                        PayoutBatchLine.status == "succeeded",
                    )
                    .order_by(PayoutBatchLine.id)
                )
            ).all()
        )
        ledger = await session.get(EarningsLedgerEntry, credit_id)
        assert ledger is not None  # Successful frozen lines retain the credit FK.
        created += bool(
            await raise_alert(
                session,
                kind=PayoutAutomaticAlertKind.DUPLICATE_PAYMENT,
                dedupe=("duplicate_cash", *sorted((line.id for line in succeeded), key=str)),
                detail={
                    "succeeded_line_ids": [str(line.id) for line in succeeded],
                    "total_verified_cash": str(
                        sum((line.amount for line in succeeded), Decimal("0.00"))
                    ),
                },
                line_id=succeeded[-1].id,
                ledger_entry_id=credit_id,
                driver_profile_id=ledger.driver_profile_id,
                amount=succeeded[-1].amount,
                currency=ledger.currency,
            )
        )
    observations = (
        await session.execute(
            select(PayoutSubmissionObservation, PayoutSubmissionIntent.payout_batch_line_id)
            .join(
                PayoutSubmissionIntent,
                PayoutSubmissionIntent.id == PayoutSubmissionObservation.intent_id,
            )
            .where(
                PayoutSubmissionObservation.error_code == "provider_transfer_reference_duplicate",
                PayoutSubmissionIntent.payout_batch_line_id.in_(automatic_line_ids),
            )
            .order_by(PayoutSubmissionObservation.created_at.desc(), PayoutSubmissionObservation.id)
            .limit(limit)
        )
    ).all()
    for observation, line_id in observations:
        created += bool(
            await raise_alert(
                session,
                kind=PayoutAutomaticAlertKind.DUPLICATE_PAYMENT,
                dedupe=("observation", observation.id),
                detail={
                    "provider_transfer_reference": observation.provider_transfer_reference,
                    "error_code": observation.error_code,
                },
                line_id=line_id,
            )
        )
    # An invalid identity excludes pending automatic intents from the due
    # queue, so no worker failure audit is produced. Detect those directly,
    # excluding already alerted lines before applying the work bound.
    if await actor_integrity_problem(session, await load_control(session)) is not None:
        blocked = (
            await session.execute(
                select(PayoutSubmissionIntent.id, PayoutSubmissionIntent.payout_batch_line_id)
                .where(
                    PayoutSubmissionIntent.state == PayoutSubmissionIntentState.PENDING.value,
                    PayoutSubmissionIntent.payout_batch_line_id.in_(automatic_line_ids),
                    ~exists().where(
                        PayoutAutomaticAlert.line_id == PayoutSubmissionIntent.payout_batch_line_id,
                        PayoutAutomaticAlert.kind
                        == PayoutAutomaticAlertKind.SUBMISSION_BLOCKED.value,
                        PayoutAutomaticAlert.detail["error_code"].as_string()
                        == "PAYOUT_AUTOMATIC_ACTOR_INVALID",
                    ),
                )
                .order_by(PayoutSubmissionIntent.id)
                .limit(limit)
            )
        ).all()
        for intent_id, line_id in blocked:
            created += bool(
                await raise_alert(
                    session,
                    kind=PayoutAutomaticAlertKind.SUBMISSION_BLOCKED,
                    dedupe=(intent_id, "PAYOUT_AUTOMATIC_ACTOR_INVALID"),
                    detail={
                        "intent_id": str(intent_id),
                        "error_code": "PAYOUT_AUTOMATIC_ACTOR_INVALID",
                    },
                    line_id=line_id,
                )
            )
    # Refused automatic submissions: the sweep records a durable failure audit
    # per intent; one alert per intent and error code (plan review R4).
    automatic_intents = {
        intent_id: line_id
        for intent_id, line_id in (
            await session.execute(
                select(PayoutSubmissionIntent.id, PayoutSubmissionIntent.payout_batch_line_id)
                .where(PayoutSubmissionIntent.payout_batch_line_id.in_(automatic_line_ids))
                .where(PayoutSubmissionIntent.state != PayoutSubmissionIntentState.RESOLVED.value)
            )
        ).all()
    }
    if automatic_intents:
        failures = (
            await session.execute(
                select(AuditEvent.entity_id, AuditEvent.event_metadata)
                .where(
                    AuditEvent.action == "worker.payout_submission.failed",
                    AuditEvent.entity_type == "payout_submission_intent",
                    AuditEvent.entity_id.in_([str(item) for item in automatic_intents]),
                )
                .order_by(AuditEvent.created_at.desc())
                .limit(limit * 5)
            )
        ).all()
        for entity_id, metadata in failures:
            try:
                intent_id = UUID(str(entity_id))
            except ValueError:
                continue
            if intent_id not in automatic_intents:
                continue
            error_code = str((metadata or {}).get("error_code") or "unknown")
            created += bool(
                await raise_alert(
                    session,
                    kind=PayoutAutomaticAlertKind.SUBMISSION_BLOCKED,
                    dedupe=(intent_id, error_code),
                    detail={"intent_id": str(intent_id), "error_code": error_code},
                    line_id=automatic_intents[intent_id],
                )
            )
    return created


# --- the week ceiling --------------------------------------------------------


@dataclass
class _WeekPosition:
    """What a driver has earned in one pay week, across all campaigns, and the weekly
    amounts of the jobs behind it (None for a job without one)."""

    earned: Decimal = Decimal("0.00")
    weekly_amounts: set[Decimal | None] = field(default_factory=set)

    @property
    def ceiling(self) -> Decimal | None:
        return next(iter(self.weekly_amounts)) if len(self.weekly_amounts) == 1 else None


def week_limit_reason(position: _WeekPosition) -> str | None:
    """Why a week's pay is over the automatic limit, a lasting reason (To pay)."""
    if None in position.weekly_amounts or not position.weekly_amounts:
        return "no_weekly_amount"
    if position.ceiling is None:
        return "weekly_amounts_differ"
    if position.earned > position.ceiling:
        return "over_weekly_limit"
    return None


async def _week_positions(
    session: AsyncSession, scopes: set[tuple[UUID, date]]
) -> dict[tuple[UUID, date], _WeekPosition]:
    """The position of each (driver, pay week), corrections included (A4/R5)."""
    result = {scope: _WeekPosition() for scope in scopes}
    if not scopes:
        return result
    rows = (
        await session.execute(
            counted_calculations({week for _, week in scopes}).where(
                PayoutCalculation.driver_profile_id.in_({driver for driver, _ in scopes})
            )
        )
    ).all()
    positions = await trip_positions(session, (row[0] for row in rows))
    for calculation, _, weekly_amount in rows:
        trip = positions[calculation.trip_session_id]
        for week in trip.weeks:
            position = result.get((calculation.driver_profile_id, week))
            if position is not None:
                position.earned += trip.week_amount(week)
                position.weekly_amounts.add(weekly_amount)
    return result


def _positive_days(amount_by_day: dict) -> dict[date, Decimal]:
    return {
        date.fromisoformat(key): _money(value)
        for key, value in amount_by_day.items()
        if _money(value) > 0
    }


def _by_week(days: dict[date, Decimal]) -> dict[date, Decimal]:
    weeks: dict[date, Decimal] = {}
    for day, amount in days.items():
        week = lagos_week_start(day)
        weeks[week] = weeks.get(week, Decimal("0.00")) + amount
    return weeks


async def _cash_by_week(
    session: AsyncSession, *, driver_profile_id: UUID
) -> dict[date, Decimal] | None:
    """Frozen cash by the pay weeks of its trip's original amounts, never repriced ones.

    Corrections/inconsistent totals charge the whole line on each week the trip
    touches. Missing/malformed allocations cannot authorize another automatic payment.
    """
    rows = (
        await session.execute(
            select(PayoutBatchLine.amount, PayoutCalculation, TripSession)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id)
            .join(TripSession, TripSession.id == EarningsLedgerEntry.trip_session_id)
            .outerjoin(
                PayoutCalculation,
                PayoutCalculation.id == EarningsLedgerEntry.payout_calculation_id,
            )
            .where(
                EarningsLedgerEntry.currency == AUTOMATIC_CURRENCY,
                EarningsLedgerEntry.driver_profile_id == driver_profile_id,
                PayoutBatchLine.status.not_in(
                    (PayoutBatchLineStatus.VOID.value, PayoutBatchLineStatus.FAILED.value)
                ),
            )
        )
    ).all()
    totals: dict[date, Decimal] = {}
    for amount, calculation, trip in rows:
        assert trip.ended_at is not None  # Only an ended trip is priced.
        weeks = dict.fromkeys(lagos_weeks(trip.started_at, trip.ended_at), _money(amount))
        if calculation is not None:
            if (
                calculation.trip_session_id != trip.id
                or calculation.driver_profile_id != driver_profile_id
            ):
                return None
            try:
                days = {
                    date.fromisoformat(day): _money(value)
                    for day, value in calculation.amount_by_day.items()
                }
            except (ValueError, TypeError, InvalidOperation, AttributeError):
                return None
            if not days or any(value < 0 for value in days.values()):
                return None
            if sum(days.values()) == _money(amount):
                weeks = _by_week(days)
        for week, value in weeks.items():
            totals[week] = totals.get(week, Decimal("0.00")) + value
    return totals


# --- the run -----------------------------------------------------------------


@dataclass
class _Exclusions:
    by_reason: dict[str, dict[str, str | int]] = field(default_factory=dict)

    def add(self, reason: str, amount: Decimal) -> None:
        current = self.by_reason.setdefault(reason, {"count": 0, "amount": "0.00"})
        current["count"] = int(current["count"]) + 1
        current["amount"] = f"{_money(current['amount']) + amount:.2f}"


# Why the automatic run leaves an entry Pay would accept. Each reason is
# lasting (the entry is To pay until a person pays it, REQ-346 round 3 A13) or
# nightly (the run's own limits for one night; the entry stays Automatic). The
# To pay list shows the first lasting reason in this order.
TO_PAY_REASONS: tuple[str, ...] = (
    "automatic_paused",
    "new_bank_account",
    "released_earlier",
    "flagged",
    "open_dispute",
    "adjusted",
    "not_weekly_pay",
    "not_naira",
    "weekly_amounts_differ",
    "no_weekly_amount",
    "over_weekly_limit",
)
NIGHTLY_REASONS: tuple[str, ...] = ("run_cap", "cash_position")
# The run's stored exclusion keys that are lasting, by To pay reason.
_LASTING_CLEAN_REASONS = {
    "not_weekly_pay": "not_weekly_pay",
    "adjusted_trip": "adjusted",
    "fraud_flag": "flagged",
    "open_dispute": "open_dispute",
    "new_bank_destination": "new_bank_account",
}


def released_earlier_clause() -> ColumnElement[bool]:
    """The entry (EarningsLedgerEntry rows) was in an automatic payment that was
    released unsent: the run never takes it again."""
    return (
        select(PayoutBatchLine.id)
        .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
        .where(
            PayoutBatchLine.ledger_entry_id == EarningsLedgerEntry.id,
            PayoutBatch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value,
        )
        .correlate(EarningsLedgerEntry)
        .exists()
    )


class _LiveFacts:
    """What the automatic rules read about one entry for the run, read when
    asked, in the order the rules ask (the run locks what it reads)."""

    def __init__(self, session: AsyncSession, settings: Settings, *, lock: bool) -> None:
        self.session, self.settings, self.lock = session, settings, lock

    async def calculation(self, entry: EarningsLedgerEntry) -> PayoutCalculation | None:
        return await self.session.get(PayoutCalculation, entry.payout_calculation_id)

    async def position(self, calculation: PayoutCalculation) -> TripPosition:
        return (await trip_positions(self.session, [calculation]))[calculation.trip_session_id]

    async def other_entry_on_trip(self, entry: EarningsLedgerEntry) -> bool:
        return bool(
            await self.session.scalar(
                select(EarningsLedgerEntry.id)
                .where(
                    EarningsLedgerEntry.trip_session_id == entry.trip_session_id,
                    EarningsLedgerEntry.id != entry.id,
                    EarningsLedgerEntry.status != EarningsLedgerEntryStatus.VOIDED.value,
                )
                .limit(1)
            )
        )

    async def hold_active(self, trip_id: UUID) -> bool:
        return bool(
            await self.session.scalar(
                select(FraudFlag.id)
                .where(FraudFlag.trip_session_id == trip_id, fraud_hold_active_clause())
                .limit(1)
            )
        )

    async def flagged(self, trip_id: UUID) -> bool:
        return bool(
            await self.session.scalar(
                select(FraudFlag.id).where(FraudFlag.trip_session_id == trip_id).limit(1)
            )
        )

    async def open_dispute(self, driver_profile_id: UUID) -> bool:
        dispute = (
            select(FraudDispute.id)
            .where(
                FraudDispute.driver_profile_id == driver_profile_id,
                FraudDispute.status == FraudDisputeStatus.OPEN.value,
            )
            .limit(1)
        )
        return bool(await self.session.scalar(dispute.with_for_update() if self.lock else dispute))

    async def assessment_current(self, trip_id: UUID) -> bool:
        assessment = await load_current_successful_assessment(
            self.session, trip_id=trip_id, settings=self.settings, lock_rows=self.lock
        )
        return assessment.current

    async def authority(self, entry: EarningsLedgerEntry, payee: Payee) -> tuple | None:
        try:
            return await _frozen_payee_authority(self.session, entry, payee)
        except AppError:
            return None

    async def paid_before(self, bank_account_version_id: UUID) -> bool:
        return await bank_account_paid_before(self.session, bank_account_version_id)


@dataclass
class _PreloadedFacts:
    """The facts `_LiveFacts` reads for the run, plus earlier releases and
    week positions, read once for many entries without locks (the To pay count
    and list; see `load_to_pay_facts`)."""

    released: set[UUID]
    calculations: dict[UUID, PayoutCalculation]
    trip_entries: dict[UUID, list[EarningsLedgerEntry]]
    positions: dict[UUID, TripPosition]
    held_trips: set[UUID]
    flagged_trips: set[UUID]
    disputing: set[UUID]
    assessments: dict[UUID, bool]
    authorities: dict[UUID, tuple | None]
    paid_accounts: set[UUID]
    weeks: dict[tuple[UUID, date], _WeekPosition]

    async def released_earlier(self, entry: EarningsLedgerEntry) -> bool:
        return entry.id in self.released

    async def calculation(self, entry: EarningsLedgerEntry) -> PayoutCalculation | None:
        assert entry.payout_calculation_id is not None
        return self.calculations.get(entry.payout_calculation_id)

    async def position(self, calculation: PayoutCalculation) -> TripPosition:
        return self.positions[calculation.trip_session_id]

    async def other_entry_on_trip(self, entry: EarningsLedgerEntry) -> bool:
        assert entry.trip_session_id is not None
        return any(
            other.id != entry.id and other.status != EarningsLedgerEntryStatus.VOIDED.value
            for other in self.trip_entries.get(entry.trip_session_id, [])
        )

    async def hold_active(self, trip_id: UUID) -> bool:
        return trip_id in self.held_trips

    async def flagged(self, trip_id: UUID) -> bool:
        return trip_id in self.flagged_trips

    async def open_dispute(self, driver_profile_id: UUID) -> bool:
        return driver_profile_id in self.disputing

    async def assessment_current(self, trip_id: UUID) -> bool:
        return self.assessments.get(trip_id, False)

    async def authority(self, entry: EarningsLedgerEntry, payee: Payee) -> tuple | None:
        return self.authorities.get(payee.id)

    async def paid_before(self, bank_account_version_id: UUID) -> bool:
        return bank_account_version_id in self.paid_accounts


async def load_to_pay_facts(  # noqa: C901
    session: AsyncSession,
    *,
    entries: list[EarningsLedgerEntry],
    assessments: dict[UUID, bool],
    authorities: dict[UUID, tuple | None],
) -> tuple[_PreloadedFacts, list[EarningsLedgerEntry]]:
    """Everything `to_pay_reason` reads for these entries, in a fixed number
    of reads whatever their number. Also returns every ledger entry on the
    entries' trips (for their money positions)."""
    entry_ids = [entry.id for entry in entries]
    trip_ids = {entry.trip_session_id for entry in entries if entry.trip_session_id}
    drivers = {entry.driver_profile_id for entry in entries}
    released = set(
        await session.scalars(
            select(EarningsLedgerEntry.id).where(
                EarningsLedgerEntry.id.in_(entry_ids), released_earlier_clause()
            )
        )
    )
    calculation_ids = {entry.payout_calculation_id for entry in entries}
    calculations = {
        row.id: row
        for row in await session.scalars(
            select(PayoutCalculation).where(PayoutCalculation.id.in_(calculation_ids - {None}))
        )
    }
    trip_entries: dict[UUID, list[EarningsLedgerEntry]] = {}
    every_entry = list(
        await session.scalars(
            select(EarningsLedgerEntry)
            .where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
            .order_by(EarningsLedgerEntry.id)
        )
    )
    for entry in every_entry:
        assert entry.trip_session_id is not None
        trip_entries.setdefault(entry.trip_session_id, []).append(entry)
    held_trips: set[UUID] = set()
    flagged_trips: set[UUID] = set()
    for trip_id, active in (
        await session.execute(
            select(FraudFlag.trip_session_id, fraud_hold_active_clause()).where(
                FraudFlag.trip_session_id.in_(trip_ids)
            )
        )
    ).tuples():
        flagged_trips.add(trip_id)
        if active:
            held_trips.add(trip_id)
    disputing = set(
        await session.scalars(
            select(FraudDispute.driver_profile_id).where(
                FraudDispute.driver_profile_id.in_(drivers),
                FraudDispute.status == FraudDisputeStatus.OPEN.value,
            )
        )
    )
    account_ids = [authority[1].id for authority in authorities.values() if authority]
    paid_accounts = set(
        await session.scalars(
            select(PayoutBatchLine.bank_account_version_id).where(
                PayoutBatchLine.bank_account_version_id.in_(account_ids),
                PayoutBatchLine.status == PayoutBatchLineStatus.SUCCEEDED.value,
            )
        )
    )
    facts = _PreloadedFacts(
        released=released,
        calculations=calculations,
        trip_entries=trip_entries,
        positions=await trip_positions(session, calculations.values()),
        held_trips=held_trips,
        flagged_trips=flagged_trips,
        disputing=disputing,
        assessments=assessments,
        authorities=authorities,
        paid_accounts=paid_accounts,
        weeks=await _week_positions(
            session,
            {
                (calculation.driver_profile_id, week)
                for calculation in calculations.values()
                for week in _by_week(_positive_days(calculation.amount_by_day or {}))
            },
        ),
    )
    return facts, every_entry


async def to_pay_reason(
    *,
    entry: EarningsLedgerEntry,
    payee: Payee | None,
    paused: bool,
    facts: _PreloadedFacts,
) -> str | None:
    """The lasting reason the automatic run leaves an entry Pay would accept,
    or None when the run would send it (Automatic), over facts preloaded for
    many entries without locks (`load_to_pay_facts`)."""
    if paused:
        return "automatic_paused"
    if entry.currency != AUTOMATIC_CURRENCY:
        return "not_naira"
    if entry.entry_type != EarningsLedgerEntryType.TRIP_PAYOUT.value:
        return "not_weekly_pay"
    if await facts.released_earlier(entry):
        return "released_earlier"
    reason, weeks, _ = await _clean_reason_with(facts, entry=entry, payee=payee)
    if reason is not None:
        return _LASTING_CLEAN_REASONS.get(reason)
    return next(
        (
            week_reason
            for week in sorted(weeks)
            if (week_reason := week_limit_reason(facts.weeks[(entry.driver_profile_id, week)]))
        ),
        None,
    )


async def _clean_reason(
    session: AsyncSession,
    *,
    entry: EarningsLedgerEntry,
    payee: Payee | None,
    settings: Settings,
    lock: bool = True,
) -> tuple[str | None, dict[date, Decimal], tuple | None]:
    """(exclusion reason or None, the entry's pay by week, payee authority).

    The run locks what it reads (`lock`); the To pay list reads without locks."""
    return await _clean_reason_with(
        _LiveFacts(session, settings, lock=lock), entry=entry, payee=payee
    )


async def _clean_reason_with(  # noqa: C901
    facts, *, entry: EarningsLedgerEntry, payee: Payee | None
) -> tuple[str | None, dict[date, Decimal], tuple | None]:
    """The one rule for whether an entry is provably clean, over the facts
    given (read live for the run, preloaded for the To pay read)."""
    if entry.trip_session_id is None or entry.payout_calculation_id is None:
        return "not_weekly_pay", {}, None
    calculation = await facts.calculation(entry)
    if (
        calculation is None
        or calculation.status != PayoutCalculationStatus.CALCULATED.value
        or calculation.trip_session_id != entry.trip_session_id
        or calculation.driver_profile_id != entry.driver_profile_id
    ):
        return "not_weekly_pay", {}, None
    days = _positive_days(calculation.amount_by_day or {})
    weeks = _by_week(days)
    position = await facts.position(calculation)
    if (
        _money(calculation.final_payout) != entry.amount
        or sum(days.values(), Decimal("0.00")) != entry.amount
        or _positive_days(position.amount_by_day) != days
    ):
        return "adjusted_trip", weeks, None
    if await facts.other_entry_on_trip(entry):
        return "adjusted_trip", weeks, None
    if await facts.hold_active(entry.trip_session_id):
        return "fraud_hold", weeks, None
    if await facts.flagged(entry.trip_session_id):
        return "fraud_flag", weeks, None
    if await facts.open_dispute(entry.driver_profile_id):
        return "open_dispute", weeks, None
    if not await facts.assessment_current(entry.trip_session_id):
        return "assessment_not_current", weeks, None
    if payee is None:
        return "payee_unverified", weeks, None
    authority = await facts.authority(entry, payee)
    if authority is None:
        return "payee_unverified", weeks, None
    if not await facts.paid_before(authority[1].id):
        return "new_bank_destination", weeks, None
    return None, weeks, authority


async def bank_account_paid_before(session: AsyncSession, bank_account_version_id: UUID) -> bool:
    """One admin may add and verify a bank account (D29); with no batch approver,
    the first payment to an account stays manual until a person has paid it."""
    return (
        await session.scalar(
            select(PayoutBatchLine.id)
            .where(
                PayoutBatchLine.bank_account_version_id == bank_account_version_id,
                PayoutBatchLine.status == PayoutBatchLineStatus.SUCCEEDED.value,
            )
            .limit(1)
        )
        is not None
    )


async def run_automatic_payouts(  # noqa: C901
    session: AsyncSession,
    *,
    settings: Settings,
    adapter: DisbursementAdapter,
    now: datetime | None = None,
) -> dict[str, object]:
    """One automatic payout pass. The caller commits."""
    now = now or datetime.now(UTC)
    period = period_key_for(now)
    control = await load_control(session, lock="update")
    problem = await actor_integrity_problem(session, control)
    if problem is not None:
        await raise_alert(
            session,
            kind=PayoutAutomaticAlertKind.RUN_FAILED,
            dedupe=(problem, period),
            detail={"reason": problem, "period": period},
        )
        return {"outcome": "actor_invalid", "reason": problem}
    assert control is not None
    if control.paused:
        return {"outcome": "paused"}
    if await session.scalar(
        select(PayoutAutomaticRun.id).where(PayoutAutomaticRun.period_key == period)
    ):
        return {"outcome": "already_ran", "period": period}
    try:
        capabilities = _submission_capabilities(adapter)
    except AppError:
        await raise_alert(
            session,
            kind=PayoutAutomaticAlertKind.RUN_FAILED,
            dedupe=("provider_unavailable", period),
            detail={"reason": "provider_unavailable", "period": period},
        )
        return {"outcome": "provider_unavailable", "period": period}

    earlier_line = (
        select(PayoutBatchLine.id)
        .where(
            PayoutBatchLine.ledger_entry_id == EarningsLedgerEntry.id,
            (PayoutBatchLine.reservation_active.is_(True))
            | (PayoutBatchLine.status == PayoutBatchLineStatus.FAILED.value),
        )
        .correlate(EarningsLedgerEntry)
        .exists()
    )
    other_entry = aliased(EarningsLedgerEntry)
    candidate_query = (
        select(
            EarningsLedgerEntry.id,
            EarningsLedgerEntry.trip_session_id,
            EarningsLedgerEntry.driver_profile_id,
            EarningsLedgerEntry.occurred_at,
        )
        .join(
            PayoutCalculation,
            PayoutCalculation.id == EarningsLedgerEntry.payout_calculation_id,
        )
        .where(
            EarningsLedgerEntry.entry_type == EarningsLedgerEntryType.TRIP_PAYOUT.value,
            EarningsLedgerEntry.status == EarningsLedgerEntryStatus.AVAILABLE.value,
            EarningsLedgerEntry.amount > 0,
            EarningsLedgerEntry.currency == AUTOMATIC_CURRENCY,
            EarningsLedgerEntry.trip_session_id.is_not(None),
            ~earlier_line,
            ~released_earlier_clause(),
            ~exists().where(
                FraudDispute.driver_profile_id == EarningsLedgerEntry.driver_profile_id,
                FraudDispute.status == FraudDisputeStatus.OPEN.value,
            ),
            # Permanently unclean trips never take a scan place (money review
            # #2): any review flag, or any other non-voided entry on the trip.
            ~exists().where(FraudFlag.trip_session_id == EarningsLedgerEntry.trip_session_id),
            ~exists().where(
                other_entry.trip_session_id == EarningsLedgerEntry.trip_session_id,
                other_entry.id != EarningsLedgerEntry.id,
                other_entry.status != EarningsLedgerEntryStatus.VOIDED.value,
            ),
        )
        .order_by(EarningsLedgerEntry.occurred_at, EarningsLedgerEntry.id)
    )
    cursor = None
    if control.candidate_cursor_at is not None and control.candidate_cursor_id is not None:
        cursor = tuple_(EarningsLedgerEntry.occurred_at, EarningsLedgerEntry.id)
        after = candidate_query.where(
            cursor > (control.candidate_cursor_at, control.candidate_cursor_id)
        )
    else:
        after = candidate_query
    stubs = list((await session.execute(after.limit(MAX_ENTRIES_SCANNED_PER_RUN))).all())
    if cursor is not None and len(stubs) < MAX_ENTRIES_SCANNED_PER_RUN:
        before = candidate_query.where(
            cursor <= (control.candidate_cursor_at, control.candidate_cursor_id)
        )
        stubs.extend(
            (await session.execute(before.limit(MAX_ENTRIES_SCANNED_PER_RUN - len(stubs)))).all()
        )
    exclusions = _Exclusions()
    included: list[tuple[EarningsLedgerEntry, tuple]] = []
    next_cursor = (control.candidate_cursor_at, control.candidate_cursor_id)
    if stubs:
        # A dispute may concern another of the driver's trips. The driver keys
        # order every dispute before or after this reservation, and the clean
        # check below rereads disputes after they are held. The claim repeats
        # this at its own authorization boundary.
        await lock_driver_fraud_scopes(session, (stub.driver_profile_id for stub in stubs))
        await lock_fraud_hold_scopes(session, (stub.trip_session_id for stub in stubs))
        for driver_profile_id in sorted({stub.driver_profile_id for stub in stubs}, key=str):
            await lock_driver_money_scope(
                session, driver_profile_id=driver_profile_id, currency=AUTOMATIC_CURRENCY
            )
        entries = {
            entry.id: entry
            for entry in (
                await session.scalars(
                    select(EarningsLedgerEntry)
                    .where(EarningsLedgerEntry.id.in_([stub.id for stub in stubs]))
                    .order_by(EarningsLedgerEntry.id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
        }
        payees = {
            (payee.subject_id, payee.tenant_id): payee
            for payee in (
                await session.scalars(
                    select(Payee)
                    .where(
                        Payee.payee_type == "driver",
                        Payee.subject_id.in_({stub.driver_profile_id for stub in stubs}),
                    )
                    .order_by(Payee.id)
                    .with_for_update()
                )
            ).all()
        }
        positions: dict[tuple[UUID, date], _WeekPosition] = {}
        cash: dict[UUID, dict[date, Decimal]] = {}
        for stub in stubs:
            if len(included) >= MAX_CANDIDATES_PER_RUN:
                break
            next_cursor = (stub.occurred_at, stub.id)
            entry = entries[stub.id]
            if (
                entry.status != EarningsLedgerEntryStatus.AVAILABLE.value
                or entry.entry_type != EarningsLedgerEntryType.TRIP_PAYOUT.value
                or entry.amount <= 0
            ):
                continue
            reason, weeks, authority = await _clean_reason(
                session,
                entry=entry,
                payee=payees.get((entry.driver_profile_id, entry.driver_user_id)),
                settings=settings,
            )
            if reason is None:
                driver_cash = cash.get(entry.driver_profile_id)
                if driver_cash is None:
                    driver_cash = await _cash_by_week(
                        session, driver_profile_id=entry.driver_profile_id
                    )
                    if driver_cash is not None:
                        cash[entry.driver_profile_id] = driver_cash
                if driver_cash is None:
                    exclusions.add("cash_position_unavailable", entry.amount)
                    await raise_alert(
                        session,
                        kind=PayoutAutomaticAlertKind.WEEKLY_LIMIT,
                        dedupe=("cash_position_unavailable", entry.driver_profile_id, period),
                        detail={"reason": "cash_position_unavailable", "period": period},
                        ledger_entry_id=entry.id,
                        driver_profile_id=entry.driver_profile_id,
                        amount=entry.amount,
                    )
                    continue
                for week in sorted(weeks):
                    scope = (entry.driver_profile_id, week)
                    if scope not in positions:
                        positions |= await _week_positions(session, {scope})
                    position = positions[scope]
                    ceiling = position.ceiling
                    week_cash = driver_cash.get(week, Decimal("0.00"))
                    over_cash = ceiling is not None and week_cash + weeks[week] > ceiling
                    limit_reason = week_limit_reason(position)
                    if limit_reason is not None or over_cash:
                        reason = "weekly_limit"
                        await raise_alert(
                            session,
                            kind=PayoutAutomaticAlertKind.WEEKLY_LIMIT,
                            dedupe=(
                                (entry.driver_profile_id, week, position.earned, ceiling)
                                if not over_cash
                                else ("cash", entry.id, week)
                            ),
                            detail={
                                "reason": limit_reason or "over_weekly_limit",
                                "earned": f"{position.earned:.2f}",
                                "ceiling": None if ceiling is None else f"{ceiling:.2f}",
                                "already_paid_or_sending": f"{week_cash:.2f}",
                            },
                            ledger_entry_id=entry.id,
                            driver_profile_id=entry.driver_profile_id,
                            lagos_week_start=week,
                            amount=entry.amount,
                        )
                        break
            if reason is not None:
                exclusions.add(reason, entry.amount)
                continue
            for week, amount in weeks.items():
                cash[entry.driver_profile_id][week] = (
                    cash[entry.driver_profile_id].get(week, Decimal("0.00")) + amount
                )
            included.append((entry, authority))

    by_driver: dict[UUID, list[tuple[EarningsLedgerEntry, tuple]]] = {}
    for entry, authority in included:
        by_driver.setdefault(entry.driver_profile_id, []).append((entry, authority))
    run = PayoutAutomaticRun(
        id=uuid4(),
        period_key=period,
        currency=AUTOMATIC_CURRENCY,
        total_amount=Decimal("0.00"),
        batch_count=0,
        line_count=0,
        exclusions=exclusions.by_reason,
        settings_fingerprint=_settings_fingerprint(),
    )
    batches: list[tuple[PayoutBatch, list[PayoutBatchLine]]] = []
    try:
        async with session.begin_nested():
            session.add(run)
            await session.flush()
            for driver_profile_id in sorted(by_driver, key=str):
                batch = PayoutBatch(
                    id=uuid4(),
                    status=PayoutBatchStatus.RESERVED.value,
                    currency=AUTOMATIC_CURRENCY,
                    created_by_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
                    approval_mode=PayoutBatchApprovalMode.AUTOMATIC.value,
                    automatic_run_id=run.id,
                    approved_at=now,
                )
                lines = []
                for entry, authority in sorted(
                    by_driver[driver_profile_id], key=lambda item: str(item[0].id)
                ):
                    # _clean_reason excludes entries without a trip before inclusion.
                    position = await trip_money_position(
                        session,
                        trip_session_id=type_cast(UUID, entry.trip_session_id),
                        currency=entry.currency,
                    )
                    payable = min(entry.amount, position.batch_payable)
                    if payable <= 0:
                        continue
                    amount = await allocate_payout_recovery(
                        session,
                        entry=entry,
                        payable=payable,
                        request_id=run.id,
                        automatic_run_id=run.id,
                    )
                    if amount == 0:
                        continue
                    lines.append(
                        build_frozen_payout_line(
                            batch_id=batch.id,
                            entry=entry,
                            payee_version=authority[0],
                            account_version=authority[1],
                            amount=amount,
                        )
                    )
                if not lines:
                    continue
                freeze_batch_instruction_set(batch, lines)
                session.add(batch)
                await session.flush()
                session.add_all(lines)
                await session.flush()
                for line in lines:
                    session.add(
                        PayoutSubmissionIntent(
                            payout_batch_line_id=line.id,
                            provider_name=capabilities.provider_name,
                            idempotency_key=line.idempotency_key,
                            instruction=dict(line.instruction),
                            instruction_fingerprint=line.instruction_fingerprint,
                            requested_by_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
                        )
                    )
                await session.flush()
                batches.append((batch, lines))
            run.total_amount = sum((batch.total_amount for batch, _ in batches), Decimal("0.00"))
            run.batch_count = len(batches)
            run.line_count = sum(len(lines) for _, lines in batches)
    except IntegrityError as exc:
        if integrity_constraint_name(exc) not in {
            "uq_payout_batch_lines_active_ledger_entry",
            "uq_payout_automatic_runs_period_key",
        }:
            raise
        return {"outcome": "conflict", "period": period}
    control.candidate_cursor_at, control.candidate_cursor_id = next_cursor
    for batch, lines in batches:
        await create_audit_event(
            session,
            actor_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
            action="system.payout_batch.automatically_approved",
            entity_type="payout_batch",
            entity_id=str(batch.id),
            metadata={
                "automatic_run_id": str(run.id),
                "period": period,
                "line_count": len(lines),
                "currency": batch.currency,
                "total_amount": f"{batch.total_amount:.2f}",
            },
        )
    await create_audit_event(
        session,
        actor_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
        action="system.payout_automatic_run.completed",
        entity_type="payout_automatic_run",
        entity_id=str(run.id),
        metadata={
            "period": period,
            "batch_count": run.batch_count,
            "line_count": run.line_count,
            "total_amount": f"{run.total_amount:.2f}",
            "exclusions": exclusions.by_reason,
            "settings_fingerprint": run.settings_fingerprint,
        },
    )
    return {
        "outcome": "completed",
        "period": period,
        "run_id": str(run.id),
        "batch_count": run.batch_count,
        "line_count": run.line_count,
        "total_amount": f"{run.total_amount:.2f}",
    }


async def automatic_final_clean_authority(
    session: AsyncSession,
    *,
    batch: PayoutBatch,
    trip_ids: tuple[UUID, ...],
    driver_profile_ids: tuple[UUID, ...],
) -> dict[str, object]:
    """Extra final-gate checks for an automatic SUBMIT (A10). Callers hold the locks."""
    if await session.scalar(
        select(FraudFlag.id).where(FraudFlag.trip_session_id.in_(trip_ids)).limit(1)
    ):
        raise _error(
            "PAYOUT_AUTOMATIC_NOT_CLEAN",
            "A trip in this automatic payout now has a review flag",
        )
    if await session.scalar(
        select(FraudDispute.id)
        .where(
            FraudDispute.driver_profile_id.in_(driver_profile_ids),
            FraudDispute.status == FraudDisputeStatus.OPEN.value,
        )
        .limit(1)
        .with_for_update()
    ):
        raise _error(
            "PAYOUT_AUTOMATIC_NOT_CLEAN",
            "A driver in this automatic payout has an open dispute",
        )
    return {
        "approval_mode": PayoutBatchApprovalMode.AUTOMATIC.value,
        "automatic_run_id": str(batch.automatic_run_id),
        "automatic_clean_check": "no_flag_no_open_dispute_v1",
    }


# --- Finance actions -----------------------------------------------------------


def _reason(value: str) -> str:
    reason = value.strip()
    if not REASON_MIN <= len(reason) <= REASON_MAX:
        raise _error(
            "PAYOUT_AUTOMATIC_REASON_INVALID",
            "Give a reason between 3 and 500 characters",
            status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    return reason


async def _locked_control(session: AsyncSession) -> PayoutAutomaticControl:
    control = await load_control(session, lock="update")
    if control is None:
        raise _error(
            "PAYOUT_AUTOMATIC_NOT_INSTALLED",
            "Automatic payouts are not installed on this database",
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    return control


async def set_automatic_payouts_paused(
    session: AsyncSession, *, paused: bool, reason: str, actor_user_id: UUID
) -> PayoutAutomaticControl:
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_AUTOMATIC)
    reason = _reason(reason)
    control = await _locked_control(session)
    if control.paused == paused:
        raise _error(
            "PAYOUT_AUTOMATIC_ALREADY_PAUSED" if paused else "PAYOUT_AUTOMATIC_NOT_PAUSED",
            "Automatic payouts are already paused"
            if paused
            else "Automatic payouts are not paused",
        )
    before = {
        "paused": control.paused,
        "reason": control.reason,
        "changed_by_user_id": str(control.changed_by_user_id)
        if control.changed_by_user_id
        else None,
        "changed_at": control.changed_at.isoformat() if control.changed_at else None,
    }
    changed_at = datetime.now(UTC)
    control.paused = paused
    control.reason = reason
    control.changed_by_user_id = actor_user_id
    control.changed_at = changed_at
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_automatic.paused" if paused else "admin.payout_automatic.resumed",
        entity_type="payout_automatic_control",
        entity_id=str(control.id),
        metadata={
            "before": before,
            "after": {"paused": paused, "reason": reason, "changed_at": changed_at.isoformat()},
            "reason": reason,
        },
    )
    await create_active_admin_notices(
        session,
        type_key=NotificationType.PAYOUT_AUTOMATIC_PAUSED
        if paused
        else NotificationType.PAYOUT_AUTOMATIC_RESUMED,
        event_key=f"payout-automatic-switch:v1:{changed_at.isoformat()}",
        payload={"paused": str(paused).lower()},
        department=StaffDepartment.FINANCE,
        exclude_user_id=actor_user_id,
    )
    return control


async def _unsent_intent_rows(session: AsyncSession) -> list[tuple[UUID, UUID]]:
    """(batch_id, intent_id) for automatic intents never tried with the provider."""
    return [
        (row.batch_id, row.id)
        for row in (
            await session.execute(
                select(PayoutBatchLine.batch_id, PayoutSubmissionIntent.id)
                .join(
                    PayoutSubmissionIntent,
                    PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id,
                )
                .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
                .where(
                    PayoutBatch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value,
                    PayoutBatchLine.status == PayoutBatchLineStatus.RESERVED.value,
                    PayoutSubmissionIntent.state == PayoutSubmissionIntentState.PENDING.value,
                    ~exists().where(PayoutSubmissionAttempt.intent_id == PayoutSubmissionIntent.id),
                )
                .order_by(PayoutBatchLine.batch_id, PayoutSubmissionIntent.id)
            )
        ).all()
    ]


async def release_unsent_automatic_payments(
    session: AsyncSession, *, reason: str, actor_user_id: UUID
) -> dict[str, object]:
    """Move never-tried automatic payments back to the reasoned manual path (A8/R3)."""
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_AUTOMATIC)
    reason = _reason(reason)
    control = await _locked_control(session)
    if not control.paused:
        raise _error(
            "PAYOUT_AUTOMATIC_RELEASE_REQUIRES_PAUSE",
            "Pause automatic payouts before moving unsent payments to manual review",
        )
    rows = await _unsent_intent_rows(session)
    batch_ids = sorted({batch_id for batch_id, _ in rows}, key=str)
    if batch_ids:
        trip_ids = tuple(
            await session.scalars(
                select(EarningsLedgerEntry.trip_session_id)
                .join(PayoutBatchLine, PayoutBatchLine.ledger_entry_id == EarningsLedgerEntry.id)
                .where(
                    PayoutBatchLine.batch_id.in_(batch_ids),
                    EarningsLedgerEntry.trip_session_id.is_not(None),
                )
                .distinct()
            )
        )
        await lock_fraud_hold_scopes(session, trip_ids)
    released_at = datetime.now(UTC)
    released = 0
    released_amount = Decimal("0.00")
    for batch_id in batch_ids:
        batch, lines = await _locked_batch_with_lines(session, batch_id)
        intents = {
            intent.payout_batch_line_id: intent
            for intent in (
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
        }
        released_lines: list[str] = []
        for line in lines:
            intent = intents.get(line.id)
            if intent is None or await session.scalar(
                select(PayoutSubmissionAttempt.id)
                .where(PayoutSubmissionAttempt.intent_id == intent.id)
                .limit(1)
            ):
                continue
            if _cancel_uncalled_line(line, intent, cancelled_at=released_at):
                released_lines.append(str(line.id))
                released_amount += line.amount
        if not released_lines:
            continue
        batch.status = _derive_batch_status(lines).value
        await session.flush()
        released += len(released_lines)
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="admin.payout_automatic.released_to_manual",
            entity_type="payout_batch",
            entity_id=str(batch.id),
            metadata={"reason": reason, "line_ids": released_lines},
        )
    return {"released_count": released, "released_amount": released_amount}


async def resolve_automatic_payout_alert(
    session: AsyncSession, *, alert_id: UUID, note: str, actor_user_id: UUID
) -> PayoutAutomaticAlert:
    held = await require_active_admin(session, actor_user_id, capability=Capability.STAFF_READ)
    note = _reason(note)
    alert = await session.scalar(
        select(PayoutAutomaticAlert).where(PayoutAutomaticAlert.id == alert_id).with_for_update()
    )
    if alert is None:
        raise _error(
            "PAYOUT_AUTOMATIC_ALERT_NOT_FOUND", "Alert was not found", status.HTTP_404_NOT_FOUND
        )
    # REQ-346 M6: the alert's owner decides who may follow it up.
    capability = alert_capability(alert.kind, (alert.detail or {}).get("check"))
    if capability not in held:
        raise department_refusal((capability,))
    if alert.resolved_at is not None:
        raise _error("PAYOUT_AUTOMATIC_ALERT_RESOLVED", "This alert is already followed up")
    if alert.kind == PayoutAutomaticAlertKind.UNPRICED_TRIP.value:
        raise _error(
            "PAYOUT_AUTOMATIC_ALERT_CLOSES_ITSELF",
            "This alert closes by itself once the trip's pay is worked out",
        )
    await close_alert(session, alert, actor_user_id=actor_user_id, note=note)
    return alert


# --- read models ----------------------------------------------------------------


def _page(limit: int, offset: int) -> None:
    if not 1 <= limit <= 100 or offset < 0:
        raise _error(
            "PAYOUT_PAGE_INVALID",
            "Choose a valid result page",
            status.HTTP_422_UNPROCESSABLE_CONTENT,
        )


async def automatic_payout_status(
    session: AsyncSession,
    *,
    adapter: DisbursementAdapter,
    alert_owners: frozenset[StaffDepartment],
) -> dict[str, object]:
    """`alert_owners`: the departments whose open alerts are counted, the same
    owner rule as the alert list and work sources (REQ-346 R4)."""
    control = await load_control(session)
    problem = await actor_integrity_problem(session, control)
    changed_by = (
        await session.get(User, control.changed_by_user_id)
        if control is not None and control.changed_by_user_id
        else None
    )
    try:
        _submission_capabilities(adapter)
        provider_ready = True
    except AppError:
        provider_ready = False
    last_run = await session.scalar(
        select(PayoutAutomaticRun).order_by(PayoutAutomaticRun.created_at.desc()).limit(1)
    )
    open_alerts = int(
        await session.scalar(
            select(func.count(PayoutAutomaticAlert.id)).where(
                PayoutAutomaticAlert.resolved_at.is_(None),
                PayoutAutomaticAlert.kind != PayoutAutomaticAlertKind.FAILED_PAYMENT.value,
                alert_department_expression().in_([owner.value for owner in alert_owners]),
            )
        )
        or 0
    )
    paused = bool(control and control.paused)
    return {
        "frequency": "daily",
        "currency": AUTOMATIC_CURRENCY,
        "paused": paused,
        "pause_reason": control.reason if control else None,
        "pause_changed_by_name": changed_by.full_name if changed_by else None,
        "pause_changed_at": control.changed_at if control else None,
        "identity_ready": problem is None,
        "provider_ready": provider_ready,
        "runnable": not paused and problem is None and provider_ready,
        "last_run": None
        if last_run is None
        else {
            "id": last_run.id,
            "period_key": last_run.period_key,
            "created_at": last_run.created_at,
            "batch_count": last_run.batch_count,
            "line_count": last_run.line_count,
            "total_amount": last_run.total_amount,
        },
        "open_alert_count": open_alerts,
        "unsent_count": len(await _unsent_intent_rows(session)),
    }


def alert_department_expression() -> ColumnElement[str]:
    """SQL twin of `alert_department`: the department that owns each alert."""
    check = PayoutAutomaticAlert.detail["check"].as_string()
    return case(
        (
            PayoutAutomaticAlert.kind.in_(
                [
                    kind.value
                    for kind in PayoutAutomaticAlertKind
                    if alert_department(kind.value, None) is StaffDepartment.FINANCE
                ]
            ),
            StaffDepartment.FINANCE.value,
        ),
        (
            and_(
                PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.BUSINESS_HEALTH.value,
                check.in_(sorted(HEALTH_CHECKS_BY_DEPARTMENT[StaffDepartment.FINANCE])),
            ),
            StaffDepartment.FINANCE.value,
        ),
        (
            and_(
                PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.BUSINESS_HEALTH.value,
                check.in_(sorted(HEALTH_CHECKS_BY_DEPARTMENT[StaffDepartment.OPERATIONS])),
            ),
            StaffDepartment.OPERATIONS.value,
        ),
        else_=StaffDepartment.SUPER_ADMIN.value,
    )


def _alert_list(alert: PayoutAutomaticAlert) -> str | None:
    """The staff list an alert opens (REQ-346 round 2): trips not reporting."""

    detail = alert.detail if isinstance(alert.detail, dict) else {}
    if (
        alert.kind == PayoutAutomaticAlertKind.BUSINESS_HEALTH.value
        and detail.get("check") == "stale_trips"
    ):
        return "trips_not_reporting"
    return None


async def list_automatic_payout_alerts(
    session: AsyncSession,
    *,
    alert_status: str,
    limit: int = 25,
    offset: int = 0,
    alert_id: UUID | None = None,
    oldest_first: bool = False,
    owners: frozenset[StaffDepartment] | None = None,
) -> dict[str, object]:
    """`owners` limits rows to alerts those departments own (REQ-346 R4). A
    failed payment is listed once, in Problems' failed payments, never as an
    alert (REQ-346 round 3 F10); `alert_id` still reads any alert."""
    _page(limit, offset)
    query = select(PayoutAutomaticAlert)
    if alert_id is None:
        query = query.where(
            PayoutAutomaticAlert.kind != PayoutAutomaticAlertKind.FAILED_PAYMENT.value
        )
    if owners is not None:
        query = query.where(alert_department_expression().in_([o.value for o in owners]))
    if alert_id is not None:
        query = query.where(PayoutAutomaticAlert.id == alert_id)
    if alert_status == "open":
        query = query.where(PayoutAutomaticAlert.resolved_at.is_(None))
    elif alert_status == "resolved":
        query = query.where(PayoutAutomaticAlert.resolved_at.is_not(None))
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    driver = aliased(User)
    resolver = aliased(User)
    from app.models.driver import DriverProfile

    rows = (
        await session.execute(
            select(
                PayoutAutomaticAlert,
                driver.full_name,
                resolver.full_name,
                PayoutBatchLine.amount,
                PayoutBatchLine.currency,
                PayoutBatchLine.batch_id,
            )
            .select_from(PayoutAutomaticAlert)
            .outerjoin(
                PayoutBatchLine,
                and_(
                    PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.SUBMISSION_BLOCKED.value,
                    PayoutBatchLine.id == PayoutAutomaticAlert.line_id,
                ),
            )
            .outerjoin(
                EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id
            )
            .outerjoin(
                DriverProfile,
                DriverProfile.id
                == func.coalesce(
                    PayoutAutomaticAlert.driver_profile_id, EarningsLedgerEntry.driver_profile_id
                ),
            )
            .outerjoin(driver, driver.id == DriverProfile.user_id)
            .outerjoin(resolver, resolver.id == PayoutAutomaticAlert.resolved_by_user_id)
            .where(PayoutAutomaticAlert.id.in_(query.with_only_columns(PayoutAutomaticAlert.id)))
            .order_by(
                PayoutAutomaticAlert.created_at.asc()
                if oldest_first
                else PayoutAutomaticAlert.created_at.desc(),
                PayoutAutomaticAlert.id.desc(),
            )
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return {
        "items": [
            {
                "id": alert.id,
                "kind": alert.kind,
                "created_at": alert.created_at,
                "driver_name": driver_name,
                "lagos_week_start": alert.lagos_week_start,
                "amount": alert.amount if alert.amount is not None else line_amount,
                "currency": alert.currency if alert.currency is not None else line_currency,
                "batch_id": alert.batch_id if alert.batch_id is not None else line_batch_id,
                "line_id": alert.line_id,
                "detail": alert.detail,
                "resolved_at": alert.resolved_at,
                "resolved_by_name": resolver_name,
                "resolution_note": alert.resolution_note,
                "list": _alert_list(alert),
            }
            for alert, driver_name, resolver_name, line_amount, line_currency, line_batch_id in rows
        ],
        "total": total,
        "limit": limit,
        "offset": offset,
    }


async def automatic_reconciliation_day(
    session: AsyncSession, *, day: date, limit: int = 25, offset: int = 0
) -> dict[str, object]:
    """The Finance Officer's daily view of automatic payouts (A12). Read-only."""
    _page(limit, offset)
    start, end = lagos_day_utc_range(day)
    runs = (
        await session.scalars(
            select(PayoutAutomaticRun)
            .where(PayoutAutomaticRun.created_at >= start, PayoutAutomaticRun.created_at < end)
            .order_by(PayoutAutomaticRun.created_at)
        )
    ).all()
    day_batches = select(PayoutBatch.id).where(
        PayoutBatch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value,
        PayoutBatch.created_at >= start,
        PayoutBatch.created_at < end,
    )
    rows = (
        await session.execute(
            select(PayoutBatchLine.status, PayoutSubmissionIntent.state, PayoutBatchLine.amount)
            .outerjoin(
                PayoutSubmissionIntent,
                PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id,
            )
            .where(PayoutBatchLine.batch_id.in_(day_batches))
        )
    ).all()
    outcomes: dict[str, dict[str, object]] = {}
    for line_status, intent_state, amount in rows:
        outcome = _outcome(line_status, intent_state)
        current = outcomes.setdefault(outcome, {"count": 0, "amount": Decimal("0.00")})
        current["count"] = int(current["count"]) + 1
        current["amount"] = _money(current["amount"]) + _money(amount)
    automatic_lines = (
        select(PayoutBatchLine.id)
        .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
        .where(PayoutBatch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value)
    )
    evidence_rows = (
        await session.execute(
            select(
                PayoutLineReconciliationEvent.outcome,
                PayoutLineReconciliationEvent.applied,
                func.count(PayoutLineReconciliationEvent.id),
            )
            .where(
                PayoutLineReconciliationEvent.line_id.in_(automatic_lines),
                PayoutLineReconciliationEvent.created_at >= start,
                PayoutLineReconciliationEvent.created_at < end,
            )
            .group_by(PayoutLineReconciliationEvent.outcome, PayoutLineReconciliationEvent.applied)
        )
    ).all()
    alerts_raised = (
        await session.execute(
            select(PayoutAutomaticAlert.kind, func.count(PayoutAutomaticAlert.id))
            .where(PayoutAutomaticAlert.created_at >= start, PayoutAutomaticAlert.created_at < end)
            .group_by(PayoutAutomaticAlert.kind)
        )
    ).all()
    awaiting_provider = int(
        await session.scalar(
            select(func.count(PayoutBatchLine.id)).where(
                PayoutBatchLine.batch_id.in_(day_batches),
                PayoutBatchLine.status == PayoutBatchLineStatus.SUBMITTED.value,
            )
        )
        or 0
    )
    kept_manual: dict[str, dict[str, object]] = {}
    for run in runs:
        for reason, value in (run.exclusions or {}).items():
            current = kept_manual.setdefault(reason, {"count": 0, "amount": Decimal("0.00")})
            current["count"] = int(current["count"]) + int(value.get("count", 0))
            current["amount"] = _money(current["amount"]) + _money(value.get("amount", "0"))
    total_lines = len(rows)
    driver = aliased(User)
    line_rows = (
        await session.execute(
            select(PayoutBatchLine, PayoutSubmissionIntent.state, driver.full_name)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id)
            .join(driver, driver.id == EarningsLedgerEntry.driver_user_id)
            .outerjoin(
                PayoutSubmissionIntent,
                PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id,
            )
            .where(PayoutBatchLine.batch_id.in_(day_batches))
            .order_by(PayoutBatchLine.created_at, PayoutBatchLine.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return {
        "day": day,
        "runs": [
            {
                "id": run.id,
                "period_key": run.period_key,
                "created_at": run.created_at,
                "batch_count": run.batch_count,
                "line_count": run.line_count,
                "total_amount": run.total_amount,
            }
            for run in runs
        ],
        "outcomes": [
            {"outcome": key, "count": value["count"], "amount": value["amount"]}
            for key, value in sorted(outcomes.items())
        ],
        "provider_evidence": [
            {"outcome": outcome, "applied": applied, "count": count}
            for outcome, applied, count in sorted(evidence_rows, key=lambda row: (row[0], row[1]))
        ],
        "awaiting_provider_count": awaiting_provider,
        "alerts_raised": [{"kind": kind, "count": count} for kind, count in sorted(alerts_raised)],
        "kept_for_manual_review": [
            {"reason": key, "count": value["count"], "amount": value["amount"]}
            for key, value in sorted(kept_manual.items())
        ],
        "lines": [
            {
                "id": line.id,
                "batch_id": line.batch_id,
                "driver_name": driver_name,
                "amount": line.amount,
                "currency": line.currency,
                "outcome": _outcome(line.status, intent_state),
                "provider_transfer_reference": line.provider_transfer_reference,
                "last_provider_evidence_at": line.last_provider_evidence_at,
            }
            for line, intent_state, driver_name in line_rows
        ],
        "total": total_lines,
        "limit": limit,
        "offset": offset,
    }
