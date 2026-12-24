"""Payouts: one driver's pay week repriced under a correction order (D230)."""

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.config import Settings
from app.core.errors import AppError
from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
    PayoutCalculation,
    PayoutCalculationStatus,
)
from app.models.trip import TripSession, TripSessionStatus
from app.services.fraud_holds import lock_fraud_hold_scopes
from app.services.payout_balances import lock_driver_money_scope
from app.services.payout_eligibility import lagos_week_start
from app.services.payout_rule_serialization import acquire_campaign_terms_lock
from app.services.payouts.common import (
    acquire_driver_week_locks,
    is_manual_deduction,
    lagos_day_for,
    trip_touches_week,
    week_amounts_differ,
)
from app.services.payouts.engine import classify_trip, load_payout_sources, payout_status
from app.services.payouts.ledger import TripPosition, trip_positions
from app.services.payouts.weekly import binding_for_assignment, price_days

ZERO = Decimal("0.00")


@dataclass(frozen=True)
class WeekTripTarget:
    """One priced trip's pay before and after its driver's week is recomputed."""

    trip: TripSession
    calculation: PayoutCalculation
    previous_amount_by_day: dict[str, Decimal]
    previous_eligible_seconds: int
    position: TripPosition
    previous_posted_amount: Decimal
    delta_amount: Decimal
    voided: bool
    governing_values: dict[str, Any]
    ping_fingerprint: str

    @property
    def target_amount(self) -> Decimal:
        return sum(self.position.amount_by_day.values(), ZERO)

    def as_record(self) -> dict[str, Any]:
        return {
            "trip_session_id": str(self.trip.id),
            "campaign_id": str(self.trip.campaign_id),
            "payout_calculation_id": str(self.calculation.id),
            "currency": self.calculation.currency,
            "previous_eligible_seconds": self.previous_eligible_seconds,
            "previous_posted_amount": str(self.previous_posted_amount),
            "target_amount": str(self.target_amount),
            "delta_amount": str(self.delta_amount),
            "voided": self.voided,
            **self.position.as_record(),
        }


@dataclass(frozen=True)
class WeekComputation:
    driver_profile_id: UUID
    week: date
    # Every ended trip touching the week in trip order, also those never priced.
    trips: list[TripSession]
    targets: list[WeekTripTarget]


def payout_week_currency_mismatch() -> AppError:
    # A currency drift would zero the posted-position sum and double-pay the
    # week; refuse instead of truing up.
    return AppError(
        "PAYOUT_WEEK_CURRENCY_MISMATCH",
        "The week's calculations and pay entries use different currencies; resolve manually",
        status_code=status.HTTP_409_CONFLICT,
    )


def payout_week_entry_missing() -> AppError:
    # The sweep still has to post this trip's own pay; a correction first would
    # pay it twice.
    return AppError(
        "PAYOUT_WEEK_ENTRY_MISSING",
        "A trip's pay in this week is still being recorded. Try again in a few minutes.",
        status_code=status.HTTP_409_CONFLICT,
    )


async def _lock_week_trips(
    session: AsyncSession, *, driver_profile_id: UUID, week: date
) -> list[TripSession]:
    """The driver's ended trips touching the week, held against pricing: every
    campaign's terms, then the trips, then the week."""
    query = (
        select(TripSession)
        .where(
            TripSession.driver_profile_id == driver_profile_id,
            TripSession.status.in_([TripSessionStatus.ENDED.value, TripSessionStatus.SEALED.value]),
            TripSession.ended_at.is_not(None),
            trip_touches_week(week),
        )
        .order_by(TripSession.started_at, TripSession.id)
        .execution_options(populate_existing=True)
    )
    campaign_ids = {trip.campaign_id for trip in await session.scalars(query)}
    for campaign_id in sorted(campaign_ids, key=str):
        await acquire_campaign_terms_lock(session, campaign_id)
    trip_ids = {trip.id for trip in await session.scalars(query)}
    await lock_fraud_hold_scopes(session, trip_ids)
    await acquire_driver_week_locks(session, driver_profile_id, [week])
    trips = list(await session.scalars(query))
    if {trip.id for trip in trips} != trip_ids or not campaign_ids.issuperset(
        trip.campaign_id for trip in trips
    ):
        raise AppError(
            "PAYOUT_WEEK_CHANGED",
            "A trip in this week ended just now. Try again.",
            status_code=status.HTTP_409_CONFLICT,
        )
    return trips


async def compute_week_targets(
    session: AsyncSession, *, driver_profile_id: UUID, week: date, settings: Settings
) -> WeekComputation:
    """Reprice every priced trip of the driver's week in trip order, on all campaigns.

    The same classification, status gate and allocation as first pricing. A trip
    never priced is left to first pricing; a trip's days in another week keep their
    position. Writes nothing.
    """
    trips = await _lock_week_trips(session, driver_profile_id=driver_profile_id, week=week)
    trip_ids = [trip.id for trip in trips]
    calculations = {
        calculation.trip_session_id: calculation
        for calculation in await session.scalars(
            select(PayoutCalculation).where(PayoutCalculation.trip_session_id.in_(trip_ids))
        )
    }
    positions = await trip_positions(session, calculations.values())
    entries: dict[UUID, list[EarningsLedgerEntry]] = {trip_id: [] for trip_id in trip_ids}
    for entry in await session.scalars(
        select(EarningsLedgerEntry)
        .where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
        .order_by(EarningsLedgerEntry.id)
        .execution_options(populate_existing=True)
    ):
        assert entry.trip_session_id is not None
        entries[entry.trip_session_id].append(entry)

    def in_week(day: str) -> bool:
        return lagos_week_start(date.fromisoformat(day)) == week

    seconds_before = 0
    weekly_amounts: set[Decimal] = set()
    targets: list[WeekTripTarget] = []
    for trip in trips:
        calculation = calculations.get(trip.id)
        if calculation is None:
            continue
        binding = await binding_for_assignment(session, trip.assignment_id)
        live = [
            entry
            for entry in entries[trip.id]
            if entry.status != EarningsLedgerEntryStatus.VOIDED.value
        ]
        if {calculation.currency, *(entry.currency for entry in live)} != {binding.currency}:
            raise payout_week_currency_mismatch()
        base = next(
            (
                entry
                for entry in entries[trip.id]
                if entry.entry_type == EarningsLedgerEntryType.TRIP_PAYOUT.value
            ),
            None,
        )
        if base is None and calculation.final_payout > 0:
            raise payout_week_entry_missing()
        voided = base is not None and base.status == EarningsLedgerEntryStatus.VOIDED.value
        classified = await classify_trip(session, trip=trip, binding=binding)
        analytics, estimate, _ = await load_payout_sources(session, trip=trip, settings=settings)
        source_status = payout_status(analytics, estimate)
        # A voided trip holds no pay in any week.
        kept = None if voided else positions[trip.id]
        counted = not voided and source_status == PayoutCalculationStatus.CALCULATED.value
        week_seconds = {
            day: seconds
            for day, seconds in classified.breakdown.eligible_seconds_by_day.items()
            if counted and in_week(day)
        }
        if week_seconds:
            weekly_amounts.add(binding.weekly_amount_naira)
            if len(weekly_amounts) > 1:
                raise week_amounts_differ()
        week_distance = {
            day: value for day, value in classified.distance_m_by_day.items() if day in week_seconds
        }
        week_amount = price_days(
            week_seconds,
            seconds_before={week: seconds_before},
            weekly_amount=binding.weekly_amount_naira,
        )
        seconds_before += sum(week_seconds.values())

        def with_other_weeks(kept_days: dict, corrected_days: dict) -> dict:
            others = {day: value for day, value in kept_days.items() if not in_week(day)}
            return dict(sorted((others | corrected_days).items()))

        seconds_by_day = with_other_weeks(kept.seconds_by_day if kept else {}, week_seconds)
        position = TripPosition(
            seconds_by_day=seconds_by_day,
            distance_m_by_day=with_other_weeks(
                kept.distance_m_by_day if kept else {}, week_distance
            ),
            amount_by_day=with_other_weeks(kept.amount_by_day if kept else {}, week_amount),
            eligible_seconds=sum(seconds_by_day.values()),
            excluded_seconds_by_reason=classified.breakdown.excluded_seconds_by_reason,
            corrected=True,
        )
        posted = sum(
            (
                -entry.amount
                if entry.entry_type == EarningsLedgerEntryType.REVERSAL.value
                else entry.amount
                for entry in live
            ),
            ZERO,
        )
        deductions = sum((entry.amount for entry in live if is_manual_deduction(entry)), ZERO)
        worth = max(sum(position.amount_by_day.values(), ZERO) - deductions, ZERO)
        targets.append(
            WeekTripTarget(
                trip=trip,
                calculation=calculation,
                previous_amount_by_day=kept.amount_by_day if kept else {},
                previous_eligible_seconds=kept.eligible_seconds if kept else 0,
                position=position,
                previous_posted_amount=posted,
                delta_amount=ZERO if worth == 0 and posted <= 0 else worth - posted,
                voided=voided,
                governing_values={
                    **classified.governing_values,
                    "financial_cutoff_at": classified.financial_cutoff_at,
                    "source_status": source_status,
                },
                ping_fingerprint=classified.ping_fingerprint,
            )
        )
    return WeekComputation(
        driver_profile_id=driver_profile_id, week=week, trips=trips, targets=targets
    )


def _entry_days(target: WeekTripTarget) -> dict[str, str]:
    """The entry's amount by work day, in the entry's own sign. What a recorded
    deduction absorbed goes to the last changed day, so the days add up."""
    sign = 1 if target.delta_amount > 0 else -1
    before, after = target.previous_amount_by_day, target.position.amount_by_day
    changes = {
        day: after.get(day, ZERO) - before.get(day, ZERO)
        for day in sorted(before.keys() | after.keys())
    }
    last = max(
        (day for day, change in changes.items() if change),
        default=lagos_day_for(target.trip.started_at).isoformat(),
    )
    rest = target.delta_amount - sum(changes.values(), ZERO)
    changes[last] = changes.get(last, ZERO) + rest
    return {day: str(sign * change) for day, change in changes.items() if change}


async def _reversal_status(session: AsyncSession, trip_id: UUID) -> str:
    """Set against paid cash at once, else it waits or is released with the trip's pay."""
    live = (
        await session.execute(
            select(EarningsLedgerEntry.entry_type, EarningsLedgerEntry.status).where(
                EarningsLedgerEntry.trip_session_id == trip_id,
                EarningsLedgerEntry.status != EarningsLedgerEntryStatus.VOIDED.value,
            )
        )
    ).all()
    if any(
        entry_type != EarningsLedgerEntryType.REVERSAL.value
        and entry_status == EarningsLedgerEntryStatus.PAID.value
        for entry_type, entry_status in live
    ):
        return EarningsLedgerEntryStatus.AVAILABLE.value
    return next(
        (
            entry_status
            for entry_type, entry_status in live
            if entry_type == EarningsLedgerEntryType.TRIP_PAYOUT.value
        ),
        EarningsLedgerEntryStatus.PENDING.value,
    )


async def write_week_corrections(
    session: AsyncSession,
    *,
    computation: WeekComputation,
    correction_order_id: UUID,
    request_metadata: dict,
    executed_at: datetime,
    release_at: datetime | None,
) -> list[dict[str, Any]]:
    """Append one ledger entry per changed trip, on that trip's own campaign, and
    return every trip's record for the order, also where the pay did not change.

    An increase is an adjustment, pending until the order's release date (Q22); a
    decrease is a reversal. Calculations are never edited.
    """
    from app.services.disbursements import cancel_uncalled_trip_payouts, lock_payout_chains

    chains = await lock_payout_chains(
        session, trip_ids=tuple(target.trip.id for target in computation.targets)
    )
    profile = await lock_driver_money_scope(
        session,
        driver_profile_id=computation.driver_profile_id,
        currency=computation.targets[0].calculation.currency,
    )
    records = []
    for target in computation.targets:
        delta = target.delta_amount
        entry: EarningsLedgerEntry | None = None
        if delta != 0:
            entry = EarningsLedgerEntry(
                driver_profile_id=profile.id,
                driver_user_id=profile.user_id,
                campaign_id=target.trip.campaign_id,
                trip_session_id=target.trip.id,
                vehicle_id=target.trip.vehicle_id,
                entry_type=(
                    EarningsLedgerEntryType.ADJUSTMENT.value
                    if delta > 0
                    else EarningsLedgerEntryType.REVERSAL.value
                ),
                status=(
                    EarningsLedgerEntryStatus.PENDING.value
                    if delta > 0
                    else await _reversal_status(session, target.trip.id)
                ),
                amount=abs(delta),
                currency=target.calculation.currency,
                description="Week correction",
                occurred_at=executed_at,
                release_at=release_at if delta > 0 else None,
                ledger_metadata={
                    "correction_order_id": str(correction_order_id),
                    "lagos_week_start": computation.week.isoformat(),
                    "payout_calculation_id": str(target.calculation.id),
                    "formula_version": target.calculation.formula_version,
                    "amount_by_day": _entry_days(target),
                    "request_metadata": request_metadata,
                },
            )
            session.add(entry)
            await session.flush()
            if delta < 0:
                await cancel_uncalled_trip_payouts(
                    session,
                    trip_id=target.trip.id,
                    chain_authority=chains,
                    resolved_at=executed_at,
                )
        records.append(
            {
                **target.as_record(),
                "entry_id": str(entry.id) if entry is not None else None,
                "entry_type": entry.entry_type if entry is not None else None,
                "entry_status": entry.status if entry is not None else None,
            }
        )
    return records
