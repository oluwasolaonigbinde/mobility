"""The cars and days a quotation guarantees, and how many were delivered (D238)."""

from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.config import Settings
from app.core.errors import AppError
from app.models.campaign_change import CampaignChangeRequest, CampaignChangeStatus
from app.models.trip import TripSession
from app.schemas.campaign_guarantees import CampaignGuaranteeRead, StaffCampaignGuaranteeRead
from app.services.billing.common import campaign_days
from app.services.billing.queries import _commercial_terms_for_campaign
from app.services.campaigns import get_advertiser_campaign
from app.services.disclosure import (
    DisclosureQuery,
    _canonical_hash,
    aware,
    load_driving,
    lock_trip_disclosure_snapshot,
    midnight,
    record_disclosure,
    require_governed_advertiser_output,
)
from app.services.payout_rule_serialization import database_clock
from app.services.reports import DrivenDay, driven_days


@dataclass(frozen=True)
class Promise:
    cars: int
    days: int

    @property
    def car_days(self) -> int:
        return self.cars * self.days

    def after(self, change: dict) -> "Promise":
        """The promise once the advertiser's change applies (its `before` and `after` dates):
        a shorter campaign leaves no more days than it runs, and a longer one adds none."""
        before, after = (_period_days(change[side]) for side in ("before", "after"))
        return replace(self, days=min(self.days, after)) if after < before else self


@dataclass(frozen=True)
class GuaranteeCount:
    """The promise beside every Nigeria day from the first trip to yesterday."""

    promise: Promise
    driven: list[DrivenDay]

    @property
    def delivered(self) -> int:
        return sum(day.cars for day in self.driven if day.closed)


def _period_days(dates: dict) -> int:
    return campaign_days(*(datetime.fromisoformat(dates[name]) for name in ("start_at", "end_at")))


async def current_promise(session: AsyncSession, campaign_id: UUID) -> Promise | None:
    """What the accepted terms guarantee, if they do. An advertiser who has since shortened
    the campaign is promised only the days of the shortest period they asked for; no later end
    raises that again."""
    terms = await _commercial_terms_for_campaign(session, campaign_id)
    agreed = terms.production_scope.get("guarantee") if terms is not None else None
    if terms is None or agreed is None:
        return None
    changes = await session.scalars(
        select(CampaignChangeRequest).where(
            CampaignChangeRequest.campaign_id == campaign_id,
            CampaignChangeRequest.status == CampaignChangeStatus.APPLIED.value,
            CampaignChangeRequest.applied_at > terms.accepted_at,
        )
    )
    promise = Promise(cars=agreed["cars"], days=agreed["days"])
    for change in changes:
        promise = promise.after(change.impact_preview)
    return promise


async def guarantee_count(
    session: AsyncSession, *, campaign_id: UUID, settings: Settings, now: datetime
) -> GuaranteeCount:
    promise = await current_promise(session, campaign_id)
    if promise is None:
        raise AppError(
            "GUARANTEE_NOT_FOUND",
            "This campaign's quotation has no guarantee",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    first = await session.scalar(
        select(func.min(TripSession.ended_at)).where(TripSession.campaign_id == campaign_id)
    )
    today = midnight(now)
    if first is None or aware(first) >= today:
        return GuaranteeCount(promise=promise, driven=[])
    start = midnight(first)
    cohort, blocked = await load_driving(
        session, campaign_id=campaign_id, start=start, end=today, settings=settings, now=now
    )
    days = driven_days(
        cohort,
        start_day=start.date(),
        end_day=(today - timedelta(days=1)).date(),
        now=now,
        blocked_days=blocked,
    )
    return GuaranteeCount(promise=promise, driven=list(days))


async def staff_guarantee(
    session: AsyncSession, *, campaign_id: UUID, settings: Settings
) -> StaffCampaignGuaranteeRead:
    count = await guarantee_count(
        session, campaign_id=campaign_id, settings=settings, now=await database_clock(session)
    )
    return StaffCampaignGuaranteeRead(
        cars=count.promise.cars,
        days=count.promise.days,
        promised_car_days=count.promise.car_days,
        delivered_car_days=count.delivered,
        counted_to=count.driven[-1].date if count.driven else None,
        days_being_checked=sum(not day.closed for day in count.driven),
        company_sees_less=any(day.status == "not_enough_cars" for day in count.driven),
    )


async def advertiser_guarantee(
    session: AsyncSession, *, user_id: UUID, campaign_id: UUID, settings: Settings
) -> CampaignGuaranteeRead:
    """Counted only from the days the advertiser may see, so no total holds a day when one
    or two cars drove."""
    route_id = "advertiser.campaign.guarantee"
    organization_id = await require_governed_advertiser_output(
        session, settings=settings, route_id=route_id, user_id=user_id
    )
    campaign = await get_advertiser_campaign(session, user_id=user_id, campaign_id=campaign_id)
    await lock_trip_disclosure_snapshot(session, tenant_id=organization_id, campaign_id=campaign.id)
    count = await guarantee_count(
        session, campaign_id=campaign.id, settings=settings, now=await database_clock(session)
    )
    released = [day for day in count.driven if day.status == "released"]
    result = CampaignGuaranteeRead(
        cars=count.promise.cars,
        days=count.promise.days,
        promised_car_days=count.promise.car_days,
        delivered_car_days=sum(day.cars for day in released),
        some_days_hidden=len(released) < len(count.driven),
    )
    await record_disclosure(
        session,
        query=DisclosureQuery(
            route_id=route_id,
            principal_id=user_id,
            tenant_id=organization_id,
            campaign_id=campaign.id,
            start_at=None,
            end_at=None,
            filters={},
        ),
        settings=settings,
        has_releasable_cells=True,
        result_hash=_canonical_hash(result.model_dump(mode="json")),
    )
    return result
