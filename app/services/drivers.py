from collections.abc import Collection
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, null, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.driver import DriverProfile
from app.models.driver_application import DriverApplication, DriverApplicationStatus
from app.models.fleet import Fleet, FleetStatus
from app.models.payout import AssignmentRuleBinding
from app.models.user import User
from app.schemas.drivers import (
    DriverProfileAdminUpdate,
    DriverProfileSelfUpdate,
    normalize_optional_country_code,
)
from app.services.driver_applications import terminalize_driver_application


async def get_driver_profile_by_user_id(
    session: AsyncSession,
    user_id: UUID,
) -> DriverProfile | None:
    result = await session.execute(select(DriverProfile).where(DriverProfile.user_id == user_id))
    return result.scalar_one_or_none()


async def get_driver_profile_with_user_by_user_id(
    session: AsyncSession,
    user_id: UUID,
) -> tuple[DriverProfile, User] | None:
    result = await session.execute(
        select(DriverProfile, User)
        .join(User, DriverProfile.user_id == User.id)
        .where(DriverProfile.user_id == user_id)
    )
    row = result.first()
    if row is None:
        return None
    return row[0], row[1]


async def get_driver_profile_with_user(
    session: AsyncSession,
    driver_profile_id: UUID,
) -> tuple[DriverProfile, User] | None:
    result = await session.execute(
        select(DriverProfile, User)
        .join(User, DriverProfile.user_id == User.id)
        .where(DriverProfile.id == driver_profile_id)
    )
    row = result.first()
    if row is None:
        return None
    return row[0], row[1]


async def get_required_driver_profile_with_user_by_user_id(
    session: AsyncSession,
    user_id: UUID,
) -> tuple[DriverProfile, User]:
    row = await get_driver_profile_with_user_by_user_id(session, user_id)
    if row is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found for the current user",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return row


async def list_driver_profiles(
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
    onboarding_status: str | None,
    country_code: str | None,
    q: str | None = None,
    stage: str | None = None,
    review: str | None = None,
    correctable: bool = False,
) -> tuple[list[tuple[DriverProfile, User, datetime | None]], int]:
    """`stage` and `review` use the shared work predicates, so a stage total
    equals the Overview pipeline and a review total its work source."""
    from app.services.work_sources import (
        driver_bank_checks,
        driver_stage_expression,
        person_review_ready_clause,
        person_waiting_since,
    )

    filters = []
    if stage is not None:
        filters.append(driver_stage_expression() == stage)
    waiting_since = null()
    if review is not None:
        waiting, waiting_since = (
            (person_review_ready_clause(), person_waiting_since())
            if review == "person"
            else await driver_bank_checks(session)
        )
        filters.append(waiting)
    if correctable:
        # The drivers a pay correction can be raised for (REQ-358, D187).
        from app.services.payout_corrections import correctable_trip_exists

        filters.append(correctable_trip_exists(DriverProfile.id))
    if q and q.strip():
        from app.services.operator_search import operator_search

        fleet_name = (
            select(Fleet.name)
            .where(Fleet.id == DriverProfile.fleet_id)
            .correlate(DriverProfile)
            .scalar_subquery()
        )
        filters.append(operator_search(q, User.full_name, User.email, User.phone, fleet_name))
    if onboarding_status is not None:
        filters.append(DriverProfile.onboarding_status == onboarding_status)
    normalized_country_code = normalize_optional_country_code(country_code)
    if normalized_country_code is not None:
        filters.append(DriverProfile.country_code == normalized_country_code)

    statement = select(DriverProfile, User, waiting_since).join(
        User, DriverProfile.user_id == User.id
    )
    count_statement = (
        select(func.count()).select_from(DriverProfile).join(User, DriverProfile.user_id == User.id)
    )
    for filter_expression in filters:
        statement = statement.where(filter_expression)
        count_statement = count_statement.where(filter_expression)

    total = await session.scalar(count_statement)
    order = (
        (waiting_since.asc(), DriverProfile.id)
        if review is not None
        else (DriverProfile.created_at.desc(), DriverProfile.id)
    )
    result = await session.execute(statement.order_by(*order).limit(limit).offset(offset))
    return [(row[0], row[1], row[2]) for row in result.all()], int(total or 0)


async def driver_row_context(
    session: AsyncSession, profile_ids: list[UUID], *, single: bool = False
) -> dict[UUID, dict[str, Any]]:
    """Stage, current job, work blocks, painting progress, application and
    account setup state for a page of drivers. The setup state never includes
    the link itself. Work blocks are read for every standing on a single
    record, and on a page only for drivers who need renewal."""
    from app.models.campaign_assignment import CampaignAssignment
    from app.models.driver_application import DriverAccountSetupToken
    from app.services.driver_paintings import painting_progress
    from app.services.payout_rule_serialization import database_clock
    from app.services.vehicle_onboarding import driver_work_blocks
    from app.services.work_sources import current_jobs, driver_stage_expression

    if not profile_ids:
        return {}
    stages: dict[UUID, str] = {
        profile_id: stage
        for profile_id, stage in (
            await session.execute(
                select(DriverProfile.id, driver_stage_expression())
                .join(User, DriverProfile.user_id == User.id)
                .where(DriverProfile.id.in_(profile_ids))
            )
        ).all()
    }
    applications: dict[UUID, UUID] = {
        profile_id: application_id
        for profile_id, application_id in (
            await session.execute(
                select(DriverApplication.driver_profile_id, DriverApplication.id).where(
                    DriverApplication.driver_profile_id.in_(profile_ids)
                )
            )
        ).all()
    }
    latest: dict[UUID, DriverAccountSetupToken] = {}
    if applications:
        tokens = await session.scalars(
            select(DriverAccountSetupToken)
            .where(DriverAccountSetupToken.application_id.in_(list(applications.values())))
            .order_by(DriverAccountSetupToken.created_at.desc(), DriverAccountSetupToken.id.desc())
        )
        for token in tokens:
            latest.setdefault(token.application_id, token)
    jobs = await current_jobs(session, CampaignAssignment.driver_profile_id, profile_ids)
    paintings = await painting_progress(session, profile_ids)
    fleets = await fleet_names(session, profile_ids)
    now = await database_clock(session)
    context: dict[UUID, dict[str, Any]] = {}
    for profile_id in profile_ids:
        application_id = applications.get(profile_id)
        setup = None
        if application_id is not None:
            token = latest.get(application_id)
            if token is None:
                setup = {"state": "none"}
            else:
                if token.used_at is not None:
                    state = "used"
                elif token.superseded_at is not None or token.expires_at <= now:
                    state = "expired"
                else:
                    state = "sent"
                setup = {
                    "state": state,
                    "sent_at": token.created_at,
                    "expires_at": token.expires_at,
                }
        stage = stages.get(profile_id, "other")
        context[profile_id] = {
            "stage": stage,
            "current_job": jobs.get(profile_id),
            "work_blocks": (
                await driver_work_blocks(session, driver_profile_id=profile_id, now=now)
                if single or stage in {"needs_renewal", "other"}
                else []
            ),
            "painting": paintings[profile_id],
            "fleet_name": fleets.get(profile_id),
            "application_id": application_id,
            "account_setup": setup,
        }
    return context


async def single_driver_facts(session: AsyncSession, driver_profile_id: UUID) -> dict[str, Any]:
    """What only one driver's own record shows staff: their fleet, and their own account
    while pay from their earlier jobs is still owed (D235)."""
    from app.services.payees import own_accounts_still_owed

    own = await own_accounts_still_owed(session, driver_ids=[driver_profile_id])
    return {
        "fleet": await _fleet_facts(session, driver_profile_id),
        "own_account": own.get(driver_profile_id),
    }


async def _fleet_facts(session: AsyncSession, driver_profile_id: UUID) -> dict[str, Any] | None:
    from app.services.fleet_changes import restore_unfinished

    row = (
        await session.execute(
            select(Fleet, User)
            .join(DriverProfile, DriverProfile.fleet_id == Fleet.id)
            .join(User, User.id == Fleet.owner_user_id)
            .where(DriverProfile.id == driver_profile_id)
        )
    ).one_or_none()
    if row is None:
        return None
    fleet, owner = row
    return {
        "id": fleet.id,
        "name": fleet.name,
        "status": fleet.status,
        "contact_name": owner.full_name,
        "contact_email": owner.email,
        "contact_phone": owner.phone,
        "restore_unfinished": fleet.status == FleetStatus.ACTIVE
        and await restore_unfinished(session, fleet.id),
    }


async def fleet_names(session: AsyncSession, driver_ids: Collection[UUID]) -> dict[UUID, str]:
    rows = await session.execute(
        select(DriverProfile.id, Fleet.name)
        .join(Fleet, Fleet.id == DriverProfile.fleet_id)
        .where(DriverProfile.id.in_(driver_ids))
    )
    return dict(rows.tuples().all())


async def job_fleet_name(session: AsyncSession, assignment: CampaignAssignment) -> str | None:
    """The fleet paid for a job: fixed at acceptance, and until then the driver's own (D235)."""
    fleet_id = (
        select(DriverProfile.fleet_id).where(DriverProfile.id == assignment.driver_profile_id)
        if assignment.status == CampaignAssignmentStatus.OFFERED
        else select(AssignmentRuleBinding.fleet_id).where(
            AssignmentRuleBinding.assignment_id == assignment.id
        )
    )
    return await session.scalar(select(Fleet.name).where(Fleet.id == fleet_id.scalar_subquery()))


async def update_driver_profile(
    session: AsyncSession,
    driver_profile_id: UUID,
    payload: DriverProfileAdminUpdate,
    *,
    actor_user_id: UUID,
) -> tuple[DriverProfile, User, list[str]]:
    update_values = payload.model_dump(exclude_unset=True)
    if "onboarding_status" in update_values and update_values["onboarding_status"] is None:
        raise AppError(
            "INVALID_ONBOARDING_STATUS",
            "Onboarding status cannot be null",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    target = update_values.get("onboarding_status")
    application = None
    if target is not None:
        application, row = await _lock_for_status_change(session, driver_profile_id)
    else:
        row = await get_driver_profile_with_user(session, driver_profile_id)
    if row is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    profile, user = row
    changed_fields = list(update_values)
    changing = target is not None and target != profile.onboarding_status
    restore = (
        target is not None and changing and _check_status_transition(profile, application, target)
    )
    if (target is not None and not changing) or restore:
        update_values.pop("onboarding_status")
    if "metadata" in update_values:
        metadata = update_values.pop("metadata")
        if metadata is None:
            raise AppError(
                "INVALID_METADATA",
                "Metadata must be an object",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        profile.profile_metadata = metadata

    for field, value in update_values.items():
        setattr(profile, field, value)
    if restore:
        await _restore_applicant(session, profile, application, actor_user_id=actor_user_id)
    if changing and target == "rejected" and application is not None:
        await terminalize_driver_application(
            session,
            application=application,
            terminal_status=DriverApplicationStatus.REJECTED,
            actor_user_id=actor_user_id,
            source_entity_type="driver_profile",
            source_entity_id=profile.id,
        )
    await session.flush()
    await session.refresh(profile)
    return profile, user, changed_fields


async def lock_driver_for_staff(
    session: AsyncSession,
    driver_profile_id: UUID,
    *,
    actor_user_id: UUID,
    capability: Capability,
    vehicle_id: UUID | None = None,
) -> tuple[DriverProfile, User, DriverApplication | None]:
    """Lock a driver as a document review does: the staff and driver logins in id order
    (rechecking the staff member's permission), the application, the eligibility lock
    and the profile; then load the current rows. A change that sends a setup link
    cannot deadlock with a review."""
    from app.services.admin_authorization import require_active_admin
    from app.services.users import _lock_users
    from app.services.vehicle_onboarding import acquire_work_eligibility_lock

    driver_user_id = await session.scalar(
        select(DriverProfile.user_id).where(DriverProfile.id == driver_profile_id)
    )
    if driver_user_id is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    await _lock_users(session, {actor_user_id, driver_user_id})
    await require_active_admin(session, actor_user_id, capability=capability)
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
    return profile, user, application


async def _lock_for_status_change(
    session: AsyncSession, driver_profile_id: UUID
) -> tuple[DriverApplication | None, tuple[DriverProfile, User] | None]:
    """Every status change is a locked transition: the application first (as
    the review decisions lock it), then the eligibility lock and the profile."""
    from app.services.vehicle_onboarding import acquire_work_eligibility_lock

    application = await session.scalar(
        select(DriverApplication)
        .where(DriverApplication.driver_profile_id == driver_profile_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    await acquire_work_eligibility_lock(session, driver_profile_id=driver_profile_id)
    row = (
        await session.execute(
            select(DriverProfile, User)
            .join(User, DriverProfile.user_id == User.id)
            .where(DriverProfile.id == driver_profile_id)
            .with_for_update(of=DriverProfile)
            .execution_options(populate_existing=True)
        )
    ).first()
    return application, ((row[0], row[1]) if row is not None else None)


def _check_status_transition(
    profile: DriverProfile, application: DriverApplication | None, target: str
) -> bool:
    """Refuse transitions nothing leaves (REQ-346 round 2, R3; D221). Returns
    True for a change to active: a restore of a suspended driver (whose
    application was approved, or who has none), or a driver with no application
    who is waiting on documents."""
    if target == "suspended" and profile.onboarding_status != "active":
        raise AppError(
            "DRIVER_SUSPEND_NOT_ALLOWED",
            "Only an approved driver can be suspended",
            status_code=status.HTTP_409_CONFLICT,
        )
    if target == "active":
        current = profile.onboarding_status
        if application is None:
            allowed = current in {"suspended", "pending"}
        else:
            allowed = (
                current == "suspended"
                and application.status == DriverApplicationStatus.APPROVED.value
            )
        if not allowed:
            raise AppError(
                "DRIVER_RESTORE_NOT_ALLOWED",
                "Only a suspended approved driver can be restored",
                status_code=status.HTTP_409_CONFLICT,
            )
        return True
    if target == "pending":
        # Never set by hand, applicant or not: otherwise an approved or
        # suspended driver could be walked back to waiting and then turned down.
        raise AppError(
            "INVALID_ONBOARDING_STATUS",
            "A driver's waiting status follows their documents and car",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if target == "rejected":
        # The applied stage (work_sources.applying_clause): a pending
        # application, or a staff-added pending profile with no application.
        applying = (
            profile.onboarding_status == "pending"
            if application is None
            else application.status == DriverApplicationStatus.PENDING.value
        )
        if not applying:
            raise AppError(
                "DRIVER_REJECT_NOT_ALLOWED",
                "Only a driver who is still applying can be turned down",
                status_code=status.HTTP_409_CONFLICT,
            )
    return False


async def _restore_applicant(
    session: AsyncSession,
    profile: DriverProfile,
    application: DriverApplication | None,
    *,
    actor_user_id: UUID,
) -> None:
    """D221: a restored driver is Active again, whatever their documents; the
    work gates refuse jobs until the approvals are current. A waiting driver
    with no application becomes Active only through the one rule for a first
    approval, and is refused while their approvals are not current."""
    from app.services.vehicle_onboarding import reconcile_application_approval

    if profile.onboarding_status == "suspended":
        profile.onboarding_status = "active"
        await session.flush()
        return
    await reconcile_application_approval(
        session,
        application=application,
        driver_profile_id=profile.id,
        actor_user_id=actor_user_id,
        source_entity_type="driver_profile",
        source_entity_id=profile.id,
    )
    if profile.onboarding_status != "active":
        raise AppError(
            "DRIVER_WORK_ELIGIBILITY_INCOMPLETE",
            "This driver's documents or car are not currently approved",
            status_code=status.HTTP_409_CONFLICT,
        )


async def update_current_driver_profile(
    session: AsyncSession,
    user_id: UUID,
    payload: DriverProfileSelfUpdate,
) -> tuple[DriverProfile, User]:
    profile, user = await get_required_driver_profile_with_user_by_user_id(session, user_id)
    update_values = payload.model_dump(exclude_unset=True)
    for field, value in update_values.items():
        setattr(profile, field, value)
    await session.flush()
    await session.refresh(profile)
    return profile, user
