import hashlib
import json
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, DateTime, and_, exists, func, literal, or_, select, tuple_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from starlette import status

from app.core import clock
from app.core.config import Settings, get_settings
from app.core.districts import District
from app.core.errors import LOCK_NOT_AVAILABLE, AppError
from app.core.staff_access import Capability
from app.db.integrity import database_sqlstate, integrity_constraint_name
from app.models.billing import CampaignLiabilityReservation, ProductionStart
from app.models.campaign import (
    Campaign,
    CampaignCreative,
    CampaignReviewEvent,
    CampaignStatus,
    CreativeReviewEvent,
    CreativeStatus,
)
from app.models.campaign_assignment import (
    CampaignActivationEvent,
    CampaignActivationEventType,
    CampaignAssignment,
    CampaignAssignmentStatus,
)
from app.models.campaign_zone import CampaignZone, CampaignZoneType
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.payout import AssignmentRuleBinding, CampaignPayoutRuleRevision
from app.models.trip import TripSession
from app.models.trip_analytics import TripAnalytics, TripAnalyticsStatus
from app.models.user import User, UserRole, UserStatus
from app.models.vehicle import Vehicle, VehicleStatus, VehicleType
from app.schemas.campaign_assignments import (
    AssignmentReadinessRead,
    CampaignAssignmentCancel,
    CampaignAssignmentCreate,
    CampaignAssignmentRecommendation,
    CampaignAssignmentRecommendationComponents,
    CampaignAssignmentTransition,
    MatchingVersion,
)
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.billing.authority import (
    assert_campaign_production_authorized,
    assert_new_work_authorized,
    reserve_assignment_liability,
)
from app.services.campaign_lifecycle import (
    assignment_status_expression,
    assignment_window_open,
    job_end_at,
    job_end_expression,
    job_has_ended,
)
from app.services.campaigns import comparable_campaign_datetime
from app.services.drivers import get_driver_profile_by_user_id
from app.services.installation_evidence import ensure_current_approved_installation_evidence
from app.services.near_districts import campaign_near_districts
from app.services.offer_eligibility import creative_offerable, ensure_campaign_offerable
from app.services.payout_eligibility import (
    ELIGIBILITY_DEFAULTS,
    PAYOUT_V5,
    STATIONARY_POLICY_D39,
    lagos_week_utc_range,
    lagos_weeks,
)
from app.services.payout_rule_serialization import (
    acquire_campaign_terms_lock,
    database_clock,
)
from app.services.unexpected_errors import report_unexpected
from app.services.vehicle_onboarding import (
    acquire_work_eligibility_lock,
    car_work_ready_clause,
    ensure_current_driver_vehicle_eligibility,
    person_work_ready_clause,
)

CAR_ALREADY_ON_CAMPAIGN = (
    "This car already has an offer or a job on this campaign, or its job there has ended. "
    "It can't be offered this campaign again."
)

# FND-07 (RM7): a lost race on any assignment-exclusivity index returns the
# same stable 409 code as the pre-check that guards it, never a 500.
ASSIGNMENT_CONFLICT_ENVELOPES = {
    "uq_campaign_assignments_campaign_vehicle_non_terminal": (
        "DUPLICATE_CAMPAIGN_VEHICLE_ASSIGNMENT",
        CAR_ALREADY_ON_CAMPAIGN,
    ),
}

NON_TERMINAL_ASSIGNMENT_STATUSES = {
    CampaignAssignmentStatus.OFFERED.value,
    CampaignAssignmentStatus.ACCEPTED.value,
    CampaignAssignmentStatus.ACTIVE.value,
}

TERMINAL_DECISION_STATUSES = {
    CampaignAssignmentStatus.ACCEPTED.value,
    CampaignAssignmentStatus.DECLINED.value,
    CampaignAssignmentStatus.EXPIRED.value,
}

OFFER_TERMS_VERSION = "campaign-assignment-offer-v1"
# Frozen-offer zone semantics of the weekly pay formula.
ZONE_SEMANTICS = "target_zone_time_is_paid; other_time_and_exclusions_are_unpaid"
ACTIVATION_SNAPSHOT_VERSION = "assignment-activation-v1"


class OfferExpiredError(AppError):
    """A due offer was newly materialized in the caller's transaction."""

    def __init__(self, message: str) -> None:
        super().__init__(
            "OFFER_EXPIRED",
            message,
            status_code=status.HTTP_409_CONFLICT,
        )


MATCHING_VERSION: MatchingVersion = "matching_v2"


def utc_now() -> datetime:
    return clock.now()


def as_aware_utc(value: datetime) -> datetime:
    return comparable_campaign_datetime(value)


def ensure_not_expired(campaign: Campaign, now: datetime, *, code: str) -> None:
    if campaign.end_at is not None and as_aware_utc(campaign.end_at) <= now:
        raise AppError(
            code,
            "This campaign has already ended",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


async def ensure_job_not_ended(
    session: AsyncSession, assignment_id: UUID, *, now: datetime
) -> None:
    if await job_has_ended(session, assignment_id, now=now):
        raise AppError(
            "ASSIGNMENT_FINISHED",
            ACTIVATION_BLOCKER_MESSAGES["ASSIGNMENT_FINISHED"],
            status_code=status.HTTP_400_BAD_REQUEST,
        )


async def get_campaign(session: AsyncSession, campaign_id: UUID) -> Campaign:
    campaign = await session.get(Campaign, campaign_id)
    if campaign is None:
        raise AppError(
            "CAMPAIGN_NOT_FOUND",
            "Campaign was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return campaign


async def ensure_no_duplicate_non_terminal_assignment(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    vehicle_id: UUID,
) -> None:
    existing_assignment_id = await session.scalar(
        select(CampaignAssignment.id).where(
            CampaignAssignment.campaign_id == campaign_id,
            CampaignAssignment.vehicle_id == vehicle_id,
            CampaignAssignment.status.in_(NON_TERMINAL_ASSIGNMENT_STATUSES),
        )
    )
    if existing_assignment_id is not None:
        raise AppError(
            "DUPLICATE_CAMPAIGN_VEHICLE_ASSIGNMENT",
            CAR_ALREADY_ON_CAMPAIGN,
            status_code=status.HTTP_409_CONFLICT,
        )


async def ensure_no_other_active_assignment_for_vehicle(
    session: AsyncSession,
    *,
    vehicle_id: UUID,
    assignment_id: UUID,
) -> None:
    existing_assignment_id = await session.scalar(
        select(CampaignAssignment.id).where(
            CampaignAssignment.vehicle_id == vehicle_id,
            CampaignAssignment.status == CampaignAssignmentStatus.ACTIVE.value,
            assignment_window_open(),
            CampaignAssignment.id != assignment_id,
        )
    )
    if existing_assignment_id is not None:
        raise AppError(
            "ACTIVE_ASSIGNMENT_EXISTS_FOR_VEHICLE",
            "Another assignment is already active for this vehicle",
            status_code=status.HTTP_409_CONFLICT,
        )


async def ensure_no_other_active_assignment_for_driver(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    assignment_id: UUID,
) -> None:
    existing_assignment_id = await session.scalar(
        select(CampaignAssignment.id).where(
            CampaignAssignment.driver_profile_id == driver_profile_id,
            CampaignAssignment.status == CampaignAssignmentStatus.ACTIVE.value,
            assignment_window_open(),
            CampaignAssignment.id != assignment_id,
        )
    )
    if existing_assignment_id is not None:
        raise AppError(
            "ACTIVE_ASSIGNMENT_EXISTS_FOR_DRIVER",
            "Another assignment is already active for this driver",
            status_code=status.HTTP_409_CONFLICT,
        )


def job_booked_clause(
    held: ColumnElement[bool], start_at: Any, end_at: Any, *, assignment_id: UUID | None = None
) -> ColumnElement[bool]:
    """Q16: an accepted or running job matching ``held`` (its car or driver), on a campaign
    not cancelled or ended, up to its own end overlaps [start_at, end_at) (an open end
    overlaps everything). Acceptance, offers, recommendations and extensions share it."""
    booked = aliased(Campaign)
    own_end = func.coalesce(job_end_expression(), booked.end_at)
    overlap = [
        held,
        CampaignAssignment.status.in_(
            {CampaignAssignmentStatus.ACCEPTED.value, CampaignAssignmentStatus.ACTIVE.value}
        ),
        booked.id == CampaignAssignment.campaign_id,
        booked.status != CampaignStatus.CANCELLED.value,
        booked.end_at.is_(None) | (booked.end_at > func.now()),
        or_(end_at.is_(None), booked.start_at.is_(None), booked.start_at < end_at),
        or_(own_end.is_(None), own_end > func.now()),
        or_(start_at.is_(None), own_end.is_(None), own_end > start_at),
    ]
    if assignment_id is not None:
        overlap.append(CampaignAssignment.id != assignment_id)
    return exists().where(*overlap).correlate_except(CampaignAssignment, booked)


async def job_booked(
    session: AsyncSession,
    held: ColumnElement[bool],
    *,
    start_at: datetime | None,
    end_at: datetime | None,
    assignment_id: UUID | None,
) -> bool:
    window = DateTime(timezone=True)
    clause = job_booked_clause(
        held, literal(start_at, window), literal(end_at, window), assignment_id=assignment_id
    )
    return bool(await session.scalar(select(clause)))


async def ensure_vehicle_free(
    session: AsyncSession,
    *,
    vehicle_id: UUID,
    assignment_id: UUID | None,
    start_at: datetime | None,
    end_at: datetime | None,
) -> None:
    """Q16: one campaign per car; refuse a second booking whose dates overlap."""
    if await job_booked(
        session,
        CampaignAssignment.vehicle_id == vehicle_id,
        start_at=start_at,
        end_at=end_at,
        assignment_id=assignment_id,
    ):
        raise AppError(
            "VEHICLE_BOOKED_FOR_THESE_DATES",
            "This car is already booked on another campaign for some of these dates. "
            "A car can only run one campaign at a time.",
            status_code=status.HTTP_409_CONFLICT,
        )


async def weekly_amount_conflicts(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    assignment_id: UUID | None,
    weekly_amount: Decimal,
    window_start_at: datetime,
    window_end_at: datetime,
    now: datetime,
) -> bool:
    """D230: a driver's jobs never pay two different weekly amounts in one pay week.

    True when another job with a different frozen amount can still pay in a week
    this job touches from now on (accepted or running), or already has a trip there.
    Callers that save hold the driver's eligibility lock, so two cannot both pass.
    """
    weeks = lagos_weeks(max(as_aware_utc(window_start_at), now), as_aware_utc(window_end_at))
    first, last = lagos_week_utc_range(weeks[0])[0], lagos_week_utc_range(weeks[-1])[1]
    can_still_pay = and_(
        CampaignAssignment.status.in_(
            {CampaignAssignmentStatus.ACCEPTED.value, CampaignAssignmentStatus.ACTIVE.value}
        ),
        job_end_expression() > max(first, now),
        AssignmentRuleBinding.campaign_window_start_at < last,
    )
    has_trip = exists().where(
        TripSession.assignment_id == CampaignAssignment.id,
        TripSession.started_at < last,
        func.coalesce(TripSession.ended_at, now) > first,
    )
    conflict = (
        select(CampaignAssignment.id)
        .join(AssignmentRuleBinding, AssignmentRuleBinding.assignment_id == CampaignAssignment.id)
        .where(
            CampaignAssignment.driver_profile_id == driver_profile_id,
            AssignmentRuleBinding.weekly_amount_naira != weekly_amount,
            or_(can_still_pay, has_trip),
        )
        .limit(1)
    )
    if assignment_id is not None:
        conflict = conflict.where(CampaignAssignment.id != assignment_id)
    return await session.scalar(conflict) is not None


async def ensure_weekly_amount_matches_other_jobs(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    assignment_id: UUID | None,
    weekly_amount: Decimal,
    window_start_at: datetime,
    window_end_at: datetime,
    now: datetime,
) -> None:
    if await weekly_amount_conflicts(
        session,
        driver_profile_id=driver_profile_id,
        assignment_id=assignment_id,
        weekly_amount=weekly_amount,
        window_start_at=window_start_at,
        window_end_at=window_end_at,
        now=now,
    ):
        raise AppError(
            "DRIVER_WEEKLY_AMOUNT_CONFLICT",
            ACTIVATION_BLOCKER_MESSAGES["DRIVER_WEEKLY_AMOUNT_CONFLICT"],
            status_code=status.HTTP_409_CONFLICT,
        )


async def flush_translating_exclusivity_conflict(session: AsyncSession) -> None:
    """Flush, mapping a lost exclusivity race to its stable 409 envelope.

    Any other integrity failure re-raises untouched: unrelated constraint
    violations must stay unexpected (FND-07 acceptance).
    """
    try:
        await session.flush()
    except IntegrityError as exc:
        envelope = ASSIGNMENT_CONFLICT_ENVELOPES.get(integrity_constraint_name(exc) or "")
        if envelope is None:
            raise
        # A photo approval may isolate activation in a savepoint. Let that
        # savepoint unwind without discarding the already approved evidence.
        if not session.in_nested_transaction():
            # pattern-ok: rollback-on-conflict: outside a savepoint the request ends with this 409
            await session.rollback()
        code, message = envelope
        raise AppError(code, message, status_code=status.HTTP_409_CONFLICT) from exc


def ensure_campaign_acceptable(campaign: Campaign, now: datetime) -> None:
    if campaign.status in {CampaignStatus.CANCELLED.value}:
        raise AppError(
            "CAMPAIGN_NOT_ACCEPTABLE",
            "Campaign can no longer be accepted",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    ensure_not_expired(campaign, now, code="CAMPAIGN_EXPIRED")


async def ensure_campaign_review_approved(
    session: AsyncSession,
    campaign_id: UUID,
) -> CampaignReviewEvent:
    """Require the built admin campaign-review authority before activation."""
    approved = await session.scalar(
        select(CampaignReviewEvent)
        .where(
            CampaignReviewEvent.campaign_id == campaign_id,
            CampaignReviewEvent.new_status == CampaignStatus.APPROVED.value,
        )
        .order_by(CampaignReviewEvent.created_at.desc(), CampaignReviewEvent.id.desc())
        .limit(1)
        .with_for_update()
    )
    if approved is None:
        raise AppError(
            "CAMPAIGN_REVIEW_APPROVAL_REQUIRED",
            "An approved campaign review is required before assignment activation",
            status_code=status.HTTP_409_CONFLICT,
        )
    return approved


def activation_snapshot_digest(snapshot: dict[str, object]) -> str:
    canonical = json.dumps(snapshot, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _activation_snapshot_error() -> AppError:
    return AppError(
        "VALID_ACTIVATION_SNAPSHOT_REQUIRED",
        "A valid immutable admin activation snapshot is required before earning can start",
        status_code=status.HTTP_409_CONFLICT,
    )


async def ensure_current_activation_snapshot(
    session: AsyncSession,
    *,
    assignment: CampaignAssignment,
    lock: bool = False,
) -> dict[str, object]:
    query = (
        select(CampaignActivationEvent)
        .where(
            CampaignActivationEvent.assignment_id == assignment.id,
            CampaignActivationEvent.event_type == CampaignActivationEventType.ACTIVATED.value,
        )
        .order_by(
            CampaignActivationEvent.occurred_at.desc(),
            CampaignActivationEvent.id.desc(),
        )
        .limit(1)
    )
    if lock:
        query = query.with_for_update()
    event = await session.scalar(query)
    if event is None or assignment.status != CampaignAssignmentStatus.ACTIVE.value:
        raise _activation_snapshot_error()
    snapshot = event.event_metadata.get("activation_snapshot")
    digest = event.event_metadata.get("activation_snapshot_sha256")
    if not isinstance(snapshot, dict) or not isinstance(digest, str):
        raise _activation_snapshot_error()
    if activation_snapshot_digest(snapshot) != digest:
        raise _activation_snapshot_error()
    activated_at = assignment.activated_at
    expected = {
        "version": ACTIVATION_SNAPSHOT_VERSION,
        "assignment_id": str(assignment.id),
        "campaign_id": str(assignment.campaign_id),
        "driver_profile_id": str(assignment.driver_profile_id),
        "vehicle_id": str(assignment.vehicle_id),
        "offer_terms_sha256": assignment.offer_terms_sha256,
        "activated_at": (
            as_aware_utc(activated_at).isoformat() if activated_at is not None else None
        ),
    }
    if any(snapshot.get(key) != value for key, value in expected.items()):
        raise _activation_snapshot_error()
    if event.offer_terms_sha256 != assignment.offer_terms_sha256:
        raise _activation_snapshot_error()
    return snapshot


async def activation_production_start(
    session: AsyncSession,
    *,
    campaign_id: UUID,
) -> ProductionStart:
    production_start = await session.scalar(
        select(ProductionStart).where(ProductionStart.campaign_id == campaign_id).with_for_update()
    )
    if production_start is None:
        raise AppError(
            "PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED",
            "Campaign activation requires a recorded production start",
            status_code=status.HTTP_409_CONFLICT,
        )
    return production_start


def ensure_campaign_activatable(campaign: Campaign, now: datetime) -> None:
    if campaign.status == CampaignStatus.PAUSED.value:
        # Its own blocker, so a job on a running but paused campaign never reads
        # "not started" (REQ-358 A10). An ended campaign is still reported as ended.
        ensure_not_expired(campaign, now, code="CAMPAIGN_EXPIRED")
        raise AppError(
            "CAMPAIGN_PAUSED",
            "Campaign is paused",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if campaign.status not in {CampaignStatus.APPROVED.value, CampaignStatus.ACTIVE.value}:
        raise AppError(
            "CAMPAIGN_NOT_ACTIVE",
            "Campaign must be active before activation",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if campaign.start_at is not None and as_aware_utc(campaign.start_at) > now:
        raise AppError(
            "CAMPAIGN_NOT_STARTED",
            "This campaign has not started yet",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    ensure_not_expired(campaign, now, code="CAMPAIGN_EXPIRED")


def ensure_active_driver_profile(driver_profile: DriverProfile) -> None:
    if driver_profile.onboarding_status != DriverOnboardingStatus.ACTIVE.value:
        raise AppError(
            "DRIVER_PROFILE_NOT_ACTIVE",
            "Driver profile is not active",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


def ensure_active_driver_login(user: User | None) -> None:
    """A job needs a driver who can sign in: setup done, not suspended, and
    still a driver login."""
    if user is None or user.status != UserStatus.ACTIVE.value or user.role != UserRole.DRIVER.value:
        raise AppError(
            "DRIVER_LOGIN_NOT_ACTIVE",
            "This driver has not set up their login, or it is suspended",
            status_code=status.HTTP_409_CONFLICT,
        )


def ensure_active_vehicle(vehicle: Vehicle) -> None:
    if vehicle.status != VehicleStatus.ACTIVE.value:
        raise AppError(
            "VEHICLE_NOT_ACTIVE",
            "Vehicle is not active",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


def ensure_vehicle_belongs_to_driver(vehicle: Vehicle, driver_profile: DriverProfile) -> None:
    if vehicle.driver_profile_id != driver_profile.id:
        raise AppError(
            "VEHICLE_DRIVER_PROFILE_MISMATCH",
            "Vehicle does not belong to the assigned driver profile",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


async def create_activation_event(
    session: AsyncSession,
    *,
    assignment: CampaignAssignment,
    actor_user_id: UUID | None,
    event_type: CampaignActivationEventType,
    previous_status: str | None,
    metadata: dict | None,
    occurred_at: datetime,
) -> CampaignActivationEvent:
    event_metadata = dict(metadata or {})
    evidence_sha256 = None
    if event_type in {
        CampaignActivationEventType.ASSIGNED,
        CampaignActivationEventType.ACCEPTED,
        CampaignActivationEventType.DECLINED,
        CampaignActivationEventType.EXPIRED,
        CampaignActivationEventType.ACTIVATED,
    }:
        evidence_sha256 = assignment.offer_terms_sha256
        if evidence_sha256 is not None:
            event_metadata.setdefault("offer_terms_sha256", evidence_sha256)
    event = CampaignActivationEvent(
        assignment_id=assignment.id,
        actor_user_id=actor_user_id,
        event_type=event_type.value,
        previous_status=previous_status,
        new_status=assignment.status,
        occurred_at=occurred_at,
        event_metadata=event_metadata,
        offer_terms_sha256=evidence_sha256,
    )
    session.add(event)
    await session.flush()
    return event


async def create_campaign_assignment(
    session: AsyncSession,
    *,
    admin_user_id: UUID,
    payload: CampaignAssignmentCreate,
    settings: Settings | None = None,
) -> CampaignAssignment:
    settings = settings or get_settings()
    campaign_id = getattr(payload, "campaign_id", None)
    if isinstance(campaign_id, UUID):
        await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, admin_user_id, capability=Capability.ASSIGNMENTS_MANAGE)
    # The driver's login is held (shared) before the eligibility lock: the same
    # user-then-eligibility order account setup uses.
    driver_login = await session.scalar(
        select(User)
        .join(DriverProfile, DriverProfile.user_id == User.id)
        .where(DriverProfile.id == payload.driver_profile_id)
        .with_for_update(read=True, of=User)
        .execution_options(populate_existing=True)
    )
    await acquire_work_eligibility_lock(
        session,
        driver_profile_id=payload.driver_profile_id,
        vehicle_id=payload.vehicle_id,
    )
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == payload.campaign_id).with_for_update()
    )
    if campaign is None:
        raise AppError(
            "CAMPAIGN_NOT_FOUND",
            "Campaign was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    now = await database_clock(session)
    if payload.recommendation_context is not None:
        await ensure_recommendation_context_current(session, payload=payload, now=now)
    driver_profile = await session.scalar(
        select(DriverProfile).where(DriverProfile.id == payload.driver_profile_id).with_for_update()
    )
    if driver_profile is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    vehicle = await session.scalar(
        select(Vehicle).where(Vehicle.id == payload.vehicle_id).with_for_update()
    )
    if vehicle is None:
        raise AppError(
            "VEHICLE_NOT_FOUND",
            "Vehicle was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    # Status, dates, budget pause, pay terms, target area and usable artwork: the same
    # rule the Offer a job campaign list filters on (REQ-358 A6).
    await ensure_campaign_offerable(session, campaign_id=campaign.id, now=now)
    assert campaign.end_at is not None  # The offer rule above requires both dates.
    expires_at = as_aware_utc(payload.expires_at)
    if expires_at <= now or expires_at > as_aware_utc(campaign.end_at):
        raise AppError(
            "INVALID_OFFER_EXPIRY",
            "Offer expiry must be after the current database time and within the campaign window",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    ensure_active_driver_profile(driver_profile)
    ensure_active_driver_login(driver_login)
    ensure_active_vehicle(vehicle)
    ensure_vehicle_belongs_to_driver(vehicle, driver_profile)
    # The acceptance rule's own booking check (walk fault 5).
    await ensure_vehicle_free(
        session,
        vehicle_id=vehicle.id,
        assignment_id=None,
        start_at=campaign.start_at,
        end_at=campaign.end_at,
    )
    await ensure_current_driver_vehicle_eligibility(
        session,
        driver_profile=driver_profile,
        vehicle=vehicle,
        now=now,
        lock=True,
    )
    await ensure_no_duplicate_non_terminal_assignment(
        session,
        campaign_id=campaign.id,
        vehicle_id=vehicle.id,
    )
    terms, terms_sha256 = await build_offer_terms(
        session,
        campaign=campaign,
        driver_profile=driver_profile,
        now=now,
        creative_id=payload.creative_id,
        settings=settings,
    )
    assert campaign.start_at is not None  # The offer rule above requires both dates.
    await ensure_weekly_amount_matches_other_jobs(
        session,
        driver_profile_id=driver_profile.id,
        assignment_id=None,
        weekly_amount=Decimal(terms["payout"]["weekly_amount_naira"]),
        window_start_at=campaign.start_at,
        window_end_at=campaign.end_at,
        now=now,
    )

    assignment = CampaignAssignment(
        campaign_id=campaign.id,
        driver_profile_id=driver_profile.id,
        vehicle_id=vehicle.id,
        assigned_by_user_id=admin_user_id,
        status=CampaignAssignmentStatus.OFFERED.value,
        offered_at=now,
        expires_at=expires_at,
        notes=payload.notes,
        assignment_metadata=payload.metadata,
        offer_terms=terms,
        offer_terms_sha256=terms_sha256,
    )
    session.add(assignment)
    await flush_translating_exclusivity_conflict(session)
    await create_activation_event(
        session,
        assignment=assignment,
        actor_user_id=admin_user_id,
        event_type=CampaignActivationEventType.ASSIGNED,
        previous_status=None,
        metadata=payload.metadata,
        occurred_at=now,
    )
    from app.models.notification import NotificationType
    from app.services.notifications import create_driver_business_notification

    await create_driver_business_notification(
        session,
        driver_profile_id=assignment.driver_profile_id,
        type_key=NotificationType.ASSIGNMENT_OFFERED,
        event_key=f"assignment:offered:v1:{assignment.id}",
        payload={
            "assignment_id": str(assignment.id),
            "campaign_id": str(assignment.campaign_id),
        },
        manual_contact_purpose="campaign_assignment_offer",
    )
    await session.refresh(assignment)
    return assignment


def recommendation_fingerprint(
    *,
    campaign: Campaign,
    driver_profile: DriverProfile,
    vehicle: Vehicle,
    near_districts: list[District],
    vehicle_load: int,
    driver_load: int,
    active_tracking_seconds: int,
    latest_computed_at: datetime | None,
) -> str:
    facts = {
        "matching_version": MATCHING_VERSION,
        "campaign_id": str(campaign.id),
        "campaign_status": campaign.status,
        "driver_profile_id": str(driver_profile.id),
        "driver_onboarding_status": driver_profile.onboarding_status,
        "usual_areas": driver_profile.usual_areas,
        "near_districts": near_districts,
        "vehicle_id": str(vehicle.id),
        "vehicle_status": vehicle.status,
        "vehicle_type": vehicle.vehicle_type,
        "same_campaign_vehicle_non_terminal": False,
        "vehicle_load": vehicle_load,
        "driver_load": driver_load,
        "active_tracking_seconds": active_tracking_seconds,
        "latest_computed_at": latest_computed_at.isoformat() if latest_computed_at else None,
    }
    return hashlib.sha256(
        json.dumps(facts, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


async def list_assignment_recommendations(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    area: District | None = None,
    limit: int,
    offset: int,
    driver_profile_id: UUID | None = None,
    vehicle_id: UUID | None = None,
    now: datetime | None = None,
) -> tuple[list[CampaignAssignmentRecommendation], int]:
    """Read-only, deterministic current-assignment candidates for an admin choice:
    drivers who usually drive near the campaign first, then the others.

    Drivers with no usual areas are left out, because an offer needs them."""
    now = now or utc_now()
    near_districts = await campaign_near_districts(session, campaign_id)
    usual_areas = DriverProfile.usual_areas
    vehicle_loads = (
        select(
            CampaignAssignment.vehicle_id.label("vehicle_id"),
            func.count().label("vehicle_load"),
        )
        .where(
            CampaignAssignment.status.in_(NON_TERMINAL_ASSIGNMENT_STATUSES),
            assignment_window_open(),
        )
        .group_by(CampaignAssignment.vehicle_id)
        .subquery()
    )
    driver_loads = (
        select(
            CampaignAssignment.driver_profile_id.label("driver_profile_id"),
            func.count().label("driver_load"),
        )
        .where(
            CampaignAssignment.status.in_(NON_TERMINAL_ASSIGNMENT_STATUSES),
            assignment_window_open(),
        )
        .group_by(CampaignAssignment.driver_profile_id)
        .subquery()
    )
    activity = (
        select(
            TripAnalytics.driver_profile_id.label("driver_profile_id"),
            func.coalesce(func.sum(TripAnalytics.active_tracking_seconds), 0).label(
                "active_tracking_seconds"
            ),
            func.max(TripAnalytics.computed_at).label("latest_computed_at"),
        )
        .where(TripAnalytics.status == TripAnalyticsStatus.COMPUTED.value)
        .group_by(TripAnalytics.driver_profile_id)
        .subquery()
    )
    same_campaign_vehicle_assignment = (
        select(CampaignAssignment.id)
        .where(
            CampaignAssignment.campaign_id == campaign_id,
            CampaignAssignment.vehicle_id == Vehicle.id,
            CampaignAssignment.status.in_(NON_TERMINAL_ASSIGNMENT_STATUSES),
        )
        .exists()
    )
    filters = [
        Campaign.id == campaign_id,
        Campaign.status.in_(
            {
                CampaignStatus.APPROVED.value,
                CampaignStatus.ACTIVE.value,
                CampaignStatus.PAUSED.value,
            }
        ),
        (Campaign.end_at.is_(None)) | (Campaign.end_at >= now),
        DriverProfile.onboarding_status == DriverOnboardingStatus.ACTIVE.value,
        User.status == UserStatus.ACTIVE.value,
        User.role == UserRole.DRIVER.value,
        func.cardinality(usual_areas) > 0,
        Vehicle.status == VehicleStatus.ACTIVE.value,
        Vehicle.vehicle_type == VehicleType.CAR.value,
        # D221: the work gate's own approvals, so a lapsed driver or car is not offered.
        car_work_ready_clause(),
        person_work_ready_clause(),
        ~same_campaign_vehicle_assignment,
        # A car the acceptance rule would refuse for these dates is left out.
        ~job_booked_clause(
            CampaignAssignment.vehicle_id == Vehicle.id, Campaign.start_at, Campaign.end_at
        ),
    ]
    if area is not None:
        filters.append(usual_areas.contains([area.value]))
    if driver_profile_id is not None:
        filters.append(DriverProfile.id == driver_profile_id)
    if vehicle_id is not None:
        filters.append(Vehicle.id == vehicle_id)

    vehicle_load = func.coalesce(vehicle_loads.c.vehicle_load, 0)
    driver_load = func.coalesce(driver_loads.c.driver_load, 0)
    active_tracking_seconds = func.coalesce(activity.c.active_tracking_seconds, 0)
    statement = (
        select(
            Campaign,
            DriverProfile,
            User,
            Vehicle,
            vehicle_load.label("vehicle_load"),
            driver_load.label("driver_load"),
            active_tracking_seconds.label("active_tracking_seconds"),
            activity.c.latest_computed_at,
        )
        .select_from(Vehicle)
        .join(DriverProfile, DriverProfile.id == Vehicle.driver_profile_id)
        .join(User, User.id == DriverProfile.user_id)
        .join(Campaign, Campaign.id == campaign_id)
        .outerjoin(vehicle_loads, vehicle_loads.c.vehicle_id == Vehicle.id)
        .outerjoin(driver_loads, driver_loads.c.driver_profile_id == DriverProfile.id)
        .outerjoin(activity, activity.c.driver_profile_id == DriverProfile.id)
        .where(*filters)
    )
    total = int(await session.scalar(select(func.count()).select_from(statement.subquery())) or 0)
    rows = (
        await session.execute(
            statement.order_by(
                usual_areas.overlap([item.value for item in near_districts]).desc(),
                vehicle_load,
                driver_load,
                active_tracking_seconds.desc(),
                activity.c.latest_computed_at.desc().nulls_last(),
                DriverProfile.id,
                Vehicle.id,
            )
            .limit(limit)
            .offset(offset)
        )
    ).all()
    candidates = []
    for index, row in enumerate(rows, start=offset + 1):
        (
            candidate_campaign,
            driver_profile,
            driver_user,
            vehicle,
            vehicle_count,
            driver_count,
            signal,
            latest,
        ) = row
        own_areas = [District(item) for item in driver_profile.usual_areas]
        candidates.append(
            CampaignAssignmentRecommendation(
                rank=index,
                driver_profile_id=driver_profile.id,
                driver_name=driver_user.full_name,
                vehicle_id=vehicle.id,
                vehicle_plate_number=vehicle.plate_number,
                vehicle_make=vehicle.make,
                vehicle_model=vehicle.model,
                usual_areas=own_areas,
                near_areas=[item for item in own_areas if item in near_districts],
                vehicle_type=VehicleType.CAR.value,
                matching_version=MATCHING_VERSION,
                fingerprint=recommendation_fingerprint(
                    campaign=candidate_campaign,
                    driver_profile=driver_profile,
                    vehicle=vehicle,
                    near_districts=near_districts,
                    vehicle_load=int(vehicle_count),
                    driver_load=int(driver_count),
                    active_tracking_seconds=int(signal),
                    latest_computed_at=latest,
                ),
                components=CampaignAssignmentRecommendationComponents(
                    vehicle_load=int(vehicle_count),
                    driver_load=int(driver_count),
                    active_tracking_seconds=int(signal),
                    latest_computed_at=latest,
                ),
            )
        )
    return candidates, total


async def ensure_recommendation_context_current(
    session: AsyncSession,
    *,
    payload: CampaignAssignmentCreate,
    now: datetime,
) -> None:
    context = payload.recommendation_context
    assert context is not None
    # Serialize the selected facts in the same stable order as the write path.
    # In PostgreSQL, FOR UPDATE also makes concurrent FK-backed assignment or
    # analytics inserts wait, closing the recommendation-check/create window.
    for model, identifier in (
        (Campaign, payload.campaign_id),
        (DriverProfile, payload.driver_profile_id),
        (Vehicle, payload.vehicle_id),
    ):
        locked = await session.scalar(select(model).where(model.id == identifier).with_for_update())
        if locked is None:
            raise stale_recommendation_error()
    # Lock every existing row that can enter, leave, or change either aggregate.
    # The parent locks above make concurrent inserts targeting this candidate
    # wait on their foreign-key checks; these row locks cover existing updates.
    await session.execute(
        select(CampaignAssignment.id)
        .where(
            or_(
                CampaignAssignment.driver_profile_id == payload.driver_profile_id,
                CampaignAssignment.vehicle_id == payload.vehicle_id,
            )
        )
        .order_by(CampaignAssignment.id)
        .with_for_update()
    )
    await session.execute(
        select(TripAnalytics.id)
        .where(TripAnalytics.driver_profile_id == payload.driver_profile_id)
        .order_by(TripAnalytics.id)
        .with_for_update()
    )
    candidates, _ = await list_assignment_recommendations(
        session,
        campaign_id=payload.campaign_id,
        limit=1,
        offset=0,
        driver_profile_id=payload.driver_profile_id,
        vehicle_id=payload.vehicle_id,
        now=now,
    )
    if len(candidates) != 1 or candidates[0].fingerprint != context.fingerprint:
        raise stale_recommendation_error()


DRIVER_PAY_LIMIT_TOO_LOW = (
    "The driver pay limit is too low for this job. Finance raises it on the Money tab."
)

# A job's start blockers in words the screen shows (walk fault 3). A code not
# listed falls back to a general sentence, never the technical message.
ACTIVATION_BLOCKER_MESSAGES = {
    "INVALID_ASSIGNMENT_TRANSITION": "The driver has not accepted this job, so it cannot start.",
    "ASSIGNMENT_ALREADY_ACTIVE": "This job has already started.",
    "CAMPAIGN_NOT_ACTIVE": "The campaign is not approved or running, so the job cannot start.",
    "CAMPAIGN_PAUSED": "The campaign is paused, so the job cannot start.",
    "CAMPAIGN_NOT_STARTED": "The campaign has not started yet. The job starts once it does.",
    "CAMPAIGN_EXPIRED": "The campaign has ended.",
    "ASSIGNMENT_FINISHED": "This job has already ended.",
    "CAMPAIGN_REVIEW_APPROVAL_REQUIRED": "The campaign has not been approved yet.",
    "DRIVER_PROFILE_NOT_ACTIVE": "The driver is suspended or has not been approved.",
    "DRIVER_LOGIN_NOT_ACTIVE": "The driver's login is not set up, or it is suspended.",
    "FLEET_NOT_ACTIVE": "The driver's fleet is not active.",
    "DRIVER_PERSON_PAYEE_NOT_APPROVED": "The driver's documents are not currently approved.",
    "VEHICLE_NOT_ACTIVE": "The car is not approved for work.",
    "VEHICLE_APPROVAL_REQUIRED": "The car's approval is missing or has expired.",
    "VEHICLE_DRIVER_PROFILE_MISMATCH": "The car no longer belongs to this driver.",
    "FROZEN_OFFER_TERMS_REQUIRED": "The accepted offer is incomplete. Send a new offer.",
    "FROZEN_PAYOUT_BINDING_REQUIRED": "The accepted offer's pay terms are missing. "
    "Send a new offer.",
    "APPROVED_CAMPAIGN_CREATIVE_REQUIRED": "The campaign artwork for this job is not approved.",
    "OFFER_CREATIVE_CHANGED": "The artwork changed after the driver accepted. Send a new offer.",
    "ASSIGNMENT_FUNDING_REQUIRED": DRIVER_PAY_LIMIT_TOO_LOW,
    "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED": DRIVER_PAY_LIMIT_TOO_LOW,
    "FULL_FUNDING_REQUIRED": "Waiting for the advertiser's payment.",
    "CAMPAIGN_PRICE_ZERO": "The campaign's price is zero. Finance must add a debit note.",
    "FUNDING_APPROVAL_REQUIRED": "Waiting for Finance to approve the campaign's funding.",
    "CAMPAIGN_FINANCIAL_CUTOFF": "The campaign is past its funding cut-off for new work.",
    "PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED": "Production has not started on this campaign.",
    "APPROVED_INSTALLATION_EVIDENCE_REQUIRED": "The installation photos are not approved yet.",
    "INSTALLATION_EVIDENCE_EXPIRED": "The installation photos have expired. "
    "Ask the driver for new photos.",
    "ACTIVE_ASSIGNMENT_EXISTS_FOR_VEHICLE": "The car is already running another job.",
    "ACTIVE_ASSIGNMENT_EXISTS_FOR_DRIVER": "The driver is already running another job.",
    "DRIVER_WEEKLY_AMOUNT_CONFLICT": "This driver's other job pays a different weekly amount. "
    "Offer again when that job has ended.",
    "VALID_ACTIVATION_SNAPSHOT_REQUIRED": "This job's start record is incomplete. Contact support.",
}


def activation_blocker(assignment_id: UUID, exc: AppError) -> AssignmentReadinessRead:
    """A refused start as readiness, with the blocker in plain words."""
    return AssignmentReadinessRead(
        assignment_id=assignment_id,
        ready=False,
        blocker_code=exc.code,
        message=ACTIVATION_BLOCKER_MESSAGES.get(
            exc.code, "This job cannot start yet. Open it to see what is missing."
        ),
    )


def stale_recommendation_error() -> AppError:
    return AppError(
        "STALE_RECOMMENDATION",
        "The selected recommendation has changed; refresh ranked candidates before offering.",
        status_code=status.HTTP_409_CONFLICT,
    )


def assignment_not_found() -> AppError:
    return AppError(
        "CAMPAIGN_ASSIGNMENT_NOT_FOUND",
        "Campaign assignment was not found",
        status_code=status.HTTP_404_NOT_FOUND,
    )


async def get_admin_assignment(
    session: AsyncSession,
    assignment_id: UUID,
) -> CampaignAssignment:
    assignment = await session.get(CampaignAssignment, assignment_id)
    if assignment is None:
        raise assignment_not_found()
    return assignment


async def get_driver_profile_for_user(session: AsyncSession, user_id: UUID) -> DriverProfile:
    driver_profile = await get_driver_profile_by_user_id(session, user_id)
    if driver_profile is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found for the current user",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return driver_profile


async def get_driver_assignment(
    session: AsyncSession,
    *,
    user_id: UUID,
    assignment_id: UUID,
) -> CampaignAssignment:
    driver_profile = await get_driver_profile_for_user(session, user_id)
    result = await session.execute(
        select(CampaignAssignment).where(
            CampaignAssignment.id == assignment_id,
            CampaignAssignment.driver_profile_id == driver_profile.id,
        )
    )
    assignment = result.scalar_one_or_none()
    if assignment is None:
        raise assignment_not_found()
    return assignment


async def list_admin_assignments(
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
    assignment_status: str | None,
    campaign_id: UUID | None,
    driver_profile_id: UUID | None,
    vehicle_id: UUID | None,
    q: str | None = None,
    oldest_first: bool = False,
    attention: str | None = None,
    scope: str | None = None,
) -> tuple[list[CampaignAssignment], int]:
    """`attention` lists Operations' job work with the predicate its count
    uses: `jobs_to_fit`, `jobs_to_start`, `inactive_car` or
    `car_approval_expired`, oldest first. `scope` narrows before paging with a
    shared job rule (REQ-359): `running` (the figures' running jobs),
    `open_offers` (the "Offers waiting" figure) or `current` (a campaign
    record's Current cars)."""
    query_now = await database_clock(session)
    due_offer = (
        (CampaignAssignment.status == CampaignAssignmentStatus.OFFERED.value)
        & CampaignAssignment.expires_at.is_not(None)
        & (CampaignAssignment.expires_at <= query_now)
    )
    filters = [~due_offer]
    if q and q.strip():
        from app.services.operator_search import operator_search

        filters.append(
            CampaignAssignment.id.in_(
                select(CampaignAssignment.id)
                .join(Campaign, CampaignAssignment.campaign_id == Campaign.id)
                .join(DriverProfile, CampaignAssignment.driver_profile_id == DriverProfile.id)
                .join(User, DriverProfile.user_id == User.id)
                .join(Vehicle, CampaignAssignment.vehicle_id == Vehicle.id)
                .where(
                    operator_search(
                        q, Campaign.name, User.full_name, User.email, Vehicle.plate_number
                    )
                )
            )
        )
    if assignment_status is not None:
        filters.append(assignment_status_expression() == assignment_status)
    if campaign_id is not None:
        filters.append(CampaignAssignment.campaign_id == campaign_id)
    if driver_profile_id is not None:
        filters.append(CampaignAssignment.driver_profile_id == driver_profile_id)
    if vehicle_id is not None:
        filters.append(CampaignAssignment.vehicle_id == vehicle_id)
    if scope is not None:
        from app.services import work_sources

        filters.append(
            {
                "running": work_sources.running_job_clause,
                "open_offers": work_sources.open_offer_clause,
                "current": work_sources.current_job_or_offer_clause,
            }[scope]()
        )
    order = (
        CampaignAssignment.accepted_at.asc()
        if oldest_first
        else CampaignAssignment.created_at.desc()
    )
    if attention is not None:
        from app.services import work_sources

        clause, order = {
            # Every first wrap has the same hours, so the late ones come first.
            "jobs_to_fit": (
                work_sources.jobs_to_fit_clause(),
                work_sources.jobs_to_fit_since().asc(),
            ),
            "jobs_to_start": (
                work_sources.jobs_to_start_clause(),
                work_sources.jobs_to_start_since().asc(),
            ),
            "inactive_car": (
                work_sources.inactive_car_clause(),
                work_sources.inactive_car_since().asc(),
            ),
            "car_approval_expired": (
                work_sources.car_approval_expired_clause(),
                work_sources.car_approval_valid_until().asc(),
            ),
        }[attention]
        filters.append(clause)

    statement = select(CampaignAssignment)
    count_statement = select(func.count()).select_from(CampaignAssignment)
    for filter_expression in filters:
        statement = statement.where(filter_expression)
        count_statement = count_statement.where(filter_expression)

    total = await session.scalar(count_statement)
    result = await session.execute(
        statement.order_by(order, CampaignAssignment.id).limit(limit).offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)


async def list_driver_assignments(
    session: AsyncSession,
    *,
    user_id: UUID,
    limit: int,
    offset: int,
    assignment_status: str | None,
) -> tuple[list[CampaignAssignment], int]:
    driver_profile = await get_driver_profile_for_user(session, user_id)
    query_now = await database_clock(session)
    due_offer = (
        (CampaignAssignment.status == CampaignAssignmentStatus.OFFERED.value)
        & CampaignAssignment.expires_at.is_not(None)
        & (CampaignAssignment.expires_at <= query_now)
    )
    filters = [CampaignAssignment.driver_profile_id == driver_profile.id, ~due_offer]
    if assignment_status is not None:
        filters.append(assignment_status_expression() == assignment_status)

    statement = select(CampaignAssignment)
    count_statement = select(func.count()).select_from(CampaignAssignment)
    for filter_expression in filters:
        statement = statement.where(filter_expression)
        count_statement = count_statement.where(filter_expression)

    total = await session.scalar(count_statement)
    result = await session.execute(
        statement.order_by(CampaignAssignment.created_at.desc(), CampaignAssignment.id)
        .limit(limit)
        .offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)


async def list_assignment_events(
    session: AsyncSession,
    assignment_id: UUID,
) -> list[CampaignActivationEvent]:
    result = await session.execute(
        select(CampaignActivationEvent)
        .where(CampaignActivationEvent.assignment_id == assignment_id)
        .order_by(CampaignActivationEvent.occurred_at, CampaignActivationEvent.id)
    )
    return list(result.scalars().all())


async def expire_assignment_if_due(
    session: AsyncSession,
    assignment: CampaignAssignment,
    *,
    now: datetime,
) -> bool:
    """Materialize one offer expiry after its campaign/row locks are held."""
    if (
        assignment.status != CampaignAssignmentStatus.OFFERED.value
        or assignment.expires_at is None
        or as_aware_utc(assignment.expires_at) > now
    ):
        return False
    previous_status = assignment.status
    assignment.status = CampaignAssignmentStatus.EXPIRED.value
    assignment.expired_at = now
    await session.flush()
    await create_activation_event(
        session,
        assignment=assignment,
        actor_user_id=None,
        event_type=CampaignActivationEventType.EXPIRED,
        previous_status=previous_status,
        metadata={"reason": "offer_expired"},
        occurred_at=now,
    )
    return True


async def expire_assignment_offer(
    session: AsyncSession,
    assignment_id: UUID,
) -> bool:
    """Lock and lazily expire one offer using the shared campaign authority."""
    campaign_id = await session.scalar(
        select(CampaignAssignment.campaign_id).where(CampaignAssignment.id == assignment_id)
    )
    if campaign_id is None:
        return False
    await acquire_campaign_terms_lock(session, campaign_id)
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == campaign_id).with_for_update()
    )
    if campaign is None:
        return False
    assignment = await session.scalar(
        select(CampaignAssignment).where(CampaignAssignment.id == assignment_id).with_for_update()
    )
    if assignment is None:
        return False
    now = await database_clock(session)
    return await expire_assignment_if_due(session, assignment, now=now)


async def due_assignment_offer_ids(
    session: AsyncSession,
    *,
    limit: int = 100,
) -> list[UUID]:
    """Due offers in deterministic campaign/assignment order."""
    now = await database_clock(session)
    ids = (
        (
            await session.execute(
                select(CampaignAssignment.id)
                .where(
                    CampaignAssignment.status == CampaignAssignmentStatus.OFFERED.value,
                    CampaignAssignment.expires_at.is_not(None),
                    CampaignAssignment.expires_at <= now,
                )
                .order_by(CampaignAssignment.campaign_id, CampaignAssignment.id)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    return list(ids)


async def expire_due_assignment_offers(
    session: AsyncSession,
    *,
    limit: int = 100,
) -> int:
    """Idempotently sweep due offers in deterministic campaign/assignment order."""
    ids = await due_assignment_offer_ids(session, limit=limit)
    expired = 0
    for assignment_id in ids:
        if await expire_assignment_offer(session, assignment_id):
            expired += 1
    return expired


def frozen_zone_geometry_hash(rows: list[tuple]) -> str:
    """Deterministic hash of a frozen zone set's sorted (id, geometry) pairs."""
    canonical_rows = sorted((str(row[0]), str(row[1])) for row in rows)
    return hashlib.sha256(
        json.dumps(canonical_rows, separators=(",", ":"), ensure_ascii=True).encode()
    ).hexdigest()


def canonical_offer_terms_sha256(terms: dict) -> str:
    encoded = json.dumps(
        terms,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    )
    return hashlib.sha256(encoded.encode()).hexdigest()


def _creative_content_identity(creative: CampaignCreative) -> dict[str, object]:
    if not creative.checksum or not creative.checksum.strip():
        raise AppError(
            "CREATIVE_CONTENT_IDENTITY_REQUIRED",
            "A ready creative must include a content checksum before offering",
            status_code=status.HTTP_409_CONFLICT,
        )
    if creative.updated_at is None:
        raise AppError(
            "CREATIVE_VERSION_REQUIRED",
            "A ready creative must include a persisted version before offering",
            status_code=status.HTTP_409_CONFLICT,
        )
    content = {
        "checksum": creative.checksum.strip(),
        "stored_file_id": str(creative.stored_file_id),
        "mime_type": creative.mime_type,
        "width_px": creative.width_px,
        "height_px": creative.height_px,
        "duration_seconds": creative.duration_seconds,
    }
    content["content_sha256"] = canonical_offer_terms_sha256(content)
    return content


def _creative_snapshot(creative: CampaignCreative) -> dict[str, object]:
    content = _creative_content_identity(creative)
    return {
        "id": str(creative.id),
        "name": creative.name,
        "creative_type": creative.creative_type,
        "placement": creative.placement,
        "checksum": creative.checksum.strip() if creative.checksum else None,
        "version": as_aware_utc(creative.updated_at).isoformat()
        if creative.updated_at is not None
        else None,
        "content_identity": content,
        "metadata": creative.creative_metadata or {},
    }


def _valid_frozen_currency(value: object) -> bool:
    return bool(
        isinstance(value, str)
        and len(value) == 3
        and value.isascii()
        and value.isalpha()
        and value == value.upper()
    )


def _frozen_areas_complete(service_area: dict) -> bool:
    areas = service_area.get("areas")
    return (
        isinstance(areas, list)
        and bool(areas)
        and all(isinstance(item, dict) and item.get("id") and item.get("name") for item in areas)
    )


def _offer_terms_complete(  # noqa: C901
    terms: dict | None, terms_sha256: str | None, *, areas_required: bool = True
) -> bool:
    """Whether these are whole, unchanged offer terms. The driver's areas are needed to
    make, accept and start a job; only reading a job's artwork goes without them."""
    if terms is None or terms_sha256 is None:
        return False
    required = {
        "offer_terms_version",
        "currency",
        "campaign_window_start_at",
        "campaign_window_end_at",
        "service_area",
        "branding",
        "creative",
        "payout",
        "zones",
        "eligibility",
    }
    if not isinstance(terms, dict) or not required.issubset(terms):
        return False
    if canonical_offer_terms_sha256(terms) != terms_sha256:
        return False
    if terms.get("offer_terms_version") != OFFER_TERMS_VERSION:
        return False
    currency = terms.get("currency")
    if not _valid_frozen_currency(currency):
        return False
    service_area = terms.get("service_area")
    branding = terms.get("branding")
    if (
        not isinstance(service_area, dict)
        or (areas_required and not _frozen_areas_complete(service_area))
        or not isinstance(branding, dict)
        or not branding.get("campaign_id")
        or not branding.get("organization_id")
        or not branding.get("version")
    ):
        return False
    try:
        window_start = datetime.fromisoformat(str(terms["campaign_window_start_at"]))
        window_end = datetime.fromisoformat(str(terms["campaign_window_end_at"]))
        if as_aware_utc(window_start) >= as_aware_utc(window_end):
            return False
    except (TypeError, ValueError):
        return False
    payout = terms.get("payout")
    if not isinstance(payout, dict):
        return False
    payout_currency = payout.get("currency")
    if (
        payout.get("formula_version") != PAYOUT_V5
        or not payout.get("revision_id")
        or not payout.get("payout_rule_id")
        or not payout.get("effective_from")
        or not isinstance(payout.get("eligibility_params"), dict)
        or (
            "currency" in payout
            and (not _valid_frozen_currency(payout_currency) or payout_currency != currency)
        )
    ):
        return False
    try:
        UUID(str(payout["revision_id"]))
        UUID(str(payout["payout_rule_id"]))
    except (KeyError, TypeError, ValueError):
        return False
    if _frozen_weekly_amount(payout) is None:
        return False
    zones = terms.get("zones")
    if not isinstance(zones, dict) or zones.get("semantics") != ZONE_SEMANTICS:
        return False

    def valid_zone_rows(value: object, *, required_rows: bool) -> bool:
        if not isinstance(value, list) or (required_rows and not value):
            return False
        return all(
            isinstance(row, dict)
            and str(row.get("id", "")).strip()
            and str(row.get("wkt", "")).strip()
            and str(row.get("wkt")) != "None"
            for row in value
        )

    if not valid_zone_rows(zones.get("target"), required_rows=True):
        return False
    if not valid_zone_rows(zones.get("premium"), required_rows=True):
        return False
    if not valid_zone_rows(zones.get("exclusion"), required_rows=False):
        return False
    creative = terms.get("creative")
    if not isinstance(creative, dict):
        return False
    content_identity = creative.get("content_identity")
    if (
        not creative.get("id")
        or not creative.get("checksum")
        or not creative.get("version")
        or not isinstance(content_identity, dict)
        or content_identity.get("checksum") != creative.get("checksum")
        or not content_identity.get("content_sha256")
    ):
        return False
    eligibility = terms.get("eligibility")
    return bool(
        isinstance(eligibility, dict)
        and eligibility.get("stationary_policy_marker") == STATIONARY_POLICY_D39
    )


def _frozen_weekly_amount(payout: dict) -> Decimal | None:
    try:
        amount = Decimal(str(payout["weekly_amount_naira"]))
    except (KeyError, ArithmeticError):
        return None
    return amount if amount.is_finite() and amount > 0 else None


async def build_offer_terms(
    session: AsyncSession,
    *,
    campaign: Campaign,
    driver_profile: DriverProfile,
    now: datetime,
    creative_id: UUID,
    settings: Settings,
) -> tuple[dict, str]:
    """Freeze the exact terms displayed to the driver before an offer exists."""
    creative = await session.scalar(
        select(CampaignCreative)
        .where(CampaignCreative.id == creative_id, CampaignCreative.campaign_id == campaign.id)
        .with_for_update()
    )
    if creative is None or creative.status != CreativeStatus.APPROVED.value:
        raise AppError(
            "APPROVED_CAMPAIGN_CREATIVE_REQUIRED",
            "A currently approved campaign creative must be selected for an offer",
            status_code=status.HTTP_409_CONFLICT,
        )
    # The artwork list's own rule (REQ-358 A6): approved and bound to its clean file.
    if not await creative_offerable(session, creative.id):
        raise AppError(
            "MANAGED_CLEAN_CREATIVE_REQUIRED",
            "An approved creative must remain bound to its clean managed file before offering",
            status_code=status.HTTP_409_CONFLICT,
        )
    if campaign.start_at is None or campaign.end_at is None:
        raise AppError(
            "COMPLETE_CAMPAIGN_WINDOW_REQUIRED",
            "A complete campaign window is required before offering",
            status_code=status.HTTP_409_CONFLICT,
        )
    if not driver_profile.usual_areas:
        raise AppError(
            "DRIVER_SERVICE_AREA_REQUIRED",
            "Add where the driver usually drives before sending a job offer",
            status_code=status.HTTP_409_CONFLICT,
        )
    creative_snapshot = _creative_snapshot(creative)
    revision = await session.scalar(
        select(CampaignPayoutRuleRevision)
        .where(
            CampaignPayoutRuleRevision.campaign_id == campaign.id,
            CampaignPayoutRuleRevision.effective_from <= now,
        )
        .order_by(CampaignPayoutRuleRevision.effective_from.desc())
        .limit(1)
        .with_for_update()
    )
    if (
        revision is None
        or not _valid_frozen_currency(revision.currency)
        or revision.currency != campaign.currency
    ):
        raise AppError(
            "FROZEN_PAYOUT_TERMS_REQUIRED",
            "A weekly pay amount is required before offering",
            status_code=status.HTTP_409_CONFLICT,
        )
    geom = func.ST_AsText(CampaignZone.geom)
    rows = (
        await session.execute(
            select(CampaignZone.id, CampaignZone.zone_type, CampaignZone.name, geom)
            .where(CampaignZone.campaign_id == campaign.id)
            .order_by(CampaignZone.zone_type, CampaignZone.id)
            .with_for_update()
        )
    ).all()
    targets = [row for row in rows if row[1] == CampaignZoneType.TARGET.value]
    exclusions = [row for row in rows if row[1] == CampaignZoneType.EXCLUSION.value]
    if not targets:
        raise AppError(
            "TARGET_AREA_REQUIRED",
            "A target service area is required before offering",
            status_code=status.HTTP_409_CONFLICT,
        )
    target_rows = [{"id": str(row[0]), "name": row[2], "wkt": str(row[3])} for row in targets]
    exclusion_rows = [{"id": str(row[0]), "name": row[2], "wkt": str(row[3])} for row in exclusions]
    if any(not row["wkt"] or row["wkt"] == "None" for row in target_rows + exclusion_rows):
        raise AppError(
            "CAMPAIGN_ZONE_GEOMETRY_REQUIRED",
            "All offered service-area zones must have geometry",
            status_code=status.HTTP_409_CONFLICT,
        )
    payout_terms: dict[str, object] = {
        "currency": revision.currency,
        "revision_id": str(revision.id),
        "payout_rule_id": str(revision.payout_rule_id),
        "revision_number": revision.revision_number,
        "effective_from": as_aware_utc(revision.effective_from).isoformat(),
        "formula_version": revision.formula_version,
        "weekly_amount_naira": str(revision.weekly_amount_naira),
        "eligibility_params": revision.eligibility_params or {},
    }
    terms = {
        "offer_terms_version": OFFER_TERMS_VERSION,
        "currency": revision.currency,
        "campaign_window_start_at": as_aware_utc(campaign.start_at).isoformat(),
        "campaign_window_end_at": as_aware_utc(campaign.end_at).isoformat(),
        "service_area": {
            "areas": [
                {"id": area.value, "name": area.label}
                for area in map(District, driver_profile.usual_areas)
            ],
            "country_code": driver_profile.country_code.upper()
            if driver_profile.country_code
            else None,
        },
        "branding": {
            "campaign_id": str(campaign.id),
            "organization_id": str(campaign.organization_id),
            "campaign_name": campaign.name,
            "brand_name": (campaign.campaign_metadata or {}).get("brand_name")
            or (campaign.campaign_metadata or {}).get("brand"),
            "version": as_aware_utc(campaign.updated_at).isoformat()
            if campaign.updated_at is not None
            else None,
        },
        "creative": creative_snapshot,
        "payout": payout_terms,
        "zones": {
            "semantics": ZONE_SEMANTICS,
            "target": target_rows,
            "premium": target_rows,
            "exclusion": exclusion_rows,
        },
        # The detector policy marker is part of the offer evidence, while the
        # numeric classifier snapshot records the complete binding shape. The
        # binding carries the same marker in its dedicated column.
        "eligibility": {
            **resolved_eligibility_snapshot(revision.eligibility_params),
            "stationary_policy_marker": STATIONARY_POLICY_D39,
        },
    }
    if not terms["branding"]["version"]:
        raise AppError(
            "CAMPAIGN_VERSION_REQUIRED",
            "A campaign version is required before offering",
            status_code=status.HTTP_409_CONFLICT,
        )
    return terms, canonical_offer_terms_sha256(terms)


def resolved_eligibility_snapshot(overlay: dict | None) -> dict:
    """Freeze every classifier value effective at acceptance.

    Values retain the former fixed defaults; the pay revision fixes the D39
    stop window for later acceptances.
    """
    overlay = overlay or {}

    def value(key: str, fallback: float) -> float:
        return float(overlay.get(key, fallback))

    return {
        "stationary_radius_m": value(
            "stationary_radius_m", ELIGIBILITY_DEFAULTS["stationary_radius_m"]
        ),
        "stationary_window_seconds": int(
            value(
                "stationary_window_min",
                ELIGIBILITY_DEFAULTS["stationary_window_min"],
            )
            * 60
        ),
        "max_accuracy_m": value("max_accuracy_m", ELIGIBILITY_DEFAULTS["max_accuracy_m"]),
        "teleport_kmh": value("teleport_kmh", ELIGIBILITY_DEFAULTS["teleport_kmh"]),
        "max_ping_gap_seconds": int(
            value(
                "max_ping_gap_seconds",
                ELIGIBILITY_DEFAULTS["max_ping_gap_seconds"],
            )
        ),
    }


async def create_rule_binding_for_accept(
    session: AsyncSession,
    *,
    assignment: CampaignAssignment,
    fleet_id: UUID | None,
    now: datetime,
) -> AssignmentRuleBinding | None:
    """Freeze the job's terms from the accepted offer alone, and who its pay belongs
    to from the driver's fleet at acceptance (D235).
    """
    terms = assignment.offer_terms
    if not _offer_terms_complete(terms, assignment.offer_terms_sha256):
        raise AppError(
            "FROZEN_OFFER_TERMS_REQUIRED",
            "A complete frozen offer is required before acceptance",
            status_code=status.HTTP_409_CONFLICT,
        )
    payout = terms["payout"]
    zones = terms["zones"]
    premium_zone_rows = [(row["id"], row["wkt"]) for row in zones["premium"]]
    exclusion_zone_rows = [(row["id"], row["wkt"]) for row in zones["exclusion"]]
    try:
        window_start = datetime.fromisoformat(terms["campaign_window_start_at"])
        window_end = datetime.fromisoformat(terms["campaign_window_end_at"])
        revision_id = UUID(payout["revision_id"])
        weekly_amount = Decimal(payout["weekly_amount_naira"])
        currency = payout["currency"] if "currency" in payout else terms["currency"]
    except (KeyError, TypeError, ValueError, ArithmeticError) as exc:
        raise AppError(
            "FROZEN_OFFER_TERMS_REQUIRED",
            "The accepted offer snapshot is malformed",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    if as_aware_utc(window_start) >= as_aware_utc(window_end):
        raise AppError(
            "FROZEN_OFFER_TERMS_REQUIRED",
            "The accepted offer has an invalid campaign window",
            status_code=status.HTTP_409_CONFLICT,
        )
    if not premium_zone_rows:
        raise AppError(
            "FROZEN_OFFER_TERMS_REQUIRED",
            "The accepted offer has no premium service area",
            status_code=status.HTTP_409_CONFLICT,
        )
    revision = await session.scalar(
        select(CampaignPayoutRuleRevision)
        .where(
            CampaignPayoutRuleRevision.id == revision_id,
            CampaignPayoutRuleRevision.campaign_id == assignment.campaign_id,
        )
        .with_for_update()
    )
    if (
        revision is None
        or revision.currency != currency
        or str(revision.payout_rule_id) != payout["payout_rule_id"]
    ):
        raise AppError(
            "FROZEN_OFFER_TERMS_REQUIRED",
            "The accepted offer currency disagrees with its frozen payout revision",
            status_code=status.HTTP_409_CONFLICT,
        )
    resolved_eligibility = dict(terms["eligibility"])
    resolved_eligibility.pop("stationary_policy_marker", None)
    binding = AssignmentRuleBinding(
        assignment_id=assignment.id,
        revision_id=revision_id,
        fleet_id=fleet_id,
        currency=currency,
        weekly_amount_naira=weekly_amount,
        eligibility_params=payout["eligibility_params"],
        resolved_eligibility_params=resolved_eligibility,
        formula_version=payout["formula_version"],
        premium_zone_ids=[str(row[0]) for row in premium_zone_rows],
        premium_zone_geometry_hash=frozen_zone_geometry_hash(premium_zone_rows),
        premium_zone_geometry_wkts=[str(row[1]) for row in premium_zone_rows],
        exclusion_zone_ids=[str(row[0]) for row in exclusion_zone_rows],
        exclusion_zone_geometry_hash=frozen_zone_geometry_hash(exclusion_zone_rows),
        exclusion_zone_geometry_wkts=[str(row[1]) for row in exclusion_zone_rows],
        stationary_policy_marker=STATIONARY_POLICY_D39,
        campaign_window_start_at=window_start,
        campaign_window_end_at=window_end,
        campaign_window_frozen=True,
        offer_terms_sha256=assignment.offer_terms_sha256,
        bound_at=now,
    )
    session.add(binding)
    await session.flush()
    return binding


async def accept_driver_assignment(  # noqa: C901
    session: AsyncSession,
    *,
    user_id: UUID,
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
    settings: Settings,
) -> CampaignAssignment:
    driver_profile = await get_driver_profile_for_user(session, user_id)
    campaign_id = await session.scalar(
        select(CampaignAssignment.campaign_id).where(
            CampaignAssignment.id == assignment_id,
            CampaignAssignment.driver_profile_id == driver_profile.id,
        )
    )
    if campaign_id is None:
        raise assignment_not_found()
    # One campaign-scoped authority boundary: publication and acceptance
    # cannot observe different clocks or interleave their revision reads.
    await acquire_campaign_terms_lock(session, campaign_id)
    vehicle_id = await session.scalar(
        select(CampaignAssignment.vehicle_id).where(
            CampaignAssignment.id == assignment_id,
            CampaignAssignment.driver_profile_id == driver_profile.id,
        )
    )
    if vehicle_id is None:
        raise assignment_not_found()
    # The driver's login before the eligibility lock, as in a document review.
    await session.execute(
        select(User.id).where(User.id == user_id).with_for_update(read=True, key_share=True)
    )
    await acquire_work_eligibility_lock(
        session,
        driver_profile_id=driver_profile.id,
        vehicle_id=vehicle_id,
    )
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == campaign_id).with_for_update()
    )
    if campaign is None:
        raise assignment_not_found()
    # PR2: lock the assignment row BEFORE the status check so a concurrent
    # accept serializes here — the loser re-reads ACCEPTED and gets the
    # existing deterministic 400, and the binding insert below can never hit
    # uq(assignment_id) from a live race.
    assignment = await session.scalar(
        select(CampaignAssignment)
        .where(
            CampaignAssignment.id == assignment_id,
            CampaignAssignment.driver_profile_id == driver_profile.id,
        )
        .with_for_update()
    )
    if assignment is None:
        raise assignment_not_found()
    driver_profile = await session.scalar(
        select(DriverProfile)
        .where(DriverProfile.id == assignment.driver_profile_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    vehicle = await session.scalar(
        select(Vehicle).where(Vehicle.id == assignment.vehicle_id).with_for_update()
    )
    if driver_profile is None or vehicle is None:
        raise assignment_not_found()
    now = await database_clock(session)
    if assignment.status == CampaignAssignmentStatus.ACCEPTED.value:
        return assignment
    if assignment.status in {
        CampaignAssignmentStatus.DECLINED.value,
        CampaignAssignmentStatus.EXPIRED.value,
    }:
        raise AppError(
            "ASSIGNMENT_DECISION_CONFLICT",
            "This assignment already has a different terminal decision",
            status_code=status.HTTP_409_CONFLICT,
        )
    if await expire_assignment_if_due(session, assignment, now=now):
        raise OfferExpiredError("The assignment offer expired before it could be accepted")
    if assignment.status == CampaignAssignmentStatus.OFFERED.value:
        ensure_campaign_acceptable(campaign, now)
    if assignment.status != CampaignAssignmentStatus.OFFERED.value:
        raise AppError(
            "INVALID_ASSIGNMENT_TRANSITION",
            "Only offered assignments can be accepted",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    ensure_active_driver_profile(driver_profile)
    ensure_active_vehicle(vehicle)
    ensure_vehicle_belongs_to_driver(vehicle, driver_profile)
    await ensure_current_driver_vehicle_eligibility(
        session,
        driver_profile=driver_profile,
        vehicle=vehicle,
        now=now,
        lock=True,
    )
    previous_status = assignment.status
    assignment.status = CampaignAssignmentStatus.ACCEPTED.value
    assignment.accepted_at = now
    await session.flush()
    binding = await create_rule_binding_for_accept(
        session,
        assignment=assignment,
        fleet_id=driver_profile.fleet_id,
        now=now,
    )
    if binding is None:
        raise AppError(
            "FROZEN_PAYOUT_BINDING_REQUIRED",
            "Accepted frozen payout terms are required before acceptance",
            status_code=status.HTTP_409_CONFLICT,
        )
    assert binding.campaign_window_start_at is not None
    assert binding.campaign_window_end_at is not None
    # The offer's own dates. Serialized by the vehicle row lock and work-eligibility
    # lock taken above.
    await ensure_vehicle_free(
        session,
        vehicle_id=vehicle.id,
        assignment_id=assignment.id,
        start_at=binding.campaign_window_start_at,
        end_at=binding.campaign_window_end_at,
    )
    await ensure_weekly_amount_matches_other_jobs(
        session,
        driver_profile_id=assignment.driver_profile_id,
        assignment_id=assignment.id,
        weekly_amount=binding.weekly_amount_naira,
        window_start_at=binding.campaign_window_start_at,
        window_end_at=binding.campaign_window_end_at,
        now=now,
    )
    await create_activation_event(
        session,
        assignment=assignment,
        actor_user_id=user_id,
        event_type=CampaignActivationEventType.ACCEPTED,
        previous_status=previous_status,
        metadata=payload.metadata,
        occurred_at=now,
    )
    await create_audit_event(
        session,
        actor_user_id=user_id,
        action="driver.campaign_assignment.accepted",
        entity_type="campaign_assignment",
        entity_id=str(assignment.id),
        metadata={"campaign_id": str(assignment.campaign_id)},
    )
    from app.models.notification import NotificationType
    from app.services.assignment_extensions import carry_on_accepted_job
    from app.services.notifications import create_driver_business_notification

    await create_driver_business_notification(
        session,
        driver_profile_id=assignment.driver_profile_id,
        type_key=NotificationType.ASSIGNMENT_ACCEPTED,
        event_key=f"assignment:accepted:v1:{assignment.id}",
        payload={
            "assignment_id": str(assignment.id),
            "campaign_id": str(assignment.campaign_id),
        },
    )
    await carry_on_accepted_job(
        session, job=assignment, campaign=campaign, actor_user_id=user_id, now=now
    )
    from app.services.design_changes import tell_driver_of_new_design
    from app.services.money_notices import tell_finance_of_a_low_limit

    await tell_finance_of_a_low_limit(session, campaign_id=campaign.id)
    await tell_driver_of_new_design(session, assignment)
    await session.refresh(assignment)
    return assignment


async def decline_driver_assignment(
    session: AsyncSession,
    *,
    user_id: UUID,
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
) -> CampaignAssignment:
    driver_profile = await get_driver_profile_for_user(session, user_id)
    campaign_id = await session.scalar(
        select(CampaignAssignment.campaign_id).where(
            CampaignAssignment.id == assignment_id,
            CampaignAssignment.driver_profile_id == driver_profile.id,
        )
    )
    if campaign_id is None:
        raise assignment_not_found()
    await acquire_campaign_terms_lock(session, campaign_id)
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == campaign_id).with_for_update()
    )
    if campaign is None:
        raise assignment_not_found()
    assignment = await session.scalar(
        select(CampaignAssignment)
        .where(
            CampaignAssignment.id == assignment_id,
            CampaignAssignment.driver_profile_id == driver_profile.id,
        )
        .with_for_update()
    )
    if assignment is None:
        raise assignment_not_found()
    now = await database_clock(session)
    if assignment.status == CampaignAssignmentStatus.DECLINED.value:
        return assignment
    if assignment.status in {
        CampaignAssignmentStatus.ACCEPTED.value,
        CampaignAssignmentStatus.EXPIRED.value,
    }:
        raise AppError(
            "ASSIGNMENT_DECISION_CONFLICT",
            "This assignment already has a different terminal decision",
            status_code=status.HTTP_409_CONFLICT,
        )
    if await expire_assignment_if_due(session, assignment, now=now):
        raise OfferExpiredError("The assignment offer expired before it could be declined")
    if assignment.status != CampaignAssignmentStatus.OFFERED.value:
        raise AppError(
            "INVALID_ASSIGNMENT_TRANSITION",
            "Only offered assignments can be declined",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    ensure_campaign_acceptable(campaign, now)
    assignment.status = CampaignAssignmentStatus.DECLINED.value
    assignment.declined_at = now
    await create_activation_event(
        session,
        assignment=assignment,
        actor_user_id=user_id,
        event_type=CampaignActivationEventType.DECLINED,
        previous_status=CampaignAssignmentStatus.OFFERED.value,
        metadata=payload.metadata,
        occurred_at=now,
    )
    await create_audit_event(
        session,
        actor_user_id=user_id,
        action="driver.campaign_assignment.declined",
        entity_type="campaign_assignment",
        entity_id=str(assignment.id),
        metadata={"campaign_id": str(assignment.campaign_id)},
    )
    await session.refresh(assignment)
    return assignment


async def activate_admin_assignment(
    session: AsyncSession,
    *,
    admin_user_id: UUID,
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
    capability: Capability,
    settings: Settings | None = None,
    advisory_only: bool = False,
) -> CampaignAssignment:
    """Activate an accepted job; `capability` is the caller's authority.

    Operations activates directly (assignments.manage); Compliance's
    installation approval activates it (installation.review, D116); the
    readiness read runs it advisory only (staff.read).
    """
    assignment = await _activate_assignment(
        session,
        actor=_ActivationActor(admin_user_id, capability),
        assignment_id=assignment_id,
        payload=payload,
        settings=settings,
        advisory_only=advisory_only,
    )
    assert assignment is not None  # only the system start skips
    return assignment


async def start_ready_assignment(
    session: AsyncSession, *, assignment_id: UUID, settings: Settings | None = None
) -> CampaignAssignment | None:
    """The automatic start (REQ-346 round 2, amends D116): the whole staff
    activation transaction, with no staff actor. Every eligibility, production,
    funding and exclusivity check applies; a refusal raises and the caller rolls
    the attempt back, leaving no reservation. A job no longer accepted (a staff
    activation won the race) is skipped and None returned. Not routed: only
    the worker sweep calls it."""
    return await _activate_assignment(
        session,
        actor=None,
        assignment_id=assignment_id,
        payload=CampaignAssignmentTransition(),
        settings=settings,
        advisory_only=False,
    )


@dataclass(frozen=True)
class _ActivationActor:
    user_id: UUID
    capability: Capability


async def _activate_assignment(  # noqa: C901
    session: AsyncSession,
    *,
    actor: _ActivationActor | None,
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
    settings: Settings | None,
    advisory_only: bool,
) -> CampaignAssignment | None:
    """One activation transaction for staff (`actor`) and the system (None)."""
    settings = settings or get_settings()
    actor_user_id = actor.user_id if actor is not None else None
    campaign_id = await session.scalar(
        select(CampaignAssignment.campaign_id).where(CampaignAssignment.id == assignment_id)
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    if actor is not None:
        await require_active_admin(session, actor.user_id, capability=actor.capability)
    if campaign_id is None:
        raise assignment_not_found()
    eligibility_row = (
        await session.execute(
            select(
                CampaignAssignment.driver_profile_id,
                CampaignAssignment.vehicle_id,
            ).where(CampaignAssignment.id == assignment_id)
        )
    ).one_or_none()
    if eligibility_row is None:
        raise assignment_not_found()
    # The driver's login is held (shared) before the eligibility lock, the
    # order offers use: a login suspended after acceptance cannot start a job.
    driver_login = await session.scalar(
        select(User)
        .join(DriverProfile, DriverProfile.user_id == User.id)
        .where(DriverProfile.id == eligibility_row[0])
        .with_for_update(read=True, of=User)
        .execution_options(populate_existing=True)
    )
    await acquire_work_eligibility_lock(
        session,
        driver_profile_id=eligibility_row[0],
        vehicle_id=eligibility_row[1],
    )
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == campaign_id).with_for_update()
    )
    if campaign is None:
        raise assignment_not_found()
    assignment = await session.scalar(
        select(CampaignAssignment).where(CampaignAssignment.id == assignment_id).with_for_update()
    )
    assert assignment is not None
    if actor is None and assignment.status != CampaignAssignmentStatus.ACCEPTED.value:
        return None
    if assignment.status not in {
        CampaignAssignmentStatus.ACCEPTED.value,
        CampaignAssignmentStatus.ACTIVE.value,
    }:
        raise AppError(
            "INVALID_ASSIGNMENT_TRANSITION",
            "Only accepted or active assignments can be activated",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if advisory_only and assignment.status == CampaignAssignmentStatus.ACTIVE.value:
        raise AppError(
            "ASSIGNMENT_ALREADY_ACTIVE",
            "This assignment is already active. No activation is needed.",
            status_code=status.HTTP_409_CONFLICT,
        )
    driver_profile = await session.scalar(
        select(DriverProfile)
        .where(DriverProfile.id == assignment.driver_profile_id)
        .with_for_update()
    )
    vehicle = await session.scalar(
        select(Vehicle).where(Vehicle.id == assignment.vehicle_id).with_for_update()
    )
    if driver_profile is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    if vehicle is None:
        raise AppError(
            "VEHICLE_NOT_FOUND",
            "Vehicle was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    now = await database_clock(session)
    ensure_campaign_activatable(campaign, now)
    ensure_active_driver_profile(driver_profile)
    ensure_active_driver_login(driver_login)
    ensure_active_vehicle(vehicle)
    ensure_vehicle_belongs_to_driver(vehicle, driver_profile)
    await ensure_current_driver_vehicle_eligibility(
        session,
        driver_profile=driver_profile,
        vehicle=vehicle,
        now=now,
        lock=True,
    )
    campaign_review = await ensure_campaign_review_approved(session, campaign.id)
    if not _offer_terms_complete(assignment.offer_terms, assignment.offer_terms_sha256):
        raise AppError(
            "FROZEN_OFFER_TERMS_REQUIRED",
            "A complete frozen offer is required before activation",
            status_code=status.HTTP_409_CONFLICT,
        )
    assert assignment.offer_terms is not None
    creative_data = assignment.offer_terms["creative"]
    try:
        creative_id = UUID(str(creative_data["id"]))
    except (KeyError, TypeError, ValueError) as exc:
        raise AppError(
            "FROZEN_OFFER_TERMS_REQUIRED",
            "The accepted offer does not identify a creative",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    creative = await session.scalar(
        select(CampaignCreative)
        .where(CampaignCreative.id == creative_id, CampaignCreative.campaign_id == campaign.id)
        .with_for_update()
    )
    if creative is None or creative.status != CreativeStatus.APPROVED.value:
        raise AppError(
            "APPROVED_CAMPAIGN_CREATIVE_REQUIRED",
            "The selected campaign creative is no longer approved",
            status_code=status.HTTP_409_CONFLICT,
        )
    try:
        current_creative = _creative_snapshot(creative)
    except AppError as exc:
        raise AppError(
            "APPROVED_CAMPAIGN_CREATIVE_REQUIRED",
            "The selected campaign creative has incomplete content identity",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    if current_creative != creative_data:
        raise AppError(
            "OFFER_CREATIVE_CHANGED",
            "The selected campaign creative changed after the offer was accepted",
            status_code=status.HTTP_409_CONFLICT,
        )
    binding = await session.scalar(
        select(AssignmentRuleBinding)
        .where(AssignmentRuleBinding.assignment_id == assignment.id)
        .with_for_update()
    )
    if binding is None:
        raise AppError(
            "FROZEN_PAYOUT_BINDING_REQUIRED",
            "Accepted frozen payout terms are required before activation",
            status_code=status.HTTP_409_CONFLICT,
        )
    if (
        binding.offer_terms_sha256 != assignment.offer_terms_sha256
        or not binding.campaign_window_frozen
        or binding.campaign_window_start_at is None
        or binding.campaign_window_end_at is None
    ):
        raise AppError(
            "FROZEN_PAYOUT_BINDING_REQUIRED",
            "The payout binding is not linked to the accepted offer evidence",
            status_code=status.HTTP_409_CONFLICT,
        )
    await ensure_job_not_ended(session, assignment.id, now=now)
    if assignment.status == CampaignAssignmentStatus.ACCEPTED.value:
        await ensure_weekly_amount_matches_other_jobs(
            session,
            driver_profile_id=assignment.driver_profile_id,
            assignment_id=assignment.id,
            weekly_amount=binding.weekly_amount_naira,
            window_start_at=binding.campaign_window_start_at,
            window_end_at=await job_end_at(session, binding) or binding.campaign_window_end_at,
            now=now,
        )
    authorization = await assert_campaign_production_authorized(session, campaign_id=campaign.id)
    if advisory_only:
        from app.services.billing.authority import assignment_liability_readiness

        readiness = await assignment_liability_readiness(session, assignment_id=assignment.id)
        if not readiness.eligible:
            raise AppError(
                "ASSIGNMENT_FUNDING_REQUIRED",
                readiness.reason or "Current funding does not cover this assignment",
                status_code=status.HTTP_409_CONFLICT,
            )
        reservation = None
    elif assignment.status == CampaignAssignmentStatus.ACTIVE.value:
        reservation = await session.scalar(
            select(CampaignLiabilityReservation)
            .where(CampaignLiabilityReservation.assignment_id == assignment.id)
            .with_for_update()
        )
        if reservation is None:
            reservation = await _reserve_for_activation(session, assignment.id, actor)
    else:
        reservation = await _reserve_for_activation(session, assignment.id, actor)
    if reservation is None and not advisory_only:
        raise AppError(
            "ASSIGNMENT_FUNDING_REQUIRED",
            "Campaign funding must reserve this assignment before activation",
            status_code=status.HTTP_409_CONFLICT,
        )
    if reservation is not None and reservation.status != "reserved":
        raise AppError(
            "ASSIGNMENT_FUNDING_REQUIRED",
            "Campaign funding must reserve this assignment before activation",
            status_code=status.HTTP_409_CONFLICT,
        )
    if not advisory_only:
        await assert_new_work_authorized(
            session, campaign_id=campaign.id, assignment_id=assignment.id
        )
    evidence = await ensure_current_approved_installation_evidence(
        session,
        assignment=assignment,
        settings=settings,
        now=now,
        lock=True,
    )
    # The photos may show the design that replaced the offered one.
    creative_review = await session.scalar(
        select(CreativeReviewEvent)
        .join(CampaignCreative, CampaignCreative.id == CreativeReviewEvent.creative_id)
        .where(
            CampaignCreative.id == evidence.creative_id,
            CampaignCreative.status == CreativeStatus.APPROVED.value,
            CreativeReviewEvent.new_status == CreativeStatus.APPROVED.value,
        )
        .order_by(CreativeReviewEvent.created_at.desc(), CreativeReviewEvent.id.desc())
        .limit(1)
        .with_for_update()
    )
    if creative_review is None and evidence.creative_id != creative.id:
        raise AppError(
            "APPROVED_CAMPAIGN_CREATIVE_REQUIRED",
            "The design in the installation photos is not approved",
            status_code=status.HTTP_409_CONFLICT,
        )
    if assignment.status == CampaignAssignmentStatus.ACTIVE.value:
        await ensure_current_activation_snapshot(session, assignment=assignment, lock=True)
        return assignment

    await ensure_no_other_active_assignment_for_vehicle(
        session,
        vehicle_id=assignment.vehicle_id,
        assignment_id=assignment.id,
    )
    await ensure_no_other_active_assignment_for_driver(
        session,
        driver_profile_id=assignment.driver_profile_id,
        assignment_id=assignment.id,
    )
    if advisory_only:
        return assignment
    production_start = await activation_production_start(
        session,
        campaign_id=campaign.id,
    )
    previous_status = assignment.status
    activate_campaign = campaign.status == CampaignStatus.APPROVED.value
    assignment.status = CampaignAssignmentStatus.ACTIVE.value
    assignment.activated_at = now
    if activate_campaign:
        campaign.status = CampaignStatus.ACTIVE.value
    snapshot: dict[str, object] = {
        "version": ACTIVATION_SNAPSHOT_VERSION,
        "assignment_id": str(assignment.id),
        "campaign_id": str(campaign.id),
        "driver_profile_id": str(driver_profile.id),
        "vehicle_id": str(vehicle.id),
        "offer_terms_sha256": assignment.offer_terms_sha256,
        "campaign_review_event_id": str(campaign_review.id),
        "creative_id": str(evidence.creative_id),
        "creative_review_event_id": (
            str(creative_review.id) if creative_review is not None else None
        ),
        "assignment_rule_binding_id": str(binding.id),
        "liability_reservation_id": str(reservation.id),
        "financial_authorization_id": str(authorization.id),
        "production_start_id": str(production_start.id),
        "production_authority_basis": production_start.authority_basis,
        "production_waiver_id": (
            str(production_start.waiver_id) if production_start.waiver_id is not None else None
        ),
        "installation_evidence_submission_id": str(evidence.id),
        "installation_evidence_revision": evidence.revision,
        "activated_at": as_aware_utc(now).isoformat(),
    }
    event_metadata = dict(payload.metadata)
    event_metadata["activation_snapshot"] = snapshot
    event_metadata["activation_snapshot_sha256"] = activation_snapshot_digest(snapshot)
    await flush_translating_exclusivity_conflict(session)
    await create_activation_event(
        session,
        assignment=assignment,
        actor_user_id=actor_user_id,
        event_type=CampaignActivationEventType.ACTIVATED,
        previous_status=previous_status,
        metadata=event_metadata,
        occurred_at=now,
    )
    audit_prefix = "admin" if actor is not None else "system"
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=f"{audit_prefix}.campaign_assignment.activated",
        entity_type="campaign_assignment",
        entity_id=str(assignment.id),
        metadata={
            "campaign_id": str(campaign.id),
            "activation_snapshot_sha256": event_metadata["activation_snapshot_sha256"],
        },
    )
    if activate_campaign:
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action=f"{audit_prefix}.campaign.activated",
            entity_type="campaign",
            entity_id=str(campaign.id),
            metadata={
                "status_before": CampaignStatus.APPROVED.value,
                "status_after": campaign.status,
                "assignment_id": str(assignment.id),
                "activation_snapshot_sha256": event_metadata["activation_snapshot_sha256"],
            },
        )
    await session.refresh(assignment)
    return assignment


async def _reserve_for_activation(
    session: AsyncSession, assignment_id: UUID, actor: _ActivationActor | None
) -> CampaignLiabilityReservation:
    """Staff reserve under their own capability; the automatic start reserves
    exactly the same liability with no staff actor."""
    if actor is None:
        return await reserve_assignment_liability(
            session, assignment_id=assignment_id, actor_user_id=None, system_start=True
        )
    return await reserve_assignment_liability(
        session,
        assignment_id=assignment_id,
        actor_user_id=actor.user_id,
        capability=actor.capability,
    )


_SWEEP_PAGE = 100
_SWEEP_MAX_ATTEMPTS = 1000


async def list_jobs_to_start(
    session: AsyncSession, *, limit: int = _SWEEP_PAGE, after: tuple[Any, UUID] | None = None
) -> list[tuple[Any, UUID]]:
    """Ready-or-blocked jobs to start, oldest photo approval first, as
    (approved at, id) keys; `after` continues past the last key seen."""
    from app.services.work_sources import jobs_to_start_clause, jobs_to_start_since

    since = jobs_to_start_since()
    query = select(since, CampaignAssignment.id).where(jobs_to_start_clause())
    if after is not None:
        query = query.where(
            tuple_(since, CampaignAssignment.id) > tuple_(literal(after[0]), literal(after[1]))
        )
    rows = await session.execute(query.order_by(since.asc(), CampaignAssignment.id).limit(limit))
    return [(row[0], row[1]) for row in rows]


async def start_ready_assignments(
    sessionmaker: Any, *, settings: Settings | None = None
) -> dict[str, int]:
    """Start every job that is ready (the automatic start, D116 as amended).

    Each job runs in its own transaction, so a blocked job rolls back
    completely (no reservation, no audit) and stays listed with its blocker,
    and one job's failure never holds the others back. The walk pages past
    blocked jobs in key order, up to a bounded number of attempts per run.
    A job counts as started only after its commit; an unexpected error is
    reported and counted as failed, a lock held elsewhere as busy."""
    started = blocked = busy = failed = attempts = 0
    after: tuple[Any, UUID] | None = None
    while attempts < _SWEEP_MAX_ATTEMPTS:
        async with sessionmaker() as session:
            page = await list_jobs_to_start(
                session, limit=min(_SWEEP_PAGE, _SWEEP_MAX_ATTEMPTS - attempts), after=after
            )
        if not page:
            break
        for key in page:
            attempts += 1
            async with sessionmaker() as session:
                try:
                    assignment = await start_ready_assignment(
                        session, assignment_id=key[1], settings=settings
                    )
                    await session.commit()
                except AppError as exc:
                    await session.rollback()
                    blocked += 1
                    report_unexpected(exc)
                    continue
                except Exception as exc:
                    await session.rollback()
                    if database_sqlstate(exc) == LOCK_NOT_AVAILABLE:
                        busy += 1
                    else:
                        failed += 1
                    report_unexpected(exc)
                    continue
                started += assignment is not None
        after = page[-1]
    return {"started": started, "blocked": blocked, "busy": busy, "failed": failed}


async def deactivate_driver_assignment(
    session: AsyncSession,
    *,
    user_id: UUID,
    assignment_id: UUID,
    payload: CampaignAssignmentTransition,
) -> CampaignAssignment:
    driver_profile = await get_driver_profile_for_user(session, user_id)
    campaign_id = await session.scalar(
        select(CampaignAssignment.campaign_id).where(
            CampaignAssignment.id == assignment_id,
            CampaignAssignment.driver_profile_id == driver_profile.id,
        )
    )
    if campaign_id is None:
        raise assignment_not_found()
    await acquire_campaign_terms_lock(session, campaign_id)
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == campaign_id).with_for_update()
    )
    if campaign is None:
        raise assignment_not_found()
    assignment = await session.scalar(
        select(CampaignAssignment)
        .where(
            CampaignAssignment.id == assignment_id,
            CampaignAssignment.driver_profile_id == driver_profile.id,
        )
        .with_for_update()
    )
    if assignment is None:
        raise assignment_not_found()
    driver_profile = await session.scalar(
        select(DriverProfile)
        .where(DriverProfile.id == assignment.driver_profile_id)
        .with_for_update()
    )
    vehicle = await session.scalar(
        select(Vehicle).where(Vehicle.id == assignment.vehicle_id).with_for_update()
    )
    if driver_profile is None or vehicle is None:
        raise assignment_not_found()
    now = await database_clock(session)
    if assignment.status != CampaignAssignmentStatus.ACTIVE.value:
        raise AppError(
            "INVALID_ASSIGNMENT_TRANSITION",
            "Only active assignments can be deactivated",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    ensure_not_expired(campaign, now, code="ASSIGNMENT_FINISHED")
    await ensure_job_not_ended(session, assignment.id, now=now)
    previous_status = assignment.status
    assignment.status = CampaignAssignmentStatus.CANCELLED.value
    assignment.deactivated_at = now
    assignment.cancelled_at = now
    await session.flush()
    await create_activation_event(
        session,
        assignment=assignment,
        actor_user_id=user_id,
        event_type=CampaignActivationEventType.DEACTIVATED,
        previous_status=previous_status,
        metadata=payload.metadata,
        occurred_at=now,
    )
    await create_audit_event(
        session,
        actor_user_id=user_id,
        action="driver.campaign_assignment.deactivated",
        entity_type="campaign_assignment",
        entity_id=str(assignment.id),
        metadata={"campaign_id": str(assignment.campaign_id)},
    )
    await session.refresh(assignment)
    return assignment


async def cancel_admin_assignment(
    session: AsyncSession,
    *,
    admin_user_id: UUID,
    assignment_id: UUID,
    payload: CampaignAssignmentCancel,
) -> CampaignAssignment:
    campaign_id = await session.scalar(
        select(CampaignAssignment.campaign_id).where(CampaignAssignment.id == assignment_id)
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, admin_user_id, capability=Capability.ASSIGNMENTS_MANAGE)
    if campaign_id is None:
        raise assignment_not_found()
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == campaign_id).with_for_update()
    )
    if campaign is None:
        raise assignment_not_found()
    assignment = await session.scalar(
        select(CampaignAssignment).where(CampaignAssignment.id == assignment_id).with_for_update()
    )
    if assignment is None:
        raise assignment_not_found()
    # Keep the producer rows behind the assignment lock in the same order as
    # activation and trip start.  This closes the terminal-transition race
    # without taking a reverse profile/vehicle -> assignment path.
    locked_driver_profile = await session.scalar(
        select(DriverProfile)
        .where(DriverProfile.id == assignment.driver_profile_id)
        .with_for_update()
    )
    locked_vehicle = await session.scalar(
        select(Vehicle).where(Vehicle.id == assignment.vehicle_id).with_for_update()
    )
    if locked_driver_profile is None or locked_vehicle is None:
        raise assignment_not_found()
    now = await database_clock(session)
    ensure_not_expired(campaign, now, code="ASSIGNMENT_FINISHED")
    await ensure_job_not_ended(session, assignment.id, now=now)
    if await expire_assignment_if_due(session, assignment, now=now):
        raise OfferExpiredError("The assignment offer expired before it could be cancelled")
    # An offer not yet accepted can be withdrawn (no liability exists yet).
    if assignment.status in {
        CampaignAssignmentStatus.CANCELLED.value,
        CampaignAssignmentStatus.DECLINED.value,
        CampaignAssignmentStatus.EXPIRED.value,
    }:
        raise AppError(
            "INVALID_ASSIGNMENT_TRANSITION",
            "Terminal decision assignments cannot be cancelled",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    previous_status = assignment.status
    assignment.status = CampaignAssignmentStatus.CANCELLED.value
    assignment.cancelled_at = now
    event_metadata = dict(payload.metadata)
    if payload.reason is not None:
        event_metadata["reason"] = payload.reason
    await session.flush()
    await create_activation_event(
        session,
        assignment=assignment,
        actor_user_id=admin_user_id,
        event_type=CampaignActivationEventType.CANCELLED,
        previous_status=previous_status,
        metadata=event_metadata,
        occurred_at=now,
    )
    await session.refresh(assignment)
    return assignment


async def get_current_active_driver_assignment(
    session: AsyncSession,
    *,
    user_id: UUID,
) -> CampaignAssignment | None:
    driver_profile = await get_driver_profile_for_user(session, user_id)
    result = await session.execute(
        select(CampaignAssignment).where(
            CampaignAssignment.driver_profile_id == driver_profile.id,
            CampaignAssignment.status == CampaignAssignmentStatus.ACTIVE.value,
            assignment_window_open(),
        )
    )
    assignments = list(result.scalars().all())
    if len(assignments) > 1:
        raise AppError(
            "MULTIPLE_ACTIVE_ASSIGNMENTS",
            "Two jobs are live on your account. Please contact support so we can fix it.",
            status_code=status.HTTP_409_CONFLICT,
        )
    if not assignments:
        return None
    return assignments[0]


async def get_assignment_context(
    session: AsyncSession,
    assignment: CampaignAssignment,
) -> tuple[Campaign | None, DriverProfile | None, Vehicle | None, User | None]:
    campaign = await session.get(Campaign, assignment.campaign_id)
    driver_profile = await session.get(DriverProfile, assignment.driver_profile_id)
    vehicle = await session.get(Vehicle, assignment.vehicle_id)
    assigned_by = await session.get(User, assignment.assigned_by_user_id)
    return campaign, driver_profile, vehicle, assigned_by
