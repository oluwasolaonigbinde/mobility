"""What a fleet owner reads of the money their drivers earn them (D235)."""

from collections.abc import Collection
from decimal import Decimal
from itertools import batched
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.disbursement import PayoutBatchLine, PayoutBatchLineStatus, PayoutLineEntry
from app.models.driver import DriverProfile
from app.models.payee import Payee
from app.models.payout import AssignmentRuleBinding, EarningsLedgerEntry
from app.models.trip import TripSession
from app.models.user import User
from app.services.payout_balances import ZERO, entries_with_payee, trip_money_positions
from app.services.payout_operations import trip_facts

TRIPS_PER_READ = 5000


async def fleet_pay(session: AsyncSession, fleet_id: UUID) -> dict[str, list[dict]]:
    """Each driver's weeks on jobs accepted in this fleet, with where their money is, and
    what the fleet was overpaid for each driver. A former driver's stay; nothing they
    earned elsewhere is read."""
    names = dict(
        (
            await session.execute(
                select(TripSession.id, User.full_name)
                .join(
                    AssignmentRuleBinding,
                    AssignmentRuleBinding.assignment_id == TripSession.assignment_id,
                )
                .join(DriverProfile, DriverProfile.id == TripSession.driver_profile_id)
                .join(User, User.id == DriverProfile.user_id)
                .where(
                    AssignmentRuleBinding.fleet_id == fleet_id,
                    TripSession.id.in_(select(EarningsLedgerEntry.trip_session_id)),
                )
            )
        )
        .tuples()
        .all()
    )
    weeks: dict[tuple, dict] = {}
    overpaid: dict[tuple, dict] = {}
    # A trip's money depends on that trip alone, so any grouping adds up to the same.
    for trip_ids in batched(names, TRIPS_PER_READ):
        entries = list(
            await session.scalars(
                entries_with_payee().where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
            )
        )
        drivers = {entry.trip_session_id: entry.driver_profile_id for entry in entries}
        facts = await trip_facts(session, trip_ids)

        def week_of(trip_id, currency, drivers=drivers, facts=facts) -> dict:
            start, driver_id = facts[trip_id]["week_start"], drivers[trip_id]
            return weeks.setdefault(
                (start, driver_id, currency),
                {
                    "week_start": start,
                    "driver_profile_id": driver_id,
                    "full_name": names[trip_id],
                    "seconds": 0,
                    "currency": currency,
                    "transfers": {},
                    "returned": ZERO,
                    "not_sent": ZERO,
                    "went_to_overpaid": ZERO,
                },
            )

        sent_back = await _returned_by_trip(session, trip_ids)
        for (trip_id, currency), money in (await trip_money_positions(session, entries)).items():
            week = week_of(trip_id, currency)
            week["seconds"] += facts[trip_id]["seconds"]
            unsent = max(money.earned_net - money.settled - money.reserved - money.in_flight, ZERO)
            returned = min(sent_back.get((trip_id, currency), ZERO), unsent)
            week["returned"] += returned
            week["not_sent"] += unsent - returned
            week["went_to_overpaid"] += money.offsets_funded
            if money.debt > ZERO:
                row = overpaid.setdefault(
                    (drivers[trip_id], currency),
                    {
                        "driver_profile_id": drivers[trip_id],
                        "full_name": names[trip_id],
                        "amount": ZERO,
                        "currency": currency,
                    },
                )
                row["amount"] += money.debt

        for line, trip_id, amount in (
            await session.execute(
                select(
                    PayoutBatchLine,
                    EarningsLedgerEntry.trip_session_id,
                    func.sum(PayoutLineEntry.amount),
                )
                .join(PayoutLineEntry, PayoutLineEntry.line_id == PayoutBatchLine.id)
                .join(
                    EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutLineEntry.ledger_entry_id
                )
                .join(Payee, Payee.id == PayoutBatchLine.payee_id)
                .where(
                    Payee.subject_id == fleet_id,
                    EarningsLedgerEntry.trip_session_id.in_(trip_ids),
                    PayoutBatchLine.status.not_in(
                        (PayoutBatchLineStatus.VOID.value, PayoutBatchLineStatus.FAILED.value)
                    ),
                )
                .group_by(PayoutBatchLine.id, EarningsLedgerEntry.trip_session_id)
                .order_by(PayoutBatchLine.created_at, PayoutBatchLine.id)
            )
        ).tuples():
            paid = line.status == PayoutBatchLineStatus.SUCCEEDED.value
            part = week_of(trip_id, line.currency)["transfers"].setdefault(
                line.id,
                {
                    "status": "paid" if paid else "being_sent",
                    "amount": ZERO,
                    "transfer_amount": line.amount,
                    "paid_at": line.reconciled_at if paid else None,
                },
            )
            part["amount"] += amount
    shown = [
        {**week, "transfers": list(week["transfers"].values())}
        for week in weeks.values()
        if week["transfers"] or week["returned"] or week["not_sent"] or week["went_to_overpaid"]
    ]
    shown.sort(key=lambda week: (week["full_name"].casefold(), str(week["driver_profile_id"])))
    shown.sort(key=lambda week: week["week_start"], reverse=True)
    return {
        "weeks": shown,
        "overpaid": sorted(overpaid.values(), key=lambda row: row["full_name"].casefold()),
    }


async def _returned_by_trip(
    session: AsyncSession, trip_ids: Collection[UUID]
) -> dict[tuple[UUID | None, str], Decimal]:
    """What the bank gave back of each trip's pay and no later payment carries."""
    latest: dict[UUID, tuple] = {}
    for entry_id, trip_id, currency, line_status, amount in (
        await session.execute(
            select(
                EarningsLedgerEntry.id,
                EarningsLedgerEntry.trip_session_id,
                EarningsLedgerEntry.currency,
                PayoutBatchLine.status,
                PayoutLineEntry.amount,
            )
            .join(PayoutLineEntry, PayoutLineEntry.ledger_entry_id == EarningsLedgerEntry.id)
            .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
            .where(
                EarningsLedgerEntry.trip_session_id.in_(trip_ids),
                PayoutBatchLine.status != PayoutBatchLineStatus.VOID.value,
            )
            .order_by(PayoutBatchLine.created_at, PayoutBatchLine.id)
        )
    ).tuples():
        latest[entry_id] = ((trip_id, currency), line_status, amount)
    returned: dict[tuple[UUID | None, str], Decimal] = {}
    for scope, line_status, amount in latest.values():
        if line_status == PayoutBatchLineStatus.FAILED.value:
            returned[scope] = returned.get(scope, ZERO) + amount
    return returned
