from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.config import Settings
from app.core.errors import AppError
from app.models.driver import DriverProfile
from app.models.driver_application import DriverApplication
from app.models.user import User, UserRole
from app.models.vehicle import Vehicle, VehicleStatus
from app.schemas.vehicles import VehicleCreate, VehicleUpdate, normalize_plate_country_code
from app.services.drivers import get_driver_profile_by_user_id
from app.services.users import get_user_by_id


def normalize_plate_number(plate_number: str) -> str:
    normalized = "".join(
        character
        for character in plate_number.upper()
        if not character.isspace() and character != "-"
    )
    if not normalized:
        raise AppError(
            "INVALID_PLATE_NUMBER",
            "Plate number must contain at least one non-separator character",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return normalized


async def ensure_unique_plate(
    session: AsyncSession,
    *,
    plate_country_code: str,
    plate_number_normalized: str,
    exclude_vehicle_id: UUID | None = None,
) -> None:
    statement = select(Vehicle.id).where(
        Vehicle.plate_country_code == plate_country_code,
        Vehicle.plate_number_normalized == plate_number_normalized,
    )
    if exclude_vehicle_id is not None:
        statement = statement.where(Vehicle.id != exclude_vehicle_id)
    existing_vehicle_id = await session.scalar(statement)
    if existing_vehicle_id is not None:
        raise AppError(
            "DUPLICATE_VEHICLE_PLATE",
            "A vehicle with this normalized plate already exists in this country",
            status_code=status.HTTP_409_CONFLICT,
        )


async def get_vehicle_with_driver(
    session: AsyncSession,
    vehicle_id: UUID,
) -> tuple[Vehicle, DriverProfile, User] | None:
    result = await session.execute(
        select(Vehicle, DriverProfile, User)
        .join(DriverProfile, Vehicle.driver_profile_id == DriverProfile.id)
        .join(User, DriverProfile.user_id == User.id)
        .where(Vehicle.id == vehicle_id)
    )
    row = result.first()
    if row is None:
        return None
    return row[0], row[1], row[2]


async def create_vehicle_for_driver_user(
    session: AsyncSession,
    user_id: UUID,
    payload: VehicleCreate,
) -> tuple[Vehicle, DriverProfile, User]:
    user = await get_user_by_id(session, user_id)
    if user is None:
        raise AppError("USER_NOT_FOUND", "User not found", status_code=status.HTTP_404_NOT_FOUND)
    if user.role != UserRole.DRIVER:
        raise AppError(
            "USER_IS_NOT_DRIVER",
            "Vehicle can only be created for a driver user",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    driver_profile = await get_driver_profile_by_user_id(session, user_id)
    if driver_profile is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found for this user",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    if payload.status == "active" and await session.scalar(
        select(DriverApplication.id).where(DriverApplication.driver_profile_id == driver_profile.id)
    ):
        raise AppError(
            "VEHICLE_APPROVAL_REQUIRED",
            "Public applicant vehicles become active only through current evidence approval",
            status_code=status.HTTP_409_CONFLICT,
        )

    plate_number_normalized = normalize_plate_number(payload.plate_number)
    await ensure_unique_plate(
        session,
        plate_country_code=payload.plate_country_code,
        plate_number_normalized=plate_number_normalized,
    )
    vehicle = Vehicle(
        driver_profile_id=driver_profile.id,
        plate_number=payload.plate_number,
        plate_number_normalized=plate_number_normalized,
        plate_country_code=payload.plate_country_code,
        vehicle_type=payload.vehicle_type,
        make=payload.make,
        model=payload.model,
        year=payload.year,
        color=payload.color,
        status=payload.status,
        vehicle_metadata=payload.metadata,
    )
    session.add(vehicle)
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            "DUPLICATE_VEHICLE_PLATE",
            "A vehicle with this normalized plate already exists in this country",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    await session.refresh(vehicle)
    return vehicle, driver_profile, user


async def vehicle_approval_ends(
    session: AsyncSession, vehicle_ids: list[UUID]
) -> dict[UUID, datetime | None]:
    """Each car's current approval end, in one read for a page."""
    from app.services.work_sources import vehicle_approval_end

    if not vehicle_ids:
        return {}
    rows = await session.execute(
        select(Vehicle.id, vehicle_approval_end(Vehicle.id)).where(Vehicle.id.in_(vehicle_ids))
    )
    return {row[0]: row[1] for row in rows}


async def list_admin_vehicles(
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
    vehicle_status: str | None,
    vehicle_type: str | None,
    plate_country_code: str | None,
    driver_profile_id: UUID | None,
    q: str | None = None,
    oldest_first: bool = False,
    approval_ends_within_days: int | None = None,
    approval_expired: bool = False,
    work_ready: bool | None = None,
) -> tuple[list[tuple[Vehicle, DriverProfile, User]], int]:
    filters, approval_end = _approval_filters(approval_ends_within_days, approval_expired)
    if work_ready is not None:
        # D221: the one car rule the work gate and the job pickers use.
        from app.services.vehicle_onboarding import car_work_ready_clause

        ready = car_work_ready_clause()
        filters.append(ready if work_ready else ~ready)
    if q and q.strip():
        from app.services.operator_search import operator_search

        filters.append(operator_search(q, Vehicle.plate_number, Vehicle.make, Vehicle.model))
    if vehicle_status is not None:
        if vehicle_status == "pending":
            # Compliance's cars: the same predicate as the `cars` count.
            from app.services.work_sources import car_review_ready_clause

            filters.append(car_review_ready_clause())
        else:
            filters.append(Vehicle.status == vehicle_status)
    if vehicle_type is not None:
        filters.append(Vehicle.vehicle_type == vehicle_type)
    if plate_country_code is not None:
        filters.append(
            Vehicle.plate_country_code == normalize_plate_country_code(plate_country_code)
        )
    if driver_profile_id is not None:
        filters.append(Vehicle.driver_profile_id == driver_profile_id)

    statement = (
        select(Vehicle, DriverProfile, User)
        .join(DriverProfile, Vehicle.driver_profile_id == DriverProfile.id)
        .join(User, DriverProfile.user_id == User.id)
    )
    count_statement = select(func.count()).select_from(Vehicle)
    for filter_expression in filters:
        statement = statement.where(filter_expression)
        count_statement = count_statement.where(filter_expression)

    total = await session.scalar(count_statement)
    result = await session.execute(
        statement.order_by(*_admin_vehicle_order(vehicle_status, oldest_first, approval_end))
        .limit(limit)
        .offset(offset)
    )
    return [(row[0], row[1], row[2]) for row in result.all()], int(total or 0)


def _approval_filters(
    approval_ends_within_days: int | None, approval_expired: bool
) -> tuple[list[Any], Any]:
    """Cars in use whose approval has already ended (`approval_expired`): active,
    or back in review because the expiry check has run. Or active cars whose
    approval runs out within that many days from now. And the approval end to
    order by."""
    if approval_ends_within_days is None and not approval_expired:
        return [], None
    from app.services.work_sources import vehicle_approval_end

    approval_end = vehicle_approval_end(Vehicle.id)
    if approval_expired:
        return [
            Vehicle.status.in_(("active", "pending")),
            approval_end <= func.now(),
        ], approval_end
    return [
        Vehicle.status == "active",
        approval_end > func.now(),
        approval_end <= func.now() + timedelta(days=approval_ends_within_days or 0),
    ], approval_end


def _admin_vehicle_order(vehicle_status: str | None, oldest_first: bool, approval_end: Any):
    if approval_end is not None:
        # Cars whose approval is running out or has run out: earliest end first.
        return approval_end.asc(), Vehicle.id
    if vehicle_status == "pending":
        # Compliance's cars order by how long each has waited.
        from app.services.work_sources import car_waiting_since

        order_key = car_waiting_since()
    else:
        order_key = Vehicle.created_at
    return (order_key.asc() if oldest_first else order_key.desc()), Vehicle.id


async def vehicle_waiting_since(
    session: AsyncSession, vehicle_ids: list[UUID]
) -> dict[UUID, datetime | None]:
    """Each car's waiting-since value for Compliance's cars list."""
    from app.services.work_sources import car_waiting_since

    if not vehicle_ids:
        return {}
    rows = await session.execute(
        select(Vehicle.id, car_waiting_since()).where(Vehicle.id.in_(vehicle_ids))
    )
    return {row[0]: row[1] for row in rows}


async def list_driver_vehicles(
    session: AsyncSession,
    *,
    user_id: UUID,
    limit: int,
    offset: int,
    vehicle_status: str | None,
) -> tuple[list[Vehicle], int]:
    driver_profile = await get_driver_profile_by_user_id(session, user_id)
    if driver_profile is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found for the current user",
            status_code=status.HTTP_404_NOT_FOUND,
        )

    filters = [Vehicle.driver_profile_id == driver_profile.id]
    if vehicle_status is not None:
        filters.append(Vehicle.status == vehicle_status)

    statement = select(Vehicle)
    count_statement = select(func.count()).select_from(Vehicle)
    for filter_expression in filters:
        statement = statement.where(filter_expression)
        count_statement = count_statement.where(filter_expression)

    total = await session.scalar(count_statement)
    result = await session.execute(
        statement.order_by(Vehicle.created_at.desc(), Vehicle.id).limit(limit).offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)


async def get_driver_vehicle(
    session: AsyncSession,
    *,
    user_id: UUID,
    vehicle_id: UUID,
) -> Vehicle:
    driver_profile = await get_driver_profile_by_user_id(session, user_id)
    if driver_profile is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found for the current user",
            status_code=status.HTTP_404_NOT_FOUND,
        )

    result = await session.execute(
        select(Vehicle).where(
            Vehicle.id == vehicle_id,
            Vehicle.driver_profile_id == driver_profile.id,
        )
    )
    vehicle = result.scalar_one_or_none()
    if vehicle is None:
        raise AppError(
            "VEHICLE_NOT_FOUND",
            "Vehicle was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return vehicle


async def _lock_vehicle_with_driver(
    session: AsyncSession, vehicle_id: UUID, *, actor_user_id: UUID
) -> tuple[Vehicle, DriverProfile, User, DriverApplication | None]:
    """Read only ids, then lock as a document review does: the staff and driver
    logins in id order (rechecking the staff member's permission), the
    application, the eligibility lock, the profile and the car; then load the
    current rows, so a change never acts on a car or driver read before a
    concurrent change, and a restore that sends a setup link cannot deadlock
    with a review."""
    from app.core.staff_access import Capability
    from app.services.admin_authorization import require_active_admin
    from app.services.users import _lock_users
    from app.services.vehicle_onboarding import acquire_work_eligibility_lock

    ids = (
        await session.execute(
            select(Vehicle.driver_profile_id, DriverProfile.user_id)
            .join(DriverProfile, Vehicle.driver_profile_id == DriverProfile.id)
            .where(Vehicle.id == vehicle_id)
        )
    ).one_or_none()
    if ids is None:
        raise AppError(
            "VEHICLE_NOT_FOUND",
            "Vehicle was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    driver_profile_id, driver_user_id = ids
    await _lock_users(session, {actor_user_id, driver_user_id})
    await require_active_admin(session, actor_user_id, capability=Capability.DRIVERS_MANAGE)
    application = await session.scalar(
        select(DriverApplication)
        .where(DriverApplication.driver_profile_id == driver_profile_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    await acquire_work_eligibility_lock(
        session, driver_profile_id=driver_profile_id, vehicle_id=vehicle_id
    )
    profile, user = (
        await session.execute(
            select(DriverProfile, User)
            .join(User, DriverProfile.user_id == User.id)
            .where(DriverProfile.id == driver_profile_id)
            .with_for_update(of=DriverProfile)
            .execution_options(populate_existing=True)
        )
    ).one()
    vehicle = (
        await session.scalars(
            select(Vehicle)
            .where(Vehicle.id == vehicle_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).one()
    return vehicle, profile, user, application


async def _restore_vehicle(
    session: AsyncSession,
    vehicle: Vehicle,
    application: DriverApplication | None,
    *,
    actor_user_id: UUID,
    settings: Settings,
) -> None:
    """D219: a suspended or retired car returns to waiting, then the one
    eligibility rule decides Active or Waiting for documents. A car already
    waiting becomes active only through document review. The car may be the
    last approval a waiting driver needed (D221)."""
    from app.services.vehicle_onboarding import reconcile_application_approval

    if vehicle.status == VehicleStatus.ACTIVE.value:
        return
    if vehicle.status == VehicleStatus.PENDING.value:
        raise AppError(
            "VEHICLE_APPROVAL_REQUIRED",
            "Use the car document review to approve this car. For an expired approval, "
            "changed car details or rejected documents, ask the driver for a fresh "
            "submission from Profile.",
            status_code=status.HTTP_409_CONFLICT,
        )
    vehicle.status = VehicleStatus.PENDING.value
    await session.flush()
    await reconcile_application_approval(
        session,
        application=application,
        driver_profile_id=vehicle.driver_profile_id,
        actor_user_id=actor_user_id,
        source_entity_type="vehicle",
        source_entity_id=vehicle.id,
        settings=settings,
    )


async def update_vehicle(
    session: AsyncSession,
    vehicle_id: UUID,
    payload: VehicleUpdate,
    *,
    actor_user_id: UUID,
    settings: Settings,
) -> tuple[Vehicle, DriverProfile, User, list[str]]:
    vehicle, driver_profile, user, application = await _lock_vehicle_with_driver(
        session, vehicle_id, actor_user_id=actor_user_id
    )
    update_values = payload.model_dump(exclude_unset=True)
    changed_fields = list(update_values)
    restore = update_values.get("status") == VehicleStatus.ACTIVE
    if restore:
        update_values.pop("status")

    for required_field in ["plate_number", "plate_country_code", "vehicle_type", "year", "status"]:
        if required_field in update_values and update_values[required_field] is None:
            raise AppError(
                "INVALID_VEHICLE_UPDATE",
                f"{required_field} cannot be null",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

    if "metadata" in update_values:
        metadata = update_values.pop("metadata")
        if metadata is None:
            raise AppError(
                "INVALID_METADATA",
                "Metadata must be an object",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        vehicle.vehicle_metadata = metadata

    plate_number = update_values.get("plate_number", vehicle.plate_number)
    plate_country_code = update_values.get("plate_country_code", vehicle.plate_country_code)
    if "plate_number" in update_values or "plate_country_code" in update_values:
        plate_number_normalized = normalize_plate_number(plate_number)
        await ensure_unique_plate(
            session,
            plate_country_code=plate_country_code,
            plate_number_normalized=plate_number_normalized,
            exclude_vehicle_id=vehicle.id,
        )
        vehicle.plate_number = plate_number
        vehicle.plate_country_code = plate_country_code
        vehicle.plate_number_normalized = plate_number_normalized
        update_values.pop("plate_number", None)
        update_values.pop("plate_country_code", None)

    for field, value in update_values.items():
        setattr(vehicle, field, value)

    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            "DUPLICATE_VEHICLE_PLATE",
            "A vehicle with this normalized plate already exists in this country",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    if restore:
        await _restore_vehicle(
            session, vehicle, application, actor_user_id=actor_user_id, settings=settings
        )
    await session.refresh(vehicle)
    return vehicle, driver_profile, user, changed_fields
