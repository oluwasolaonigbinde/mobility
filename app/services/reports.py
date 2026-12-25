from collections import Counter, defaultdict
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.models.trip import TripSession
from app.models.trip_analytics import TripAnalytics
from app.schemas.reports import DailyMetricItem, DailyMetricsResponse
from app.services.campaigns import get_advertiser_campaign
from app.services.disclosure import (
    lock_trip_disclosure_snapshot,
    require_governed_advertiser_output,
)
from app.services.report_cohorts import ReportCohort

ZERO_2 = Decimal("0.00")


LAGOS = ZoneInfo("Africa/Lagos")


@dataclass(frozen=True)
class DrivenDay:
    """One Nigeria day: the trips that ended on it, and those with verified driving."""

    date: date
    trips: list[TripSession]
    driven: list[TripAnalytics]
    closed: bool

    @property
    def cars(self) -> int:
        return len({row.vehicle_id for row in self.driven})

    @property
    def status(self) -> Literal["released", "not_ready", "not_enough_cars"]:
        if not self.closed:
            return "not_ready"
        return "not_enough_cars" if 0 < self.cars < 3 else "released"


def driven_days(
    cohort: ReportCohort, *, start_day: date, end_day: date, now, blocked_days=frozenset()
) -> Iterator[DrivenDay]:
    """Which cars drove on each Nigeria day, and whether that day's checks are done."""
    from app.services.disclosure import after_day, aware, trip_final

    ended: dict[date, list[TripSession]] = defaultdict(list)
    driven: dict[date, list[TripAnalytics]] = defaultdict(list)
    analytics = {row.trip_session_id: row for row in cohort.analytics}
    for trip in cohort.trips:
        if trip.ended_at is None:
            continue
        day = aware(trip.ended_at).astimezone(LAGOS).date()
        ended[day].append(trip)
        row = analytics.get(trip.id)
        if row and row.status == "computed" and (row.distance_m > 0 or row.moving_seconds > 0):
            driven[day].append(row)
    day = start_day
    while day <= end_day:
        yield DrivenDay(
            date=day,
            trips=ended[day],
            driven=driven[day],
            closed=now >= after_day(datetime.combine(day, time.min, LAGOS))
            and day not in blocked_days
            and all(trip_final(trip, analytics.get(trip.id)) for trip in ended[day]),
        )
        day += timedelta(days=1)


def campaign_daily_series(
    cohort: ReportCohort,
    *,
    start_day: date,
    end_day: date,
    now,
    blocked_days=frozenset(),
    confirmed_trips: Counter[date] | None = None,
):
    """One Nigeria-day calculation for reports and the owned seven-day read (D118).

    Only verified driving contributes. A suppressed day contains no counts or
    amounts; an empty day has zero measured driving and zero estimated views.
    ``confirmed_trips`` counts the confirmed-fraud trips the cohort leaves out, so
    trips checked covers every ended trip. With no passing trip it stays zero, so
    a day when only one or two cars drove and failed is not revealed (D227).
    """
    estimates = {r.trip_session_id: r for r in cohort.impressions if r.status == "estimated"}
    items = []
    for day in driven_days(
        cohort, start_day=start_day, end_day=end_day, now=now, blocked_days=blocked_days
    ):
        rows = day.driven
        suppressed = day.status != "released"
        estimate_rows = [
            estimates[r.trip_session_id] for r in rows if r.trip_session_id in estimates
        ]
        items.append(
            DailyMetricItem(
                date=day.date,
                vehicle_count=None if suppressed else day.cars,
                trips_checked=(
                    None
                    if suppressed
                    else len(day.trips) + (confirmed_trips or {}).get(day.date, 0)
                    if rows
                    else 0
                ),
                trip_count=None if suppressed else len(rows),
                distance_m=None if suppressed else sum((r.distance_m for r in rows), ZERO_2),
                driving_seconds=None if suppressed else sum(r.moving_seconds for r in rows),
                estimated_impressions=(
                    None
                    if suppressed or len(estimate_rows) != len(rows)
                    else sum((r.estimated_impressions for r in estimate_rows), ZERO_2)
                ),
                status=day.status,
            )
        )
    return items


async def daily_metrics_for_campaign(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    start_at: datetime | None,
    end_at: datetime | None,
    limit: int,
    offset: int,
    settings: Settings,
    record_history: bool = True,
) -> DailyMetricsResponse:
    from app.services.disclosure import DisclosureQuery, _canonical_hash, record_disclosure
    from app.services.payout_rule_serialization import database_clock

    organization_id = await require_governed_advertiser_output(
        session,
        settings=settings,
        route_id="advertiser.campaign.daily_metrics",
        user_id=user_id,
    )
    campaign = await get_advertiser_campaign(session, user_id=user_id, campaign_id=campaign_id)
    await lock_trip_disclosure_snapshot(session, tenant_id=organization_id, campaign_id=campaign.id)
    now = await database_clock(session)
    today = now.astimezone(LAGOS).date()
    from app.services.disclosure import load_cells, validate_window

    validate_window(start_at, end_at)
    last_day = (end_at - timedelta(microseconds=1)).astimezone(LAGOS).date() if end_at else today
    first_day = start_at.astimezone(LAGOS).date() if start_at else last_day - timedelta(days=6)
    start = start_at or datetime.combine(first_day, time.min, LAGOS)
    end = end_at or datetime.combine(last_day + timedelta(days=1), time.min, LAGOS)
    validate_window(start, end)
    total = (last_day - first_day).days + 1
    page_start = first_day + timedelta(days=min(offset, total))
    page_end = min(last_day, page_start + timedelta(days=limit - 1))
    series = []
    if offset < total:
        _, series = await load_cells(
            session,
            campaign_id=campaign.id,
            start=datetime.combine(page_start, time.min, LAGOS),
            end=datetime.combine(page_end + timedelta(days=1), time.min, LAGOS),
            settings=settings,
            now=now,
        )
    result = DailyMetricsResponse(
        campaign_id=campaign.id,
        start_at=start,
        end_at=end,
        items=series,
        total=total,
        limit=limit,
        offset=offset,
    )
    if record_history:
        # Placeholders disclose no contributor facts. Every nonzero measured day
        # was independently checked; an empty day is the client-requested zero.
        safe = all(
            (
                (row.status != "released")
                and all(
                    value is None
                    for value in (
                        row.vehicle_count,
                        row.trips_checked,
                        row.trip_count,
                        row.distance_m,
                        row.driving_seconds,
                        row.estimated_impressions,
                    )
                )
            )
            or (
                row.status == "released"
                and row.vehicle_count is not None
                and (row.vehicle_count == 0 or row.vehicle_count >= 3)
            )
            for row in result.items
        )
        await record_disclosure(
            session,
            settings=settings,
            query=DisclosureQuery(
                route_id="advertiser.campaign.daily_metrics",
                principal_id=user_id,
                tenant_id=organization_id,
                campaign_id=campaign.id,
                start_at=start,
                end_at=end,
                filters={"limit": limit, "offset": offset},
            ),
            has_releasable_cells=safe,
            result_hash=_canonical_hash(result.model_dump(mode="json")),
        )
    return result


async def advertiser_campaign_report(session, *, user_id, campaign_id, settings):
    from app.services.campaign_performance import PERFORMANCE_POLICY, live_campaign_performance
    from app.services.disclosure import DisclosureQuery, _canonical_hash, record_disclosure
    from app.services.payout_rule_serialization import database_clock

    organization_id = await require_governed_advertiser_output(
        session, settings=settings, route_id="advertiser.campaign.performance", user_id=user_id
    )
    campaign = await get_advertiser_campaign(session, user_id=user_id, campaign_id=campaign_id)
    await lock_trip_disclosure_snapshot(session, tenant_id=organization_id, campaign_id=campaign_id)
    result = await live_campaign_performance(
        session,
        campaign=campaign,
        settings=settings,
        now=await database_clock(session),
    )
    await record_disclosure(
        session,
        query=DisclosureQuery(
            route_id="advertiser.campaign.performance",
            principal_id=user_id,
            tenant_id=organization_id,
            campaign_id=campaign_id,
            start_at=None,
            end_at=None,
            filters={"policy": PERFORMANCE_POLICY},
        ),
        settings=settings,
        has_releasable_cells=True,
        result_hash=_canonical_hash(result.model_dump(mode="json")),
    )
    return result
