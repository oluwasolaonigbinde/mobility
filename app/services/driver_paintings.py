"""A free car painting for every 12 completed campaigns (REQ-410, D234)."""

from dataclasses import dataclass
from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.core.staff_access import Capability, StaffDepartment
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment
from app.models.campaign_cancellation import CampaignCancellation
from app.models.driver import DriverProfile
from app.models.driver_painting import DriverPainting
from app.models.notification import Notification, NotificationType
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.campaign_lifecycle import job_end_expression
from app.services.notifications import create_active_admin_notices
from app.services.payout_rule_serialization import database_clock
from app.services.payouts.common import lagos_day_for

CAMPAIGNS_PER_PAINTING = 12


@dataclass(frozen=True)
class PaintingProgress:
    completed: int
    painted: int
    needed: int = CAMPAIGNS_PER_PAINTING

    @property
    def campaigns(self) -> int:
        """Completed campaigns not yet used by a painting; passes 12 while one is owed."""
        return self.completed - CAMPAIGNS_PER_PAINTING * self.painted

    @property
    def due_milestone(self) -> int | None:
        """The lowest milestone reached whose painting is not done."""
        due = CAMPAIGNS_PER_PAINTING * (self.painted + 1)
        return due if self.completed >= due else None


def _completed_campaigns() -> Any:
    """(driver, completed campaigns): different campaigns on which the driver has a job
    that started, was not cancelled and has ended, with the campaign or on its own earlier
    date. A cancelled campaign counts only for a job that had already ended by then."""
    cancelled_at = (
        select(CampaignCancellation.cutoff_at)
        .where(CampaignCancellation.campaign_id == Campaign.id)
        .correlate(Campaign)
        .scalar_subquery()
    )
    return (
        select(
            CampaignAssignment.driver_profile_id,
            func.count(func.distinct(CampaignAssignment.campaign_id)).label("completed"),
        )
        .join(Campaign, Campaign.id == CampaignAssignment.campaign_id)
        .where(
            CampaignAssignment.activated_at.is_not(None),
            CampaignAssignment.cancelled_at.is_(None),
            or_(Campaign.status != "cancelled", job_end_expression() <= cancelled_at),
            func.least(Campaign.end_at, job_end_expression()) <= func.now(),
        )
        .group_by(CampaignAssignment.driver_profile_id)
    )


async def painting_progress(
    session: AsyncSession, driver_profile_ids: list[UUID]
) -> dict[UUID, PaintingProgress]:
    completed = dict(
        (
            await session.execute(
                _completed_campaigns().where(
                    CampaignAssignment.driver_profile_id.in_(driver_profile_ids)
                )
            )
        )
        .tuples()
        .all()
    )
    painted = dict(
        (
            await session.execute(
                select(DriverPainting.driver_profile_id, func.count())
                .where(DriverPainting.driver_profile_id.in_(driver_profile_ids))
                .group_by(DriverPainting.driver_profile_id)
            )
        )
        .tuples()
        .all()
    )
    return {
        driver_id: PaintingProgress(completed.get(driver_id, 0), painted.get(driver_id, 0))
        for driver_id in driver_profile_ids
    }


async def record_painting(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    milestone: int,
    done_on: date,
    actor_user_id: UUID,
) -> None:
    """Record the painting for the milestone staff were shown. The driver row
    lock makes a second submission of it wait, then find it recorded."""
    await require_active_admin(session, actor_user_id, capability=Capability.DRIVERS_MANAGE)
    joined_at = await session.scalar(
        select(DriverProfile.created_at)
        .where(DriverProfile.id == driver_profile_id)
        .with_for_update()
    )
    if joined_at is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    progress = (await painting_progress(session, [driver_profile_id]))[driver_profile_id]
    if milestone <= CAMPAIGNS_PER_PAINTING * progress.painted:
        raise AppError(
            "PAINTING_ALREADY_RECORDED",
            "This painting is already recorded",
            status_code=status.HTTP_409_CONFLICT,
        )
    if milestone != progress.due_milestone:
        raise AppError(
            "PAINTING_NOT_DUE",
            "The driver has not earned this painting yet",
            status_code=status.HTTP_409_CONFLICT,
        )
    if not lagos_day_for(joined_at) <= done_on <= lagos_day_for(await database_clock(session)):
        raise AppError(
            "PAINTING_DATE_INVALID",
            "The painting date must be between the day the driver joined and today",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    painting = DriverPainting(
        driver_profile_id=driver_profile_id,
        milestone=milestone,
        done_on=done_on,
        recorded_by_user_id=actor_user_id,
    )
    session.add(painting)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.driver_painting.recorded",
        entity_type="driver_painting",
        entity_id=str(painting.id),
        metadata={"milestone": milestone, "done_on": done_on.isoformat()},
    )


async def notify_earned_paintings(session: AsyncSession) -> int:
    """Tell Operations about every painting owed and not yet noticed. A
    noticed milestone is skipped here, not left to the notice's own duplicate
    check, which is per recipient and would send old ones to new staff."""
    noticed = set(
        await session.scalars(
            select(Notification.dedupe_key)
            .where(Notification.type_key == NotificationType.DRIVER_PAINTING_EARNED.value)
            .distinct()
        )
    )
    reached = await session.execute(
        _completed_campaigns().having(
            func.count(func.distinct(CampaignAssignment.campaign_id)) >= CAMPAIGNS_PER_PAINTING
        )
    )
    drivers = await painting_progress(session, [row.driver_profile_id for row in reached])
    sent = 0
    for driver_id, driver in drivers.items():
        first_owed = CAMPAIGNS_PER_PAINTING * (driver.painted + 1)
        for milestone in range(first_owed, driver.completed + 1, CAMPAIGNS_PER_PAINTING):
            event_key = f"driver-painting:{driver_id}:{milestone}"
            if f"{event_key}:in_app" in noticed:
                continue
            notices = await create_active_admin_notices(
                session,
                type_key=NotificationType.DRIVER_PAINTING_EARNED,
                event_key=event_key,
                payload={"driver_profile_id": str(driver_id), "milestone": str(milestone)},
                department=StaffDepartment.OPERATIONS,
            )
            sent += bool(notices)
    return sent
