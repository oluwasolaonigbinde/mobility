from typing import Annotated

from fastapi import APIRouter
from sqlalchemy import func, select

from app.api.v1.campaign_assignments import driver_get_active_campaign_assignment
from app.api.v1.dependencies import (
    DriverUserDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core import clock
from app.core.staff_access import Capability
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverProfile
from app.models.user import User
from app.schemas.navigation import AdminBadgeSummary, DriverCurrentJob
from app.schemas.reports import ASSIGNMENT_STATUSES
from app.schemas.staff_overview import (
    FinanceSummaryRead,
    OperationsSummaryRead,
    OverviewSummaryRead,
)
from app.services.campaign_lifecycle import assignment_status_expression
from app.services.navigation import admin_badge_summary
from app.services.staff_overview import finance_summary, operations_summary, overview_summary

router = APIRouter(tags=["Navigation summaries"])


@router.get("/admin/badge-summary", response_model=AdminBadgeSummary)
async def staff_badges(
    _user: Annotated[User, staff(Capability.STAFF_READ)], session: SessionDependency
) -> AdminBadgeSummary:
    return AdminBadgeSummary(**await admin_badge_summary(session, actor_user_id=_user.id))


@router.get("/admin/overview-summary", response_model=OverviewSummaryRead)
async def staff_overview_summary(
    _user: Annotated[User, staff(Capability.OVERVIEW_READ)], session: SessionDependency
) -> OverviewSummaryRead:
    return OverviewSummaryRead.model_validate(await overview_summary(session, now=clock.now()))


@router.get("/admin/operations-summary", response_model=OperationsSummaryRead)
async def staff_operations_summary(
    _user: Annotated[User, staff(Capability.STAFF_READ)], session: SessionDependency
) -> OperationsSummaryRead:
    return OperationsSummaryRead.model_validate(await operations_summary(session, now=clock.now()))


@router.get("/admin/finance-summary", response_model=FinanceSummaryRead)
async def staff_finance_summary(
    _user: Annotated[User, staff(Capability.STAFF_READ)], session: SessionDependency
) -> FinanceSummaryRead:
    return FinanceSummaryRead.model_validate(await finance_summary(session, now=clock.now()))


@router.get("/driver/current-job", response_model=DriverCurrentJob)
async def current_job(
    user: DriverUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> DriverCurrentJob:
    # Reuse the exact active-job/photo authority and offer-expiry treatment.
    active = await driver_get_active_campaign_assignment(user, session, settings)
    status_column = assignment_status_expression()
    rows = await session.execute(
        select(status_column, func.count())
        .join(DriverProfile, DriverProfile.id == CampaignAssignment.driver_profile_id)
        .where(DriverProfile.user_id == user.id)
        .group_by(status_column)
    )
    counts = dict.fromkeys(ASSIGNMENT_STATUSES, 0)
    counts.update({status: count for status, count in rows})
    return DriverCurrentJob.model_validate({**active.model_dump(), "counts": counts})
