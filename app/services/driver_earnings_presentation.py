"""Read-only driver presentation of persisted work and settlement evidence."""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from starlette import status

from app.adapters.disbursement.paystack import build_disbursement_adapter
from app.core.errors import AppError
from app.models.disbursement import PayoutAutomaticRun, PayoutBatch, PayoutBatchLine
from app.models.payee import Payee
from app.models.payout import EarningsLedgerEntry, PayoutCalculation
from app.models.trip import TripSession
from app.models.trip_analytics import FraudFlag
from app.schemas.payouts import DriverAreaDayRead, EarningsWorkDayRead
from app.services.automatic_payouts import _clean_reason, automatic_payout_status
from app.services.drivers import get_required_driver_profile_with_user_by_user_id
from app.services.payout_balances import trip_money_positions
from app.services.payout_eligibility import FULL_WEEK_SECONDS, lagos_week_start
from app.services.payouts.breakdown import overpaid_deductions
from app.services.payouts.common import lagos_day_for
from app.services.payouts.ledger import counted_calculations, trip_positions, worked_days
from app.services.payouts.read import driver_earnings_summary


def work_day_reads(days: dict[date, Decimal]) -> list[EarningsWorkDayRead]:
    return [EarningsWorkDayRead(day=day, amount=amount) for day, amount in days.items()]


async def enrich_driver_ledger(session, entries, responses, settings):
    ids = [entry.id for entry in entries]
    if not ids:
        return responses
    lines = (
        await session.execute(
            select(PayoutBatchLine, PayoutBatch, PayoutAutomaticRun)
            .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
            .outerjoin(PayoutAutomaticRun, PayoutAutomaticRun.id == PayoutBatch.automatic_run_id)
            .where(PayoutBatchLine.ledger_entry_id.in_(ids))
        )
    ).all()
    days = await worked_days(session, entries)
    # Drivers see no staff alerts, so none are counted.
    runtime = await automatic_payout_status(
        session, adapter=build_disbursement_adapter(settings), alert_owners=frozenset()
    )
    today = datetime.now(UTC).astimezone(ZoneInfo("Africa/Lagos")).date().isoformat()
    histories: dict = {}
    for row in lines:
        histories.setdefault(row[0].ledger_entry_id, []).append(row)
    for entry, response in zip(entries, responses, strict=True):
        response.work_days = work_day_reads(days[entry.id])
        history = histories.get(entry.id, [])
        succeeded = [
            line for line, _, _ in history if line.status == "succeeded" and line.reconciled_at
        ]
        if succeeded:
            response.paid_at = max(line.reconciled_at for line in succeeded)
        response.payment_on_hold = (
            any(line.status == "failed" for line, _, _ in history) and not succeeded
        )
        response.paying_tonight = bool(
            entry.status == "available"
            and not response.payment_on_hold
            and runtime["runnable"]
            and runtime["frequency"] == "daily"
            and any(
                batch.approval_mode == "automatic"
                and batch.approved_at
                and batch.status in {"reserved", "submitted"}
                and line.status in {"reserved", "submitted"}
                and line.reservation_active
                and run is not None
                and run.period_key == today
                for line, batch, run in history
            )
        )
        if response.paying_tonight:
            payee = await session.scalar(
                select(Payee).where(
                    Payee.subject_id == entry.driver_profile_id, Payee.payee_type == "driver"
                )
            )
            reason, _, _ = await _clean_reason(session, entry=entry, payee=payee, settings=settings)
            response.paying_tonight = reason is None and bool(response.work_days)
    return responses


ACTIVE_HOLD_FLAG_STATUSES = ("open", "confirmed")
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


def _add_trip_day_money(groups, members, position, currency):
    amounts = {}
    for entry, response in members:
        for allocation in response.work_days:
            amounts[allocation.day] = amounts.get(allocation.day, Decimal(0)) + (
                _entry_sign(entry) * allocation.amount
            )
    first_day = min(amounts)
    floor = position.earned_net - sum(amounts.values(), Decimal(0))
    amounts[first_day] += floor
    groups[(first_day, currency)]["amount"] += floor
    raw_debt = _recovery_days(members, replace(position, offsets_received=Decimal(0)))
    paid = position.cash_paid + position.offsets_funded
    if len(amounts) == 1:
        groups[(first_day, currency)]["cash_paid"] += paid
    elif paid >= position.earned_net:
        for day, amount in amounts.items():
            groups[(day, currency)]["cash_paid"] += amount + raw_debt.get(day, Decimal(0))
    for day, amount in _recovery_days(members, position).items():
        groups[(day, currency)]["to_deduct"] += amount


def group_earnings_days(
    entries, responses, held_trips: set[UUID], positions
) -> tuple[list[dict], dict[str, Decimal]]:
    """Work-day awards stay explicit; cash settlement is determined per whole trip.

    A partial transfer has no invented allocation across a multi-day trip. Its
    days remain unsettled until verified cash and final offsets cover the trip's award.
    Headline held money counts each trip's unpaid award once. A day's amount stays
    net; cash and remaining recovery are returned separately.
    """
    trip_members = {}
    groups = {}
    for entry, response in zip(entries, responses, strict=True):
        scope = (entry.trip_session_id, entry.currency)
        if entry.status == "voided" and positions[scope].cash_paid == 0:
            continue
        if not response.work_days:
            raise earnings_unavailable()
        trip_members.setdefault(scope, []).append((entry, response))
        sign = _entry_sign(entry)
        for allocation in response.work_days:
            group = groups.setdefault(
                (allocation.day, entry.currency),
                {
                    "amount": Decimal(0),
                    "to_deduct": Decimal(0),
                    "cash_paid": Decimal(0),
                    "scopes": set(),
                },
            )
            group["amount"] += sign * allocation.amount
            if allocation.amount:
                group["scopes"].add(scope)
    states = {}
    held_amounts = {}
    for scope, members in trip_members.items():
        position = positions[scope]
        _add_trip_day_money(groups, members, position, scope[1])
        outstanding = max(position.earned_net - position.settled, Decimal(0))
        dates = [response.paid_at for entry, response in members if response.paid_at]
        if position.offset_at:
            dates.append(position.offset_at)
        held = outstanding > 0 and any(
            response.payment_on_hold
            or entry.status == "reversed"
            or (entry.status == "paid" and not response.paid_at and not position.offsets_funded)
            or entry.trip_session_id in held_trips
            for entry, response in members
        )
        paid = position.cash_paid + position.offsets_funded > 0 and outstanding == 0 and bool(dates)
        tonight = bool(members) and all(
            entry.status == "available" and response.paying_tonight for entry, response in members
        )
        released = bool(members) and all(
            entry.status in {"available", "paid"} for entry, _ in members
        )
        states[scope] = (
            held,
            paid,
            tonight,
            max(dates) if dates else None,
            released,
            outstanding > 0,
        )
        if held:
            held_amounts[scope[1]] = held_amounts.get(scope[1], Decimal(0)) + outstanding
    days = []
    for (day, currency), group in sorted(groups.items(), key=lambda item: item[0][1]):
        scopes = group["scopes"]
        held = any(states[scope][0] for scope in scopes)
        paid = bool(scopes) and all(states[scope][1] for scope in scopes)
        tonight = bool(scopes) and all(states[scope][2] for scope in scopes)
        released = bool(scopes) and all(states[scope][4] for scope in scopes)
        days.append(
            {
                "day": day,
                "currency": currency,
                "amount": group["amount"],
                "status": "on_hold"
                if held
                else "paid"
                if paid
                else "paying_tonight"
                if tonight
                else "payment_pending"
                if released and any(states[scope][5] for scope in scopes)
                else "being_checked",
                "paid_at": max(states[scope][3] for scope in scopes) if paid and not held else None,
                "trip_ids": sorted({scope[0] for scope in scopes if scope[0]}, key=str),
                "cash_paid": group["cash_paid"],
                "to_deduct": group["to_deduct"],
            }
        )
    days.sort(key=lambda row: row["day"], reverse=True)
    return days, held_amounts


def earnings_totals(
    days: list[dict], lifetime: dict[str, Decimal], today: date, held_amounts: dict[str, Decimal]
) -> list[dict]:
    """Today, this Monday-to-Sunday Lagos week, all time, and unpaid money on hold."""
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
    responses = await enrich_driver_ledger(
        session, entries, [respond(entry) for entry in entries], settings
    )
    held_trips = set(
        await session.scalars(
            select(FraudFlag.trip_session_id).where(
                FraudFlag.driver_profile_id == profile.id,
                FraudFlag.status.in_(ACTIVE_HOLD_FLAG_STATUSES),
            )
        )
    )
    positions = await trip_money_positions(session, entries)
    days, held_amounts = group_earnings_days(entries, responses, held_trips, positions)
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
        "area_days": area_days,
        "week_area_seconds": sum(
            row.seconds for row in area_days if lagos_week_start(row.day) == lagos_week_start(today)
        ),
        "full_week_seconds": FULL_WEEK_SECONDS,
    }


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
