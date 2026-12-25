"""Read-only driver presentation of persisted work and settlement evidence."""

from collections.abc import Collection
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from starlette import status

from app.core.errors import AppError
from app.models.disbursement import (
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutLineEntry,
    PayoutSubmissionIntent,
)
from app.models.fleet import Fleet
from app.models.payout import AssignmentRuleBinding, EarningsLedgerEntry, PayoutCalculation
from app.models.trip import TripSession
from app.models.trip_analytics import FraudFlag
from app.schemas.payouts import (
    DriverAreaDayRead,
    DriverEarningsPartRead,
    EarningsWorkDayRead,
)
from app.services.drivers import get_required_driver_profile_with_user_by_user_id
from app.services.payout_balances import (
    TripMoneyPosition,
    may_be_at_the_bank,
    trip_money_positions,
)
from app.services.payout_eligibility import FULL_WEEK_SECONDS, lagos_week_start
from app.services.payout_operations import (
    bank_checks_waiting,
    line_trip_parts,
    paid_fleet_name,
    pay_weeks,
)
from app.services.payout_selection import payout_accounts
from app.services.payouts.breakdown import overpaid_deductions
from app.services.payouts.common import lagos_day_for
from app.services.payouts.ledger import counted_calculations, trip_positions, worked_days
from app.services.payouts.read import driver_earnings_summary


def work_day_reads(days: dict[date, Decimal]) -> list[EarningsWorkDayRead]:
    return [EarningsWorkDayRead(day=day, amount=amount) for day, amount in days.items()]


ACTIVE_HOLD_FLAG_STATUSES = ("open", "confirmed")


async def _held_trips(session, entries) -> set[UUID]:
    """The trips whose unpaid money a review holds."""
    return set(
        await session.scalars(
            select(FraudFlag.trip_session_id).where(
                FraudFlag.trip_session_id.in_({entry.trip_session_id for entry in entries}),
                FraudFlag.status.in_(ACTIVE_HOLD_FLAG_STATUSES),
            )
        )
    )


async def _fleets_by_trip(session, entries) -> dict[UUID, Fleet]:
    """The fleet paid for each trip; a trip the driver is paid for is not in it (D235)."""
    rows = await session.execute(
        select(TripSession.id, Fleet)
        .join(
            AssignmentRuleBinding, AssignmentRuleBinding.assignment_id == TripSession.assignment_id
        )
        .join(Fleet, Fleet.id == AssignmentRuleBinding.fleet_id)
        .where(TripSession.id.in_({entry.trip_session_id for entry in entries}))
    )
    return dict(rows.tuples().all())


async def enrich_driver_ledger(session, entries, responses):
    """Adds each entry's work days and how its latest payment stands."""
    held_trips = await _held_trips(session, entries)
    lines: dict[UUID, list[PayoutBatchLine]] = {entry.id: [] for entry in entries}
    at_the_bank: set[UUID] = set()
    for entry_id, line, intent_state in (
        await session.execute(
            select(PayoutLineEntry.ledger_entry_id, PayoutBatchLine, PayoutSubmissionIntent.state)
            .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
            .outerjoin(
                PayoutSubmissionIntent,
                PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id,
            )
            .where(
                PayoutLineEntry.ledger_entry_id.in_(lines),
                PayoutBatchLine.status != PayoutBatchLineStatus.VOID.value,
            )
            .order_by(PayoutBatchLine.created_at, PayoutBatchLine.id)
        )
    ).tuples():
        lines[entry_id].append(line)
        if may_be_at_the_bank(line.status, intent_state):
            at_the_bank.add(line.id)
    days = await worked_days(session, entries)
    for entry, response in zip(entries, responses, strict=True):
        response.work_days = work_day_reads(days[entry.id])
        history = lines[entry.id]
        response.paid_at = max(
            (
                line.reconciled_at
                for line in history
                if line.status == PayoutBatchLineStatus.SUCCEEDED.value and line.reconciled_at
            ),
            default=None,
        )
        # A held trip's payment is refused until the bank may have it.
        response.being_sent = any(
            line.reservation_active
            and (line.id in at_the_bank or entry.trip_session_id not in held_trips)
            for line in history
        )
        response.payment_returned = bool(history) and (
            history[-1].status == PayoutBatchLineStatus.FAILED.value
        )
    return responses


LAGOS = ZoneInfo("Africa/Lagos")


def earnings_unavailable() -> AppError:
    return AppError(
        "EARNINGS_DAYS_UNAVAILABLE",
        "Your complete earnings history could not be verified",
        status_code=status.HTTP_409_CONFLICT,
    )


def _entry_sign(entry):
    return 0 if entry.status == "voided" else -1 if entry.entry_type == "reversal" else 1


def _recovery_days(members, position):
    """Manual deductions keep their work day; other debt uses the first trip day."""
    work_days = {id(entry): response.work_days for entry, response in members}
    result = {}
    for entry, part in overpaid_deductions([entry for entry, _ in members], position):
        [allocation] = work_days[id(entry)]
        result[allocation.day] = result.get(allocation.day, Decimal(0)) + part
    first_day = min(day.day for _, response in members for day in response.work_days)
    result[first_day] = result.get(first_day, Decimal(0)) + (
        position.debt - sum(result.values(), Decimal(0))
    )
    return result


def _day_amounts(members, position) -> dict[date, Decimal]:
    """The trip's pay by work day; a floor on its total lands on the first day."""
    amounts: dict[date, Decimal] = {}
    for entry, response in members:
        for allocation in response.work_days:
            amounts[allocation.day] = amounts.get(allocation.day, Decimal(0)) + (
                _entry_sign(entry) * allocation.amount
            )
    amounts[min(amounts)] += position.earned_net - sum(amounts.values(), Decimal(0))
    return amounts


def _fill_days(amounts: dict[date, Decimal], money: Decimal) -> dict[date, Decimal]:
    """Part of a trip's money covers its days from the earliest."""
    filled = {}
    for day in sorted(amounts):
        filled[day] = min(max(amounts[day], Decimal(0)), money)
        money -= filled[day]
    return filled


def _paid_days(
    members, amounts: dict[date, Decimal], position: TripMoneyPosition
) -> dict[date, Decimal]:
    """What was settled for each work day: all that reached the driver or went to a debt
    while some of it is still to be deducted, then what is left of it (D140)."""
    if position.debt:
        position = replace(position, offsets_received=Decimal(0))
    paid = position.settled
    if len(amounts) == 1:
        return dict.fromkeys(amounts, paid)
    if paid >= position.earned_net:
        debt = _recovery_days(members, position)
        return _fill_days(
            {day: amount + debt.get(day, Decimal(0)) for day, amount in amounts.items()}, paid
        )
    # Later pay on a paid trip: the settled entries are exactly the money that went out.
    settled = dict.fromkeys(amounts, Decimal(0))
    for entry, response in members:
        if entry.status == "paid" or entry.entry_type == "reversal":
            for allocation in response.work_days:
                settled[allocation.day] += _entry_sign(entry) * allocation.amount
    exact = sum(settled.values(), Decimal(0)) == paid and min(settled.values()) >= 0
    return settled if exact else _fill_days(amounts, paid)


def _debt_days(
    settled_days: dict[date, Decimal], position: TripMoneyPosition
) -> dict[date, Decimal]:
    """The settled money that went to a debt. Cash that was taken back no longer stands
    for any of the trip's pay (D140)."""
    cash = position.cash_paid
    if not position.debt:
        cash = max(cash - position.offsets_received, Decimal(0))
    settled = sum(settled_days.values(), Decimal(0))
    return _fill_days(settled_days, max(settled - cash, Decimal(0)))


def _owed_days(amounts, paid_days, outstanding) -> dict[date, Decimal]:
    """What is still owed for each work day."""
    if outstanding == 0:
        return {}
    owed = {day: max(amount - paid_days[day], Decimal(0)) for day, amount in amounts.items()}
    owed[max(owed, key=owed.__getitem__)] += outstanding - sum(owed.values(), Decimal(0))
    return {day: amount for day, amount in owed.items() if amount > 0}


def _held(members, position: TripMoneyPosition, held_trips: set[UUID]) -> bool:
    """Whether something other than the bank keeps the trip's unpaid money back."""
    return any(
        entry.status == "reversed"
        or (
            entry.status == "paid"
            and not response.paid_at
            and position.cash_paid + position.offsets_funded == 0
        )
        or entry.trip_session_id in held_trips
        for entry, response in members
    )


# A day's money in the order it moves.
PART_STATUSES = (
    "paid",
    "went_to_debt",
    "fleet_went_to_debt",
    "being_sent",
    "ready",
    "being_checked",
    "returned",
    "fleet_returned",
    "on_hold",
)


def group_earnings_days(
    entries, responses, held_trips: set[UUID], positions, fleet_trips: Collection[UUID]
) -> tuple[list[dict], dict[str, Decimal]]:
    """Each work day's pay, and how much of it stands where.

    A day can hold money in several states, so each state carries its own amount. Only cash
    is paid; pay that went to money the driver owed says so. A held trip's money is being
    sent only when the bank may have it, and is never called returned. Headline held money
    counts each trip's unpaid award once. `fleet_trips`: the trips a fleet is paid for.
    """
    trips: dict[tuple[UUID | None, str], list] = {}
    for entry, response in zip(entries, responses, strict=True):
        scope = (entry.trip_session_id, entry.currency)
        if entry.status == "voided" and positions[scope].cash_paid == 0:
            continue
        if not response.work_days:
            raise earnings_unavailable()
        trips.setdefault(scope, []).append((entry, response))
    groups: dict[tuple[date, str], dict] = {}
    held_amounts: dict[str, Decimal] = {}
    for (trip_id, currency), members in trips.items():
        position = positions[(trip_id, currency)]
        outstanding = max(position.earned_net - position.settled, Decimal(0))
        held = outstanding > 0 and _held(members, position, held_trips)
        sending = min(position.in_flight + (0 if held else position.reserved), outstanding)
        if held:
            held_amounts[currency] = held_amounts.get(currency, Decimal(0)) + (
                outstanding - sending
            )
        released = all(entry.status in {"available", "paid"} for entry, _ in members)
        waiting = "on_hold" if held else "ready" if released else "being_checked"
        amounts = _day_amounts(members, position)
        settled_days = _paid_days(members, amounts, position)
        debt_days = _debt_days(settled_days, position)
        # A payment the bank reversed after part of it was taken back settles below zero.
        cash_days = {
            day: max(money, Decimal(0)) - debt_days[day] for day, money in settled_days.items()
        }
        owed = _owed_days(amounts, settled_days, outstanding)
        sent_days = _fill_days(owed, sending)
        left_days = {day: amount - sent_days[day] for day, amount in owed.items()}
        sent_back = sum(
            (entry.amount for entry, response in members if response.payment_returned), Decimal(0)
        )
        returned_days = _fill_days(left_days, Decimal(0) if held else sent_back)
        dates = [response.paid_at for _, response in members if response.paid_at]
        deductions = _recovery_days(members, position)
        worked = {
            allocation.day
            for _, response in members
            for allocation in response.work_days
            if allocation.amount
        }
        whose = "fleet_" if trip_id in fleet_trips else ""
        for day, amount in amounts.items():
            group = groups.setdefault(
                (day, currency),
                {
                    "amount": Decimal(0),
                    "to_deduct": Decimal(0),
                    "parts": dict.fromkeys(PART_STATUSES, Decimal(0)),
                    "paid_dates": [],
                    "trip_ids": set(),
                },
            )
            group["amount"] += amount
            group["to_deduct"] += deductions.get(day, Decimal(0))
            if trip_id and day in worked:
                group["trip_ids"].add(trip_id)
            if cash_days[day] > 0:
                group["paid_dates"] += dates
            returned = returned_days.get(day, Decimal(0))
            for part, money in (
                ("paid", cash_days[day]),
                (f"{whose}went_to_debt", debt_days[day]),
                ("being_sent", sent_days.get(day, Decimal(0))),
                (f"{whose}returned", returned),
                (waiting, left_days.get(day, Decimal(0)) - returned),
            ):
                group["parts"][part] += money
    days = [
        {
            "day": day,
            "currency": currency,
            "amount": group["amount"],
            "parts": [
                {
                    "status": status,
                    "amount": amount,
                    "paid_at": max(group["paid_dates"], default=None) if status == "paid" else None,
                }
                for status, amount in group["parts"].items()
                if amount > 0
            ],
            "trip_ids": sorted(group["trip_ids"], key=str),
            "to_deduct": group["to_deduct"],
        }
        for (day, currency), group in sorted(groups.items(), key=lambda item: item[0][1])
    ]
    days.sort(key=lambda row: row["day"], reverse=True)
    return days, held_amounts


async def trip_earnings_parts(session, entries, responses) -> list[DriverEarningsPartRead]:
    """Where one trip's money stands: the parts of its days, added up."""
    days, _ = group_earnings_days(
        entries,
        responses,
        await _held_trips(session, entries),
        await trip_money_positions(session, entries),
        await _fleets_by_trip(session, entries),
    )
    found = [part for day in days for part in day["parts"]]
    return [
        DriverEarningsPartRead(
            status=status,
            amount=sum((part["amount"] for part in parts), Decimal(0)),
            paid_at=max((part["paid_at"] for part in parts if part["paid_at"]), default=None),
        )
        for status in PART_STATUSES
        if (parts := [part for part in found if part["status"] == status])
    ]


def earnings_totals(
    days: list[dict], lifetime: dict[str, Decimal], today: date, held_amounts: dict[str, Decimal]
) -> list[dict]:
    """Today, this Monday-to-Sunday Lagos week, all time, and unpaid money a review holds."""
    week_start = lagos_week_start(today)
    week_end = week_start + timedelta(days=6)
    totals = []
    for currency in sorted(lifetime):
        rows = [row for row in days if row["currency"] == currency]
        totals.append(
            {
                "currency": currency,
                "today": sum((row["amount"] for row in rows if row["day"] == today), Decimal(0)),
                "this_week": sum(
                    (row["amount"] for row in rows if week_start <= row["day"] <= week_end),
                    Decimal(0),
                ),
                "total": lifetime[currency],
                "on_hold": held_amounts.get(currency, Decimal(0)),
            }
        )
    return totals


async def driver_earnings_days(session, *, user_id: UUID, settings, respond) -> dict:
    """One read for driver Home and Earnings: every day plus the headline totals."""
    profile, _ = await get_required_driver_profile_with_user_by_user_id(session, user_id)
    entries = list(
        await session.scalars(
            select(EarningsLedgerEntry)
            .where(
                EarningsLedgerEntry.driver_profile_id == profile.id,
                EarningsLedgerEntry.driver_user_id == user_id,
            )
            .order_by(EarningsLedgerEntry.occurred_at.desc(), EarningsLedgerEntry.id)
        )
    )
    responses = await enrich_driver_ledger(session, entries, [respond(entry) for entry in entries])
    held_trips = await _held_trips(session, entries)
    positions = await trip_money_positions(session, entries)
    fleets = await _fleets_by_trip(session, entries)
    days, held_amounts = group_earnings_days(entries, responses, held_trips, positions, fleets)
    summary = await driver_earnings_summary(
        session, user_id=user_id, currency=None, settings=settings
    )
    # The summary adds a zero row in the default currency for a driver with no entries.

    lifetime = {
        row.currency: row.lifetime_earned_amount
        for row in summary.totals_by_currency
        if row.ledger_entry_count
    }
    for row in days:
        lifetime.setdefault(row["currency"], Decimal(0))
    today = datetime.now(UTC).astimezone(LAGOS).date()
    area_days = await _area_days(
        session, profile.id, posted={entry.payout_calculation_id for entry in entries}
    )
    return {
        "totals": earnings_totals(days, lifetime, today, held_amounts),
        "days": days,
        "payments": await _driver_payments(session, profile.id),
        "owed": _owed_by_payee(positions, fleets),
        "payees": await _payees(session, profile, positions, fleets),
        "own_pay_waits": await _own_pay_waits(session, profile, positions, fleets),
        "area_days": area_days,
        "week_area_seconds": sum(
            row.seconds for row in area_days if lagos_week_start(row.day) == lagos_week_start(today)
        ),
        "full_week_seconds": FULL_WEEK_SECONDS,
    }


def _owed_by_payee(positions, fleets: dict[UUID, Fleet]) -> list[dict]:
    """What each payee was overpaid: it only comes off that payee's later pay."""
    owed: dict[tuple[UUID | None, str], dict] = {}
    for (trip_id, currency), position in positions.items():
        if position.debt <= 0:
            continue
        fleet = fleets.get(trip_id)
        row = owed.setdefault(
            (fleet.id if fleet else None, currency),
            {"paid_to": fleet.name if fleet else None, "amount": Decimal(0), "currency": currency},
        )
        row["amount"] += position.debt
    return sorted(owed.values(), key=_payee_order)


def _payee_order(row: dict) -> tuple[bool, str]:
    return row["paid_to"] is None, row["paid_to"] or ""


async def _payees(session, profile, positions, fleets: dict[UUID, Fleet]) -> list[str | None]:
    unpaid = {
        fleets[trip_id].name if trip_id in fleets else None
        for (trip_id, _), position in positions.items()
        if position.earned_net > position.settled
    }
    current = await session.get(Fleet, profile.fleet_id) if profile.fleet_id else None
    return sorted(unpaid | {current.name if current else None}, key=lambda n: (n is None, n or ""))


async def _own_pay_waits(session, profile, positions, fleets: dict[UUID, Fleet]) -> str | None:
    """Whether pay to the driver themselves waits for their bank account, as To pay
    tells Finance (`payable_driver_rows`)."""
    unsent = any(
        trip_id not in fleets
        and position.earned_net > position.settled + position.reserved + position.in_flight
        for (trip_id, _), position in positions.items()
    )
    if not unsent or await payout_accounts(session, {(profile.id, profile.user_id)}):
        return None
    checking = await bank_checks_waiting(session, {profile.id})
    return "bank_details_checking" if checking else "bank_details_needed"


async def _driver_payments(session, driver_profile_id: UUID) -> list[dict]:
    """The transfers for the driver's jobs, newest first, with who they go to and their
    trips: on their way, received or returned by the bank."""
    rows = (
        await session.execute(
            select(PayoutBatchLine, paid_fleet_name())
            .where(
                PayoutBatchLine.driver_profile_id == driver_profile_id,
                PayoutBatchLine.status != PayoutBatchLineStatus.VOID.value,
            )
            .order_by(PayoutBatchLine.created_at.desc(), PayoutBatchLine.id)
        )
    ).all()
    weeks = await pay_weeks(session, await line_trip_parts(session, [line.id for line, _ in rows]))
    states = {
        PayoutBatchLineStatus.SUCCEEDED.value: "paid",
        PayoutBatchLineStatus.FAILED.value: "returned",
    }
    return [
        {
            "id": line.id,
            "paid_to": paid_to,
            "status": (state := states.get(line.status, "being_sent")),
            "amount": line.amount,
            "currency": line.currency,
            "paid_at": line.reconciled_at if state == "paid" else None,
            "returned_at": line.last_provider_evidence_at if state == "returned" else None,
            "weeks": weeks[line.id],
        }
        for line, paid_to in rows
    ]


async def _area_days(
    session, driver_profile_id: UUID, *, posted: set[UUID | None]
) -> list[DriverAreaDayRead]:
    """The driver's paid time and its trips on every campaign, by Lagos day, newest
    first, as pricing counts it. A trip with no counted time shows on the day it began.

    A trip whose pay is not among the ``posted`` entries of the same read waits, so
    its hours never show without it."""
    rows = await session.execute(
        counted_calculations()
        .where(PayoutCalculation.driver_profile_id == driver_profile_id)
        .order_by(TripSession.started_at, TripSession.id)
    )
    trips = {
        calculation.trip_session_id: (calculation, trip)
        for calculation, trip, _ in rows
        if calculation.final_payout == 0 or calculation.id in posted
    }
    positions = await trip_positions(session, (calculation for calculation, _ in trips.values()))
    days: dict[date, DriverAreaDayRead] = {}
    for trip_id, (_, trip) in trips.items():
        counted = positions[trip_id].seconds_by_day or {
            lagos_day_for(trip.started_at).isoformat(): 0
        }
        for key, seconds in counted.items():
            day = date.fromisoformat(key)
            row = days.setdefault(day, DriverAreaDayRead(day=day, seconds=0, trip_ids=[]))
            row.seconds += seconds
            row.trip_ids.append(trip_id)
    return [days[day] for day in sorted(days, reverse=True)]
