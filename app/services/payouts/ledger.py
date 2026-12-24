"""Payouts: ledger domain operations."""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import Select, exists, func, or_, select, tuple_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.db.integrity import is_expected_uniqueness_conflict
from app.models.campaign import Campaign
from app.models.driver import DriverProfile
from app.models.payout import (
    AssignmentRuleBinding,
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
    PayoutCalculation,
    PayoutCalculationStatus,
    PayoutCorrectionOrder,
    PayoutCorrectionOrderStatus,
)
from app.models.trip import TripSession
from app.services.payout_eligibility import lagos_week_start
from app.services.payouts.common import (
    LEDGER_ENTRY_CONSTRAINTS,
    logger,
    merge_payout_metadata,
    trip_touches_week,
    week_amounts_differ,
)


def latest_payout_calculation_ids(
    *,
    campaign_id: UUID | None = None,
    organization_id: UUID | None = None,
    trip_ids=None,
):
    """Ids of each trip's most recent calculation (calculated_at desc, id as
    tie-break, mirroring the reuse path). Reports render whichever formula
    version a row carries (architecture 16.1) and a trip counts once even when
    superseded calculations exist. Scope with the narrowest available filter
    so the ranking window stays small."""
    ranked_base = select(
        PayoutCalculation.id.label("calculation_id"),
        func.row_number()
        .over(
            partition_by=PayoutCalculation.trip_session_id,
            order_by=(PayoutCalculation.calculated_at.desc(), PayoutCalculation.id.asc()),
        )
        .label("recency_rank"),
    )
    if campaign_id is not None:
        ranked_base = ranked_base.where(PayoutCalculation.campaign_id == campaign_id)
    if organization_id is not None:
        ranked_base = ranked_base.join(
            Campaign, Campaign.id == PayoutCalculation.campaign_id
        ).where(Campaign.organization_id == organization_id)
    if trip_ids is not None:
        ranked_base = ranked_base.where(PayoutCalculation.trip_session_id.in_(trip_ids))
    ranked = ranked_base.subquery()
    return select(ranked.c.calculation_id).where(ranked.c.recency_rank == 1)


@dataclass(frozen=True)
class TripPosition:
    """A priced trip's paid time, distance and pay as they stand now."""

    seconds_by_day: dict[str, int]
    distance_m_by_day: dict[str, int]
    amount_by_day: dict[str, Decimal]
    eligible_seconds: int
    excluded_seconds_by_reason: dict[str, int]
    corrected: bool = False

    @property
    def weeks(self) -> set[date]:
        return {_week_of(day) for day in self.seconds_by_day.keys() | self.amount_by_day.keys()}

    def week_seconds(self, week: date) -> int:
        return sum(seconds for day, seconds in self.seconds_by_day.items() if _week_of(day) == week)

    def week_amount(self, week: date) -> Decimal:
        return sum(
            (amount for day, amount in self.amount_by_day.items() if _week_of(day) == week),
            Decimal("0.00"),
        )

    def as_record(self) -> dict[str, Any]:
        return {
            "seconds_by_day": self.seconds_by_day,
            "distance_m_by_day": self.distance_m_by_day,
            "amount_by_day": {day: str(amount) for day, amount in self.amount_by_day.items()},
            "eligible_seconds": self.eligible_seconds,
            "excluded_seconds_by_reason": self.excluded_seconds_by_reason,
        }


def _week_of(day: str) -> date:
    return lagos_week_start(date.fromisoformat(day))


def _position_from_record(record: dict[str, Any], *, corrected: bool) -> TripPosition:
    return TripPosition(
        seconds_by_day=record["seconds_by_day"],
        distance_m_by_day=record["distance_m_by_day"],
        amount_by_day={day: Decimal(value) for day, value in record["amount_by_day"].items()},
        eligible_seconds=record["eligible_seconds"],
        excluded_seconds_by_reason=record["excluded_seconds_by_reason"],
        corrected=corrected,
    )


async def trip_positions(
    session: AsyncSession, calculations: Iterable[PayoutCalculation]
) -> dict[UUID, TripPosition]:
    """Each priced trip's position: the newest executed correction order that
    recorded the trip, also when its pay did not change, else its calculation."""
    calculations = list(calculations)
    positions = {
        calculation.trip_session_id: _position_from_record(
            {
                "seconds_by_day": calculation.payout_metadata["seconds_by_day"],
                "distance_m_by_day": calculation.distance_m_by_day,
                "amount_by_day": calculation.amount_by_day,
                "eligible_seconds": calculation.eligible_seconds,
                "excluded_seconds_by_reason": calculation.excluded_seconds_by_reason,
            },
            corrected=False,
        )
        for calculation in calculations
    }
    results = await session.scalars(
        select(PayoutCorrectionOrder.execution_result)
        .where(
            PayoutCorrectionOrder.driver_profile_id.in_(
                {calculation.driver_profile_id for calculation in calculations}
            ),
            PayoutCorrectionOrder.status == PayoutCorrectionOrderStatus.EXECUTED.value,
        )
        .order_by(PayoutCorrectionOrder.executed_at, PayoutCorrectionOrder.id)
    )
    for result in results:
        assert result is not None  # Written with the executed status.
        for record in result["trips"]:
            trip_id = UUID(record["trip_session_id"])
            if trip_id in positions:
                positions[trip_id] = _position_from_record(record, corrected=True)
    return positions


def counted_calculations(
    weeks: Iterable[date] | None = None,
) -> Select[Any]:
    """Calculations of trips (touching the weeks, when given), with the trip and its
    job's weekly amount; a trip whose pay was voided counts nothing."""
    voided = exists().where(
        EarningsLedgerEntry.trip_session_id == PayoutCalculation.trip_session_id,
        EarningsLedgerEntry.entry_type == EarningsLedgerEntryType.TRIP_PAYOUT.value,
        EarningsLedgerEntry.status == EarningsLedgerEntryStatus.VOIDED.value,
    )
    counted = (
        select(PayoutCalculation, TripSession, AssignmentRuleBinding.weekly_amount_naira)
        .join(TripSession, TripSession.id == PayoutCalculation.trip_session_id)
        .outerjoin(
            AssignmentRuleBinding,
            AssignmentRuleBinding.assignment_id == PayoutCalculation.assignment_id,
        )
        .where(~voided)
    )
    if weeks is not None:
        counted = counted.where(or_(*(trip_touches_week(week) for week in weeks)))
    return counted


async def worked_days(
    session: AsyncSession, entries: Iterable[EarningsLedgerEntry]
) -> dict[UUID, dict[date, Decimal]]:
    """Each entry's amount by the Lagos day it was worked for; no days where the
    stored parts do not add up to the entry."""
    entries = list(entries)
    amounts = dict(
        (
            await session.execute(
                select(PayoutCalculation.id, PayoutCalculation.amount_by_day).where(
                    PayoutCalculation.id.in_({entry.payout_calculation_id for entry in entries})
                )
            )
        )
        .tuples()
        .all()
    )
    result: dict[UUID, dict[date, Decimal]] = {}
    for entry in entries:
        if entry.payout_calculation_id is not None:
            stored = amounts[entry.payout_calculation_id] or {}
        elif "amount_by_day" in entry.ledger_metadata:  # A week correction.
            stored = entry.ledger_metadata["amount_by_day"]
        elif "lagos_day" in entry.ledger_metadata:  # A recorded deduction.
            stored = {entry.ledger_metadata["lagos_day"]: entry.amount}
        else:
            stored = {}
        days = {date.fromisoformat(day): Decimal(str(value)) for day, value in stored.items()}
        result[entry.id] = days if sum(days.values(), Decimal(0)) == entry.amount else {}
    return result


async def paid_seconds_before(
    session: AsyncSession, *, trip: TripSession, weeks: list[date], weekly_amount: Decimal
) -> dict[date, int]:
    """The driver's verified seconds in each week from trips before this one, on
    every campaign. Callers hold the weeks' locks and have priced those trips."""
    rows = (
        await session.execute(
            counted_calculations(weeks).where(
                PayoutCalculation.driver_profile_id == trip.driver_profile_id,
                tuple_(TripSession.started_at, TripSession.id) < (trip.started_at, trip.id),
            )
        )
    ).all()
    positions = await trip_positions(session, (row[0] for row in rows))
    before = dict.fromkeys(weeks, 0)
    for calculation, _, amount in rows:
        for week in weeks:
            seconds = positions[calculation.trip_session_id].week_seconds(week)
            if seconds and amount != weekly_amount:
                raise week_amounts_differ()
            before[week] += seconds
    return before


async def ledger_for_calculation(
    session: AsyncSession,
    payout_calculation_id: UUID,
) -> EarningsLedgerEntry | None:
    return await session.scalar(
        select(EarningsLedgerEntry).where(
            EarningsLedgerEntry.payout_calculation_id == payout_calculation_id
        )
    )


async def trip_payout_entry_for_trip(
    session: AsyncSession,
    trip_session_id: UUID,
) -> EarningsLedgerEntry | None:
    return await session.scalar(
        select(EarningsLedgerEntry).where(
            EarningsLedgerEntry.trip_session_id == trip_session_id,
            EarningsLedgerEntry.entry_type == EarningsLedgerEntryType.TRIP_PAYOUT.value,
        )
    )


async def ensure_ledger_entry(
    session: AsyncSession,
    calculation: PayoutCalculation,
    *,
    metadata_prefix: dict | None = None,
) -> EarningsLedgerEntry | None:
    existing = await ledger_for_calculation(session, calculation.id)
    if existing is not None:
        return existing
    if (
        calculation.status != PayoutCalculationStatus.CALCULATED.value
        or calculation.final_payout <= 0
    ):
        return None
    # One trip_payout entry per trip across formula versions: a calculation
    # from another model never posts a second payout for an already-paid trip.
    other = await trip_payout_entry_for_trip(session, calculation.trip_session_id)
    if other is not None:
        logger.warning(
            "ledger_entry_skipped_duplicate_trip_payout trip_session_id=%s "
            "calculation_id=%s existing_entry_id=%s",
            calculation.trip_session_id,
            calculation.id,
            other.id,
        )
        return None
    profile = await session.scalar(
        select(DriverProfile)
        .where(
            DriverProfile.id == calculation.driver_profile_id,
        )
        .with_for_update(key_share=True)
    )
    if profile is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    ledger_entry = EarningsLedgerEntry(
        payout_calculation_id=calculation.id,
        driver_profile_id=calculation.driver_profile_id,
        driver_user_id=profile.user_id,
        campaign_id=calculation.campaign_id,
        trip_session_id=calculation.trip_session_id,
        vehicle_id=calculation.vehicle_id,
        entry_type=EarningsLedgerEntryType.TRIP_PAYOUT.value,
        status=EarningsLedgerEntryStatus.PENDING.value,
        amount=calculation.final_payout,
        currency=calculation.currency,
        description="Trip payout",
        occurred_at=calculation.calculated_at,
        ledger_metadata=merge_payout_metadata(
            metadata_prefix,
            {
                "formula_version": calculation.formula_version,
                "payout_calculation_id": str(calculation.id),
            },
        ),
    )
    try:
        async with session.begin_nested():
            session.add(ledger_entry)
            await session.flush()
    except IntegrityError as exc:
        if not is_expected_uniqueness_conflict(
            exc,
            constraints=LEDGER_ENTRY_CONSTRAINTS,
        ):
            raise
        existing = await ledger_for_calculation(session, calculation.id)
        if existing is not None:
            return existing
        other = await trip_payout_entry_for_trip(session, calculation.trip_session_id)
        if other is not None:
            return None
        raise
    await session.refresh(ledger_entry)
    return ledger_entry


async def repair_missing_ledger_entries(
    session: AsyncSession,
    *,
    trip_id: UUID,
) -> list[EarningsLedgerEntry]:
    """Rule-agnostic ledger repair: money already computed is owed, whatever
    formula computed it. The one-trip_payout-per-trip guard in
    ensure_ledger_entry prevents cross-model double pay."""
    ledger_exists = (
        select(EarningsLedgerEntry.id)
        .where(EarningsLedgerEntry.payout_calculation_id == PayoutCalculation.id)
        .exists()
    )
    result = await session.execute(
        select(PayoutCalculation)
        .where(
            PayoutCalculation.trip_session_id == trip_id,
            PayoutCalculation.status == PayoutCalculationStatus.CALCULATED.value,
            PayoutCalculation.final_payout > 0,
            ~ledger_exists,
        )
        .order_by(PayoutCalculation.calculated_at, PayoutCalculation.id)
    )
    repaired: list[EarningsLedgerEntry] = []
    for calculation in result.scalars().all():
        ledger = await ensure_ledger_entry(session, calculation)
        if ledger is not None:
            repaired.append(ledger)
    return repaired


async def calculation_for_trip(
    session: AsyncSession,
    *,
    trip_id: UUID,
) -> PayoutCalculation | None:
    return await session.scalar(
        select(PayoutCalculation)
        .where(PayoutCalculation.trip_session_id == trip_id)
        .order_by(PayoutCalculation.calculated_at.desc(), PayoutCalculation.id)
        .limit(1)
    )
