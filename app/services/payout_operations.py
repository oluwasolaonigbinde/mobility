"""Finance's payout reads: To pay, payments by state and campaign positions."""

from collections.abc import Collection, Hashable, Iterable, Mapping
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core import clock
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.campaign import Campaign
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchApprovalMode,
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutLineEntry,
    PayoutLineReconciliationEvent,
    PayoutRecoveryOffset,
)
from app.models.driver import DriverProfile
from app.models.fleet import Fleet
from app.models.payee import (
    Payee,
    PayeeBankAccount,
    PayeeBankAccountPayoutVerification,
    PayeeBankAccountVersion,
)
from app.models.payout import EarningsLedgerEntry, PayoutCalculation
from app.models.trip import TripSession
from app.models.user import User
from app.services.billing.queries import campaign_settlement_position
from app.services.fleets import fleet_bank_check_waiting_clause
from app.services.payout_balances import ZERO, driver_money_balance, trip_money_positions
from app.services.payout_selection import (
    TO_PAY_REASONS,
    EntryPart,
    ready_and_blocked_pay,
    take_debts,
    trip_pay_week,
)
from app.services.payouts.common import lagos_day_for
from app.services.payouts.ledger import trip_positions

# The trips of a transfer, or of a To pay row: each trip's part of the money, and its pay
# that went to money the driver owed instead.
TripParts = list[tuple[UUID, Decimal, Decimal]]


def _page(limit: int, offset: int) -> None:
    if not 1 <= limit <= 100 or offset < 0:
        raise AppError("PAYOUT_PAGE_INVALID", "Choose a valid result page", status_code=422)


async def line_trip_parts(
    session: AsyncSession, line_ids: Collection[UUID]
) -> dict[UUID, TripParts]:
    parts: dict[UUID, TripParts] = {line_id: [] for line_id in line_ids}
    # A debt is taken from a trip once. The trip's first transfer from then on that was
    # not cancelled says so, and no later one says it again.
    earlier, earlier_part = aliased(PayoutBatchLine), aliased(PayoutLineEntry)
    earlier_entry, funding = aliased(EarningsLedgerEntry), aliased(EarningsLedgerEntry)
    went_to_debt = (
        select(func.coalesce(func.sum(PayoutRecoveryOffset.amount), ZERO))
        .join(funding, funding.id == PayoutRecoveryOffset.funding_entry_id)
        .where(
            funding.trip_session_id == EarningsLedgerEntry.trip_session_id,
            PayoutRecoveryOffset.created_at <= PayoutBatchLine.created_at,
            ~exists()
            .where(
                earlier_part.line_id == earlier.id,
                earlier_entry.id == earlier_part.ledger_entry_id,
                earlier_entry.trip_session_id == funding.trip_session_id,
                earlier.status != PayoutBatchLineStatus.VOID.value,
                earlier.created_at >= PayoutRecoveryOffset.created_at,
                earlier.created_at < PayoutBatchLine.created_at,
            )
            .correlate(PayoutRecoveryOffset, PayoutBatchLine, funding),
        )
        .correlate(EarningsLedgerEntry, PayoutBatchLine)
        .scalar_subquery()
    )
    for line_id, trip_id, amount, to_debt in (
        await session.execute(
            select(
                PayoutLineEntry.line_id,
                EarningsLedgerEntry.trip_session_id,
                func.sum(PayoutLineEntry.amount),
                went_to_debt,
            )
            .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutLineEntry.ledger_entry_id)
            .where(PayoutLineEntry.line_id.in_(line_ids))
            .group_by(
                PayoutLineEntry.line_id,
                EarningsLedgerEntry.trip_session_id,
                PayoutBatchLine.created_at,
            )
        )
    ).tuples():
        assert trip_id is not None  # Only a trip's pay is ever put in a line.
        parts[line_id].append((trip_id, amount, to_debt))
    return parts


async def trip_facts(session: AsyncSession, trip_ids: Collection[UUID]) -> dict[UUID, dict]:
    """What staff and the driver see of each priced trip, and the week it is paid with."""
    calculations = await session.scalars(
        select(PayoutCalculation).where(PayoutCalculation.trip_session_id.in_(trip_ids))
    )
    positions = await trip_positions(session, calculations)
    return {
        trip.id: {
            "week_start": trip_pay_week(trip),
            "trip_session_id": trip.id,
            "day": lagos_day_for(trip.started_at),
            "campaign_name": campaign_name,
            "seconds": positions[trip.id].eligible_seconds if trip.id in positions else 0,
        }
        for trip, campaign_name in (
            await session.execute(
                select(TripSession, Campaign.name)
                .join(Campaign, Campaign.id == TripSession.campaign_id)
                .where(TripSession.id.in_(trip_ids))
                .order_by(TripSession.started_at, TripSession.id)
            )
        ).tuples()
    }


async def pay_weeks[Key: Hashable](
    session: AsyncSession, parts: Mapping[Key, TripParts]
) -> dict[Key, list[dict[str, Any]]]:
    """Each transfer's trips, grouped by the pay week they belong to with that week's
    share of the money, in date order."""
    facts = await trip_facts(session, {item[0] for items in parts.values() for item in items})
    order = {trip_id: index for index, trip_id in enumerate(facts)}
    result: dict[Key, list[dict[str, Any]]] = {}
    for key, items in parts.items():
        weeks: dict[date, dict[str, Any]] = {}
        for trip_id, amount, went_to_debt in sorted(items, key=lambda item: order[item[0]]):
            fact = facts[trip_id]
            week = weeks.setdefault(
                fact["week_start"], {"week_start": fact["week_start"], "amount": ZERO, "trips": []}
            )
            week["amount"] += amount
            week["trips"].append({**fact, "amount": amount, "went_to_debt": went_to_debt})
        result[key] = [weeks[start] for start in sorted(weeks)]
    return result


def _by_trip(parts: Iterable[EntryPart]) -> TripParts:
    totals: dict[UUID, tuple[Decimal, Decimal]] = {}
    for part in parts:
        trip_id = part.entry.trip_session_id
        assert trip_id is not None  # Payable entries have trips.
        cash, to_debt = totals.get(trip_id, (ZERO, ZERO))
        totals[trip_id] = (
            cash + part.cash,
            to_debt + sum((amount for _, amount in part.offsets), ZERO),
        )
    return [(trip_id, *amounts) for trip_id, amounts in totals.items()]


async def bank_checks_waiting(session: AsyncSession, subjects: Collection[UUID]) -> set[UUID]:
    """The payees (fleets or driver profiles) whose newest account is in Finance's Bank
    checks."""
    from app.services.work_sources import driver_bank_checks

    if not subjects:
        return set()
    waiting, _ = await driver_bank_checks(session, driver_ids=subjects)
    return {
        *await session.scalars(
            select(DriverProfile.id).where(DriverProfile.id.in_(subjects), waiting)
        ),
        *await session.scalars(
            select(Fleet.id).where(Fleet.id.in_(subjects), fleet_bank_check_waiting_clause())
        ),
    }


async def payable_driver_rows(session: AsyncSession, *, manual: bool = True) -> list[dict]:
    """What can be sent now, one row per driver, payee and currency, oldest first:
    exactly the transfer Pay makes. `manual`: only the rows holding pay the automatic
    run leaves to a person (the `to_pay` count). Pay that only a bank account holds up is
    listed too, as `blocked`: Pay never sends it."""
    from app.services.automatic_payouts import load_control

    control = await load_control(session)
    paused = control is None or control.paused
    pays, blocked = await ready_and_blocked_pay(session, now=clock.now(), settings=get_settings())
    checking = await bank_checks_waiting(session, {pay.payee_subject_id for pay in blocked})
    names: dict[UUID, str] = {
        driver_id: name
        for driver_id, name in (
            await session.execute(
                select(DriverProfile.id, User.full_name)
                .join(User, User.id == DriverProfile.user_id)
                .where(DriverProfile.id.in_({pay.driver_profile_id for pay in (*pays, *blocked)}))
            )
        ).tuples()
    }
    rows = {}
    parts: dict[tuple[UUID, UUID, str], TripParts] = {}
    for pay in pays:
        reasons = {"automatic_paused"} if paused else {item.reason for item in pay.entries}
        reason = next((code for code in TO_PAY_REASONS if code in reasons), None)
        if manual and reason is None:
            continue
        scope = (pay.driver_profile_id, pay.payee_subject_id, pay.currency)
        parts[scope] = _by_trip(take_debts(pay.entries, pay.debts))
        rows[scope] = {
            "driver_profile_id": pay.driver_profile_id,
            "driver_name": names[pay.driver_profile_id],
            "payee_subject_id": pay.payee_subject_id,
            "payee_id": pay.payee_version.payee_id,
            "fleet_name": pay.fleet_name,
            "bank_account_version_id": pay.account_version.id,
            "amount": pay.amount,
            "currency": pay.currency,
            "trip_count": len(parts[scope]),
            "oldest_at": min(item.entry.occurred_at for item in pay.entries),
            "reason": reason,
            "kind": "automatic" if reason is None else "to_pay",
            "new_bank_account": pay.new_bank_account,
            "refused_account": pay.refused_account,
        }
    for pay in blocked:
        scope = (pay.driver_profile_id, pay.payee_subject_id, pay.currency)
        parts[scope] = _by_trip(take_debts(pay.entries, pay.debts))
        rows[scope] = {
            "driver_profile_id": pay.driver_profile_id,
            "driver_name": names[pay.driver_profile_id],
            "payee_subject_id": pay.payee_subject_id,
            "payee_id": None,
            "fleet_name": pay.fleet_name,
            "bank_account_version_id": None,
            "amount": pay.amount,
            "currency": pay.currency,
            "trip_count": len(parts[scope]),
            "oldest_at": min(item.entry.occurred_at for item in pay.entries),
            "reason": "bank_details_checking"
            if pay.payee_subject_id in checking
            else "bank_details_needed",
            "kind": "blocked",
            "new_bank_account": False,
            "refused_account": False,
        }
    weeks = await pay_weeks(session, parts)
    return sorted(
        ({**row, "weeks": weeks[scope]} for scope, row in rows.items()),
        key=lambda row: (row["oldest_at"], row["driver_name"], row["fleet_name"] or ""),
    )


async def eligible_driver_rows(
    session: AsyncSession, *, manual: bool, search: str = "", limit: int = 25, offset: int = 0
) -> dict:
    _page(limit, offset)
    rows = await payable_driver_rows(session, manual=manual)
    term = search.strip().casefold()
    if term:
        rows = [row for row in rows if term in row["driver_name"].casefold()]
    return {
        "items": rows[offset : offset + limit],
        "total": len(rows),
        "limit": limit,
        "offset": offset,
    }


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


def paid_fleet_name() -> Any:
    """The fleet a payment goes to (PayoutBatchLine rows), or null for the driver."""
    return (
        select(Fleet.name)
        .join(Payee, Payee.subject_id == Fleet.id)
        .where(Payee.id == PayoutBatchLine.payee_id)
        .correlate(PayoutBatchLine)
        .scalar_subquery()
    )


def _status_label(line_status: str) -> str:
    if line_status == PayoutBatchLineStatus.SUCCEEDED.value:
        return "paid"
    if line_status == PayoutBatchLineStatus.FAILED.value:
        return "failed"
    return "sending"


def _in_state(
    query: Select[Any],
    *,
    state: str | None,
    month: str | None,
    failed: Collection[UUID],
    now: datetime,
) -> Select[Any]:
    """The lines in one state, in the order that state is read in; with no state every
    payment, newest first."""
    from app.services.staff_overview import lagos_month_utc_range

    line = PayoutBatchLine
    returned = line.status == PayoutBatchLineStatus.FAILED.value
    if state is None or state == "returned":
        shown = returned if state else or_(paid_line_clause(), _sending_clause(), returned)
        return query.where(shown).order_by(line.created_at.desc(), line.id)
    if state == "paid":
        query = query.where(paid_line_clause())
        if month is not None:
            today = lagos_day_for(now)
            if month == "last":
                today = today.replace(day=1) - timedelta(days=1)
            start, end = lagos_month_utc_range(today)
            query = query.where(
                line.reconciled_at >= start, line.reconciled_at < end, line.currency == "NGN"
            )
        return query.order_by(line.reconciled_at.desc(), line.id.desc())
    if state == "failed":
        return query.where(line.id.in_(failed)).order_by(line.last_provider_evidence_at, line.id)
    if state not in {"sending", "stuck"}:
        raise AppError("PAYOUT_LINE_STATE_INVALID", "Choose a payment state", status_code=422)
    query = query.where(_sending_clause()).order_by(line.created_at, line.id)
    if state == "stuck":
        query = query.where(PayoutBatch.approved_at <= now - STUCK_AFTER)
    return query


async def _newer_accounts(
    session: AsyncSession, lines: Collection[PayoutBatchLine]
) -> dict[UUID, str]:
    """By payment: its payee has since sent another bank account, and whether that waits
    for Finance's check or is checked. The same account encrypted again is not another."""
    version = PayeeBankAccountVersion
    newest = {
        payee_id: (subject_id, reference, checked)
        for payee_id, subject_id, reference, checked in (
            await session.execute(
                select(
                    Payee.id,
                    Payee.subject_id,
                    version.verification_reference_sha256,
                    exists().where(
                        PayeeBankAccountPayoutVerification.bank_account_version_id == version.id
                    ),
                )
                .join(PayeeBankAccount, PayeeBankAccount.payee_id == Payee.id)
                .join(version, version.bank_account_id == PayeeBankAccount.id)
                .where(Payee.id.in_({line.payee_id for line in lines}))
                .order_by(Payee.id, version.version.desc())
                .distinct(Payee.id)
            )
        ).tuples()
    }
    waiting = await bank_checks_waiting(
        session, {subject_id for subject_id, _, checked in newest.values() if not checked}
    )
    paid = {
        version_id: reference
        for version_id, reference in (
            await session.execute(
                select(version.id, version.verification_reference_sha256).where(
                    version.id.in_({line.bank_account_version_id for line in lines})
                )
            )
        ).tuples()
    }
    states = {}
    for line in lines:
        subject_id, reference, checked = newest[line.payee_id]
        if reference != paid[line.bank_account_version_id] and (checked or subject_id in waiting):
            states[line.id] = "checked" if checked else "checking"
    return states


async def payout_line_rows(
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
    """Payments to drivers as staff read them, with their trips: paid, sending, returned
    by the bank, failed (the returned ones still owed: the `failed_payments` list), stuck
    (still not sent or confirmed an hour after Pay) or, with no state, all but cancelled
    ones. No provider references or internal states."""
    from app.services.disbursements import failed_payments_waiting

    _page(limit, offset)
    now = now or datetime.now(UTC)
    still_owed = await failed_payments_waiting(session)
    approver = aliased(User)
    query = (
        select(PayoutBatchLine, PayoutBatch, User.full_name, paid_fleet_name(), approver.full_name)
        .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
        .join(DriverProfile, DriverProfile.id == PayoutBatchLine.driver_profile_id)
        .join(User, User.id == DriverProfile.user_id)
        .outerjoin(approver, approver.id == PayoutBatch.approved_by_user_id)
    )
    if line_ids is not None:
        query = query.where(PayoutBatchLine.id.in_(line_ids))
    else:
        query = _in_state(query, state=state, month=month, failed=still_owed, now=now)
    if driver_profile_id is not None:
        query = query.where(PayoutBatchLine.driver_profile_id == driver_profile_id)
    if search.strip():
        term = search.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(User.full_name.ilike(f"%{term}%", escape="\\"))
    total = int(
        await session.scalar(
            select(func.count()).select_from(
                query.order_by(None).with_only_columns(PayoutBatchLine.id).subquery()
            )
        )
        or 0
    )
    rows = (await session.execute(query.limit(limit).offset(offset))).all()
    # Oldest first, so each line keeps its latest stated reason.
    reasons: dict[UUID, str | None] = {
        line_id: reason
        for line_id, reason in (
            await session.execute(
                select(
                    PayoutLineReconciliationEvent.line_id,
                    PayoutLineReconciliationEvent.failure_reason,
                )
                .where(
                    PayoutLineReconciliationEvent.line_id.in_([row[0].id for row in rows]),
                    PayoutLineReconciliationEvent.failure_reason.is_not(None),
                )
                .order_by(
                    PayoutLineReconciliationEvent.created_at, PayoutLineReconciliationEvent.id
                )
            )
        ).tuples()
    }
    parts = await line_trip_parts(session, [row[0].id for row in rows])
    weeks = await pay_weeks(session, parts)
    newer_accounts = await _newer_accounts(
        session, [row[0] for row in rows if row[0].id in still_owed]
    )
    items = []
    for line, batch, driver_name, fleet_name, approver_name in rows:
        failed = line.status == PayoutBatchLineStatus.FAILED.value
        items.append(
            {
                "id": line.id,
                "driver_profile_id": line.driver_profile_id,
                "driver_name": driver_name,
                "fleet_name": fleet_name,
                "amount": line.amount,
                "currency": line.currency,
                "status": _status_label(line.status),
                "trip_count": len(parts[line.id]),
                "weeks": weeks[line.id],
                "automatic": batch.approval_mode == PayoutBatchApprovalMode.AUTOMATIC.value,
                "by_name": approver_name,
                "sent_at": batch.approved_at,
                "paid_at": line.reconciled_at if line.status == "succeeded" else None,
                "failed_at": line.last_provider_evidence_at if failed else None,
                "failure_reason": reasons.get(line.id) if failed else None,
                "still_owed": still_owed.get(line.id),
                "newer_account": newer_accounts.get(line.id),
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
        unpaid[scope] = unpaid.get(scope, ZERO) + position.not_released + position.unpaid_authority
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
        items.append(
            {
                "driver_profile_id": driver_id,
                "driver_name": name,
                "currency": currency,
                "unpaid_amount": unpaid.get((driver_id, currency), ZERO),
                "earned_net": balance.earned_net,
                "not_released": balance.not_released,
                "unbatched_available": balance.batch_payable,
                "reserved": balance.reserved,
                "in_flight": balance.in_flight,
                "cash_paid": balance.cash_paid,
            }
        )
    return {
        "campaign_id": campaign_id,
        "campaign_name": campaign.name,
        "unpaid_amount": sum(
            (amount for (_, currency), amount in unpaid.items() if currency == campaign.currency),
            ZERO,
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
