from datetime import datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query, status

from app.api.v1.dependencies import (
    DriverUserDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverProfile
from app.models.user import User
from app.models.vehicle import Vehicle, VehicleStatus, VehicleType
from app.schemas.vehicles import (
    AdminVehicleListResponse,
    AdminVehicleRead,
    VehicleCreate,
    VehicleCurrentJobRead,
    VehicleDriverSummary,
    VehicleListResponse,
    VehicleRead,
    VehicleUpdate,
    VehicleWorkBlock,
)
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.vehicle_onboarding import vehicle_work_blocks
from app.services.vehicles import (
    create_vehicle_for_driver_user,
    get_driver_vehicle,
    get_vehicle_with_driver,
    list_admin_vehicles,
    list_driver_vehicles,
    update_vehicle,
    vehicle_approval_ends,
    vehicle_waiting_since,
)
from app.services.work_sources import current_jobs

router = APIRouter(tags=["Vehicles"])


def vehicle_response(vehicle: Vehicle, work_block: VehicleWorkBlock | None) -> VehicleRead:
    return VehicleRead(
        id=vehicle.id,
        driver_profile_id=vehicle.driver_profile_id,
        plate_number=vehicle.plate_number,
        plate_number_normalized=vehicle.plate_number_normalized,
        plate_country_code=vehicle.plate_country_code,
        vehicle_type=vehicle.vehicle_type,
        make=vehicle.make,
        model=vehicle.model,
        year=vehicle.year,
        color=vehicle.color,
        status=vehicle.status,
        created_at=vehicle.created_at,
        updated_at=vehicle.updated_at,
        work_ready=work_block is None,
        work_block=work_block,
    )


def admin_vehicle_response(
    vehicle: Vehicle,
    driver_profile: DriverProfile,
    user: User,
    work_block: VehicleWorkBlock | None,
    approval_valid_until: datetime | None = None,
    waiting_since: datetime | None = None,
    current_job: dict[str, Any] | None = None,
) -> AdminVehicleRead:
    return AdminVehicleRead(
        current_job=VehicleCurrentJobRead(**current_job) if current_job else None,
        approval_valid_until=approval_valid_until,
        waiting_since=waiting_since,
        **vehicle_response(vehicle, work_block).model_dump(),
        metadata=vehicle.vehicle_metadata,
        driver_profile=VehicleDriverSummary(
            id=driver_profile.id,
            user_id=user.id,
            email=user.email,
            full_name=user.full_name,
            phone=user.phone,
        ),
    )


@router.get(
    "/driver/vehicles",
    response_model=VehicleListResponse,
    summary="List current driver vehicles",
)
async def driver_list_vehicles(
    current_user: DriverUserDependency,
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    status: VehicleStatus | None = None,
) -> VehicleListResponse:
    vehicles, total = await list_driver_vehicles(
        session,
        user_id=current_user.id,
        limit=limit,
        offset=offset,
        vehicle_status=status,
    )
    blocks = await vehicle_work_blocks(session, [vehicle.id for vehicle in vehicles])
    return VehicleListResponse(
        items=[vehicle_response(vehicle, blocks[vehicle.id]) for vehicle in vehicles],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/driver/vehicles/{vehicle_id}",
    response_model=VehicleRead,
    summary="Get current driver vehicle",
)
async def driver_get_vehicle(
    vehicle_id: UUID,
    current_user: DriverUserDependency,
    session: SessionDependency,
) -> VehicleRead:
    vehicle = await get_driver_vehicle(session, user_id=current_user.id, vehicle_id=vehicle_id)
    blocks = await vehicle_work_blocks(session, [vehicle.id])
    return vehicle_response(vehicle, blocks[vehicle.id])


@router.post(
    "/admin/drivers/{user_id}/vehicles",
    response_model=AdminVehicleRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a vehicle for a driver",
)
async def admin_create_vehicle(
    user_id: UUID,
    payload: VehicleCreate,
    current_user: Annotated[User, staff(Capability.DRIVERS_MANAGE)],
    session: SessionDependency,
) -> AdminVehicleRead:
    # REQ-346 U11: recheck the capability under a lock in this transaction.
    await require_active_admin(session, current_user.id, capability=Capability.DRIVERS_MANAGE)
    vehicle, driver_profile, user = await create_vehicle_for_driver_user(session, user_id, payload)
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.vehicle.created",
        entity_type="vehicle",
        entity_id=str(vehicle.id),
        metadata={
            "driver_profile_id": str(driver_profile.id),
            "plate_country_code": vehicle.plate_country_code,
            "plate_number_normalized": vehicle.plate_number_normalized,
        },
    )
    await session.commit()
    blocks = await vehicle_work_blocks(session, [vehicle.id])
    return admin_vehicle_response(vehicle, driver_profile, user, blocks[vehicle.id])


@router.get(
    "/admin/vehicles",
    response_model=AdminVehicleListResponse,
    summary="List vehicles",
)
async def admin_list_vehicles(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    status: VehicleStatus | None = None,
    vehicle_type: VehicleType | None = None,
    plate_country_code: Annotated[str | None, Query(min_length=2, max_length=2)] = None,
    driver_profile_id: UUID | None = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
    oldest_first: bool = False,
    approval_ends_within_days: Annotated[int | None, Query(ge=1, le=31)] = None,
    approval_expired: bool = False,
    work_ready: bool | None = None,
) -> AdminVehicleListResponse:
    """`approval_ends_within_days` active cars whose approval ends within that
    many days from now, soonest first. `approval_expired` active cars whose
    approval has already ended, earliest end first. Use one or the other.
    `work_ready=true` cars that can be used for work now (D221)."""
    del current_user
    if approval_expired and approval_ends_within_days is not None:
        # `status` here is the car status query parameter, not the HTTP status module.
        raise AppError(
            "VALIDATION_ERROR",
            "Request validation failed",
            status_code=422,
            details={
                "errors": [
                    {
                        "loc": ["query", "approval_expired"],
                        "msg": "Use approval_expired or approval_ends_within_days, not both.",
                    }
                ]
            },
        )
    vehicles, total = await list_admin_vehicles(
        session,
        oldest_first=oldest_first,
        limit=limit,
        offset=offset,
        vehicle_status=status,
        vehicle_type=vehicle_type,
        plate_country_code=plate_country_code,
        driver_profile_id=driver_profile_id,
        q=q,
        approval_ends_within_days=approval_ends_within_days,
        approval_expired=approval_expired,
        work_ready=work_ready,
    )
    ids = [vehicle.id for vehicle, _d, _u in vehicles]
    blocks = await vehicle_work_blocks(session, ids)
    ends = await vehicle_approval_ends(session, ids)
    waiting = await vehicle_waiting_since(session, ids) if status == "pending" else {}
    jobs = await current_jobs(session, CampaignAssignment.vehicle_id, ids)
    return AdminVehicleListResponse(
        items=[
            admin_vehicle_response(
                vehicle,
                driver_profile,
                user,
                blocks[vehicle.id],
                ends[vehicle.id],
                waiting.get(vehicle.id),
                jobs.get(vehicle.id),
            )
            for vehicle, driver_profile, user in vehicles
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/admin/vehicles/{vehicle_id}",
    response_model=AdminVehicleRead,
    summary="Get a vehicle",
)
async def admin_get_vehicle(
    vehicle_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> AdminVehicleRead:
    del current_user
    row = await get_vehicle_with_driver(session, vehicle_id)
    if row is None:
        raise AppError(
            "VEHICLE_NOT_FOUND",
            "Vehicle was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    vehicle, driver_profile, user = row
    ends = await vehicle_approval_ends(session, [vehicle.id])
    jobs = await current_jobs(session, CampaignAssignment.vehicle_id, [vehicle.id])
    blocks = await vehicle_work_blocks(session, [vehicle.id])
    return admin_vehicle_response(
        vehicle,
        driver_profile,
        user,
        blocks[vehicle.id],
        ends[vehicle.id],
        current_job=jobs.get(vehicle.id),
    )


@router.patch(
    "/admin/vehicles/{vehicle_id}",
    response_model=AdminVehicleRead,
    summary="Update a vehicle",
)
async def admin_update_vehicle(
    vehicle_id: UUID,
    payload: VehicleUpdate,
    current_user: Annotated[User, staff(Capability.DRIVERS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdminVehicleRead:
    # REQ-346 U11: update_vehicle rechecks the capability under a lock, after
    # locking the staff and driver logins in id order (D219).
    vehicle, driver_profile, user, changed_fields = await update_vehicle(
        session,
        vehicle_id,
        payload,
        actor_user_id=current_user.id,
        settings=settings,
    )
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.vehicle.updated",
        entity_type="vehicle",
        entity_id=str(vehicle.id),
        metadata={"changed_fields": changed_fields},
    )
    await session.commit()
    blocks = await vehicle_work_blocks(session, [vehicle.id])
    return admin_vehicle_response(vehicle, driver_profile, user, blocks[vehicle.id])
