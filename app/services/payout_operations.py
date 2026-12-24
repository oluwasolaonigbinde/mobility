"""Finance's payout reads: To pay, payments by state and campaign positions."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID

from sqlalchemy import ColumnElement, and_, func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.config import get_settings
from app.core.errors import AppError
from app.models.campaign import Campaign
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchApprovalMode,
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutLineReconciliationEvent,
    PayoutSubmissionIntent,
)
from app.models.payee import Payee
from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
)
from app.models.trip_analytics import FraudFlag
from app.models.user import User
from app.schemas.disbursements import PAY_ENTRY_LIMIT
from app.services.billing.queries import campaign_settlement_position
from app.services.disbursements import frozen_payee_authorities
from app.services.fraud_assessments import load_current_assessments
from app.services.fraud_holds import fraud_hold_active_clause
from app.services.payout_balances import (
    TripMoneyPosition,
    driver_money_balance,
    drivers_recovery_positions,
    trip_money_positions,
)
from app.services.payouts.common import lagos_day_for
from app.services.payouts.ledger import worked_days


def _page(limit: int, offset: int) -> None:
    if not 1 <= limit <= 100 or offset < 0:
        raise AppError("PAYOUT_PAGE_INVALID", "Choose a valid result page", status_code=422)


@dataclass
class _Payable:
    entry: EarningsLedgerEntry
    driver_name: str
    reason: str | None
    # The first payment to the driver's current checked account (whatever the reason).
    new_account: bool


async def _payable_entries(  # noqa: C901
    session: AsyncSession,
) -> tuple[list[_Payable], dict[tuple[UUID, str], TripMoneyPosition]]:
    """Every entry Pay would accept now, with its gross payable amount and its
    To pay reason (None = the automatic run will send it). The same checks as
    `reserve_payout_batch`, read without locks (REQ-346 round 3 A4, A13), over
    facts loaded once for all entries: a fixed number of reads whatever the
    number of entries (the staff menu reads this on every page)."""
    from app.services.automatic_payouts import load_control, load_to_pay_facts, to_pay_reason

    reserved_or_failed = (
        select(PayoutBatchLine.id)
        .where(
            PayoutBatchLine.ledger_entry_id == EarningsLedgerEntry.id,
            or_(
                PayoutBatchLine.reservation_active.is_(True),
                PayoutBatchLine.status == PayoutBatchLineStatus.FAILED.value,
            ),
        )
        .correlate(EarningsLedgerEntry)
        .exists()
    )
    held = (
        select(FraudFlag.id)
        .where(
            FraudFlag.trip_session_id == EarningsLedgerEntry.trip_session_id,
            fraud_hold_active_clause(),
        )
        .correlate(EarningsLedgerEntry)
        .exists()
    )
    rows = (
        await session.execute(
            select(EarningsLedgerEntry, User.full_name)
            .join(User, User.id == EarningsLedgerEntry.driver_user_id)
            .where(
                EarningsLedgerEntry.status == EarningsLedgerEntryStatus.AVAILABLE.value,
                EarningsLedgerEntry.entry_type != EarningsLedgerEntryType.REVERSAL.value,
                EarningsLedgerEntry.amount > 0,
                EarningsLedgerEntry.trip_session_id.is_not(None),
                ~reserved_or_failed,
                ~held,
            )
            .order_by(EarningsLedgerEntry.id)
        )
    ).all()
    if not rows:
        return [], {}
    settings = get_settings()
    control = await load_control(session)
    paused = control is None or control.paused
    entries = [entry for entry, _ in rows]
    # Every fact the checks read, loaded once for all entries (no per-entry reads).
    payees = {
        (payee.subject_id, payee.tenant_id): payee
        for payee in await session.scalars(
            select(Payee).where(
                Payee.payee_type == "driver",
                tuple_(Payee.subject_id, Payee.tenant_id).in_(
                    {(entry.driver_profile_id, entry.driver_user_id) for entry in entries}
                ),
            )
        )
    }
    authorities = await frozen_payee_authorities(session, {payee.id for payee in payees.values()})
    assessments = {
        trip_id: assessment.current
        for trip_id, assessment in (
            await load_current_assessments(
                session,
                trip_ids={entry.trip_session_id for entry in entries if entry.trip_session_id},
                settings=settings,
            )
        ).items()
    }
    facts, trip_entries = await load_to_pay_facts(
        session, entries=entries, assessments=assessments, authorities=authorities
    )
    positions = await trip_money_positions(session, trip_entries)
    remaining: dict[tuple[UUID, str], Decimal] = {}
    payable: list[_Payable] = []
    for entry, driver_name in rows:
        trip_id = entry.trip_session_id
        assert trip_id is not None  # Filtered above.
        payee = payees.get((entry.driver_profile_id, entry.driver_user_id))
        authority = authorities.get(payee.id) if payee is not None else None
        if payee is None or authority is None:
            continue
        if not assessments.get(trip_id, False):
            continue
        trip_scope = (trip_id, entry.currency)
        if trip_scope not in remaining:
            remaining[trip_scope] = positions.get(trip_scope, TripMoneyPosition()).batch_payable
        amount = min(entry.amount, remaining[trip_scope])
        if amount <= 0:
            continue
        remaining[trip_scope] -= amount
        reason = await to_pay_reason(
            entry=entry,
            payee=payee,
            paused=paused,
            facts=facts,
        )
        new_account = not await facts.paid_before(authority[1].id)
        payable.append(_Payable(entry, driver_name, reason, new_account))
    return payable, positions


def _pay_total(
    entries: list[EarningsLedgerEntry],
    trip_positions: dict[tuple[UUID, str], TripMoneyPosition],
    recovery: dict,
) -> tuple[Decimal, int]:
    """What Pay sends for exactly these entries, in Pay's own order
    (`reserve_payout_batch`): by id, each entry takes what its trip still has
    unpaid after the earlier selected entries on that trip, then any recovery
    offset is taken from it as `allocate_payout_recovery` takes it from the
    driver's trip positions (`driver_recovery_positions`). Returns the total
    and the number of payments: an entry with nothing left after recovery is
    settled without one."""
    remaining: dict[tuple[UUID, str], Decimal] = {}
    debts = {scope: position.debt for scope, position in recovery.items()}
    total = Decimal("0.00")
    payments = 0
    for entry in sorted(entries, key=lambda value: value.id):
        assert entry.trip_session_id is not None  # Payable entries have trips.
        scope = (entry.trip_session_id, entry.currency)
        if scope not in remaining:
            remaining[scope] = trip_positions.get(scope, TripMoneyPosition()).batch_payable
        left = min(entry.amount, remaining[scope])
        remaining[scope] -= left
        for (trip_id, currency), debt in debts.items():
            if trip_id == entry.trip_session_id or debt <= 0:
                continue
            part = min(left, debt)
            if part <= 0:
                break
            debts[(trip_id, currency)] = debt - part
            left -= part
        total += left
        payments += left > 0
    return total, payments


async def payable_driver_rows(session: AsyncSession, *, manual: bool | None = True) -> list[dict]:
    """To pay (`manual=True`), or everything Pay would accept (`None`), one row
    per driver, kind and currency, oldest first. The `to_pay` count is the
    number of `manual=True` rows. A row carries at most `PAY_ENTRY_LIMIT`
    entries, the oldest first; the rest form the row after that pay."""
    from app.services.automatic_payouts import TO_PAY_REASONS

    groups: dict[tuple[UUID, str, str], list[_Payable]] = {}
    payable, trip_positions = await _payable_entries(session)
    for item in payable:
        kind = "automatic" if item.reason is None else "to_pay"
        if manual and kind != "to_pay":
            continue
        groups.setdefault((item.entry.driver_profile_id, kind, item.entry.currency), []).append(
            item
        )
    recovery = await drivers_recovery_positions(
        session, {(driver_profile_id, currency) for driver_profile_id, _, currency in groups}
    )
    days = await worked_days(session, [item.entry for item in payable])
    rows = []
    for (driver_profile_id, kind, currency), items in groups.items():
        items = sorted(items, key=lambda item: (item.entry.occurred_at, str(item.entry.id)))
        # The row is chosen first (oldest, up to the Pay limit); its amount is
        # then what Pay computes for exactly those entries.
        items = items[:PAY_ENTRY_LIMIT]
        reasons = {item.reason for item in items}
        amount, payment_count = _pay_total(
            [item.entry for item in items],
            trip_positions,
            recovery[(driver_profile_id, currency)],
        )
        rows.append(
            {
                "driver_profile_id": driver_profile_id,
                "driver_name": items[0].driver_name,
                "ledger_entry_ids": sorted((item.entry.id for item in items), key=str),
                "amount": amount,
                "payment_count": payment_count,
                "currency": currency,
                "day_count": len({day for item in items for day in days[item.entry.id]}),
                "oldest_at": min(item.entry.occurred_at for item in items),
                "reason": next((code for code in TO_PAY_REASONS if code in reasons), None),
                "kind": kind,
                "new_bank_account": any(item.new_account for item in items),
            }
        )
    rows.sort(key=lambda row: (row["oldest_at"], row["driver_name"], str(row["driver_profile_id"])))
    return rows


async def eligible_driver_rows(
    session: AsyncSession, *, manual: bool, search: str = "", limit: int = 25, offset: int = 0
) -> dict:
    _page(limit, offset)
    rows = await payable_driver_rows(session, manual=True if manual else None)
    term = search.strip().casefold()
    if term:
        rows = [row for row in rows if term in row["driver_name"].casefold()]
    return {
        "items": rows[offset : offset + limit],
        "total": len(rows),
        "limit": limit,
        "offset": offset,
    }


def _outcome(line_status: str, intent_state: str | None) -> str:
    if line_status == "reserved":
        if intent_state in {"claimed", "query_only"}:
            return "provider_unknown"
        if intent_state == "pending":
            return "queued"
    return line_status


PAYOUT_LINE_STATES = ("paid", "sending", "failed", "stuck")
STUCK_AFTER = timedelta(hours=1)


def paid_line_clause() -> ColumnElement[bool]:
    """A payment the bank confirmed (PayoutBatchLine rows): still succeeded and
    backed by applied success evidence. The Overview's "paid to drivers" sums
    these by `reconciled_at`."""
    applied_success = (
        select(PayoutLineReconciliationEvent.id)
        .where(
            PayoutLineReconciliationEvent.line_id == PayoutBatchLine.id,
            PayoutLineReconciliationEvent.outcome == "succeeded",
            PayoutLineReconciliationEvent.applied.is_(True),
        )
        .correlate(PayoutBatchLine)
        .exists()
    )
    return and_(PayoutBatchLine.status == "succeeded", applied_success)


def _sending_clause() -> ColumnElement[bool]:
    return or_(
        PayoutBatchLine.status == PayoutBatchLineStatus.SUBMITTED.value,
        and_(
            PayoutBatchLine.status == PayoutBatchLineStatus.RESERVED.value,
            PayoutBatchLine.reservation_active.is_(True),
        ),
    )


def _status_label(line_status: str) -> str:
    if line_status == PayoutBatchLineStatus.SUCCEEDED.value:
        return "paid"
    if line_status == PayoutBatchLineStatus.FAILED.value:
        return "failed"
    return "sending"


async def _current_account_ids(
    session: AsyncSession, entries: list[EarningsLedgerEntry]
) -> dict[UUID, UUID | None]:
    """Each entry's current checked bank account version, or None (the same
    authority rule as Pay, read for all entries at once)."""
    if not entries:
        return {}
    payees = {
        (payee.subject_id, payee.tenant_id): payee
        for payee in await session.scalars(
            select(Payee).where(
                Payee.payee_type == "driver",
                tuple_(Payee.subject_id, Payee.tenant_id).in_(
                    {(entry.driver_profile_id, entry.driver_user_id) for entry in entries}
                ),
            )
        )
    }
    authorities = await frozen_payee_authorities(session, {payee.id for payee in payees.values()})
    accounts: dict[UUID, UUID | None] = {}
    for entry in entries:
        payee = payees.get((entry.driver_profile_id, entry.driver_user_id))
        authority = authorities.get(payee.id) if payee is not None else None
        accounts[entry.id] = authority[1].id if authority is not None else None
    return accounts


async def _retry_checks(
    session: AsyncSession, entries: list[EarningsLedgerEntry]
) -> tuple[set, set]:
    """Retry's own trip checks, read for every entry at once: the trips whose
    failed payment Retry would accept now (no active fraud hold and a current
    successful assessment), and the trips held by a fraud hold."""
    trip_ids = {entry.trip_session_id for entry in entries if entry.trip_session_id}
    if not trip_ids:
        return set(), set()
    held = set(
        await session.scalars(
            select(FraudFlag.trip_session_id).where(
                FraudFlag.trip_session_id.in_(trip_ids), fraud_hold_active_clause()
            )
        )
    )
    assessments = await load_current_assessments(
        session, trip_ids=trip_ids - held, settings=get_settings()
    )
    retryable = {trip_id for trip_id, assessment in assessments.items() if assessment.current}
    return retryable, held


async def payout_line_rows(  # noqa: C901
    session: AsyncSession,
    *,
    state: str | None = None,
    line_ids: tuple[UUID, ...] | None = None,
    month: str | None = None,
    driver_profile_id: UUID | None = None,
    search: str = "",
    limit: int = 25,
    offset: int = 0,
    now: datetime | None = None,
) -> dict:
    """Payments to drivers as staff read them: paid, sending, failed (the
    `failed_payments` list) or stuck (still not sent or confirmed an hour
    after Pay). No provider references or internal states."""
    from app.services.disbursements import failed_payment_retry_amounts
    from app.services.staff_overview import lagos_month_utc_range

    _page(limit, offset)
    now = now or datetime.now(UTC)
    retry_amounts = await failed_payment_retry_amounts(session)
    approver = aliased(User)
    query = (
        select(PayoutBatchLine, EarningsLedgerEntry, PayoutBatch, User.full_name, Campaign.name)
        .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
        .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id)
        .join(User, User.id == EarningsLedgerEntry.driver_user_id)
        .join(Campaign, Campaign.id == EarningsLedgerEntry.campaign_id)
    )
    order: tuple = (PayoutBatchLine.created_at, PayoutBatchLine.id)
    if line_ids is not None:
        query = query.where(PayoutBatchLine.id.in_(line_ids))
    elif state == "paid":
        query = query.where(paid_line_clause())
        if month is not None:
            today = lagos_day_for(now)
            if month == "last":
                today = today.replace(day=1) - timedelta(days=1)
            start, end = lagos_month_utc_range(today)
            query = query.where(
                PayoutBatchLine.reconciled_at >= start,
                PayoutBatchLine.reconciled_at < end,
                PayoutBatchLine.currency == "NGN",
            )
        order = (PayoutBatchLine.reconciled_at.desc(), PayoutBatchLine.id.desc())
    elif state == "failed":
        query = query.where(PayoutBatchLine.id.in_(retry_amounts))
        order = (PayoutBatchLine.last_provider_evidence_at, PayoutBatchLine.id)
    elif state == "sending":
        query = query.where(_sending_clause())
    elif state == "stuck":
        query = query.where(
            _sending_clause(),
            PayoutBatch.approved_at.is_not(None),
            PayoutBatch.approved_at <= now - STUCK_AFTER,
        )
    else:
        raise AppError("PAYOUT_LINE_STATE_INVALID", "Choose a payment state", status_code=422)
    if driver_profile_id is not None:
        query = query.where(EarningsLedgerEntry.driver_profile_id == driver_profile_id)
    if search.strip():
        term = search.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(User.full_name.ilike(f"%{term}%", escape="\\"))
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    rows = (await session.execute(query.order_by(*order).limit(limit).offset(offset))).all()
    approvers: dict[UUID, str] = {
        user_id: name
        for user_id, name in (
            await session.execute(
                select(approver.id, approver.full_name).where(
                    approver.id.in_({batch.approved_by_user_id for _, _, batch, _, _ in rows})
                )
            )
        ).tuples()
    }
    waiting = [entry for line, entry, _, _, _ in rows if line.id in retry_amounts]
    accounts = await _current_account_ids(
        session,
        [entry for line, entry, _, _, _ in rows if line.status == PayoutBatchLineStatus.FAILED],
    )
    retryable, held = await _retry_checks(session, waiting)
    failed_ids = [line.id for line, _, _, _, _ in rows if line.status == "failed"]
    reasons: dict[UUID, str] = {}
    if failed_ids:
        # Oldest first, so each line keeps its latest stated reason.
        for line_id, reason in await session.execute(
            select(
                PayoutLineReconciliationEvent.line_id, PayoutLineReconciliationEvent.failure_reason
            )
            .where(
                PayoutLineReconciliationEvent.line_id.in_(failed_ids),
                PayoutLineReconciliationEvent.failure_reason.is_not(None),
            )
            .order_by(PayoutLineReconciliationEvent.created_at, PayoutLineReconciliationEvent.id)
        ):
            reasons[line_id] = reason
    days = await worked_days(session, [entry for _, entry, _, _, _ in rows])
    items = []
    for line, entry, batch, driver_name, campaign_name in rows:
        failed = line.status == PayoutBatchLineStatus.FAILED.value
        destination = None
        if failed and accounts.get(entry.id) is not None:
            destination = "same" if accounts[entry.id] == line.bank_account_version_id else "new"
        # What Retry would send now, when Retry would accept it.
        retry_amount = (
            retry_amounts.get(line.id)
            if destination is not None and entry.trip_session_id in retryable
            else None
        )
        # Why Retry is not offered on a payment waiting for it (REQ-359 F), from
        # the same checks: a hold first (it also makes the pay check stale), then
        # the pay check, then the bank account.
        retry_blocked_by = None
        if line.id in retry_amounts and retry_amount is None:
            retry_blocked_by = (
                "trip_held"
                if entry.trip_session_id in held
                else "pay_rechecking"
                if entry.trip_session_id not in retryable
                else "no_checked_account"
            )
        items.append(
            {
                "id": line.id,
                "driver_profile_id": entry.driver_profile_id,
                "driver_name": driver_name,
                "amount": line.amount,
                "currency": line.currency,
                "status": _status_label(line.status),
                "campaign_name": campaign_name,
                "trip_day": min(days[entry.id], default=lagos_day_for(entry.occurred_at)),
                "automatic": batch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value,
                "by_name": approvers.get(batch.approved_by_user_id),
                "sent_at": batch.approved_at,
                "paid_at": line.reconciled_at if line.status == "succeeded" else None,
                "failed_at": line.last_provider_evidence_at if failed else None,
                "failure_reason": reasons.get(line.id) if failed else None,
                "retry_destination": destination,
                "retry_amount": retry_amount,
                "retry_blocked_by": retry_blocked_by,
                "check_available": line.status == PayoutBatchLineStatus.SUBMITTED.value
                and line.provider_transfer_reference is not None,
            }
        )
    return {"items": items, "total": total, "limit": limit, "offset": offset}


async def _campaign_unpaid(
    session: AsyncSession, campaign_id: UUID
) -> dict[tuple[UUID, str], Decimal]:
    """Not yet paid per (driver, currency) on the campaign: each trip's pay
    earned less cash paid and recovery offsets, never below zero (unreleased
    plus unpaid released pay), the same figure as a dispute's held amount."""
    entries = list(
        await session.scalars(
            select(EarningsLedgerEntry).where(EarningsLedgerEntry.campaign_id == campaign_id)
        )
    )
    drivers = {entry.trip_session_id: entry.driver_profile_id for entry in entries}
    unpaid: dict[tuple[UUID, str], Decimal] = {}
    for (trip_id, currency), position in (await trip_money_positions(session, entries)).items():
        scope = (drivers[trip_id], currency)
        unpaid[scope] = (
            unpaid.get(scope, Decimal("0.00")) + position.not_released + position.unpaid_authority
        )
    return unpaid


async def campaign_money_position(
    session: AsyncSession, *, campaign_id: UUID, limit: int = 25, offset: int = 0
) -> dict:
    _page(limit, offset)
    campaign = await session.get(Campaign, campaign_id)
    if campaign is None:
        raise AppError("CAMPAIGN_NOT_FOUND", "Campaign was not found", status_code=404)
    query = (
        select(EarningsLedgerEntry.driver_profile_id, EarningsLedgerEntry.currency, User.full_name)
        .join(User, User.id == EarningsLedgerEntry.driver_user_id)
        .where(EarningsLedgerEntry.campaign_id == campaign_id)
        .distinct()
    )
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = (
        await session.execute(
            query.order_by(
                User.full_name, EarningsLedgerEntry.driver_profile_id, EarningsLedgerEntry.currency
            )
            .limit(limit)
            .offset(offset)
        )
    ).all()
    unpaid = await _campaign_unpaid(session, campaign_id)
    items = []
    for driver_id, currency, name in rows:
        balance = await driver_money_balance(
            session, driver_profile_id=driver_id, currency=currency, campaign_id=campaign_id
        )
        provider_rows = (
            await session.execute(
                select(
                    PayoutBatchLine.status,
                    PayoutBatchLine.reservation_active,
                    PayoutSubmissionIntent.state,
                    func.sum(PayoutBatchLine.amount),
                )
                .join(
                    EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutBatchLine.ledger_entry_id
                )
                .outerjoin(
                    PayoutSubmissionIntent,
                    PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id,
                )
                .where(
                    EarningsLedgerEntry.campaign_id == campaign_id,
                    EarningsLedgerEntry.driver_profile_id == driver_id,
                    PayoutBatchLine.currency == currency,
                )
                .group_by(
                    PayoutBatchLine.status,
                    PayoutBatchLine.reservation_active,
                    PayoutSubmissionIntent.state,
                )
            )
        ).all()
        reserved = in_flight = provider_verified_paid = Decimal("0.00")
        for line_status, active, intent_state, amount in provider_rows:
            if line_status == "succeeded":
                provider_verified_paid += amount
            elif line_status == "submitted" or (
                active and _outcome(line_status, intent_state) == "provider_unknown"
            ):
                in_flight += amount
            elif active and line_status == "reserved":
                reserved += amount
        items.append(
            {
                "driver_profile_id": driver_id,
                "driver_name": name,
                "currency": currency,
                "unpaid_amount": unpaid.get((driver_id, currency), Decimal("0.00")),
                "earned_net": balance.earned_net,
                "not_released": balance.not_released,
                "unbatched_available": balance.released_available,
                "reserved": reserved,
                "in_flight": in_flight,
                "terminal_failed": balance.terminal_failed,
                "cash_paid": balance.cash_paid,
                "provider_verified_paid": provider_verified_paid,
            }
        )
    return {
        "campaign_id": campaign_id,
        "campaign_name": campaign.name,
        "unpaid_amount": sum(
            (amount for (_, currency), amount in unpaid.items() if currency == campaign.currency),
            Decimal("0.00"),
        ),
        "items": items,
        "total": total,
        "limit": limit,
        "offset": offset,
        **await campaign_settlement_position(
            session, campaign_id=campaign_id, limit=limit, offset=offset
        ),
        "external_blockers": [
            "Live transfers require an approved disbursement provider",
            "Physical removal and operational completion require external evidence",
        ],
    }
