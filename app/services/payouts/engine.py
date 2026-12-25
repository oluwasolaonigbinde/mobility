"""Payouts: engine domain operations."""

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.integrity import is_expected_uniqueness_conflict
from app.models.impression import ImpressionEstimate, ImpressionEstimateStatus
from app.models.payout import (
    AssignmentRuleBinding,
    CampaignPayoutRuleRevision,
    EarningsLedgerEntry,
    PayoutCalculation,
    PayoutCalculationStatus,
)
from app.models.trip import TripSession
from app.models.trip_analytics import (
    TripAnalytics,
    TripAnalyticsStatus,
)
from app.services.fraud_holds import fraud_hold_counts
from app.services.impressions import (
    ensure_current_estimate_source,
    impression_output_fingerprint,
)
from app.services.payout_eligibility import (
    PAYOUT_V5,
    EligibilityBreakdown,
    EligibilityParams,
    classify_session,
    credited_distance_m_by_day,
    lagos_week_start,
    lagos_weeks,
)
from app.services.payout_rule_serialization import (
    acquire_campaign_terms_lock,
)
from app.services.payouts.common import (
    PAYOUT_CALCULATION_CONSTRAINTS,
    _aware_utc,
    acquire_driver_week_locks,
    invalid_rule_values,
    merge_payout_metadata,
    payout_calculation_stale,
    payout_time_bounds,
    require_week_predecessors_priced,
    rule_not_found,
    utc_now,
)
from app.services.payouts.evidence import (
    ensure_payout_sources_match,
    frozen_eligibility_params,
    get_analytics_for_trip,
    get_impression_estimate_for_trip,
    get_trip_for_payout,
    load_eligibility_pings,
    ping_set_fingerprint,
)
from app.services.payouts.ledger import (
    calculation_for_trip,
    ensure_ledger_entry,
    paid_seconds_before,
)
from app.services.payouts.weekly import (
    binding_for_assignment,
    governing_values,
    inputs_fingerprint,
    paid_window,
    price_days,
)
from app.services.trip_analytics import (
    analytics_output_fingerprint,
    ensure_current_analytics_formula,
    ensure_postgis,
)


@dataclass(frozen=True)
class TripClassification:
    """One trip classified under its frozen binding (no writes)."""

    params: EligibilityParams
    governing_values: dict
    breakdown: EligibilityBreakdown
    distance_m_by_day: dict[str, int]
    ping_fingerprint: str
    inputs_fingerprint: str
    window_start_at: datetime | None
    window_end_at: datetime | None
    effective_window_end_at: datetime | None
    financial_cutoff_at: datetime | None


async def classify_trip(
    session: AsyncSession,
    *,
    trip: TripSession,
    binding: AssignmentRuleBinding,
) -> TripClassification:
    """Classify and measure a trip exclusively from its frozen binding, up to the end
    its job had when the trip ended.

    Exclusions, the D39 stop rule and the main areas all come from the
    acceptance-time snapshot; mutable Settings, rules and zones never
    participate. Shared by the engine, staleness and corrections.
    """
    revision = await session.get(CampaignPayoutRuleRevision, binding.revision_id)
    if revision is None or revision.currency != binding.currency:
        raise invalid_rule_values(
            "the frozen assignment binding must match its payout revision currency"
        )
    params = frozen_eligibility_params(binding)
    assert trip.ended_at is not None
    window_start_at, window_end_at = await paid_window(
        session, binding, as_of=_aware_utc(trip.ended_at)
    )
    economic_end, effective_window_end, cutoff = await payout_time_bounds(
        session, trip=trip, window_end_at=window_end_at
    )
    ping_rows = await load_eligibility_pings(
        session,
        trip_id=trip.id,
        frozen_premium_zone_wkts=list(binding.premium_zone_geometry_wkts or []),
        frozen_exclusion_zone_wkts=list(binding.exclusion_zone_geometry_wkts or []),
        recorded_through=economic_end,
    )
    pings = [row.ping for row in ping_rows]
    breakdown = classify_session(
        session_started_at=trip.started_at,
        session_ended_at=economic_end,
        pings=pings,
        window_start_at=window_start_at,
        window_end_at=effective_window_end,
        params=params,
        stationary_policy_marker=binding.stationary_policy_marker,
    )
    governing = governing_values(binding, params)
    ping_fingerprint = ping_set_fingerprint(ping_rows)
    return TripClassification(
        params=params,
        governing_values=governing,
        breakdown=breakdown,
        distance_m_by_day=credited_distance_m_by_day(pings=pings, breakdown=breakdown),
        ping_fingerprint=ping_fingerprint,
        inputs_fingerprint=inputs_fingerprint(
            governing_values=governing,
            ping_fingerprint=ping_fingerprint,
            window_end_at=effective_window_end,
        ),
        window_start_at=window_start_at,
        window_end_at=window_end_at,
        effective_window_end_at=effective_window_end,
        financial_cutoff_at=cutoff,
    )


def payout_status(analytics: TripAnalytics, estimate: ImpressionEstimate) -> str:
    if (
        analytics.status == TripAnalyticsStatus.INSUFFICIENT_DATA.value
        or estimate.status == ImpressionEstimateStatus.INSUFFICIENT_DATA.value
    ):
        return PayoutCalculationStatus.INSUFFICIENT_DATA.value
    if (
        analytics.status == TripAnalyticsStatus.BLOCKED.value
        or estimate.status == ImpressionEstimateStatus.EXCLUDED.value
    ):
        return PayoutCalculationStatus.BLOCKED.value
    return PayoutCalculationStatus.CALCULATED.value


async def load_payout_sources(
    session: AsyncSession, *, trip: TripSession, settings: Settings
) -> tuple[TripAnalytics, ImpressionEstimate, dict[str, int]]:
    """The trip's current analytics and impression estimate, and its active review
    holds, or a refusal when they are out of date. Locks the trip."""
    analytics = await get_analytics_for_trip(session, trip.id)
    ensure_current_analytics_formula(analytics, settings)
    estimate = await get_impression_estimate_for_trip(session, trip_id=trip.id, settings=settings)
    counts = await fraud_hold_counts(session, trip.id)
    ensure_current_estimate_source(estimate, analytics, settings, fraud_counts=counts)
    ensure_payout_sources_match(trip=trip, analytics=analytics, estimate=estimate)
    return analytics, estimate, counts


async def _price_trip(
    session: AsyncSession,
    *,
    trip: TripSession,
    analytics: TripAnalytics,
    estimate: ImpressionEstimate,
    binding: AssignmentRuleBinding,
    payout_rule_id: UUID,
    counts: dict[str, int],
    metadata: dict,
    metadata_prefix: dict | None = None,
    now: datetime | None = None,
) -> tuple[PayoutCalculation, EarningsLedgerEntry | None, bool]:
    """Weekly pay for hours in the campaign area (D230), priced once.

    Priced only from the assignment's frozen binding, as the rise in the driver's
    pay for each Lagos week the trip touches: 40 hours earn the weekly amount,
    across all campaigns and cars, in trip order. The weeks' locks and the
    predecessor gate order arrivals. An insufficient or blocked trip counts no
    time and earns nothing.
    """
    ensure_postgis(session)
    calculated_at = now or utc_now()
    classified = await classify_trip(session, trip=trip, binding=binding)
    breakdown = classified.breakdown
    assert trip.ended_at is not None
    weeks = lagos_weeks(trip.started_at, trip.ended_at)
    await acquire_driver_week_locks(session, trip.driver_profile_id, weeks)
    await require_week_predecessors_priced(session, trip=trip, weeks=weeks)

    status_value = payout_status(analytics, estimate)
    counted = status_value == PayoutCalculationStatus.CALCULATED.value
    seconds_by_day = breakdown.eligible_seconds_by_day if counted else {}
    distance_by_day = classified.distance_m_by_day if counted else {}
    paid_weeks = sorted({lagos_week_start(date.fromisoformat(day)) for day in seconds_by_day})
    seconds_before = (
        await paid_seconds_before(
            session, trip=trip, weeks=paid_weeks, weekly_amount=binding.weekly_amount_naira
        )
        if paid_weeks
        else {}
    )
    amount_by_day = price_days(
        seconds_by_day, seconds_before=seconds_before, weekly_amount=binding.weekly_amount_naira
    )
    amount = sum(amount_by_day.values(), Decimal("0.00"))

    payout_metadata = {
        "formula_version": PAYOUT_V5,
        "payout_rule_id": str(payout_rule_id),
        "binding": {
            "binding_id": str(binding.id),
            "revision_id": str(binding.revision_id),
            "currency": binding.currency,
            "bound_at": binding.bound_at.isoformat(),
            "campaign_window_start_at": (
                classified.window_start_at.isoformat()
                if classified.window_start_at is not None
                else None
            ),
            "campaign_window_end_at": (
                classified.window_end_at.isoformat()
                if classified.window_end_at is not None
                else None
            ),
            "target_zone_ids": list(binding.premium_zone_ids or []),
            "target_zone_geometry_hash": binding.premium_zone_geometry_hash,
            "exclusion_zone_ids": list(binding.exclusion_zone_ids or []),
            "exclusion_zone_geometry_hash": binding.exclusion_zone_geometry_hash,
            "stationary_policy_marker": binding.stationary_policy_marker,
            "resolved_eligibility_params": binding.resolved_eligibility_params,
        },
        "weekly_amount_naira": str(binding.weekly_amount_naira),
        "source_analytics_id": str(analytics.id),
        "source_impression_estimate_id": str(estimate.id),
        "fraud_flag_counts": counts,
        "request_metadata": metadata,
        # The paid time behind amount_by_day, and what the week already held.
        "seconds_by_day": seconds_by_day,
        "seconds_before_by_week": {
            week.isoformat(): seconds for week, seconds in seconds_before.items()
        },
        "eligibility_params": classified.params.as_metadata(),
        "ping_set_fingerprint": classified.ping_fingerprint,
        "teleport_incident_count": breakdown.teleport_incident_count,
        "stationary_detector": breakdown.stationary_detector_evidence,
        "source_analytics_formula_version": analytics.formula_version,
        "source_analytics_computed_at": analytics.computed_at.isoformat(),
        "source_analytics_fingerprint": analytics_output_fingerprint(analytics),
        "source_impression_formula_version": estimate.formula_version,
        "source_impression_estimated_at": estimate.estimated_at.isoformat(),
        "source_impression_fingerprint": impression_output_fingerprint(estimate),
        "financial_cutoff_at": (
            classified.financial_cutoff_at.isoformat()
            if classified.financial_cutoff_at is not None
            else None
        ),
        "recorded_trip_end_at": _aware_utc(trip.ended_at).isoformat(),
    }
    payout_metadata = merge_payout_metadata(metadata_prefix, payout_metadata)

    calculation = PayoutCalculation(
        trip_session_id=trip.id,
        trip_analytics_id=analytics.id,
        impression_estimate_id=estimate.id,
        payout_rule_id=payout_rule_id,
        assignment_id=analytics.assignment_id,
        campaign_id=analytics.campaign_id,
        driver_profile_id=analytics.driver_profile_id,
        vehicle_id=analytics.vehicle_id,
        formula_version=PAYOUT_V5,
        status=status_value,
        currency=binding.currency,
        gross_payout=amount,
        final_payout=amount,
        eligible_seconds=breakdown.eligible_seconds,
        excluded_seconds_by_reason=breakdown.excluded_seconds_by_reason,
        distance_m_by_day=distance_by_day,
        amount_by_day={key: str(value) for key, value in amount_by_day.items()},
        inputs_fingerprint=classified.inputs_fingerprint,
        calculated_at=calculated_at,
        payout_metadata=payout_metadata,
    )
    try:
        async with session.begin_nested():
            session.add(calculation)
            await session.flush()
    except IntegrityError as exc:
        if not is_expected_uniqueness_conflict(
            exc,
            constraints=PAYOUT_CALCULATION_CONSTRAINTS,
        ):
            raise
        existing = await calculation_for_trip(session, trip_id=trip.id)
        if existing is None:
            raise
        ledger = await ensure_ledger_entry(session, existing, metadata_prefix=metadata_prefix)
        return existing, ledger, False
    await session.refresh(calculation)
    ledger = await ensure_ledger_entry(session, calculation, metadata_prefix=metadata_prefix)
    return calculation, ledger, True


async def _calculation_is_stale(
    session: AsyncSession,
    calculation: PayoutCalculation,
    *,
    trip: TripSession,
    binding: AssignmentRuleBinding,
) -> bool:
    """Detect input drift without recomputing money: re-derive the fingerprint
    from the frozen binding and the current ping set. Money is never
    auto-rewritten."""
    classified = await classify_trip(session, trip=trip, binding=binding)
    return calculation.inputs_fingerprint != classified.inputs_fingerprint


async def calculate_trip_payout(
    session: AsyncSession,
    *,
    trip_id: UUID,
    payout_rule_id: UUID | None,
    metadata: dict,
    settings: Settings,
    now: datetime | None = None,
    strict_staleness: bool = True,
    metadata_prefix: dict | None = None,
) -> tuple[PayoutCalculation, EarningsLedgerEntry | None, bool]:
    """Price signed evidence using the assignment's frozen weekly terms.

    Calculations are write-once; corrections change the ledger through the
    approved correction-order path. Strict callers reject stale inputs.
    """
    trip = await get_trip_for_payout(session, trip_id, settings)
    # Serialize the whole money read/write chain with the immutable
    # cancellation cutoff, not only the final cutoff lookup.
    await acquire_campaign_terms_lock(session, trip.campaign_id)
    analytics, estimate, counts = await load_payout_sources(session, trip=trip, settings=settings)

    binding = await binding_for_assignment(session, trip.assignment_id)
    revision = await session.get(CampaignPayoutRuleRevision, binding.revision_id)
    if revision is None:
        raise rule_not_found()
    if payout_rule_id is not None and payout_rule_id != revision.payout_rule_id:
        raise invalid_rule_values("an explicit rule must match the assignment's frozen rule")
    existing = await calculation_for_trip(session, trip_id=trip.id)
    if existing is not None:
        if strict_staleness and await _calculation_is_stale(
            session, existing, trip=trip, binding=binding
        ):
            raise payout_calculation_stale()
        ledger = await ensure_ledger_entry(session, existing, metadata_prefix=metadata_prefix)
        return existing, ledger, False
    return await _price_trip(
        session,
        trip=trip,
        analytics=analytics,
        estimate=estimate,
        binding=binding,
        payout_rule_id=revision.payout_rule_id,
        counts=counts,
        metadata=metadata,
        metadata_prefix=metadata_prefix,
        now=now,
    )
