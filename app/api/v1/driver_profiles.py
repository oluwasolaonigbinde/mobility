from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.dependencies import (
    DriverUserDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core.districts import District
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.user import User, UserStatus
from app.schemas.driver_applications import DriverApplicationCreate
from app.schemas.drivers import (
    AdminDriverProfileRead,
    DriverPaintingRecord,
    DriverProfileAdminUpdate,
    DriverProfileListResponse,
    DriverProfileRead,
    DriverProfileSelfUpdate,
    DriverWorkBlock,
    PaintingProgressRead,
)
from app.schemas.fleets import DriverFleetChange
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.driver_paintings import PaintingProgress, painting_progress, record_painting
from app.services.drivers import (
    driver_row_context,
    fleet_names,
    get_driver_profile_with_user,
    get_required_driver_profile_with_user_by_user_id,
    list_driver_profiles,
    single_driver_facts,
    update_current_driver_profile,
    update_driver_profile,
)
from app.services.fleet_changes import change_driver_fleet
from app.services.vehicle_onboarding import driver_work_blocks

router = APIRouter(tags=["Drivers"])


async def own_driver_profile_response(
    session: AsyncSession, profile: DriverProfile, user: User
) -> DriverProfileRead:
    return driver_profile_response(
        profile,
        user,
        work_blocks=await driver_work_blocks(session, driver_profile_id=profile.id),
        painting=(await painting_progress(session, [profile.id]))[profile.id],
        fleet_name=(await fleet_names(session, [profile.id])).get(profile.id),
    )


def driver_profile_response(
    profile: DriverProfile,
    user: User,
    *,
    work_blocks: list[DriverWorkBlock],
    painting: PaintingProgress,
    fleet_name: str | None,
) -> DriverProfileRead:
    return DriverProfileRead(
        id=profile.id,
        user_id=profile.user_id,
        email=user.email,
        full_name=user.full_name,
        phone=user.phone,
        onboarding_status=profile.onboarding_status,
        license_number=profile.license_number,
        usual_areas=[District(area) for area in profile.usual_areas],
        country_code=profile.country_code,
        created_at=profile.created_at,
        updated_at=profile.updated_at,
        work_blocks=work_blocks,
        painting=PaintingProgressRead.model_validate(painting),
        fleet_name=fleet_name,
    )


async def admin_driver_profile_responses(
    session: AsyncSession,
    rows: list[tuple[DriverProfile, User, datetime | None]],
    *,
    single: bool = False,
) -> list[AdminDriverProfileRead]:
    context = await driver_row_context(
        session, [profile.id for profile, _user, _since in rows], single=single
    )
    return [
        AdminDriverProfileRead(
            **driver_profile_response(
                profile,
                user,
                work_blocks=context[profile.id].pop("work_blocks"),
                painting=context[profile.id].pop("painting"),
                fleet_name=context[profile.id].pop("fleet_name"),
            ).model_dump(),
            metadata=profile.profile_metadata,
            login_status=UserStatus(user.status),
            waiting_since=waiting_since,
            **context[profile.id],
            **(await single_driver_facts(session, profile.id) if single else {}),
        )
        for profile, user, waiting_since in rows
    ]


async def admin_driver_profile_response(
    session: AsyncSession, profile: DriverProfile, user: User
) -> AdminDriverProfileRead:
    return (await admin_driver_profile_responses(session, [(profile, user, None)], single=True))[0]


@router.get(
    "/driver/profile",
    response_model=DriverProfileRead,
    summary="Get current driver profile",
)
async def get_current_driver_profile(
    current_user: DriverUserDependency,
    session: SessionDependency,
) -> DriverProfileRead:
    profile, user = await get_required_driver_profile_with_user_by_user_id(
        session,
        current_user.id,
    )
    return await own_driver_profile_response(session, profile, user)


@router.patch(
    "/driver/profile",
    response_model=DriverProfileRead,
    summary="Update current driver profile",
)
async def patch_current_driver_profile(
    payload: DriverProfileSelfUpdate,
    current_user: DriverUserDependency,
    session: SessionDependency,
) -> DriverProfileRead:
    profile, user = await update_current_driver_profile(session, current_user.id, payload)
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="driver.profile.updated",
        entity_type="driver_profile",
        entity_id=str(profile.id),
        metadata={"changed_fields": list(payload.model_dump(exclude_unset=True))},
    )
    await session.commit()
    return await own_driver_profile_response(session, profile, user)


@router.post(
    "/admin/drivers",
    response_model=AdminDriverProfileRead,
    status_code=status.HTTP_201_CREATED,
    summary="Add a driver by starting their application",
)
async def admin_add_driver(
    payload: DriverApplicationCreate,
    current_user: Annotated[User, staff(Capability.DRIVERS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdminDriverProfileRead:
    """Staff add a driver exactly as if they had applied (REQ-346 round 2,
    narrows D62): the same registration service Apply uses creates an invited
    login, a pending profile and a pending application, and the driver is
    emailed the standard continuation link. They finish through Apply, pass
    Finance's and Compliance's checks, and get the set-up link on approval."""
    from app.services.driver_applications import (
        issue_driver_application_access,
        submit_driver_application,
    )
    from app.services.email_availability import APPLICATION_UNAVAILABLE, require_email

    await require_active_admin(session, current_user.id, capability=Capability.DRIVERS_MANAGE)
    require_email(settings, APPLICATION_UNAVAILABLE)
    result = await submit_driver_application(session, payload)
    application = result.application
    if application is None:
        raise AppError(
            "DUPLICATE_EMAIL",
            "That email already has a login.",
            status_code=status.HTTP_409_CONFLICT,
        )
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.driver_application.created",
        entity_type="driver_application",
        entity_id=str(application.id),
        metadata={"status": application.status, "source": "staff"},
    )
    await issue_driver_application_access(session, application=application, settings=settings)
    await session.commit()
    row = await get_driver_profile_with_user(session, application.driver_profile_id)
    assert row is not None
    return await admin_driver_profile_response(session, *row)


@router.get(
    "/admin/drivers",
    response_model=DriverProfileListResponse,
    summary="List driver profiles",
)
async def admin_list_driver_profiles(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    onboarding_status: DriverOnboardingStatus | None = None,
    country_code: Annotated[str | None, Query(min_length=2, max_length=2)] = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
    stage: Literal["applied", "approved", "available", "on_a_job", "needs_renewal"] | None = None,
    review: Literal["person", "bank_check"] | None = None,
    correctable: bool = False,
) -> DriverProfileListResponse:
    """`stage` totals equal the Overview driver pipeline; `review=person` is
    Compliance's people and `review=bank_check` Finance's bank checks (oldest
    first, with `waiting_since`); `correctable` drivers with a calculated trip a
    pay correction can reprice."""
    del current_user
    profiles, total = await list_driver_profiles(
        session,
        limit=limit,
        offset=offset,
        onboarding_status=onboarding_status,
        country_code=country_code,
        q=q,
        stage=stage,
        review=review,
        correctable=correctable,
    )
    return DriverProfileListResponse(
        items=await admin_driver_profile_responses(session, profiles),
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/admin/drivers/{driver_profile_id}",
    response_model=AdminDriverProfileRead,
    summary="Get a driver profile",
)
async def admin_get_driver_profile(
    driver_profile_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> AdminDriverProfileRead:
    del current_user
    row = await get_driver_profile_with_user(session, driver_profile_id)
    if row is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    profile, user = row
    return await admin_driver_profile_response(session, profile, user)


@router.patch(
    "/admin/drivers/{driver_profile_id}",
    response_model=AdminDriverProfileRead,
    summary="Update a driver profile",
)
async def admin_update_driver_profile(
    driver_profile_id: UUID,
    payload: DriverProfileAdminUpdate,
    current_user: Annotated[User, staff(Capability.DRIVERS_STATUS, Capability.DRIVERS_MANAGE)],
    session: SessionDependency,
) -> AdminDriverProfileRead:
    # REQ-346 M3: approve, reject or suspend (onboarding_status) is drivers.status;
    # any other field is drivers.manage; a patch needs every one it implicates.
    changes = payload.model_dump(exclude_unset=True)
    needed = []
    if "onboarding_status" in changes:
        needed.append(Capability.DRIVERS_STATUS)
    if set(changes) - {"onboarding_status"} or not changes:
        needed.append(Capability.DRIVERS_MANAGE)
    for capability in needed:
        await require_active_admin(session, current_user.id, capability=capability)
    profile, user, changed_fields = await update_driver_profile(
        session,
        driver_profile_id,
        payload,
        actor_user_id=current_user.id,
    )
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.driver_profile.updated",
        entity_type="driver_profile",
        entity_id=str(profile.id),
        metadata={
            "changed_fields": changed_fields,
            # REQ-346 round 2: the typed status record activity shows.
            **(
                {"status_after": profile.onboarding_status}
                if "onboarding_status" in changed_fields
                else {}
            ),
        },
    )
    await session.commit()
    return await admin_driver_profile_response(session, profile, user)


@router.post(
    "/admin/drivers/{driver_profile_id}/fleet",
    response_model=AdminDriverProfileRead,
    summary="Move a driver to another fleet or to none",
)
async def admin_change_driver_fleet(
    driver_profile_id: UUID,
    payload: DriverFleetChange,
    current_user: Annotated[User, staff(Capability.DRIVERS_MANAGE)],
    session: SessionDependency,
) -> AdminDriverProfileRead:
    profile, user = await change_driver_fleet(
        session,
        driver_profile_id=driver_profile_id,
        fleet_id=payload.fleet_id,
        reason=payload.reason,
        actor_user_id=current_user.id,
    )
    await session.commit()
    await session.refresh(profile)
    return await admin_driver_profile_response(session, profile, user)


@router.post(
    "/admin/drivers/{driver_profile_id}/paintings",
    response_model=AdminDriverProfileRead,
    status_code=status.HTTP_201_CREATED,
    summary="Record a driver's free car painting as done",
)
async def admin_record_driver_painting(
    driver_profile_id: UUID,
    payload: DriverPaintingRecord,
    current_user: Annotated[User, staff(Capability.DRIVERS_MANAGE)],
    session: SessionDependency,
) -> AdminDriverProfileRead:
    await record_painting(
        session,
        driver_profile_id=driver_profile_id,
        milestone=payload.milestone,
        done_on=payload.done_on,
        actor_user_id=current_user.id,
    )
    await session.commit()
    row = await get_driver_profile_with_user(session, driver_profile_id)
    assert row is not None
    return await admin_driver_profile_response(session, *row)
