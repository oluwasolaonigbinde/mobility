"""Automatic payout approval with safeguards (D39(c), Batch C; weekly since D231).

Cardvert prepares, approves and queues one transfer per driver and payee for the pay of
ended weeks that is provably clean, without a person; the submission sweep, provider evidence
and recovery paths then take over. Anything else stays with Finance, which can pause
the run at any time. `payout_selection` decides what is clean and ready.

Lock order: control row, then the order in `fraud_holds`. The system actor is read
without a lock; pause/resume lock the acting admin before the control row.
"""

import hashlib
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import ColumnElement, Select, Text, and_, case, cast, exists, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased
from starlette import status

from app.adapters.disbursement import DisbursementAdapter
from app.core import clock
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
    PayoutLineEntry,
    PayoutSubmissionAttempt,
    PayoutSubmissionIntent,
    PayoutSubmissionIntentState,
    PayoutSubmissionObservation,
    PayoutVoidReason,
)
from app.models.driver import DriverProfile
from app.models.notification import NotificationType
from app.models.payout import EarningsLedgerEntry
from app.models.trip import TripSession, TripSessionStatus
from app.models.user import User, UserRole, UserStatus
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.disbursements import (
    _submission_capabilities,
    failed_payments_waiting,
    queue_driver_payments,
)
from app.services.fraud_holds import lock_driver_fraud_scopes, lock_fraud_hold_scopes
from app.services.notifications import create_active_admin_notices
from app.services.payout_balances import ZERO
from app.services.payout_lines import lock_batches, void_lines
from app.services.payout_selection import (
    AUTOMATIC_CURRENCY,
    DriverPay,
    last_ended_week,
    lock_ready_driver_pay,
    pay_awaits_release,
    ready_driver_pay,
    trip_pay_week,
)
from app.services.payouts.common import lagos_day_for, trip_can_still_earn
from app.services.unexpected_errors import report_unexpected

CONTROL_ID = 1
REASON_MIN, REASON_MAX = 3, 500


def _error(code: str, message: str, http_status: int = status.HTTP_409_CONFLICT) -> AppError:
    return AppError(code, message, status_code=http_status)


def _key(*parts: object) -> str:
    return hashlib.sha256(":".join(str(part) for part in parts).encode()).hexdigest()


# --- settings, switch and system actor ---------------------------------------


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
    """Tell Finance about each trip whose pay is not worked out a day after it was
    sealed, or not released a day after it was due without a hold: its driver's week was
    sent without it (D231). Closed when neither is waiting any more."""
    a_day_ago = now - timedelta(hours=24)
    unpriced = and_(
        TripSession.status == TripSessionStatus.SEALED.value,
        TripSession.sealed_at <= a_day_ago,
        trip_can_still_earn(),
    )
    alerts = (
        select(PayoutAutomaticAlert)
        .join(
            TripSession,
            cast(TripSession.id, Text)
            == PayoutAutomaticAlert.detail["trip_session_id"].as_string(),
        )
        .where(
            PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.UNPRICED_TRIP.value,
            PayoutAutomaticAlert.resolved_at.is_(None),
        )
    )
    already_open = {
        (alert.detail or {})["trip_session_id"] for alert in await session.scalars(alerts)
    }
    waiting = (
        await session.execute(
            select(TripSession, unpriced)
            .where(or_(unpriced, pay_awaits_release(a_day_ago)))
            .order_by(TripSession.sealed_at, TripSession.id)
        )
    ).tuples()
    created = 0
    for trip, is_unpriced in waiting:
        if str(trip.id) in already_open:
            continue
        created += bool(
            await raise_alert(
                session,
                kind=PayoutAutomaticAlertKind.UNPRICED_TRIP,
                dedupe=(trip.id, lagos_day_for(now)),
                detail={
                    "trip_session_id": str(trip.id),
                    "trip_started_at": trip.started_at.isoformat(),
                    "waiting_for": "pay" if is_unpriced else "release",
                },
                driver_profile_id=trip.driver_profile_id,
            )
        )
    settled = await session.scalars(
        alerts.where(~trip_can_still_earn(), ~pay_awaits_release(now)).with_for_update(
            of=PayoutAutomaticAlert
        )
    )
    for alert in settled:
        await close_alert(
            session,
            alert,
            actor_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
            note="No longer waiting",
        )
    return created


async def _scan_failed_payments(session: AsyncSession, *, limit: int) -> int:
    """One alert per failed automatic payment still waiting for Finance, closed once its
    pay went into a later payment or is no longer owed."""
    waiting = await failed_payments_waiting(session)
    created = 0
    for line in await session.scalars(
        select(PayoutBatchLine)
        .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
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
    ):
        created += bool(
            await raise_alert(
                session,
                kind=PayoutAutomaticAlertKind.FAILED_PAYMENT,
                dedupe=(line.id,),
                detail={"provider_transfer_reference": line.provider_transfer_reference},
                batch_id=line.batch_id,
                line_id=line.id,
                driver_profile_id=line.driver_profile_id,
                amount=line.amount,
            )
        )
    for alert in await session.scalars(
        select(PayoutAutomaticAlert)
        .where(
            PayoutAutomaticAlert.kind == PayoutAutomaticAlertKind.FAILED_PAYMENT.value,
            PayoutAutomaticAlert.resolved_at.is_(None),
            PayoutAutomaticAlert.line_id.not_in(waiting),
        )
        .with_for_update()
    ):
        await close_alert(
            session,
            alert,
            actor_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
            note="No longer waiting",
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
    created = await _scan_failed_payments(session, limit=limit)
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


# --- the run -----------------------------------------------------------------


async def run_blocker(
    session: AsyncSession, *, adapter: DisbursementAdapter, now: datetime
) -> str | None:
    """Why the run pays nobody now. Finance is told once a day, except about a Pause."""
    control = await load_control(session)
    reason = await actor_integrity_problem(session, control)
    if reason is None:
        if control is not None and control.paused:
            return "paused"
        try:
            _submission_capabilities(adapter)
            return None
        except AppError:
            reason = "provider_unavailable"
    day = lagos_day_for(now).isoformat()
    await raise_alert(
        session,
        kind=PayoutAutomaticAlertKind.RUN_FAILED,
        dedupe=(reason, day),
        detail={"reason": reason, "day": day},
    )
    return reason


async def _raise_weekly_limit_alerts(session: AsyncSession, ready: list[DriverPay]) -> None:
    for item in (item for pay in ready for item in pay.entries):
        limit = item.limit
        if limit is None:
            continue
        driver_id = item.entry.driver_profile_id
        if limit.week is None:
            dedupe = (limit.reason, driver_id, trip_pay_week(item.trip))
        elif limit.ceiling is not None and limit.earned <= limit.ceiling:
            dedupe = ("cash", item.entry.id, limit.week)
        else:
            dedupe = (driver_id, limit.week, limit.earned, limit.ceiling)
        await raise_alert(
            session,
            kind=PayoutAutomaticAlertKind.WEEKLY_LIMIT,
            dedupe=dedupe,
            detail={
                "reason": limit.reason,
                "earned": f"{limit.earned:.2f}",
                "ceiling": None if limit.ceiling is None else f"{limit.ceiling:.2f}",
                "already_paid_or_sending": f"{limit.cash:.2f}",
            },
            ledger_entry_id=item.entry.id,
            driver_profile_id=driver_id,
            lagos_week_start=limit.week,
            amount=item.amount,
        )


def _clean_part(ready: list[DriverPay]) -> list[DriverPay]:
    """What the run may send of each driver's pay."""
    clean = []
    for pay in ready:
        entries = tuple(item for item in pay.entries if item.reason is None)
        if entries:
            clean.append(replace(pay, entries=entries))
    return clean


async def _payees_sent(session: AsyncSession, week: date) -> set[tuple[UUID, UUID]]:
    """The (driver, payee id)s whose week the run already filled. A failed payment fills
    it too: a person sends that pay again."""
    rows = await session.execute(
        select(PayoutBatchLine.driver_profile_id, PayoutBatchLine.payee_id).where(
            PayoutBatchLine.lagos_week_start == week,
            PayoutBatchLine.status != PayoutBatchLineStatus.VOID.value,
        )
    )
    return set(rows.tuples())


async def _pay_driver_automatically(
    session: AsyncSession,
    *,
    driver_id: UUID,
    run_id: UUID,
    provider_name: str,
    settings: Settings,
    now: datetime,
) -> None:
    """One driver's transfers for the last ended week, one to each payee, with everything
    checked again under the locks. The caller commits."""
    if await automatic_submission_blocker(session) is not None:
        return
    await lock_driver_fraud_scopes(session, (driver_id,))
    week = last_ended_week(now)
    clean = _clean_part(
        await lock_ready_driver_pay(
            session,
            (driver_id,),
            now=now,
            settings=settings,
            leave_out=await _payees_sent(session, week),
        )
    )
    if not clean:
        return
    run = await session.get(PayoutAutomaticRun, run_id)
    if run is None:
        run = PayoutAutomaticRun(
            id=run_id,
            lagos_week_start=week,
            currency=AUTOMATIC_CURRENCY,
            total_amount=ZERO,
            line_count=0,
        )
        session.add(run)
        await session.flush()
    batch = PayoutBatch(
        id=uuid4(),
        status=PayoutBatchStatus.RESERVED.value,
        currency=AUTOMATIC_CURRENCY,
        created_by_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
        approval_mode=PayoutBatchApprovalMode.AUTOMATIC.value,
        automatic_run_id=run_id,
        approved_at=now,
    )
    lines = await queue_driver_payments(
        session, batch=batch, pays=clean, provider_name=provider_name, lagos_week_start=week
    )
    if not lines:
        return
    run.line_count += len(lines)
    run.total_amount += batch.total_amount
    await create_audit_event(
        session,
        actor_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
        action="system.payout_batch.automatically_approved",
        entity_type="payout_batch",
        entity_id=str(batch.id),
        metadata={
            "automatic_run_id": str(run_id),
            "lagos_week_start": week.isoformat(),
            "currency": batch.currency,
            "total_amount": f"{batch.total_amount:.2f}",
        },
    )


async def run_automatic_payouts(
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    settings: Settings,
    adapter: DisbursementAdapter,
    now: datetime | None = None,
) -> dict[str, object]:
    """Send every ready driver's clean pay of the ended weeks, one transaction per driver
    and in it one transfer per payee (D231, D235). Safe to run at any time and again after
    a crash: a payee whose week is filled is left alone, and one driver's error stops no
    other."""
    now = now or clock.now()
    async with sessionmaker() as session:
        blocker = await run_blocker(session, adapter=adapter, now=now)
        drivers: list[UUID] = []
        if blocker is None:
            sent = await _payees_sent(session, last_ended_week(now))
            ready = await ready_driver_pay(session, now=now, settings=settings, leave_out=sent)
            await _raise_weekly_limit_alerts(session, ready)
            drivers = list(dict.fromkeys(pay.driver_profile_id for pay in _clean_part(ready)))
        await session.commit()
    if blocker is not None:
        return {"outcome": blocker}
    run_id = uuid4()
    failed = 0
    for driver_id in drivers:
        try:
            async with sessionmaker() as session:
                await _pay_driver_automatically(
                    session,
                    driver_id=driver_id,
                    run_id=run_id,
                    provider_name=adapter.capabilities.provider_name,
                    settings=settings,
                    now=now,
                )
                await session.commit()
        except Exception as exc:
            failed += 1
            report_unexpected(exc, expected_codes=frozenset())
    async with sessionmaker() as session:
        run = await session.get(PayoutAutomaticRun, run_id)
    return {
        "outcome": "completed",
        "run_id": str(run.id) if run else None,
        "line_count": run.line_count if run else 0,
        "total_amount": f"{run.total_amount if run else ZERO:.2f}",
        "failed_drivers": failed,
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


def _unsent_automatic_lines() -> Select[tuple[PayoutBatchLine]]:
    """Automatic payments never tried with the provider."""
    return (
        select(PayoutBatchLine)
        .join(
            PayoutSubmissionIntent,
            PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id,
        )
        .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
        .where(
            PayoutBatch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value,
            PayoutBatchLine.status == PayoutBatchLineStatus.RESERVED.value,
            ~exists().where(PayoutSubmissionAttempt.intent_id == PayoutSubmissionIntent.id),
        )
    )


async def release_unsent_automatic_payments(
    session: AsyncSession, *, reason: str, actor_user_id: UUID
) -> dict[str, object]:
    """Void never-tried automatic payments, so a person sends their pay (A8/R3)."""
    await require_active_admin(session, actor_user_id, capability=Capability.PAYOUTS_AUTOMATIC)
    reason = _reason(reason)
    # Held to the end, it keeps the run from adding payments and claims from starting.
    control = await _locked_control(session)
    if not control.paused:
        raise _error(
            "PAYOUT_AUTOMATIC_RELEASE_REQUIRES_PAUSE",
            "Pause automatic payouts before moving unsent payments to manual review",
        )
    lines = list(await session.scalars(_unsent_automatic_lines()))
    trip_ids = await session.scalars(
        select(EarningsLedgerEntry.trip_session_id)
        .join(PayoutLineEntry, PayoutLineEntry.ledger_entry_id == EarningsLedgerEntry.id)
        .where(PayoutLineEntry.line_id.in_([line.id for line in lines]))
    )
    await lock_fraud_hold_scopes(session, (trip_id for trip_id in trip_ids if trip_id))
    payments = await lock_batches(session, [line.batch_id for line in lines])
    unsent = payments.unsent()
    await void_lines(
        session,
        payments,
        unsent,
        PayoutVoidReason.CANCELLED,
        action="admin.payout_automatic.released_to_manual",
        actor_user_id=actor_user_id,
        detail={"reason": reason},
    )
    return {
        "released_count": len(unsent),
        "released_amount": sum((line.amount for line in unsent), ZERO),
    }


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
            "lagos_week_start": last_run.lagos_week_start,
            "created_at": last_run.created_at,
            "line_count": last_run.line_count,
            "total_amount": last_run.total_amount,
        },
        "open_alert_count": open_alerts,
        "unsent_count": await session.scalar(
            select(func.count()).select_from(_unsent_automatic_lines().subquery())
        ),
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


async def _alert_trips(
    session: AsyncSession, alerts: list[PayoutAutomaticAlert]
) -> dict[UUID, list[dict]]:
    """The trips each alert is about: those it names, else its entry's or its payment's."""
    from app.services.payout_operations import line_trip_parts, trip_facts

    entry_trips = {
        entry_id: trip_id
        for entry_id, trip_id in (
            await session.execute(
                select(EarningsLedgerEntry.id, EarningsLedgerEntry.trip_session_id).where(
                    EarningsLedgerEntry.id.in_({alert.ledger_entry_id for alert in alerts})
                )
            )
        ).tuples()
    }
    parts = await line_trip_parts(session, {alert.line_id for alert in alerts if alert.line_id})
    wanted: dict[UUID, set[UUID | None]] = {}
    for alert in alerts:
        named = alert.detail.get("trip_session_ids") or [alert.detail.get("trip_session_id")]
        if named != [None]:
            wanted[alert.id] = {UUID(str(trip_id)) for trip_id in named}
        elif alert.ledger_entry_id is not None:
            wanted[alert.id] = {entry_trips[alert.ledger_entry_id]}
        elif alert.line_id is not None:
            wanted[alert.id] = {part[0] for part in parts[alert.line_id]}
        else:
            wanted[alert.id] = set()
    facts = await trip_facts(
        session, {trip_id for trip_ids in wanted.values() for trip_id in trip_ids if trip_id}
    )
    return {
        alert_id: [fact for trip_id, fact in facts.items() if trip_id in trip_ids]
        for alert_id, trip_ids in wanted.items()
    }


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
                DriverProfile,
                DriverProfile.id
                == func.coalesce(
                    PayoutAutomaticAlert.driver_profile_id, PayoutBatchLine.driver_profile_id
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
    trips = await _alert_trips(session, [row[0] for row in rows])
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
                "trips": trips[alert.id],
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
