"""Payouts: breakdown domain operations."""

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
)
from app.models.trip import TripSession
from app.services.drivers import get_required_driver_profile_with_user_by_user_id
from app.services.impressions import (
    quantize_2,
)
from app.services.payout_balances import TripMoneyPosition, trip_money_positions
from app.services.payout_eligibility import PAYOUT_V5
from app.services.payouts.common import is_manual_deduction, payout_calculation_not_found
from app.services.payouts.ledger import calculation_for_trip, trip_positions
from app.services.trips import trip_not_found


@dataclass(frozen=True)
class DriverTripBreakdown:
    trip_session_id: UUID
    formula_version: str
    currency: str
    amount: Decimal
    eligible_seconds: int | None
    excluded_seconds_by_reason: dict[str, int] | None
    superseded_by_recompute: bool
    entries: list[EarningsLedgerEntry]
    # (Lagos day, seconds in the area, metres there, pay this trip added); None
    # when they do not explain the posted amount.
    days: list[tuple[date, int, int, Decimal]] | None = None
    cash_paid: Decimal = Decimal("0.00")
    to_deduct: Decimal = Decimal("0.00")


def overpaid_deductions(entries, position: TripMoneyPosition) -> list[tuple[object, Decimal]]:
    """Cash already paid above a trip's net award, set against its recorded deductions.

    The ledger nets a deduction only against this trip's still-unpaid pay, so cash
    above the net award means a deduction recorded after the money went out. Newest
    deduction first, never more than its own amount: extra cash with no recorded
    deduction (a duplicate transfer, say) is not presented as one.
    """
    remaining = position.debt
    parts: list[tuple[object, Decimal]] = []
    deductions = sorted(
        (
            entry
            for entry in entries
            if is_manual_deduction(entry) and entry.status != EarningsLedgerEntryStatus.VOIDED.value
        ),
        key=lambda entry: (entry.occurred_at, entry.created_at, str(entry.id)),
        reverse=True,
    )
    for entry in deductions:
        if remaining <= 0:
            break
        part = min(remaining, entry.amount)
        parts.append((entry, part))
        remaining -= part
    return parts


async def driver_trip_earnings_breakdown(
    session: AsyncSession,
    *,
    user_id: UUID,
    trip_id: UUID,
) -> DriverTripBreakdown:
    """Driver transparency surface (next-steps S1 decision 8): time in the area,
    exclusions by reason and the amount by day, always from the payout position
    (never trip_analytics): the newest correction, else the calculation. The
    displayed amount is the sum of posted entries."""
    profile, _ = await get_required_driver_profile_with_user_by_user_id(session, user_id)
    trip = await session.get(TripSession, trip_id)
    if trip is None or trip.driver_profile_id != profile.id:
        raise trip_not_found()

    entries_result = await session.execute(
        select(EarningsLedgerEntry)
        .where(
            EarningsLedgerEntry.trip_session_id == trip.id,
            EarningsLedgerEntry.driver_profile_id == profile.id,
        )
        .order_by(
            EarningsLedgerEntry.occurred_at, EarningsLedgerEntry.created_at, EarningsLedgerEntry.id
        )
    )
    entries = list(entries_result.scalars().all())
    calculation = await calculation_for_trip(session, trip_id=trip.id)
    if calculation is None and not entries:
        raise payout_calculation_not_found()

    currency = calculation.currency if calculation is not None else entries[0].currency
    amount = Decimal("0.00")
    for entry in entries:
        if entry.status == EarningsLedgerEntryStatus.VOIDED.value:
            continue
        if entry.entry_type == EarningsLedgerEntryType.REVERSAL.value:
            amount -= entry.amount
        else:
            amount += entry.amount
    amount = quantize_2(amount)
    trip_pay = (
        (await trip_positions(session, [calculation]))[trip.id] if calculation is not None else None
    )
    days = None
    if trip_pay is not None:
        # Every manual deduction survives later corrections of the week's pay. The
        # days less those deductions must add up to the posted amount; otherwise (a
        # voided payout, say) the entries alone are the authority.
        deducted = sum(
            (
                entry.amount
                for entry in entries
                if is_manual_deduction(entry)
                and entry.status != EarningsLedgerEntryStatus.VOIDED.value
            ),
            Decimal("0.00"),
        )
        if sum(trip_pay.amount_by_day.values(), Decimal("0.00")) - deducted == amount:
            days = [
                (
                    date.fromisoformat(day),
                    seconds,
                    trip_pay.distance_m_by_day.get(day, 0),
                    trip_pay.amount_by_day[day],
                )
                for day, seconds in sorted(trip_pay.seconds_by_day.items())
            ]

    position = (await trip_money_positions(session, entries)).get(
        (trip.id, currency), TripMoneyPosition()
    )

    return DriverTripBreakdown(
        trip_session_id=trip.id,
        formula_version=calculation.formula_version if calculation else PAYOUT_V5,
        currency=currency,
        amount=position.earned_net,
        eligible_seconds=trip_pay.eligible_seconds if trip_pay else None,
        excluded_seconds_by_reason=trip_pay.excluded_seconds_by_reason if trip_pay else None,
        superseded_by_recompute=trip_pay is not None and trip_pay.corrected,
        entries=entries,
        days=days,
        cash_paid=position.cash_paid + position.offsets_funded,
        to_deduct=position.debt,
    )
