"""An extended campaign carries its jobs on, unless the driver stops on the earlier date
(D237). Every caller holds the campaign's terms lock."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID

from sqlalchemy import exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.core.staff_access import StaffDepartment
from app.models.assignment_extension import AssignmentExtension
from app.models.billing import CampaignFinancialAuthorization
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.campaign_change import CampaignChangeRequest, CampaignChangeStatus
from app.models.driver import DriverProfile
from app.models.notification import NotificationType
from app.models.payout import AssignmentRuleBinding
from app.models.user import User
from app.services.audit import create_audit_event
from app.services.billing.authority import available_driver_pay
from app.services.campaign_assignments import (
    assignment_not_found,
    get_driver_profile_for_user,
    job_booked,
    weekly_amount_conflicts,
)
from app.services.campaign_lifecycle import job_end_at, job_end_expression
from app.services.notifications import (
    create_active_admin_notices,
    create_driver_business_notification,
)
from app.services.payout_eligibility import weeks_added
from app.services.payout_rule_serialization import acquire_campaign_terms_lock, database_clock
from app.services.vehicle_onboarding import acquire_work_eligibility_locks

STOP_NOTICE = timedelta(hours=48)
LIVE = (CampaignAssignmentStatus.ACCEPTED.value, CampaignAssignmentStatus.ACTIVE.value)

EarlyEnd = Literal["stopped", "booked_elsewhere", "different_weekly_pay", "not_enough_driver_pay"]


@dataclass(frozen=True)
class CarriedJob:
    assignment_id: UUID
    driver_profile_id: UUID
    previous_end_at: datetime
    held_amount: Decimal


@dataclass(frozen=True)
class StopOption:
    """`stops_at` is null when the earlier date has passed, so the job ends at the tap."""

    stops_at: datetime | None
    until: datetime
    rows: list[AssignmentExtension]


@dataclass(frozen=True)
class JobEnd:
    """When a job ends, never after its campaign, and whether its driver stopped it."""

    live: bool
    ends_at: datetime | None
    stopped: bool
    rows: list[AssignmentExtension]
    binding: AssignmentRuleBinding | None

    def stop_option(self, now: datetime) -> StopOption | None:
        if not self.live or self.ends_at is None:
            return None
        return stop_option(self.rows, now=now, ends_at=self.ends_at)


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


async def lock_campaign_drivers(session: AsyncSession, campaign_id: UUID) -> None:
    """Hold the logins of the drivers on the campaign's jobs, before any row a document
    review holds after them: their notices refer to them."""
    drivers = (
        select(DriverProfile.user_id)
        .join(CampaignAssignment, CampaignAssignment.driver_profile_id == DriverProfile.id)
        .where(CampaignAssignment.campaign_id == campaign_id, CampaignAssignment.status.in_(LIVE))
    )
    await session.execute(
        select(User.id)
        .where(User.id.in_(drivers))
        .order_by(User.id)
        .with_for_update(read=True, key_share=True)
    )


async def lock_campaign_jobs(session: AsyncSession, campaign_id: UUID) -> None:
    """Hold every driver and car on the campaign's jobs, before its row, as an acceptance
    does, so none can be booked elsewhere while the jobs carry on."""
    held = await session.execute(
        select(CampaignAssignment.driver_profile_id, CampaignAssignment.vehicle_id).where(
            CampaignAssignment.campaign_id == campaign_id, CampaignAssignment.status.in_(LIVE)
        )
    )
    await lock_campaign_drivers(session, campaign_id)
    await acquire_work_eligibility_locks(session, {item for row in held.tuples() for item in row})


async def _clash(
    session: AsyncSession,
    job: CampaignAssignment,
    binding: AssignmentRuleBinding,
    *,
    own_end: datetime,
    ends_at: datetime,
    now: datetime,
) -> EarlyEnd | None:
    """What keeps a job from carrying on from its own end to ``ends_at``."""
    if await job_booked(
        session,
        or_(
            CampaignAssignment.vehicle_id == job.vehicle_id,
            CampaignAssignment.driver_profile_id == job.driver_profile_id,
        ),
        start_at=own_end,
        end_at=ends_at,
        assignment_id=job.id,
    ):
        return "booked_elsewhere"
    if await weekly_amount_conflicts(
        session,
        driver_profile_id=job.driver_profile_id,
        assignment_id=job.id,
        weekly_amount=binding.weekly_amount_naira,
        window_start_at=own_end,
        window_end_at=ends_at,
        now=now,
    ):
        return "different_weekly_pay"
    return None


async def jobs_to_carry_on(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    ends_at: datetime,
    now: datetime,
    assignment_id: UUID | None = None,
) -> tuple[list[CarriedJob], int]:
    """The jobs a later campaign end carries on, with the pay to hold for the weeks it
    adds, and how many a clash leaves on their own end. Preview, funding and saving use it."""
    ends_at = _utc(ends_at)
    stopped = exists().where(
        AssignmentExtension.assignment_id == CampaignAssignment.id,
        AssignmentExtension.stopped_at.is_not(None),
    )
    own_end = job_end_expression()
    jobs = (
        select(CampaignAssignment, AssignmentRuleBinding, own_end)
        .join(AssignmentRuleBinding, AssignmentRuleBinding.assignment_id == CampaignAssignment.id)
        .where(
            CampaignAssignment.campaign_id == campaign_id,
            CampaignAssignment.status.in_(LIVE),
            own_end > now,
            own_end < ends_at,
            ~stopped,
        )
        .order_by(CampaignAssignment.id)
    )
    if assignment_id is not None:
        jobs = jobs.where(CampaignAssignment.id == assignment_id)
    carried: list[CarriedJob] = []
    clashes = 0
    for job, binding, end in (await session.execute(jobs)).tuples().all():
        if await _clash(session, job, binding, own_end=end, ends_at=ends_at, now=now):
            clashes += 1
            continue
        carried.append(
            CarriedJob(
                assignment_id=job.id,
                driver_profile_id=job.driver_profile_id,
                previous_end_at=end,
                held_amount=binding.weekly_amount_naira * weeks_added(end, ends_at),
            )
        )
    return carried, clashes


async def carry_jobs_on(
    session: AsyncSession,
    *,
    jobs: list[CarriedJob],
    change: CampaignChangeRequest,
    ends_at: datetime,
    authorization: CampaignFinancialAuthorization | None,
    actor_user_id: UUID,
    now: datetime,
) -> None:
    """Save each job's later end with its held pay, and tell its driver."""
    for job in jobs:
        session.add(
            AssignmentExtension(
                assignment_id=job.assignment_id,
                change_request_id=change.id,
                previous_end_at=job.previous_end_at,
                ends_at=ends_at,
                held_amount=job.held_amount,
                authorization_id=authorization.id if authorization and job.held_amount else None,
                created_at=now,
            )
        )
    await session.flush()
    rows = await _extensions(session, [job.assignment_id for job in jobs])
    for job in jobs:
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="campaign_assignment.carried_on",
            entity_type="campaign_assignment",
            entity_id=str(job.assignment_id),
            metadata={
                "campaign_change_request_id": str(change.id),
                "previous_end_at": _utc(job.previous_end_at).isoformat(),
                "ends_at": _utc(ends_at).isoformat(),
                "held_amount": f"{job.held_amount:.2f}",
            },
        )
        await _tell_driver(
            session,
            change=change,
            assignment_id=job.assignment_id,
            driver_profile_id=job.driver_profile_id,
            ends_at=ends_at,
            option=stop_option(rows[job.assignment_id], now=now, ends_at=ends_at),
        )


async def tell_moved_jobs(
    session: AsyncSession,
    *,
    change: CampaignChangeRequest,
    carried: list[CarriedJob],
    previous_end_at: datetime,
    ends_at: datetime,
    now: datetime,
) -> None:
    """The new date alone, for jobs whose end moved with the campaign's but were not
    carried on: a shorter campaign, or one back towards a job's own end."""
    own_end = job_end_expression()
    jobs = await session.execute(
        select(CampaignAssignment.id, CampaignAssignment.driver_profile_id, own_end)
        .where(
            CampaignAssignment.campaign_id == change.campaign_id,
            CampaignAssignment.status.in_(LIVE),
            own_end > now,
            CampaignAssignment.id.not_in([job.assignment_id for job in carried]),
        )
        .order_by(CampaignAssignment.id)
    )
    for assignment_id, driver_profile_id, end in jobs.tuples().all():
        shown = min(end, _utc(ends_at))
        if shown != min(end, _utc(previous_end_at)):
            await _tell_driver(
                session,
                change=change,
                assignment_id=assignment_id,
                driver_profile_id=driver_profile_id,
                ends_at=shown,
            )


async def tell_operations_of_clashes(
    session: AsyncSession, *, change: CampaignChangeRequest
) -> None:
    await create_active_admin_notices(
        session,
        type_key=NotificationType.JOBS_NOT_CARRIED_ON,
        event_key=f"campaign:jobs_not_carried_on:v1:{change.id}",
        payload={"campaign_id": str(change.campaign_id)},
        department=StaffDepartment.OPERATIONS,
    )


async def _tell_driver(
    session: AsyncSession,
    *,
    change: CampaignChangeRequest,
    assignment_id: UUID,
    driver_profile_id: UUID,
    ends_at: datetime,
    option: StopOption | None = None,
) -> None:
    payload = {
        "assignment_id": str(assignment_id),
        "campaign_id": str(change.campaign_id),
        "ends_at": _utc(ends_at).isoformat(),
    }
    if option is not None:
        payload["stop_until"] = _utc(option.until).isoformat()
        if option.stops_at is not None:
            payload["stops_at"] = _utc(option.stops_at).isoformat()
    await create_driver_business_notification(
        session,
        driver_profile_id=driver_profile_id,
        type_key=NotificationType.JOB_END_CHANGED,
        event_key=f"assignment:end_changed:v1:{change.id}:{assignment_id}",
        payload=payload,
    )


async def carry_on_accepted_job(
    session: AsyncSession,
    *,
    job: CampaignAssignment,
    campaign: Campaign,
    actor_user_id: UUID,
    now: datetime,
) -> None:
    """An offer made before an extension and accepted after it carries on at once. When
    its pay isn't covered or it clashes, it stands on the offer's own dates."""
    if campaign.end_at is None:
        return
    jobs, _ = await jobs_to_carry_on(
        session, campaign_id=campaign.id, ends_at=campaign.end_at, now=now, assignment_id=job.id
    )
    change = await _last_extension(session, campaign.id) if jobs else None
    if change is None:
        return
    authorization, available = await available_driver_pay(
        session, campaign_id=campaign.id, effective_at=now
    )
    if jobs[0].held_amount > max(available, Decimal(0)):
        return
    await carry_jobs_on(
        session,
        jobs=jobs,
        change=change,
        ends_at=campaign.end_at,
        authorization=authorization,
        actor_user_id=actor_user_id,
        now=now,
    )


async def _last_extension(session: AsyncSession, campaign_id: UUID) -> CampaignChangeRequest | None:
    changes = await session.scalars(
        select(CampaignChangeRequest)
        .where(
            CampaignChangeRequest.campaign_id == campaign_id,
            CampaignChangeRequest.status == CampaignChangeStatus.APPLIED.value,
        )
        .order_by(CampaignChangeRequest.applied_at.desc())
    )
    for change in changes:
        before, after = (change.impact_preview[side]["end_at"] for side in ("before", "after"))
        if before and after and datetime.fromisoformat(after) > datetime.fromisoformat(before):
            return change
    return None


async def _extensions(
    session: AsyncSession, assignment_ids: list[UUID]
) -> dict[UUID, list[AssignmentExtension]]:
    rows: dict[UUID, list[AssignmentExtension]] = {item: [] for item in assignment_ids}
    for row in await session.scalars(
        select(AssignmentExtension)
        .where(AssignmentExtension.assignment_id.in_(assignment_ids))
        .order_by(AssignmentExtension.previous_end_at)
    ):
        rows[row.assignment_id].append(row)
    return rows


async def job_end(
    session: AsyncSession, assignment: CampaignAssignment, campaign: Campaign | None
) -> JobEnd:
    binding = await session.scalar(
        select(AssignmentRuleBinding).where(AssignmentRuleBinding.assignment_id == assignment.id)
    )
    rows = (await _extensions(session, [assignment.id]))[assignment.id]
    end = await job_end_at(session, binding) if binding is not None else None
    if end is not None and campaign is not None and campaign.end_at is not None:
        end = min(_utc(end), _utc(campaign.end_at))
    return JobEnd(
        live=assignment.status in LIVE,
        ends_at=end,
        stopped=any(row.stopped_at is not None for row in rows),
        rows=rows,
        binding=binding,
    )


async def early_end(
    session: AsyncSession, assignment: CampaignAssignment, campaign: Campaign | None, end: JobEnd
) -> EarlyEnd | None:
    """Why a job ends before its campaign, worked out now: null once nothing stands in
    its way any more, or once the job is over, unless its driver stopped it."""
    if (
        not end.live
        or end.binding is None
        or end.ends_at is None
        or campaign is None
        or campaign.end_at is None
        or end.ends_at >= _utc(campaign.end_at)
    ):
        return None
    if end.stopped:
        return "stopped"
    now = await database_clock(session)
    if end.ends_at <= now:
        return None
    clash = await _clash(
        session, assignment, end.binding, own_end=end.ends_at, ends_at=campaign.end_at, now=now
    )
    if clash is not None:
        return clash
    _, available = await available_driver_pay(session, campaign_id=campaign.id, effective_at=now)
    needed = end.binding.weekly_amount_naira * weeks_added(end.ends_at, campaign.end_at)
    return "not_enough_driver_pay" if needed > max(available, Decimal(0)) else None


def stop_option(
    rows: list[AssignmentExtension], *, now: datetime, ends_at: datetime
) -> StopOption | None:
    """The first earlier date a driver can still choose: until it passes, or for 48 hours
    after the message when that is later."""

    def last_moment(row: AssignmentExtension) -> datetime:
        return min(
            max(_utc(row.previous_end_at), _utc(row.created_at) + STOP_NOTICE), _utc(row.ends_at)
        )

    open_rows = [row for row in rows if row.stopped_at is None and now < last_moment(row)]
    if not open_rows:
        return None
    first = min(open_rows, key=lambda row: row.previous_end_at)
    earlier = _utc(first.previous_end_at)
    if max(now, earlier) >= _utc(ends_at):
        return None
    return StopOption(
        stops_at=earlier if earlier > now else None,
        until=min(last_moment(first), _utc(ends_at)),
        rows=open_rows,
    )


async def stop_driver_job(
    session: AsyncSession, *, user_id: UUID, assignment_id: UUID, stops_at: datetime | None
) -> CampaignAssignment:
    """End the driver's job on the earlier date they were shown (null: now) and let go of
    the pay held for the weeks after it. Asking again returns the job as it is."""
    driver = await get_driver_profile_for_user(session, user_id)
    own_job = (
        CampaignAssignment.id == assignment_id,
        CampaignAssignment.driver_profile_id == driver.id,
    )
    campaign_id = await session.scalar(select(CampaignAssignment.campaign_id).where(*own_job))
    if campaign_id is None:
        raise assignment_not_found()
    await acquire_campaign_terms_lock(session, campaign_id)
    fresh = {"populate_existing": True}
    campaign = await session.scalar(
        select(Campaign)
        .where(Campaign.id == campaign_id)
        .with_for_update()
        .execution_options(**fresh)
    )
    assignment = await session.scalar(
        select(CampaignAssignment).where(*own_job).with_for_update().execution_options(**fresh)
    )
    if campaign is None or assignment is None:
        raise assignment_not_found()
    now = await database_clock(session)
    end = await job_end(session, assignment, campaign)
    if end.live and end.stopped:
        return assignment
    option = end.stop_option(now)
    if option is None or end.binding is None:
        raise AppError(
            "JOB_STOP_NOT_AVAILABLE",
            "This job can't be stopped early now. Contact Terrax Media for help.",
            status_code=status.HTTP_409_CONFLICT,
        )
    if (_utc(stops_at) if stops_at else None) != option.stops_at:
        raise AppError(
            "JOB_STOP_CHANGED",
            "The date you can stop on has changed. Check the new date, then try again.",
            status_code=status.HTTP_409_CONFLICT,
        )
    stop = option.stops_at or now
    for row in option.rows:
        row.held_amount = end.binding.weekly_amount_naira * weeks_added(row.previous_end_at, stop)
        row.stopped_at = now
        row.stops_at = stop
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=user_id,
        action="driver.campaign_assignment.stopped",
        entity_type="campaign_assignment",
        entity_id=str(assignment.id),
        metadata={"campaign_id": str(campaign.id), "stops_at": stop.isoformat()},
    )
    await create_active_admin_notices(
        session,
        type_key=NotificationType.JOB_STOPPED,
        event_key=f"assignment:stopped:v1:{assignment.id}",
        payload={
            "assignment_id": str(assignment.id),
            "campaign_id": str(campaign.id),
            "driver_profile_id": str(driver.id),
            "stops_at": stop.isoformat(),
        },
        department=StaffDepartment.OPERATIONS,
    )
    return assignment
