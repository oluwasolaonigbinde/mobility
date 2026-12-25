"""What staff change about a fleet and its drivers: moving a driver, and suspending or
restoring the fleet (D235)."""

from uuid import UUID

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.driver_application import DriverApplicationStatus
from app.models.fleet import Fleet, FleetStatus
from app.models.kyc import DriverKycSubmission, KycSubmissionStatus
from app.models.notification import NotificationType
from app.models.trip import TripSession, TripSessionStatus
from app.models.user import User
from app.models.vehicle import Vehicle, VehicleStatus
from app.services.audit import create_audit_event
from app.services.campaign_assignments import NON_TERMINAL_ASSIGNMENT_STATUSES
from app.services.campaign_lifecycle import assignment_window_open
from app.services.driver_applications import evidence_review_closed
from app.services.drivers import lock_driver_for_staff
from app.services.fleets import fleet_not_found, lock_fleet_for_staff
from app.services.notifications import create_account_email
from app.services.unexpected_errors import report_unexpected
from app.services.vehicle_onboarding import (
    _latest_decision,
    _latest_submission,
    driver_approvals_current_clause,
    end_vehicle_approval,
    reconcile_application_approval,
)


def _conflict(code: str, message: str) -> AppError:
    return AppError(code, message, status_code=status.HTTP_409_CONFLICT)


async def change_driver_fleet(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    fleet_id: UUID | None,
    reason: str,
    actor_user_id: UUID,
) -> tuple[DriverProfile, User]:
    """Move a driver to another active fleet or to none. Only jobs accepted afterwards
    are paid differently. The driver's cars are retired and their approvals ended,
    because their papers name the earlier owner."""
    profile, user, application = await lock_driver_for_staff(
        session,
        driver_profile_id,
        actor_user_id=actor_user_id,
        capability=Capability.DRIVERS_MANAGE,
    )
    cars = list(
        await session.scalars(
            select(Vehicle)
            .where(Vehicle.driver_profile_id == profile.id)
            .order_by(Vehicle.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    if fleet_id == profile.fleet_id:
        raise _conflict(
            "DRIVER_FLEET_UNCHANGED",
            "The driver is already in this fleet" if fleet_id else "The driver is in no fleet",
        )
    if fleet_id is not None:
        fleet_status = await session.scalar(
            select(Fleet.status).where(Fleet.id == fleet_id).with_for_update(read=True)
        )
        if fleet_status is None:
            raise fleet_not_found()
        if fleet_status != FleetStatus.ACTIVE:
            raise _conflict("FLEET_NOT_ACTIVE", "Choose a fleet that is active")
    applying = application is not None and application.status == DriverApplicationStatus.PENDING
    await _require_nothing_open(session, profile.id, applying=applying)
    for car in cars:
        submission = await _latest_submission(session, car.id, lock=True)
        decision = await _latest_decision(session, submission.id, lock=True) if submission else None
        if (
            car.status != VehicleStatus.INACTIVE
            and submission is not None
            and submission.status == KycSubmissionStatus.PENDING_REVIEW
        ):
            raise _conflict(
                "DRIVER_CAR_IN_REVIEW",
                "The driver's car papers are in review. Decide first.",
            )
        if (
            submission is not None
            and decision is not None
            and decision.decision == KycSubmissionStatus.APPROVED
        ):
            await end_vehicle_approval(
                session,
                approved=decision,
                submission=submission,
                driver_profile_id=profile.id,
                actor_user_id=actor_user_id,
            )
        car.status = VehicleStatus.INACTIVE.value
    from_fleet_id, profile.fleet_id = profile.fleet_id, fleet_id
    await session.flush()
    event = await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.driver.fleet_changed",
        entity_type="driver_profile",
        entity_id=str(profile.id),
        metadata={
            "from_fleet_id": str(from_fleet_id) if from_fleet_id else None,
            "to_fleet_id": str(fleet_id) if fleet_id else None,
            "reason": reason,
        },
    )
    await create_account_email(
        session,
        recipient_user_id=profile.user_id,
        type_key=NotificationType.DRIVER_FLEET_CHANGED,
        event_id=event.id,
        facts={"in_fleet": fleet_id is not None, "applying": applying},
    )
    return profile, user


async def _require_nothing_open(
    session: AsyncSession, driver_profile_id: UUID, *, applying: bool
) -> None:
    if await session.scalar(
        select(
            exists().where(
                CampaignAssignment.driver_profile_id == driver_profile_id,
                CampaignAssignment.status.in_(NON_TERMINAL_ASSIGNMENT_STATUSES),
                assignment_window_open(),
            )
        )
    ):
        raise _conflict(
            "DRIVER_HAS_OPEN_JOB", "The driver has a job offer or a job. End it or wait first."
        )
    if await session.scalar(
        select(
            exists().where(
                TripSession.driver_profile_id == driver_profile_id,
                TripSession.status == TripSessionStatus.ACTIVE.value,
            )
        )
    ):
        raise _conflict("DRIVER_HAS_OPEN_TRIP", "The driver is on a trip. Wait until it ends.")
    if await session.scalar(
        select(
            exists().where(
                DriverKycSubmission.driver_profile_id == driver_profile_id,
                DriverKycSubmission.status == KycSubmissionStatus.PENDING_REVIEW.value,
            )
        )
    ):
        if applying and await evidence_review_closed(session, driver_profile_id):
            raise _conflict(
                "DRIVER_CAR_NOT_SENT",
                "The driver has not sent their car yet. Decide their papers once they have.",
            )
        raise _conflict(
            "DRIVER_DETAILS_IN_REVIEW",
            "The driver's ID papers are in review. Decide first.",
        )


async def suspend_fleet(
    session: AsyncSession, *, fleet_id: UUID, reason: str, actor_user_id: UUID
) -> Fleet:
    """No new jobs or trips for its drivers. A running trip can finish and earned pay is
    still sent. The owner is emailed, as when it is restored."""
    fleet = await lock_fleet_for_staff(
        session, fleet_id, actor_user_id=actor_user_id, capability=Capability.DRIVERS_STATUS
    )
    if fleet.status != FleetStatus.ACTIVE:
        raise _conflict("FLEET_NOT_ACTIVE", "Only an active fleet can be suspended")
    await _set_status(session, fleet, FleetStatus.SUSPENDED, reason, actor_user_id)
    return fleet


async def restore_fleet(
    session: AsyncSession,
    *,
    fleet_id: UUID,
    reason: str,
    actor_user_id: UUID,
    settings: Settings,
) -> None:
    """Make a suspended fleet active and commit that, then finish each driver whose
    papers were approved meanwhile, one transaction each. Repeating it on an active
    fleet only finishes the drivers still waiting."""
    fleet = await lock_fleet_for_staff(
        session, fleet_id, actor_user_id=actor_user_id, capability=Capability.DRIVERS_STATUS
    )
    if fleet.status == FleetStatus.PENDING:
        raise _conflict("FLEET_NOT_ACTIVE", "Finance has not confirmed this fleet's account yet")
    if fleet.status == FleetStatus.SUSPENDED:
        await _set_status(session, fleet, FleetStatus.ACTIVE, reason, actor_user_id)
    await session.commit()
    for driver_profile_id in await _unfinished_drivers(session, fleet_id):
        try:
            await _finish_driver(
                session, driver_profile_id, fleet_id, actor_user_id=actor_user_id, settings=settings
            )
            await session.commit()
        except Exception as exc:
            await session.rollback()
            report_unexpected(exc)


async def _set_status(
    session: AsyncSession, fleet: Fleet, to: FleetStatus, reason: str, actor_user_id: UUID
) -> None:
    before, fleet.status = fleet.status, to.value
    await session.flush()
    event = await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=f"admin.fleet.{'restored' if to == FleetStatus.ACTIVE else 'suspended'}",
        entity_type="fleet",
        entity_id=str(fleet.id),
        metadata={"status_before": before, "status_after": to.value, "reason": reason},
    )
    await create_account_email(
        session,
        recipient_user_id=fleet.owner_user_id,
        type_key=(
            NotificationType.FLEET_RESTORED
            if to == FleetStatus.ACTIVE
            else NotificationType.FLEET_SUSPENDED
        ),
        event_id=event.id,
    )


async def _unfinished_drivers(session: AsyncSession, fleet_id: UUID) -> list[UUID]:
    return list(
        await session.scalars(
            select(DriverProfile.id)
            .where(
                DriverProfile.fleet_id == fleet_id,
                DriverProfile.onboarding_status == DriverOnboardingStatus.PENDING.value,
                driver_approvals_current_clause(),
            )
            .order_by(DriverProfile.id)
        )
    )


async def restore_unfinished(session: AsyncSession, fleet_id: UUID) -> bool:
    """A driver of an active fleet has every approval and is still Waiting."""
    return bool(await _unfinished_drivers(session, fleet_id))


async def _finish_driver(
    session: AsyncSession,
    driver_profile_id: UUID,
    fleet_id: UUID,
    *,
    actor_user_id: UUID,
    settings: Settings,
) -> None:
    profile, _user, application = await lock_driver_for_staff(
        session,
        driver_profile_id,
        actor_user_id=actor_user_id,
        capability=Capability.DRIVERS_STATUS,
    )
    if profile.fleet_id != fleet_id:
        return
    await reconcile_application_approval(
        session,
        application=application,
        driver_profile_id=profile.id,
        actor_user_id=actor_user_id,
        source_entity_type="fleet",
        source_entity_id=fleet_id,
        settings=settings,
    )
