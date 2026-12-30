import base64
import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, cast
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnElement
from starlette import status

from app.core.config import Settings
from app.core.errors import AppError
from app.core.security import hash_password_async
from app.core.staff_access import Capability
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.driver_application import (
    DriverApplication,
    DriverApplicationAccessToken,
    DriverApplicationStatus,
)
from app.models.fleet import Fleet
from app.models.kyc import (
    DriverKycReviewDecision,
    DriverKycSubmission,
    KycSubmissionStatus,
    VehicleEvidenceSubmission,
)
from app.models.user import User, UserRole, UserStatus
from app.models.vehicle import Vehicle, VehicleStatus
from app.schemas.driver_applications import DriverApplicationCreate
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.users import _lock_users, get_user_by_email

PUBLIC_APPLICATION_MESSAGE = "Application received for review."

ApplicationStep = Literal["details", "car", "review"]

PUBLIC_NOT_FOUND_MESSAGE = "Application status is unavailable."


@dataclass(frozen=True)
class DriverApplicationSubmission:
    application: DriverApplication | None
    reference: str | None
    access_application: DriverApplication | None


def status_reference_hash(reference: str) -> str:
    return hashlib.sha256(reference.encode("utf-8")).hexdigest()


async def _unreachable_password_hash() -> str:
    return await hash_password_async(secrets.token_urlsafe(96))


def _access_token_value(access: DriverApplicationAccessToken, settings: Settings) -> str:
    payload = f"{access.id}:{access.application_id}"
    signature = hmac.new(
        settings.jwt_secret_key.encode(),
        f"driver-onboarding-access:v1:{payload}".encode(),
        hashlib.sha256,
    ).digest()
    encoded = base64.urlsafe_b64encode(signature).decode().rstrip("=")
    return f"{access.id}.{encoded}"


def driver_application_access_token_for_delivery(
    access: DriverApplicationAccessToken, settings: Settings
) -> str:
    token = _access_token_value(access, settings)
    if not hmac.compare_digest(hashlib.sha256(token.encode()).hexdigest(), access.token_sha256):
        raise RuntimeError("driver onboarding access-token evidence mismatch")
    return token


def synthetic_driver_application_access_token(
    access: DriverApplicationAccessToken,
    settings: Settings,
    *,
    synthetic_test_authority: bool,
) -> str:
    if not synthetic_test_authority or settings.environment not in {"test", "testing"}:
        raise RuntimeError("synthetic driver onboarding access authority is test-only")
    return driver_application_access_token_for_delivery(access, settings)


async def issue_driver_application_access(
    session: AsyncSession,
    *,
    application: DriverApplication,
    settings: Settings,
    notify: bool = True,
    reuse: bool = False,
) -> DriverApplicationAccessToken | None:
    """Issue the applicant's link, replacing any earlier one. With `reuse`, a link
    that still works is given its full time again instead, so an email never cuts off
    an applicant who has Apply open."""
    subject_id = await session.scalar(
        select(DriverApplication.user_id).where(DriverApplication.id == application.id)
    )
    if subject_id is None:
        return None
    users = await _lock_users(session, {subject_id})
    locked_application = await session.scalar(
        select(DriverApplication)
        .where(DriverApplication.id == application.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if (
        locked_application is None
        or locked_application.user_id != subject_id
        or locked_application.status != DriverApplicationStatus.PENDING.value
    ):
        return None
    # The application lock serializes resends; always lock it before its access rows.
    prior_accesses = list(
        await session.scalars(
            select(DriverApplicationAccessToken)
            .where(
                DriverApplicationAccessToken.application_id == locked_application.id,
                DriverApplicationAccessToken.invalidated_at.is_(None),
            )
            .order_by(DriverApplicationAccessToken.id)
            .with_for_update()
        )
    )
    now = datetime.now(UTC)
    expires_at = now + timedelta(seconds=settings.driver_onboarding_access_ttl_seconds)
    if reuse:
        for prior in prior_accesses:
            if _utc(prior.expires_at) > now:
                prior.expires_at = expires_at
                await session.flush()
                return prior
    for prior in prior_accesses:
        prior.invalidated_at = now
    access = DriverApplicationAccessToken(
        id=uuid4(),
        application_id=locked_application.id,
        token_sha256="0" * 64,
        expires_at=expires_at,
    )
    token = _access_token_value(access, settings)
    access.token_sha256 = hashlib.sha256(token.encode()).hexdigest()
    session.add(access)
    await session.flush()
    user = users.get(subject_id)
    if user is None:  # pragma: no cover - protected by FK
        raise RuntimeError("driver onboarding access recipient disappeared")
    from app.services.notifications import create_driver_onboarding_access_notification

    if notify:
        await create_driver_onboarding_access_notification(session, user=user, access=access)
    return access


def _access_token_id(token: str) -> UUID | None:
    try:
        raw_id, signature = token.split(".", 1)
        if not signature:
            return None
        return UUID(raw_id)
    except (ValueError, AttributeError):
        return None


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


async def application_from_access_token(
    session: AsyncSession,
    *,
    token: str,
    settings: Settings,
    lock: bool,
) -> DriverApplication:
    token_id = _access_token_id(token.strip())
    query = select(DriverApplicationAccessToken).where(DriverApplicationAccessToken.id == token_id)
    access = await session.scalar(query) if token_id is not None else None
    if access is None:
        application = None
    elif lock:
        application = await session.scalar(
            select(DriverApplication)
            .where(DriverApplication.id == access.application_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        # Account setup/terminal invalidation owns the application before access
        # rows. Discover without locking, then acquire and refresh in that order.
        access = await session.scalar(
            query.with_for_update().execution_options(populate_existing=True)
        )
    else:
        application = await session.get(DriverApplication, access.application_id)
    supplied_hash = hashlib.sha256(token.strip().encode()).hexdigest()
    if (
        access is None
        or application is None
        or access.invalidated_at is not None
        or application.status != DriverApplicationStatus.PENDING.value
        or datetime.now(UTC) >= _utc(access.expires_at)
        or not hmac.compare_digest(supplied_hash, access.token_sha256)
    ):
        raise AppError(
            "ONBOARDING_ACCESS_INVALID",
            "Driver onboarding access is unavailable",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return application


async def current_driver_application_access(
    session: AsyncSession, user: User
) -> DriverApplicationAccessToken | None:
    """The link that works now for a person still applying, if there is one."""
    application = await _eligible_access_application(session, user)
    if application is None:
        return None
    return await session.scalar(
        select(DriverApplicationAccessToken)
        .where(
            DriverApplicationAccessToken.application_id == application.id,
            DriverApplicationAccessToken.invalidated_at.is_(None),
            DriverApplicationAccessToken.expires_at > datetime.now(UTC),
        )
        .order_by(DriverApplicationAccessToken.created_at.desc())
        .limit(1)
    )


async def renew_driver_application_access(
    session: AsyncSession,
    *,
    email: str,
    settings: Settings,
) -> DriverApplicationAccessToken | None:
    """Issue fresh evidence access only for the exact stored pending recipient."""

    user = await get_user_by_email(session, email)
    application = await _eligible_access_application(session, user)
    if application is None:
        return None
    access = await issue_driver_application_access(
        session,
        application=application,
        settings=settings,
    )
    if access is not None:
        await create_audit_event(
            session,
            actor_user_id=None,
            action="auth.driver_onboarding_access.renewed",
            entity_type="driver_application_access_token",
            entity_id=str(access.id),
            metadata={"application_id": str(application.id)},
        )
    return access


def _part_missing_clause(driver_profile_id: Any) -> ColumnElement[bool]:
    """The driver has never sent their Details, or never sent a Car they still have.
    Rejected, expired and lapsed revisions count as sent; a retired car doesn't."""
    details = aliased(DriverKycSubmission)
    car = aliased(VehicleEvidenceSubmission)
    vehicle = aliased(Vehicle)
    return or_(
        ~exists().where(details.driver_profile_id == driver_profile_id),
        ~exists().where(
            car.vehicle_id == vehicle.id,
            vehicle.driver_profile_id == driver_profile_id,
            vehicle.status != VehicleStatus.INACTIVE.value,
        ),
    )


def evidence_review_closed_clause(driver_profile_id: Any) -> ColumnElement[bool]:
    """The one rule behind every queue, decision, bank check and review read
    (D229): staff work on a first application once both its parts are in, and never
    once it is turned down. An approved application (renewals, extra cars) and a
    driver with no application are always open. `driver_profile_id` is a column or
    an id."""
    application = aliased(DriverApplication)
    return exists().where(
        application.driver_profile_id == driver_profile_id,
        or_(
            application.status == DriverApplicationStatus.REJECTED.value,
            and_(
                application.status == DriverApplicationStatus.PENDING.value,
                # The application's own column: the parts are matched to this
                # application, whatever query the rule is used in.
                _part_missing_clause(application.driver_profile_id),
            ),
        ),
    )


async def evidence_review_closed(session: AsyncSession, driver_profile_id: UUID) -> bool:
    return bool(await session.scalar(select(evidence_review_closed_clause(driver_profile_id))))


async def require_evidence_review_open(
    session: AsyncSession, driver_profile_id: UUID, *, lock: bool = False
) -> None:
    """Refuse staff the evidence while the rule keeps it closed. A write that does not
    hold the application yet passes `lock`, before it locks anything else, so the
    application cannot be turned down in between."""
    if lock:
        await session.execute(
            select(DriverApplication.id)
            .where(DriverApplication.driver_profile_id == driver_profile_id)
            .with_for_update()
        )
    if await evidence_review_closed(session, driver_profile_id):
        raise AppError(
            "APPLICATION_INCOMPLETE",
            "The driver has not finished applying yet.",
            status_code=status.HTTP_409_CONFLICT,
        )


async def current_application_step(
    session: AsyncSession, application: DriverApplication
) -> tuple[ApplicationStep, str | None]:
    """Where the applicant is, and why when a part must be sent again (D229).
    Everything is asked for once before anything is corrected."""
    details = await session.scalar(
        select(DriverKycSubmission)
        .where(DriverKycSubmission.driver_profile_id == application.driver_profile_id)
        .order_by(DriverKycSubmission.version.desc())
        .limit(1)
    )
    if details is None:
        return "details", None
    if await session.scalar(select(_part_missing_clause(application.driver_profile_id))):
        return "car", None
    if reason := await _details_correction(session, details):
        return "details", reason
    if reason := await _car_correction(session, application):
        return "car", reason
    return "review", None


async def _details_correction(session: AsyncSession, submission: DriverKycSubmission) -> str | None:
    from app.services.document_reviews import document_outcomes
    from app.services.driver_review_notifications import REASONS, applicant_reason
    from app.services.kyc import bank_details_missing
    from app.services.payout_rule_serialization import database_clock

    if submission.status == KycSubmissionStatus.PENDING_REVIEW.value:
        return None
    if submission.status == KycSubmissionStatus.EXPIRED.value:
        return REASONS["expired_evidence"]
    if submission.status == KycSubmissionStatus.APPROVED.value:
        profile = await session.get_one(DriverProfile, submission.driver_profile_id)
        if bank_details_missing(submission.bank_account_version_id, profile):
            return "You are no longer in a fleet, so we pay you. Send your bank details."
    decision = await session.scalar(
        select(DriverKycReviewDecision)
        .where(DriverKycReviewDecision.submission_id == submission.id)
        .order_by(DriverKycReviewDecision.created_at.desc(), DriverKycReviewDecision.id.desc())
        .limit(1)
    )
    if submission.status == KycSubmissionStatus.REJECTED.value:
        return applicant_reason(decision)
    outcomes = document_outcomes(
        decision, decision.document_reviews if decision else {}, await database_clock(session)
    )
    if any(item["status"] == "expired" for item in outcomes.values()):
        return REASONS["expired_evidence"]
    return None


async def _car_correction(session: AsyncSession, application: DriverApplication) -> str | None:
    """None while any of the applicant's cars is waiting for review or approved;
    otherwise what to change on the car they sent or changed last."""
    from app.services.driver_review_notifications import REASONS, applicant_reason
    from app.services.payout_rule_serialization import database_clock
    from app.services.vehicle_onboarding import _latest_decision, _vehicle_approved

    now = await database_clock(session)
    latest: VehicleEvidenceSubmission | None = None
    for vehicle in await session.scalars(
        select(Vehicle)
        .where(
            Vehicle.driver_profile_id == application.driver_profile_id,
            Vehicle.status != VehicleStatus.INACTIVE.value,
        )
        .order_by(Vehicle.updated_at.desc(), Vehicle.id)
    ):
        approved, submission, _ = await _vehicle_approved(
            session, vehicle=vehicle, now=now, lock=False
        )
        if submission is None:
            continue
        if approved or submission.status == KycSubmissionStatus.PENDING_REVIEW.value:
            return None
        latest = latest or submission
    if latest is not None and latest.status == KycSubmissionStatus.REJECTED.value:
        decision = await _latest_decision(session, latest.id, lock=False)
        return applicant_reason(decision)
    return REASONS["expired_evidence"]


async def continue_driver_application(session: AsyncSession, *, token: str, settings: Settings):
    application = await application_from_access_token(
        session, token=token, settings=settings, lock=True
    )
    # application_from_access_token validated and locked this token in this transaction.
    access = cast(
        DriverApplicationAccessToken,
        await session.get(DriverApplicationAccessToken, _access_token_id(token.strip())),
    )
    from app.services.driver_onboarding import details_to_send

    step, reason = await current_application_step(session, application)
    fleet_name = await session.scalar(
        select(Fleet.name)
        .join(DriverProfile, DriverProfile.fleet_id == Fleet.id)
        .where(DriverProfile.id == application.driver_profile_id)
    )
    return {
        "step": step,
        "changes_reason": reason,
        "details_to_send": await details_to_send(
            session, driver_profile_id=application.driver_profile_id
        )
        if step == "details" and reason
        else None,
        "fleet_name": fleet_name,
        "can_leave_fleet": fleet_name is not None
        and not await _details_sent(session, application.driver_profile_id),
        "expires_at": access.expires_at,
    }


async def _details_sent(session: AsyncSession, driver_profile_id: UUID) -> bool:
    return bool(
        await session.scalar(
            select(exists().where(DriverKycSubmission.driver_profile_id == driver_profile_id))
        )
    )


async def leave_fleet_before_details(
    session: AsyncSession, *, token: str, settings: Settings
) -> None:
    """The applicant doesn't drive for the fleet whose link was used with their email.
    Once their details are sent, only staff change the fleet (D235)."""
    application = await application_from_access_token(
        session, token=token, settings=settings, lock=False
    )
    profile = await session.get_one(DriverProfile, application.driver_profile_id)
    await _lock_users(session, {profile.user_id})
    await application_from_access_token(session, token=token, settings=settings, lock=True)
    profile = await session.get_one(
        DriverProfile,
        profile.id,
        with_for_update=True,
        populate_existing=True,
    )
    if profile.fleet_id is None:
        return
    if await _details_sent(session, profile.id):
        raise AppError(
            "APPLICATION_FLEET_FIXED",
            "You have already sent your details. Contact Terrax Media to change your fleet.",
            status_code=status.HTTP_409_CONFLICT,
        )
    fleet_id, profile.fleet_id = profile.fleet_id, None
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=profile.user_id,
        action="driver.fleet_left",
        entity_type="driver_profile",
        entity_id=str(profile.id),
        metadata={"from_fleet_id": str(fleet_id)},
    )


async def terminalize_driver_application(
    session: AsyncSession,
    *,
    application: DriverApplication,
    terminal_status: DriverApplicationStatus,
    actor_user_id: UUID,
    source_entity_type: str,
    source_entity_id: UUID,
) -> bool:
    """Move a locked pending application to one terminal state exactly once."""

    if terminal_status not in {
        DriverApplicationStatus.APPROVED,
        DriverApplicationStatus.REJECTED,
    }:
        raise ValueError("driver application terminal status is required")
    if application.status != DriverApplicationStatus.PENDING.value:
        return False
    application.status = terminal_status.value
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=f"admin.driver_application.{terminal_status.value}",
        entity_type="driver_application",
        entity_id=str(application.id),
        metadata={
            "driver_profile_id": str(application.driver_profile_id),
            "from_status": DriverApplicationStatus.PENDING.value,
            "to_status": terminal_status.value,
            "source_entity_type": source_entity_type,
            "source_entity_id": str(source_entity_id),
        },
    )
    return True


async def _eligible_access_application(
    session: AsyncSession, user: User | None
) -> DriverApplication | None:
    if (
        user is None
        or user.role != UserRole.DRIVER.value
        or user.status != UserStatus.INVITED.value
    ):
        return None
    return await session.scalar(
        select(DriverApplication).where(
            DriverApplication.user_id == user.id,
            DriverApplication.status == DriverApplicationStatus.PENDING.value,
        )
    )


def _is_user_email_conflict(exc: IntegrityError) -> bool:
    candidates = (exc.orig, getattr(exc.orig, "__cause__", None))
    constraint_names = {
        str(name)
        for candidate in candidates
        if candidate is not None
        if (name := getattr(candidate, "constraint_name", None)) is not None
    }
    if constraint_names & {"uq_users_email", "ix_users_email"}:
        return True
    message = str(exc.orig).lower()
    return "unique constraint failed: users.email" in message


async def submit_driver_application(
    session: AsyncSession,
    payload: DriverApplicationCreate,
) -> DriverApplicationSubmission:
    """Create the user/profile/application graph or return a generic duplicate.

    The email uniqueness constraint is the race authority.  A lost insert race
    rolls back this transaction and returns the same public result as every
    existing-user path; no pre-existing graph is ever mutated.
    """

    from app.services.fleets import fleet_for_joining

    # Checked before the email, so a dead link answers the same for every address.
    fleet = await fleet_for_joining(session, payload.fleet_code) if payload.fleet_code else None
    # Always mint a one-time public reference so existing-user and lost-race
    # responses have the same observable shape as a newly created application.
    # Only a successful new application persists its digest.
    reference = secrets.token_urlsafe(32)
    existing_user = await get_user_by_email(session, payload.email)
    if existing_user is not None:
        return DriverApplicationSubmission(
            application=None,
            reference=reference,
            access_application=await _eligible_access_application(session, existing_user),
        )

    user = User(
        email=payload.email,
        password_hash=await _unreachable_password_hash(),
        full_name=payload.full_name,
        phone=payload.phone,
        role=UserRole.DRIVER.value,
        status=UserStatus.INVITED.value,
        must_change_password=True,
    )
    session.add(user)
    try:
        await session.flush()
    except IntegrityError as exc:
        # pattern-ok: rollback-on-conflict: clears the failed flush before the duplicate lookup
        await session.rollback()
        if _is_user_email_conflict(exc):
            existing_user = await get_user_by_email(session, payload.email)
            return DriverApplicationSubmission(
                application=None,
                reference=reference,
                access_application=await _eligible_access_application(session, existing_user),
            )
        raise

    profile = DriverProfile(
        user_id=user.id,
        onboarding_status=DriverOnboardingStatus.PENDING.value,
        usual_areas=list(payload.usual_areas),
        country_code=payload.country_code,
        profile_metadata={},
        fleet_id=fleet.id if fleet else None,
    )
    session.add(profile)
    await session.flush()
    application = DriverApplication(
        user_id=user.id,
        driver_profile_id=profile.id,
        status=DriverApplicationStatus.PENDING.value,
        status_reference_sha256=status_reference_hash(reference),
        email=payload.email,
        full_name=payload.full_name,
        phone=payload.phone,
        country_code=payload.country_code,
    )
    session.add(application)
    await session.flush()
    return DriverApplicationSubmission(
        application=application,
        reference=reference,
        access_application=application,
    )


async def list_driver_applications(
    session: AsyncSession,
    *,
    admin_user_id: UUID,
    limit: int,
    offset: int,
    q: str | None = None,
    history: bool = False,
    user_id: UUID | None = None,
    driver_profile_id: UUID | None = None,
    oldest_first: bool = False,
) -> tuple[list[DriverApplication], int]:
    """Read the pending queue only after locking and validating the admin."""

    await require_active_admin(session, admin_user_id, capability=Capability.STAFF_READ)
    from app.services.operator_search import operator_search

    filters = [] if history else [DriverApplication.status == DriverApplicationStatus.PENDING.value]
    if user_id is not None:
        filters.append(DriverApplication.user_id == user_id)
    if driver_profile_id is not None:
        filters.append(DriverApplication.driver_profile_id == driver_profile_id)
    if q and q.strip():
        filters.append(
            operator_search(
                q,
                DriverApplication.full_name,
                DriverApplication.email,
            )
        )
    total = await session.scalar(
        select(func.count()).select_from(DriverApplication).where(*filters)
    )
    result = await session.execute(
        select(DriverApplication)
        .where(*filters)
        .order_by(
            DriverApplication.created_at.asc()
            if oldest_first
            else DriverApplication.created_at.desc(),
            DriverApplication.id.desc(),
        )
        .limit(limit)
        .offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)
