from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.dependencies import (
    DriverUserDependency,
    SessionDependency,
    SettingsDependency,
    StorageDependency,
    staff,
)
from app.core.config import Settings
from app.core.districts import District
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.assignment_activity import AssignmentActivityFlag, AssignmentActivityFlagEvent
from app.models.campaign import Campaign, CampaignCreative
from app.models.campaign_assignment import (
    CampaignActivationEvent,
    CampaignAssignment,
    CampaignAssignmentStatus,
)
from app.models.driver import DriverProfile
from app.models.user import User
from app.models.vehicle import Vehicle
from app.schemas.campaign_assignments import (
    AssignmentActivityFlagRead,
    AssignmentCampaignSummary,
    AssignmentDriverProfileSummary,
    AssignmentFittingRead,
    AssignmentReadinessRead,
    AssignmentVehicleSummary,
    CampaignActivationEventRead,
    CampaignAssignmentCancel,
    CampaignAssignmentCreate,
    CampaignAssignmentListResponse,
    CampaignAssignmentRead,
    CampaignAssignmentRecommendationListResponse,
    CampaignAssignmentTransition,
    DriverActiveCampaignAssignment,
    DriverCampaignAssignmentListResponse,
    DriverCampaignAssignmentRead,
    DriverFittingRead,
    DriverJobStop,
    DriverStopOption,
    HoldUp,
    JobDesignRead,
)
from app.schemas.stored_files import FileDownloadRead
from app.services.assignment_activity import list_assignment_activity_flags
from app.services.assignment_extensions import early_end, job_end, stop_driver_job
from app.services.audit import create_audit_event
from app.services.billing.authority import driver_pay_to_start, held_up_by
from app.services.campaign_assignments import (
    OfferExpiredError,
    accept_driver_assignment,
    activate_admin_assignment,
    activation_blocker,
    cancel_admin_assignment,
    create_campaign_assignment,
    deactivate_driver_assignment,
    decline_driver_assignment,
    expire_assignment_offer,
    expire_due_assignment_offers,
    get_admin_assignment,
    get_assignment_context,
    get_current_active_driver_assignment,
    get_driver_assignment,
    list_admin_assignments,
    list_assignment_events,
    list_assignment_recommendations,
    list_driver_assignments,
)
from app.services.campaign_lifecycle import OPEN_CAMPAIGN_STATUSES, campaign_display_status
from app.services.design_changes import job_designs
from app.services.drivers import job_fleet_name
from app.services.fitting import jobs_fitting
from app.services.payout_rule_serialization import database_clock
from app.services.trips import new_trips_paused


async def assignment_readiness(
    session: AsyncSession, *, user_id: UUID, assignment_id: UUID, settings: Settings
) -> AssignmentReadinessRead:
    """Whether a job could start now, and if not its first blocker: the whole
    activation run advisory only (no work or money changes)."""
    try:
        await activate_admin_assignment(
            session,
            admin_user_id=user_id,
            assignment_id=assignment_id,
            payload=CampaignAssignmentTransition(),
            settings=settings,
            capability=Capability.STAFF_READ,
            advisory_only=True,
        )
    except AppError as exc:
        if exc.status_code in {401, 403, 404}:
            raise
        return activation_blocker(assignment_id, exc)
    return AssignmentReadinessRead(
        assignment_id=assignment_id,
        ready=True,
        message=("Every prerequisite passes. You can retry starting this approved job."),
    )


router = APIRouter(tags=["Campaign Assignments"])


@router.post(
    "/driver/campaign-assignments/{assignment_id}/artwork/download",
    response_model=FileDownloadRead,
    summary="Preview the artwork of the driver's current job",
)
async def driver_job_artwork(
    assignment_id: UUID,
    current_user: DriverUserDependency,
    session: SessionDependency,
    storage: StorageDependency,
    settings: SettingsDependency,
    response: Response,
    creative_id: Annotated[
        UUID | None, Query(description="The new design; left out, the one on the car now")
    ] = None,
) -> FileDownloadRead:
    from app.services.assignment_artwork import issue_driver_job_artwork

    download = await issue_driver_job_artwork(
        session,
        actor_user_id=current_user.id,
        actor_session_version=current_user.session_version,
        assignment_id=assignment_id,
        creative_id=creative_id,
        storage=storage,
        settings=settings,
    )
    await session.commit()
    response.headers["Cache-Control"] = "private, no-store"
    return FileDownloadRead(url=download.url, expires_in_seconds=download.expires_in_seconds)


def campaign_summary(campaign: Campaign | None) -> AssignmentCampaignSummary | None:
    if campaign is None:
        return None
    return AssignmentCampaignSummary(
        id=campaign.id,
        name=campaign.name,
        status=campaign.status,
        start_at=campaign.start_at,
        end_at=campaign.end_at,
    )


def driver_profile_summary(
    driver_profile: DriverProfile | None,
    full_name: str | None = None,
) -> AssignmentDriverProfileSummary | None:
    if driver_profile is None:
        return None
    return AssignmentDriverProfileSummary(
        id=driver_profile.id,
        user_id=driver_profile.user_id,
        onboarding_status=driver_profile.onboarding_status,
        full_name=full_name,
    )


def vehicle_summary(vehicle: Vehicle | None) -> AssignmentVehicleSummary | None:
    if vehicle is None:
        return None
    return AssignmentVehicleSummary(
        id=vehicle.id,
        plate_number=vehicle.plate_number,
        plate_country_code=vehicle.plate_country_code,
        vehicle_type=vehicle.vehicle_type,
        status=vehicle.status,
    )


def event_response(event: CampaignActivationEvent) -> CampaignActivationEventRead:
    return CampaignActivationEventRead(
        id=event.id,
        assignment_id=event.assignment_id,
        actor_user_id=event.actor_user_id,
        event_type=event.event_type,
        previous_status=event.previous_status,
        new_status=event.new_status,
        occurred_at=event.occurred_at,
        metadata=event.event_metadata,
        offer_terms_sha256=event.offer_terms_sha256,
    )


async def assignment_response(
    session: SessionDependency,
    assignment: CampaignAssignment,
    *,
    include_events: bool = False,
    for_staff: bool = False,
) -> CampaignAssignmentRead:
    campaign, driver_profile, vehicle, _assigned_by = await get_assignment_context(
        session,
        assignment,
    )
    events = await list_assignment_events(session, assignment.id) if include_events else None
    activity_flags = None
    if for_staff:
        activity_flags = [
            await activity_flag_response(session, flag)
            for flag in await list_assignment_activity_flags(
                session,
                assignment_id=assignment.id,
            )
        ]
    designs = await job_designs(session, assignment.id)
    end = await job_end(session, assignment, campaign)
    found = {
        row.id: JobDesignRead.model_validate(row)
        for row in await session.execute(
            select(CampaignCreative.id, CampaignCreative.creative_type).where(
                CampaignCreative.id.in_([designs.on_car, designs.new])
            )
        )
    }
    return CampaignAssignmentRead(
        id=assignment.id,
        campaign_id=assignment.campaign_id,
        car_design=found.get(designs.on_car),
        new_design=found.get(designs.new),
        driver_profile_id=assignment.driver_profile_id,
        vehicle_id=assignment.vehicle_id,
        assigned_by_user_id=assignment.assigned_by_user_id,
        status=assignment.status,
        offered_at=assignment.offered_at,
        expires_at=assignment.expires_at,
        accepted_at=assignment.accepted_at,
        declined_at=assignment.declined_at,
        expired_at=assignment.expired_at,
        activated_at=assignment.activated_at,
        deactivated_at=assignment.deactivated_at,
        cancelled_at=assignment.cancelled_at,
        notes=assignment.notes,
        metadata=assignment.assignment_metadata,
        offer_terms=assignment.offer_terms,
        offer_terms_sha256=assignment.offer_terms_sha256,
        created_at=assignment.created_at,
        updated_at=assignment.updated_at,
        campaign=campaign_summary(campaign),
        driver_profile=driver_profile_summary(
            driver_profile,
            await session.scalar(select(User.full_name).where(User.id == driver_profile.user_id))
            if driver_profile is not None
            else None,
        ),
        vehicle=vehicle_summary(vehicle),
        events=[event_response(event) for event in events] if events is not None else None,
        activity_flags=activity_flags,
        ends_at=end.ends_at,
        early_end=await early_end(session, assignment, campaign, end) if for_staff else None,
    )


async def _say_what_holds_up(
    session: SessionDependency, items: list[CampaignAssignmentRead]
) -> None:
    """On running jobs what stops their trips, on accepted ones what keeps that job from
    starting: the campaign's pause first, then money."""
    to_start: dict[UUID, dict[UUID, Decimal]] = {}
    held: dict[tuple[UUID, Decimal], HoldUp | None] = {}
    for item in items:
        campaign, campaign_id = item.campaign, item.campaign_id
        shown = campaign and campaign_display_status(campaign.status, campaign.end_at)
        if item.status not in ("accepted", "active") or shown not in OPEN_CAMPAIGN_STATUSES:
            continue
        if shown == "paused":
            item.held_up_by = "paused"
            continue
        if campaign_id not in to_start:
            to_start[campaign_id] = await driver_pay_to_start(session, campaign_id=campaign_id)
        own = to_start[campaign_id].get(item.id, Decimal("0.00"))
        if (campaign_id, own) not in held:
            held[campaign_id, own] = await held_up_by(
                session, campaign_id=campaign_id, to_start=own
            )
        item.held_up_by = held[campaign_id, own]


async def driver_assignment_response(
    session: SessionDependency,
    assignment: CampaignAssignment,
    *,
    include_events: bool = False,
) -> DriverCampaignAssignmentRead:
    # REQ-315 N5: drivers never receive staff notes, metadata or actor IDs.
    read = DriverCampaignAssignmentRead.model_validate(
        await assignment_response(session, assignment, include_events=include_events),
        from_attributes=True,
    )
    read.paid_to = await job_fleet_name(session, assignment)
    campaign = await session.get(Campaign, assignment.campaign_id)
    end = await job_end(session, assignment, campaign)
    read.stopped = end.stopped
    if (option := end.stop_option(await database_clock(session))) is not None:
        read.stop_option = DriverStopOption.model_validate(option)
    if assignment.status != CampaignAssignmentStatus.ACCEPTED.value:
        return read
    fitting = (await jobs_fitting(session, [assignment.id])).get(assignment.id)
    if fitting is not None and fitting.fit_by is not None:
        state = "not_ready" if not fitting.campaign_ready else "late" if fitting.late else "waiting"
        read.fitting = DriverFittingRead(
            state=state, fit_by=fitting.fit_by if state == "waiting" else None
        )
    return read


async def activity_flag_response(
    session: SessionDependency, flag: AssignmentActivityFlag
) -> AssignmentActivityFlagRead:
    event_count = int(
        await session.scalar(
            select(func.count())
            .select_from(AssignmentActivityFlagEvent)
            .where(AssignmentActivityFlagEvent.flag_id == flag.id)
        )
        or 0
    )
    evidence = flag.current_evidence if isinstance(flag.current_evidence, dict) else {}
    raw_trip_count = evidence.get("eligible_trip_count", 0)
    try:
        eligible_trip_count = max(0, int(raw_trip_count))
    except (TypeError, ValueError):
        eligible_trip_count = 0
    return AssignmentActivityFlagRead(
        id=flag.id,
        assignment_id=flag.assignment_id,
        campaign_id=flag.campaign_id,
        driver_profile_id=flag.driver_profile_id,
        vehicle_id=flag.vehicle_id,
        flag_type=flag.flag_type,
        status=flag.status,
        window_start=flag.window_start,
        window_end=flag.window_end,
        threshold_seconds=flag.threshold_seconds,
        observed_seconds=flag.observed_seconds,
        last_verified_activity_at=flag.last_verified_activity_at,
        first_detected_at=flag.first_detected_at,
        last_evaluated_at=flag.last_evaluated_at,
        closed_at=flag.closed_at,
        eligible_trip_count=eligible_trip_count,
        evidence_event_count=event_count,
    )


@router.post(
    "/admin/campaign-assignments",
    response_model=CampaignAssignmentRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a campaign assignment",
)
async def admin_create_campaign_assignment(
    payload: CampaignAssignmentCreate,
    current_user: Annotated[User, staff(Capability.ASSIGNMENTS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> CampaignAssignmentRead:
    assignment = await create_campaign_assignment(
        session,
        admin_user_id=current_user.id,
        payload=payload,
        settings=settings,
    )
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.campaign_assignment.created",
        entity_type="campaign_assignment",
        entity_id=str(assignment.id),
        metadata={
            "campaign_id": str(assignment.campaign_id),
            "driver_profile_id": str(assignment.driver_profile_id),
            "vehicle_id": str(assignment.vehicle_id),
        },
    )
    await session.commit()
    return await assignment_response(session, assignment, include_events=True, for_staff=True)


@router.get(
    "/admin/campaign-assignments",
    response_model=CampaignAssignmentListResponse,
    summary="List campaign assignments",
)
async def admin_list_campaign_assignments(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    settings: SettingsDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    status: CampaignAssignmentStatus | Literal["finished"] | None = None,
    campaign_id: UUID | None = None,
    driver_profile_id: UUID | None = None,
    vehicle_id: UUID | None = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
    oldest_first: bool = False,
    attention: Literal["jobs_to_fit", "jobs_to_start", "inactive_car", "car_approval_expired"]
    | None = None,
    scope: Literal["running", "open_offers", "current"] | None = None,
) -> CampaignAssignmentListResponse:
    """`attention` totals equal their counts: `jobs_to_fit` and `jobs_to_start`
    (each row with its readiness) the Operations sources, `inactive_car` and
    `car_approval_expired` the Overview attention figures. `scope` totals equal
    their figures too: `running` the cars on running jobs (one job per car and
    campaign), `open_offers` "Offers waiting"; `current` is a campaign record's
    Current cars (offered, accepted or active on an open campaign). A job still
    waiting for its wrap has its fitting in every list."""
    user_id = current_user.id
    await expire_due_assignment_offers(session)
    await session.commit()
    assignments, total = await list_admin_assignments(
        session,
        attention=attention,
        oldest_first=oldest_first,
        limit=limit,
        offset=offset,
        assignment_status=status,
        campaign_id=campaign_id,
        driver_profile_id=driver_profile_id,
        vehicle_id=vehicle_id,
        q=q,
        scope=scope,
    )
    items = [
        await assignment_response(
            session,
            assignment,
            include_events=True,
            for_staff=True,
        )
        for assignment in assignments
    ]
    fittings = await jobs_fitting(session, [item.id for item in items])
    for item in items:
        if (fitting := fittings.get(item.id)) is not None:
            item.fitting = AssignmentFittingRead.model_validate(fitting)
    await _say_what_holds_up(session, items)
    if attention == "jobs_to_start":
        from app.services.work_sources import jobs_to_start_since

        approved_at = dict(
            (
                await session.execute(
                    select(CampaignAssignment.id, jobs_to_start_since()).where(
                        CampaignAssignment.id.in_([item.id for item in items])
                    )
                )
            )
            .tuples()
            .all()
        )
        for item in items:
            item.photos_approved_at = approved_at.get(item.id)
            item.readiness = await assignment_readiness(
                session, user_id=user_id, assignment_id=item.id, settings=settings
            )
            # Release the advisory read's row locks before the next job.
            await session.rollback()
    elif attention == "car_approval_expired":
        from app.services.work_sources import car_approval_valid_until

        ends = dict(
            (
                await session.execute(
                    select(CampaignAssignment.id, car_approval_valid_until()).where(
                        CampaignAssignment.id.in_([item.id for item in items])
                    )
                )
            )
            .tuples()
            .all()
        )
        for item in items:
            item.car_approval_valid_until = ends.get(item.id)
    return CampaignAssignmentListResponse(items=items, total=total, limit=limit, offset=offset)


@router.get(
    "/admin/campaign-assignments/recommendations",
    response_model=CampaignAssignmentRecommendationListResponse,
    summary="List ranked car assignment recommendations",
)
async def admin_list_assignment_recommendations(
    campaign_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    area: District | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> CampaignAssignmentRecommendationListResponse:
    del current_user
    candidates, total = await list_assignment_recommendations(
        session,
        campaign_id=campaign_id,
        area=area,
        limit=limit,
        offset=offset,
    )
    return CampaignAssignmentRecommendationListResponse(
        items=candidates,
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/admin/campaign-assignments/{assignment_id}",
    response_model=CampaignAssignmentRead,
    summary="Get a campaign assignment",
)
async def admin_get_campaign_assignment(
    assignment_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> CampaignAssignmentRead:
    del current_user
    await expire_assignment_offer(session, assignment_id)
    await session.commit()
    assignment = await get_admin_assignment(session, assignment_id)
    return await assignment_response(session, assignment, include_events=True, for_staff=True)


@router.post(
    "/admin/campaign-assignments/{assignment_id}/cancel",
    response_model=CampaignAssignmentRead,
    summary="Cancel a campaign assignment",
)
async def admin_cancel_campaign_assignment(
    assignment_id: UUID,
    payload: CampaignAssignmentCancel,
    current_user: Annotated[User, staff(Capability.ASSIGNMENTS_MANAGE)],
    session: SessionDependency,
) -> CampaignAssignmentRead:
    try:
        assignment = await cancel_admin_assignment(
            session,
            admin_user_id=current_user.id,
            assignment_id=assignment_id,
            payload=payload,
        )
    except OfferExpiredError:
        await session.commit()
        raise
    # The cancellation's own event says what was cancelled: an offer not yet
    # accepted is withdrawn; an accepted or running job is cancelled.
    status_before = await session.scalar(
        select(CampaignActivationEvent.previous_status)
        .where(
            CampaignActivationEvent.assignment_id == assignment.id,
            CampaignActivationEvent.event_type == "cancelled",
        )
        .order_by(CampaignActivationEvent.occurred_at.desc())
        .limit(1)
    )
    withdrawn = status_before == "offered"
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action=(
            "admin.campaign_assignment.withdrawn"
            if withdrawn
            else "admin.campaign_assignment.cancelled"
        ),
        entity_type="campaign_assignment",
        entity_id=str(assignment.id),
        metadata={
            "campaign_id": str(assignment.campaign_id),
            "vehicle_id": str(assignment.vehicle_id),
            "status_before": status_before,
            "status_after": "cancelled",
            "reason": payload.reason,
        },
    )
    await session.commit()
    return await assignment_response(session, assignment, include_events=True, for_staff=True)


@router.get(
    "/driver/campaign-assignments",
    response_model=DriverCampaignAssignmentListResponse,
    summary="List current driver campaign assignments",
)
async def driver_list_campaign_assignments(
    current_user: DriverUserDependency,
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    status: CampaignAssignmentStatus | Literal["finished"] | None = None,
) -> DriverCampaignAssignmentListResponse:
    await expire_due_assignment_offers(session)
    await session.commit()
    assignments, total = await list_driver_assignments(
        session,
        user_id=current_user.id,
        limit=limit,
        offset=offset,
        assignment_status=status,
    )
    return DriverCampaignAssignmentListResponse(
        items=[
            await driver_assignment_response(session, assignment, include_events=True)
            for assignment in assignments
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/driver/campaign-assignments/active",
    response_model=DriverActiveCampaignAssignment,
    summary="Get current active campaign assignment",
)
async def driver_get_active_campaign_assignment(
    current_user: DriverUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> DriverActiveCampaignAssignment:
    await expire_due_assignment_offers(session)
    await session.commit()
    assignment = await get_current_active_driver_assignment(session, user_id=current_user.id)
    if assignment is None:
        return DriverActiveCampaignAssignment(assignment=None)
    from datetime import UTC, datetime

    from app.services.installation_evidence import ensure_current_approved_installation_evidence

    photo_status = "ready"
    try:
        await ensure_current_approved_installation_evidence(
            session, assignment=assignment, settings=settings, now=datetime.now(UTC), lock=False
        )
    except AppError as error:
        photo_status = (
            "installation_required"
            if error.code
            in {"APPROVED_INSTALLATION_EVIDENCE_REQUIRED", "INSTALLATION_EVIDENCE_EXPIRED"}
            else "unavailable"
        )
    return DriverActiveCampaignAssignment(
        assignment=await driver_assignment_response(session, assignment),
        photo_status=photo_status,
        trips_paused=await new_trips_paused(session, assignment.campaign_id),
    )


@router.get(
    "/driver/campaign-assignments/{assignment_id}",
    response_model=DriverCampaignAssignmentRead,
    summary="Get current driver campaign assignment",
)
async def driver_get_campaign_assignment(
    assignment_id: UUID,
    current_user: DriverUserDependency,
    session: SessionDependency,
) -> DriverCampaignAssignmentRead:
    await get_driver_assignment(
        session,
        user_id=current_user.id,
        assignment_id=assignment_id,
    )
    await expire_assignment_offer(session, assignment_id)
    await session.commit()
    assignment = await get_driver_assignment(
        session,
        user_id=current_user.id,
        assignment_id=assignment_id,
    )
    return await driver_assignment_response(session, assignment, include_events=True)


@router.post(
    "/driver/campaign-assignments/{assignment_id}/accept",
    response_model=DriverCampaignAssignmentRead,
    summary="Accept a campaign assignment",
)
async def driver_accept_campaign_assignment(
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
    current_user: DriverUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> DriverCampaignAssignmentRead:
    await get_driver_assignment(
        session,
        user_id=current_user.id,
        assignment_id=assignment_id,
    )
    await expire_assignment_offer(session, assignment_id)
    await session.commit()
    try:
        assignment = await accept_driver_assignment(
            session,
            user_id=current_user.id,
            assignment_id=assignment_id,
            payload=payload,
            settings=settings,
        )
    except OfferExpiredError:
        await session.commit()
        raise
    await session.commit()
    return await driver_assignment_response(session, assignment, include_events=True)


@router.post(
    "/driver/campaign-assignments/{assignment_id}/decline",
    response_model=DriverCampaignAssignmentRead,
    summary="Decline a campaign assignment offer",
)
async def driver_decline_campaign_assignment(
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
    current_user: DriverUserDependency,
    session: SessionDependency,
) -> DriverCampaignAssignmentRead:
    await get_driver_assignment(
        session,
        user_id=current_user.id,
        assignment_id=assignment_id,
    )
    await expire_assignment_offer(session, assignment_id)
    await session.commit()
    try:
        assignment = await decline_driver_assignment(
            session, user_id=current_user.id, assignment_id=assignment_id, payload=payload
        )
    except OfferExpiredError:
        await session.commit()
        raise
    await session.commit()
    return await driver_assignment_response(session, assignment, include_events=True)


@router.get(
    "/admin/campaign-assignments/{assignment_id}/readiness",
    response_model=AssignmentReadinessRead,
    summary="Check activation prerequisites without changing work or money",
)
async def admin_assignment_readiness(
    assignment_id: UUID,
    user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AssignmentReadinessRead:
    return await assignment_readiness(
        session, user_id=user.id, assignment_id=assignment_id, settings=settings
    )


@router.post(
    "/admin/campaign-assignments/{assignment_id}/activate",
    response_model=CampaignAssignmentRead,
    summary="Activate an accepted campaign assignment",
)
async def admin_activate_campaign_assignment(
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
    current_user: Annotated[User, staff(Capability.ASSIGNMENTS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> CampaignAssignmentRead:
    assignment = await activate_admin_assignment(
        session,
        admin_user_id=current_user.id,
        assignment_id=assignment_id,
        payload=payload,
        settings=settings,
        capability=Capability.ASSIGNMENTS_MANAGE,
    )
    await session.commit()
    return await assignment_response(session, assignment, include_events=True, for_staff=True)


@router.post(
    "/driver/campaign-assignments/{assignment_id}/stop",
    response_model=DriverCampaignAssignmentRead,
    summary="End an extended job on the driver's earlier date",
)
async def driver_stop_campaign_assignment(
    assignment_id: UUID,
    payload: DriverJobStop,
    current_user: DriverUserDependency,
    session: SessionDependency,
) -> DriverCampaignAssignmentRead:
    assignment = await stop_driver_job(
        session,
        user_id=current_user.id,
        assignment_id=assignment_id,
        stops_at=payload.stops_at,
    )
    await session.commit()
    return await driver_assignment_response(session, assignment, include_events=True)


@router.post(
    "/driver/campaign-assignments/{assignment_id}/deactivate",
    response_model=DriverCampaignAssignmentRead,
    summary="Deactivate a campaign assignment",
)
async def driver_deactivate_campaign_assignment(
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
    current_user: DriverUserDependency,
    session: SessionDependency,
) -> DriverCampaignAssignmentRead:
    assignment = await deactivate_driver_assignment(
        session,
        user_id=current_user.id,
        assignment_id=assignment_id,
        payload=payload,
    )
    await session.commit()
    return await driver_assignment_response(session, assignment, include_events=True)
