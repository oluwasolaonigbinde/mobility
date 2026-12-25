"""What can be sent for each driver now, to whom, and how much of each entry (D231, D235).

One rule for the automatic run, Finance's To pay list and Finance's Pay: the pay of
ended weeks, chosen by what each trip is still owed and never by an entry's status.
"""

from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Select, and_, case, exists, func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.config import Settings
from app.models.disbursement import (
    PERSON_ONLY_VOID_REASONS,
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutLineEntry,
    PayoutRecoveryOffset,
)
from app.models.fleet import Fleet
from app.models.fraud_dispute import FraudDispute, FraudDisputeStatus
from app.models.payee import (
    Payee,
    PayeeBankAccount,
    PayeeBankAccountPayoutVerification,
    PayeeBankAccountVersion,
    PayeeVersion,
)
from app.models.payout import (
    AssignmentRuleBinding,
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
    PayoutCalculation,
    PayoutCalculationStatus,
)
from app.models.trip import TripSession, TripSessionStatus
from app.models.trip_analytics import FraudFlag
from app.services.fraud_assessments import load_current_assessments
from app.services.fraud_holds import fraud_hold_active_clause, lock_fraud_hold_scopes
from app.services.payout_balances import (
    ZERO,
    driver_debts,
    entries_with_payee,
    job_payee,
    lock_driver_money_scope,
    trip_money_positions,
)
from app.services.payout_eligibility import lagos_week_start, lagos_week_utc_range, lagos_weeks
from app.services.payouts.common import lagos_day_for, trip_can_still_earn
from app.services.payouts.ledger import TripPosition, counted_calculations, trip_positions
from app.services.unexpected_errors import report_unexpected

AUTOMATIC_CURRENCY = "NGN"
# The longest a driver's ended week waits for checks that are not finished.
READY_AT_LATEST = timedelta(hours=24)
# Facts are read for this many drivers at a time.
DRIVERS_PER_READ = 100

# Why the automatic run leaves an entry to a person. To pay shows the first that applies.
TO_PAY_REASONS: tuple[str, ...] = (
    "automatic_paused",
    "bank_refused",
    "new_bank_account",
    "released_earlier",
    "flagged",
    "adjusted",
    "not_weekly_pay",
    "not_naira",
    "weekly_amounts_differ",
    "no_weekly_amount",
    "over_weekly_limit",
)


def last_ended_week(now: datetime) -> date:
    return lagos_week_start(lagos_day_for(now)) - timedelta(days=7)


def trip_pay_week(trip: TripSession) -> date:
    """The pay week a trip belongs to: the one it ended in."""
    assert trip.ended_at is not None  # Only an ended trip is priced.
    return lagos_weeks(trip.started_at, trip.ended_at)[-1]


@dataclass(frozen=True)
class WeekLimit:
    """What kept an entry out of the automatic run, for the staff alert."""

    week: date | None
    reason: str
    earned: Decimal = ZERO
    ceiling: Decimal | None = None
    cash: Decimal = ZERO


@dataclass(frozen=True)
class ReadyEntry:
    entry: EarningsLedgerEntry
    trip: TripSession
    amount: Decimal
    # None: the automatic run sends it.
    reason: str | None = None
    limit: WeekLimit | None = None


@dataclass(frozen=True)
class PayeePay:
    """One payee's pay for one driver's jobs, before what is owed back out of it."""

    driver_profile_id: UUID
    # `job_payee`: the fleet or the driver profile.
    payee_subject_id: UUID
    currency: str
    # The fleet that is paid; None when it is the driver.
    fleet_name: str | None
    entries: tuple[ReadyEntry, ...]
    debts: tuple[tuple[UUID, Decimal], ...]

    @property
    def amount(self) -> Decimal:
        """What the transfer comes to, after debts."""
        return sum((part.cash for part in take_debts(self.entries, self.debts)), ZERO)


@dataclass(frozen=True)
class DriverPay(PayeePay):
    """Pay that can be sent now, and the checked account it goes to."""

    payee_version: PayeeVersion
    account_version: PayeeBankAccountVersion
    new_bank_account: bool
    refused_account: bool


@dataclass(frozen=True)
class BlockedPay(PayeePay):
    """Pay ready but for its payee's bank account: the newest one isn't checked, or there
    is none. Nothing can send it, and it uses none of the driver's weekly limits."""


@dataclass(frozen=True)
class EntryPart:
    """One entry's cash after debt, and the debt taken from it by trip."""

    entry: EarningsLedgerEntry
    cash: Decimal
    offsets: tuple[tuple[UUID, Decimal], ...]


def take_debts(
    entries: Sequence[ReadyEntry], debts: Iterable[tuple[UUID, Decimal]]
) -> list[EntryPart]:
    left = dict(debts)
    parts = []
    for item in entries:
        cash = item.amount
        offsets = []
        for trip_id, debt in left.items():
            taken = min(cash, debt)
            if taken > 0:
                offsets.append((trip_id, taken))
                left[trip_id] = debt - taken
                cash -= taken
        parts.append(EntryPart(item.entry, cash, tuple(offsets)))
    return parts


# --- which trips ----------------------------------------------------------------


def pay_awaits_release(released_by: datetime) -> ColumnElement[bool]:
    """TripSession rows with pay that was due its release check by then and has no
    hold. A release date still to come is a decision, not a wait."""
    return and_(
        exists().where(
            EarningsLedgerEntry.trip_session_id == TripSession.id,
            EarningsLedgerEntry.status == EarningsLedgerEntryStatus.PENDING.value,
            EarningsLedgerEntry.entry_type != EarningsLedgerEntryType.REVERSAL.value,
            func.coalesce(EarningsLedgerEntry.release_at, EarningsLedgerEntry.occurred_at)
            <= released_by,
        ),
        ~exists().where(FraudFlag.trip_session_id == TripSession.id, fraud_hold_active_clause()),
    )


def _owed_trips(now: datetime, driver_ids: Collection[UUID] | None) -> Select[Any]:
    """(driver, trip, payee) of each trip of an ended week that is owed money, has no
    hold, and whose driver is ready and has no open dispute. The payee is `job_payee`, or
    None where the job has no recorded terms: that pay can't be sent."""
    entry = EarningsLedgerEntry
    scope = [entry.status != EarningsLedgerEntryStatus.VOIDED.value]
    if driver_ids is not None:
        scope.append(entry.driver_profile_id.in_(driver_ids))
    worth = (
        select(
            entry.driver_profile_id,
            entry.trip_session_id,
            func.greatest(
                func.sum(
                    case(
                        (
                            entry.entry_type == EarningsLedgerEntryType.REVERSAL.value,
                            -entry.amount,
                        ),
                        (
                            entry.status.in_(
                                (
                                    EarningsLedgerEntryStatus.AVAILABLE.value,
                                    EarningsLedgerEntryStatus.PAID.value,
                                )
                            ),
                            entry.amount,
                        ),
                        else_=0,
                    )
                ),
                0,
            ).label("amount"),
        )
        .where(*scope)
        .group_by(entry.driver_profile_id, entry.trip_session_id)
        .subquery()
    )
    cash = (
        select(entry.trip_session_id, func.sum(PayoutLineEntry.amount).label("amount"))
        .join(PayoutLineEntry, PayoutLineEntry.ledger_entry_id == entry.id)
        .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
        .where(
            *scope,
            or_(
                PayoutBatchLine.reservation_active.is_(True),
                PayoutBatchLine.status == PayoutBatchLineStatus.SUCCEEDED.value,
            ),
        )
        .group_by(entry.trip_session_id)
        .subquery()
    )
    funded = (
        select(entry.trip_session_id, func.sum(PayoutRecoveryOffset.amount).label("amount"))
        .join(PayoutRecoveryOffset, PayoutRecoveryOffset.funding_entry_id == entry.id)
        .where(*scope)
        .group_by(entry.trip_session_id)
        .subquery()
    )
    received = (
        select(
            PayoutRecoveryOffset.source_trip_id,
            func.sum(PayoutRecoveryOffset.amount).label("amount"),
        )
        .group_by(PayoutRecoveryOffset.source_trip_id)
        .subquery()
    )
    week_end = lagos_week_utc_range(last_ended_week(now))[1]
    filters = [
        TripSession.ended_at <= week_end,
        worth.c.amount
        + func.coalesce(received.c.amount, 0)
        - func.coalesce(cash.c.amount, 0)
        - func.coalesce(funded.c.amount, 0)
        > 0,
        ~exists().where(FraudFlag.trip_session_id == TripSession.id, fraud_hold_active_clause()),
        ~exists().where(
            FraudDispute.driver_profile_id == worth.c.driver_profile_id,
            FraudDispute.status == FraudDisputeStatus.OPEN.value,
        ),
    ]
    if now < week_end + READY_AT_LATEST:
        filters.append(
            worth.c.driver_profile_id.not_in(
                select(TripSession.driver_profile_id).where(
                    TripSession.started_at < week_end,
                    or_(
                        TripSession.status == TripSessionStatus.ACTIVE.value,
                        trip_can_still_earn(),
                        pay_awaits_release(now),
                    ),
                )
            )
        )
    return (
        select(
            worth.c.driver_profile_id,
            worth.c.trip_session_id,
            case((AssignmentRuleBinding.id.is_not(None), job_payee())),
        )
        .join(TripSession, TripSession.id == worth.c.trip_session_id)
        .outerjoin(
            AssignmentRuleBinding, AssignmentRuleBinding.assignment_id == TripSession.assignment_id
        )
        .outerjoin(cash, cash.c.trip_session_id == worth.c.trip_session_id)
        .outerjoin(funded, funded.c.trip_session_id == worth.c.trip_session_id)
        .outerjoin(received, received.c.source_trip_id == worth.c.trip_session_id)
        .where(*filters)
        .order_by(worth.c.driver_profile_id, worth.c.trip_session_id)
    )


# --- the bank account -------------------------------------------------------------


async def payout_accounts(
    session: AsyncSession, subjects: set[tuple[UUID, UUID]]
) -> dict[UUID, tuple[PayeeVersion, PayeeBankAccountVersion]]:
    """The current payee version and checked bank account of each (driver profile, driver
    user) or (fleet, owner user), by profile or fleet; none where the newest account is
    not checked."""
    payees = {
        payee_id: subject_id
        for payee_id, subject_id in (
            await session.execute(
                select(Payee.id, Payee.subject_id).where(
                    tuple_(Payee.subject_id, Payee.tenant_id).in_(subjects)
                )
            )
        ).tuples()
    }
    versions = {
        row.payee_id: row
        for row in await session.scalars(
            select(PayeeVersion)
            .where(PayeeVersion.payee_id.in_(payees))
            .order_by(PayeeVersion.payee_id, PayeeVersion.version.desc())
            .distinct(PayeeVersion.payee_id)
        )
    }
    rows = (
        await session.execute(
            select(
                PayeeBankAccount.payee_id,
                PayeeBankAccountVersion,
                exists().where(
                    PayeeBankAccountPayoutVerification.bank_account_version_id
                    == PayeeBankAccountVersion.id
                ),
            )
            .join(PayeeBankAccount, PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id)
            .where(PayeeBankAccount.payee_id.in_(payees))
            .order_by(PayeeBankAccount.payee_id, PayeeBankAccountVersion.version.desc())
            .distinct(PayeeBankAccount.payee_id)
        )
    ).tuples()
    return {
        payees[payee_id]: (versions[payee_id], account)
        for payee_id, account, verified in rows
        if verified and account.payee_version_id == versions[payee_id].id
    }


async def accounts_paid_before(session: AsyncSession, account_ids: Collection[UUID]) -> set[UUID]:
    """One admin may add and check a bank account (D29), so the first payment to an
    account stays with a person until one has reached it."""
    return set(
        await session.scalars(
            select(PayoutBatchLine.bank_account_version_id).where(
                PayoutBatchLine.bank_account_version_id.in_(account_ids),
                PayoutBatchLine.status == PayoutBatchLineStatus.SUCCEEDED.value,
            )
        )
    )


async def accounts_that_refused(session: AsyncSession, account_ids: Collection[UUID]) -> set[UUID]:
    """The accounts whose last answer from the bank was a returned payment. Encrypting an
    account again makes a new version of the same account, with the same reference."""
    account = PayeeBankAccountVersion
    paid = aliased(PayeeBankAccountVersion)
    last = (
        select(account.id, PayoutBatchLine.status)
        .join(
            paid,
            and_(
                paid.bank_account_id == account.bank_account_id,
                paid.verification_reference_sha256 == account.verification_reference_sha256,
            ),
        )
        .join(PayoutBatchLine, PayoutBatchLine.bank_account_version_id == paid.id)
        .where(
            account.id.in_(account_ids),
            PayoutBatchLine.status.in_(
                (PayoutBatchLineStatus.SUCCEEDED.value, PayoutBatchLineStatus.FAILED.value)
            ),
        )
        .order_by(
            account.id,
            PayoutBatchLine.last_provider_evidence_at.desc().nulls_last(),
            PayoutBatchLine.id,
        )
        .distinct(account.id)
        .subquery()
    )
    return set(
        await session.scalars(
            select(last.c.id).where(last.c.status == PayoutBatchLineStatus.FAILED.value)
        )
    )


# --- the week ceilings --------------------------------------------------------------


@dataclass
class _WeekPosition:
    """What a driver has earned in one pay week, across all campaigns, and the weekly
    amounts of the jobs behind it (None for a job without one)."""

    earned: Decimal = ZERO
    weekly_amounts: set[Decimal | None] = field(default_factory=set)

    @property
    def ceiling(self) -> Decimal | None:
        return next(iter(self.weekly_amounts)) if len(self.weekly_amounts) == 1 else None


def week_limit_reason(position: _WeekPosition) -> str | None:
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
    """The position of each (driver, pay week), corrections included."""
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


def _money(value: object) -> Decimal:
    return Decimal(str(value)).quantize(Decimal("0.01"))


def _positive_days(amount_by_day: dict[str, Any] | None) -> dict[date, Decimal]:
    return {
        date.fromisoformat(key): _money(value)
        for key, value in (amount_by_day or {}).items()
        if _money(value) > 0
    }


def _charged_weeks(
    amount: Decimal, trip: TripSession, days: dict[date, Decimal]
) -> dict[date, Decimal]:
    """Cash by the pay weeks it was worked in. Cash that is not exactly the trip's own
    pay is charged whole to every week the trip touches."""
    if sum(days.values(), ZERO) != amount:
        assert trip.ended_at is not None  # Only an ended trip is priced.
        return dict.fromkeys(lagos_weeks(trip.started_at, trip.ended_at), amount)
    weeks: dict[date, Decimal] = {}
    for day, value in days.items():
        week = lagos_week_start(day)
        weeks[week] = weeks.get(week, ZERO) + value
    return weeks


async def _cash_by_week(
    session: AsyncSession, driver_ids: Collection[UUID]
) -> dict[UUID, dict[date, Decimal] | None]:
    """What each driver was sent, or is being sent, by the weeks it was worked in.
    None where a stored day split cannot be read: nothing more is sent automatically."""
    rows = (
        await session.execute(
            select(PayoutLineEntry.amount, PayoutCalculation, TripSession)
            .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutLineEntry.ledger_entry_id)
            .join(TripSession, TripSession.id == EarningsLedgerEntry.trip_session_id)
            .outerjoin(
                PayoutCalculation,
                PayoutCalculation.id == EarningsLedgerEntry.payout_calculation_id,
            )
            .where(
                PayoutBatchLine.driver_profile_id.in_(driver_ids),
                PayoutBatchLine.currency == AUTOMATIC_CURRENCY,
                PayoutBatchLine.status.not_in(
                    (PayoutBatchLineStatus.VOID.value, PayoutBatchLineStatus.FAILED.value)
                ),
            )
        )
    ).all()
    totals: dict[UUID, dict[date, Decimal] | None] = {driver_id: {} for driver_id in driver_ids}
    for amount, calculation, trip in rows:
        cash = totals[trip.driver_profile_id]
        if cash is None:
            continue
        days: dict[date, Decimal] = {}
        if calculation is not None:
            try:
                days = {
                    date.fromisoformat(day): _money(value)
                    for day, value in calculation.amount_by_day.items()
                }
            except (ValueError, TypeError, InvalidOperation, AttributeError):
                days = {}
            if (
                calculation.trip_session_id != trip.id
                or not days
                or any(value < 0 for value in days.values())
            ):
                totals[trip.driver_profile_id] = None
                continue
        for week, value in _charged_weeks(_money(amount), trip, days).items():
            cash[week] = cash.get(week, ZERO) + value
    return totals


# --- what the automatic run leaves to a person ----------------------------------------


@dataclass
class _Facts:
    entries_by_trip: dict[UUID, list[EarningsLedgerEntry]]
    calculations: dict[UUID, PayoutCalculation]
    positions: dict[UUID, TripPosition]
    flagged_trips: set[UUID]
    refused: set[UUID]
    released_earlier: set[UUID]
    paid_accounts: set[UUID]
    weeks: dict[tuple[UUID, date], _WeekPosition]
    cash: dict[UUID, dict[date, Decimal] | None]


async def _load_facts(
    session: AsyncSession,
    entries: list[EarningsLedgerEntry],
    accounts: dict[UUID, tuple[PayeeVersion, PayeeBankAccountVersion]],
) -> _Facts:
    entries_by_trip: dict[UUID, list[EarningsLedgerEntry]] = {}
    for entry in entries:
        assert entry.trip_session_id is not None
        entries_by_trip.setdefault(entry.trip_session_id, []).append(entry)
    calculations = {
        row.id: row
        for row in await session.scalars(
            select(PayoutCalculation).where(PayoutCalculation.trip_session_id.in_(entries_by_trip))
        )
    }
    flagged = await session.scalars(
        select(FraudFlag.trip_session_id).where(FraudFlag.trip_session_id.in_(entries_by_trip))
    )
    refused: set[UUID] = set()
    released_earlier: set[UUID] = set()
    for entry_id, line_status in (
        await session.execute(
            select(PayoutLineEntry.ledger_entry_id, PayoutBatchLine.status)
            .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
            .where(
                PayoutLineEntry.ledger_entry_id.in_([entry.id for entry in entries]),
                or_(
                    PayoutBatchLine.status == PayoutBatchLineStatus.FAILED.value,
                    PayoutBatchLine.void_reason.in_(PERSON_ONLY_VOID_REASONS),
                ),
            )
        )
    ).tuples():
        failed = line_status == PayoutBatchLineStatus.FAILED.value
        (refused if failed else released_earlier).add(entry_id)
    return _Facts(
        entries_by_trip=entries_by_trip,
        calculations=calculations,
        positions=await trip_positions(session, calculations.values()),
        flagged_trips=set(flagged),
        refused=refused,
        released_earlier=released_earlier,
        paid_accounts=await accounts_paid_before(
            session, [account.id for _, account in accounts.values()]
        ),
        weeks=await _week_positions(
            session,
            {
                (calculation.driver_profile_id, lagos_week_start(day))
                for calculation in calculations.values()
                for day in _positive_days(calculation.amount_by_day)
            },
        ),
        cash=await _cash_by_week(session, {entry.driver_profile_id for entry in entries}),
    )


def _person_reason(
    facts: _Facts, entry: EarningsLedgerEntry, account: PayeeBankAccountVersion
) -> str | None:
    """Why the entry is not provably clean trip pay, whatever the week's limits."""
    assert entry.trip_session_id is not None
    if entry.currency != AUTOMATIC_CURRENCY:
        return "not_naira"
    if entry.entry_type != EarningsLedgerEntryType.TRIP_PAYOUT.value:
        return "adjusted"
    calculation = (
        facts.calculations.get(entry.payout_calculation_id) if entry.payout_calculation_id else None
    )
    if calculation is None or calculation.status != PayoutCalculationStatus.CALCULATED.value:
        return "not_weekly_pay"
    if entry.id in facts.refused:
        return "bank_refused"
    if account.id not in facts.paid_accounts:
        return "new_bank_account"
    if entry.id in facts.released_earlier:
        return "released_earlier"
    if entry.trip_session_id in facts.flagged_trips:
        return "flagged"
    days = _positive_days(calculation.amount_by_day)
    others = (
        other
        for other in facts.entries_by_trip[entry.trip_session_id]
        if other.id != entry.id and other.status != EarningsLedgerEntryStatus.VOIDED.value
    )
    if (
        any(others)
        or _money(calculation.final_payout) != entry.amount
        or sum(days.values(), ZERO) != entry.amount
        or _positive_days(facts.positions[entry.trip_session_id].amount_by_day) != days
    ):
        return "adjusted"
    return None


def _within_week_limits(facts: _Facts, items: list[ReadyEntry]) -> list[ReadyEntry]:
    """One payee's entries, with those over a weekly limit left to a person. The limits
    are the driver's: each entry sent counts against the next, to any payee."""
    result = []
    for item in items:
        if item.reason is not None:
            result.append(item)
            continue
        driver_id = item.entry.driver_profile_id
        cash = facts.cash[driver_id]
        limit = None
        charges: dict[date, Decimal] = {}
        if cash is None:
            limit = WeekLimit(None, "cash_position_unavailable")
        else:
            assert item.entry.payout_calculation_id is not None  # `_person_reason` checked it.
            calculation = facts.calculations[item.entry.payout_calculation_id]
            charges = _charged_weeks(
                item.amount, item.trip, _positive_days(calculation.amount_by_day)
            )
            for week, amount in sorted(charges.items()):
                position = facts.weeks.get((driver_id, week), _WeekPosition())
                spent = cash.get(week, ZERO)
                reason = week_limit_reason(position)
                if reason is None and spent + amount > (position.ceiling or ZERO):
                    reason = "over_weekly_limit"
                if reason is not None:
                    limit = WeekLimit(week, reason, position.earned, position.ceiling, spent)
                    break
        if limit is not None:
            reason = limit.reason if limit.reason in TO_PAY_REASONS else "over_weekly_limit"
            result.append(ReadyEntry(item.entry, item.trip, item.amount, reason, limit))
            continue
        assert cash is not None
        for week, amount in charges.items():
            cash[week] = cash.get(week, ZERO) + amount
        result.append(item)
    return result


# --- the one answer ---------------------------------------------------------------


async def ready_driver_pay(
    session: AsyncSession,
    *,
    now: datetime,
    settings: Settings,
    driver_ids: Collection[UUID] | None = None,
    leave_out: Collection[tuple[UUID, UUID]] = (),
) -> list[DriverPay]:
    """What can be sent now for every driver, or these drivers, by driver, payee and
    currency. `leave_out`: the (driver, payee id)s already paid for the week, whose pay
    then uses none of the driver's weekly limits."""
    ready, _ = await ready_and_blocked_pay(
        session, now=now, settings=settings, driver_ids=driver_ids, leave_out=leave_out
    )
    return ready


async def ready_and_blocked_pay(
    session: AsyncSession,
    *,
    now: datetime,
    settings: Settings,
    driver_ids: Collection[UUID] | None = None,
    leave_out: Collection[tuple[UUID, UUID]] = (),
) -> tuple[list[DriverPay], list[BlockedPay]]:
    """`ready_driver_pay`, and the pay only a bank account holds up, for Finance to read."""
    trips_by_driver: dict[UUID, list[UUID]] = {}
    without_terms = []
    for driver_id, trip_id, payee in (await session.execute(_owed_trips(now, driver_ids))).tuples():
        if payee is None:
            without_terms.append(str(trip_id))
        else:
            trips_by_driver.setdefault(driver_id, []).append(trip_id)
    if without_terms:
        report_unexpected(
            RuntimeError(f"Pay is owed on trips whose job has no terms: {without_terms}")
        )
    drivers = list(trips_by_driver)
    ready: list[DriverPay] = []
    blocked: list[BlockedPay] = []
    for start in range(0, len(drivers), DRIVERS_PER_READ):
        some = drivers[start : start + DRIVERS_PER_READ]
        some_ready, some_blocked = await _drivers_pay(
            session,
            {trip_id for driver in some for trip_id in trips_by_driver[driver]},
            settings,
            leave_out,
        )
        ready += some_ready
        blocked += some_blocked
    return ready, blocked


async def _drivers_pay(
    session: AsyncSession,
    trip_ids: set[UUID],
    settings: Settings,
    leave_out: Collection[tuple[UUID, UUID]],
) -> tuple[list[DriverPay], list[BlockedPay]]:
    rows = (
        await session.execute(
            entries_with_payee()
            .add_columns(TripSession)
            .where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
            .order_by(EarningsLedgerEntry.id)
            .execution_options(populate_existing=True)
        )
    ).tuples()
    trips = {}
    payees = {}
    entries = []
    for entry, payee, trip in rows:
        trips[trip.id] = trip
        payees[trip.id] = payee
        entries.append(entry)
    fleets = {
        fleet.id: fleet
        for fleet in await session.scalars(select(Fleet).where(Fleet.id.in_(payees.values())))
    }
    accounts = await payout_accounts(
        session,
        {(entry.driver_profile_id, entry.driver_user_id) for entry in entries}
        | {(fleet.id, fleet.owner_user_id) for fleet in fleets.values()},
    )
    assessments = await load_current_assessments(session, trip_ids=trip_ids, settings=settings)
    money = await trip_money_positions(session, entries)
    facts = await _load_facts(session, entries, accounts)
    reserved = set(
        await session.scalars(
            select(PayoutLineEntry.ledger_entry_id)
            .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
            .where(
                PayoutLineEntry.ledger_entry_id.in_([entry.id for entry in entries]),
                PayoutBatchLine.reservation_active.is_(True),
            )
        )
    )

    def order(entry: EarningsLedgerEntry):
        # Within a trip, what the label still calls unpaid goes first.
        paid = entry.status == EarningsLedgerEntryStatus.PAID.value
        return trips[entry.trip_session_id].ended_at, entry.trip_session_id, paid, entry.id

    left = {scope: position.batch_payable for scope, position in money.items()}
    by_payee: dict[tuple[UUID, UUID, str], list[ReadyEntry]] = {}
    for entry in sorted(entries, key=order):
        assert entry.trip_session_id is not None
        payee = payees[entry.trip_session_id]
        account = accounts.get(payee)
        if (
            (account is not None and (entry.driver_profile_id, account[0].payee_id) in leave_out)
            or not assessments[entry.trip_session_id].current
            or entry.id in reserved
            or entry.entry_type == EarningsLedgerEntryType.REVERSAL.value
            or entry.status
            not in {
                EarningsLedgerEntryStatus.AVAILABLE.value,
                EarningsLedgerEntryStatus.PAID.value,
            }
        ):
            continue
        # The trip's remainder is shared: it goes down as its entries take it.
        scope = (entry.trip_session_id, entry.currency)
        amount = min(entry.amount, left[scope])
        if amount <= 0:
            continue
        left[scope] -= amount
        by_payee.setdefault((entry.driver_profile_id, payee, entry.currency), []).append(
            ReadyEntry(
                entry,
                trips[entry.trip_session_id],
                amount,
                _person_reason(facts, entry, account[1]) if account else None,
            )
        )
    debts = await driver_debts(session, {(driver, currency) for driver, _, currency in by_payee})
    refused_accounts = await accounts_that_refused(
        session, {accounts[payee][1].id for _, payee, _ in by_payee if payee in accounts}
    )
    ready = [
        DriverPay(
            driver_profile_id=driver_id,
            payee_subject_id=payee,
            currency=currency,
            fleet_name=fleets[payee].name if payee in fleets else None,
            payee_version=accounts[payee][0],
            account_version=accounts[payee][1],
            new_bank_account=accounts[payee][1].id not in facts.paid_accounts,
            refused_account=accounts[payee][1].id in refused_accounts,
            entries=tuple(_within_week_limits(facts, items)),
            debts=tuple(debts.get((driver_id, payee, currency), ())),
        )
        for (driver_id, payee, currency), items in by_payee.items()
        if payee in accounts
    ]
    blocked = [
        BlockedPay(
            driver_profile_id=driver_id,
            payee_subject_id=payee,
            currency=currency,
            fleet_name=fleets[payee].name if payee in fleets else None,
            entries=tuple(items),
            debts=tuple(debts.get((driver_id, payee, currency), ())),
        )
        for (driver_id, payee, currency), items in by_payee.items()
        if payee not in accounts
    ]
    return ready, blocked


async def lock_ready_driver_pay(
    session: AsyncSession,
    driver_ids: Collection[UUID],
    *,
    now: datetime,
    settings: Settings,
    leave_out: Collection[tuple[UUID, UUID]] = (),
) -> list[DriverPay]:
    """`ready_driver_pay` of these drivers with everything it rests on locked. Callers
    hold the drivers' fraud scopes. Trips are locked before money, so when a trip became
    payable while waiting, the locks are given back and the choice starts over."""
    while True:
        owed = (await session.execute(_owed_trips(now, driver_ids))).tuples().all()
        trip_ids = {trip_id for _, trip_id, _ in owed}
        savepoint = await session.begin_nested()
        await lock_fraud_hold_scopes(session, trip_ids)
        for driver_id in sorted({driver_id for driver_id, _, _ in owed}, key=str):
            await lock_driver_money_scope(session, driver_profile_id=driver_id)
        await session.execute(
            select(EarningsLedgerEntry.id)
            .where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
            .order_by(EarningsLedgerEntry.id)
            .with_for_update()
        )
        await session.execute(
            select(Payee.id)
            .where(Payee.subject_id.in_({payee for _, _, payee in owed if payee}))
            .order_by(Payee.id)
            .with_for_update()
        )
        ready = await ready_driver_pay(
            session, now=now, settings=settings, driver_ids=driver_ids, leave_out=leave_out
        )
        if {item.trip.id for pay in ready for item in pay.entries} <= trip_ids:
            await savepoint.commit()
            return ready
        await savepoint.rollback()
        # What was read under the locks given back may be out of date.
        session.expire_all()
