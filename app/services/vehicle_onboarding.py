import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Any
from typing import cast as cast_type
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import (
    Date,
    DateTime,
    and_,
    case,
    cast,
    exists,
    func,
    literal,
    null,
    or_,
    select,
    text,
    true,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnElement
from starlette import status

from app.core.config import Settings
from app.core.errors import LOCK_NOT_AVAILABLE, AppError
from app.core.staff_access import Capability
from app.db.integrity import database_sqlstate, integrity_constraint_name
from app.models.audit import AuditEvent
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.driver_application import DriverApplication, DriverApplicationStatus
from app.models.fleet import Fleet, FleetStatus
from app.models.kyc import (
    DriverKycReviewDecision,
    DriverKycSubmission,
    KycSubmissionStatus,
    VehicleEvidenceDocument,
    VehicleEvidenceDocumentType,
    VehicleEvidenceReviewDecision,
    VehicleEvidenceSubmission,
    VehicleReviewReason,
)
from app.models.payee import PayeeBankAccountPayoutVerification
from app.models.stored_file import FilePurpose
from app.models.vehicle import Vehicle, VehicleStatus, VehicleType
from app.schemas.driver_onboarding import (
    ApplicantVehicleSubmissionCreate,
    VehicleReviewDecisionCreate,
)
from app.schemas.drivers import DriverWorkBlock
from app.schemas.vehicles import CAR_YEAR_MESSAGE, MIN_CAR_YEAR, VehicleWorkBlock
from app.services.audit import create_audit_event
from app.services.driver_applications import (
    application_from_access_token,
    require_evidence_review_open,
    terminalize_driver_application,
)
from app.services.kyc import _require_files, require_submission_payload
from app.services.payout_rule_serialization import database_clock
from app.services.unexpected_errors import report_unexpected
from app.services.vehicles import ensure_unique_plate, normalize_plate_number


@dataclass(frozen=True, slots=True)
class VehicleStageView:
    vehicle: Vehicle | None
    submission: VehicleEvidenceSubmission | None
    decision: VehicleEvidenceReviewDecision | None
    document_file_ids: dict[str, UUID]


LAGOS = ZoneInfo("Africa/Lagos")


def _error(code: str, message: str, status_code: int) -> AppError:
    return AppError(code, message, status_code=status_code)


def _aware_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _lock_key(identifier: UUID) -> int:
    return int.from_bytes(
        hashlib.sha256(f"driver-vehicle-eligibility-v1:{identifier}".encode()).digest()[:8],
        signed=True,
    )


async def acquire_work_eligibility_lock(
    session: AsyncSession, *, driver_profile_id: UUID, vehicle_id: UUID | None = None
) -> None:
    await acquire_work_eligibility_locks(
        session, {driver_profile_id} if vehicle_id is None else {driver_profile_id, vehicle_id}
    )


async def acquire_work_eligibility_locks(session: AsyncSession, identifiers: set[UUID]) -> None:
    """Serialize every public-applicant eligibility producer before row locks.

    Campaign-scoped callers acquire campaign authority first, then this common
    profile/vehicle advisory suffix before assignment or evidence row locks. Several
    drivers and cars are taken in one sorted pass, so two callers never deadlock.
    """
    for identifier in sorted(identifiers, key=str):
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:lock_id)"),
            {"lock_id": _lock_key(identifier)},
        )


async def _documents(session: AsyncSession, submission_id: UUID) -> dict[str, UUID]:
    rows = list(
        (
            await session.scalars(
                select(VehicleEvidenceDocument).where(
                    VehicleEvidenceDocument.submission_id == submission_id
                )
            )
        ).all()
    )
    return {row.document_type: row.stored_file_id for row in rows}


async def _latest_decision(
    session: AsyncSession, submission_id: UUID, *, lock: bool
) -> VehicleEvidenceReviewDecision | None:
    query = (
        select(VehicleEvidenceReviewDecision)
        .where(VehicleEvidenceReviewDecision.submission_id == submission_id)
        .order_by(VehicleEvidenceReviewDecision.sequence.desc())
        .limit(1)
    )
    if lock:
        query = query.with_for_update()
    return await session.scalar(query)


async def _latest_submission(
    session: AsyncSession, vehicle_id: UUID, *, lock: bool
) -> VehicleEvidenceSubmission | None:
    query = (
        select(VehicleEvidenceSubmission)
        .where(VehicleEvidenceSubmission.vehicle_id == vehicle_id)
        .order_by(VehicleEvidenceSubmission.version.desc())
        .limit(1)
    )
    if lock:
        query = query.with_for_update()
    return await session.scalar(query)


def _snapshot_matches(vehicle: Vehicle, submission: VehicleEvidenceSubmission) -> bool:
    return (
        submission.snapshot_trusted
        and submission.plate_number_snapshot == vehicle.plate_number
        and submission.plate_number_normalized_snapshot == vehicle.plate_number_normalized
        and submission.plate_country_code_snapshot == vehicle.plate_country_code
        and submission.vehicle_type_snapshot == vehicle.vehicle_type
        and submission.make_snapshot == vehicle.make
        and submission.model_snapshot == vehicle.model
        and submission.year_snapshot == vehicle.year
        and submission.color_snapshot == vehicle.color
    )


async def _fleet_active(
    session: AsyncSession, *, driver_profile_id: UUID, lock: bool
) -> bool | None:
    """Whether the driver's fleet is active, or None when they drive for nobody.
    With `lock` it cannot be suspended before this transaction ends."""
    query = (
        select(Fleet.status)
        .join(DriverProfile, DriverProfile.fleet_id == Fleet.id)
        .where(DriverProfile.id == driver_profile_id)
    )
    if lock:
        query = query.with_for_update(read=True, of=Fleet)
    fleet_status = await session.scalar(query)
    return None if fleet_status is None else fleet_status == FleetStatus.ACTIVE


async def _current_person_payee_approved(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    lock: bool,
    now: datetime | None = None,
) -> bool:
    query = (
        select(DriverKycSubmission)
        .where(DriverKycSubmission.driver_profile_id == driver_profile_id)
        .order_by(DriverKycSubmission.version.desc())
        .limit(1)
    )
    if lock:
        query = query.with_for_update()
    submission = await session.scalar(query)
    if submission is None or submission.status != KycSubmissionStatus.APPROVED.value:
        return False
    decision = await session.scalar(
        select(DriverKycReviewDecision).where(
            DriverKycReviewDecision.submission_id == submission.id,
            DriverKycReviewDecision.decision == KycSubmissionStatus.APPROVED.value,
        )
    )
    # Someone can be paid: an active fleet, or the driver at a checked account (D235).
    payable = await _fleet_active(session, driver_profile_id=driver_profile_id, lock=lock)
    if payable is None:
        payable = bool(
            await session.scalar(
                select(PayeeBankAccountPayoutVerification.id).where(
                    PayeeBankAccountPayoutVerification.bank_account_version_id
                    == submission.bank_account_version_id
                )
            )
        )
    from app.services.document_reviews import document_outcomes

    current_documents = document_outcomes(
        decision,
        decision.document_reviews if decision else {},
        now or await database_clock(session),
    )
    return (
        decision is not None
        and payable
        and not any(item["status"] == "expired" for item in current_documents.values())
    )


async def _vehicle_approved(
    session: AsyncSession, *, vehicle: Vehicle, now: datetime, lock: bool
) -> tuple[bool, VehicleEvidenceSubmission | None, VehicleEvidenceReviewDecision | None]:
    submission = await _latest_submission(session, vehicle.id, lock=lock)
    if submission is None or not _snapshot_matches(vehicle, submission):
        return False, submission, None
    decision = await _latest_decision(session, submission.id, lock=lock)
    approved = bool(
        submission.status == KycSubmissionStatus.APPROVED.value
        and decision is not None
        and decision.decision == KycSubmissionStatus.APPROVED.value
        and decision.valid_until is not None
        and _aware_utc(decision.valid_until) > _aware_utc(now)
        and vehicle.vehicle_type == VehicleType.CAR.value
    )
    return approved, submission, decision


async def reconcile_driver_work_eligibility(
    session: AsyncSession, *, driver_profile_id: UUID, now: datetime | None = None
) -> bool:
    """Project current car approvals into car statuses and return whether the
    driver's approvals are current: ID and bank details, and an approved active
    car. It never changes the driver's standing (D221): reconcile_application_approval
    alone makes a driver Active for the first time, and nothing makes an approved
    driver Waiting again."""

    await acquire_work_eligibility_lock(session, driver_profile_id=driver_profile_id)
    profile = await session.scalar(
        select(DriverProfile).where(DriverProfile.id == driver_profile_id).with_for_update()
    )
    if profile is None:
        raise RuntimeError("Driver profile authority disappeared")
    now = now or await database_clock(session)
    person_approved = await _current_person_payee_approved(
        session, driver_profile_id=profile.id, lock=True, now=now
    )
    vehicles = list(
        (
            await session.scalars(
                select(Vehicle)
                .where(Vehicle.driver_profile_id == profile.id)
                .order_by(Vehicle.id)
                .with_for_update()
            )
        ).all()
    )
    has_active_vehicle = False
    for vehicle in vehicles:
        approved, _, _ = await _vehicle_approved(session, vehicle=vehicle, now=now, lock=True)
        if vehicle.status not in {VehicleStatus.SUSPENDED.value, VehicleStatus.INACTIVE.value}:
            vehicle.status = VehicleStatus.ACTIVE.value if approved else VehicleStatus.PENDING.value
        has_active_vehicle = has_active_vehicle or (
            approved and vehicle.status == VehicleStatus.ACTIVE.value
        )
    await session.flush()
    return person_approved and has_active_vehicle


async def reconcile_application_approval(
    session: AsyncSession,
    *,
    application: DriverApplication | None,
    driver_profile_id: UUID,
    actor_user_id: UUID,
    source_entity_type: str,
    source_entity_id: UUID,
    settings: Settings | None = None,
) -> None:
    """The one writer of a driver's first Active (D221). Every review, restore or
    hand activation that can complete the approvals calls it. When they are
    current and the driver is Waiting: a pending application is approved, the
    driver becomes Active and the account setup link is sent, together; a driver
    with no application (demo seeds) becomes Active. Otherwise nothing changes,
    so an exact retry converges and sends nothing."""
    if not await reconcile_driver_work_eligibility(session, driver_profile_id=driver_profile_id):
        return
    profile = await session.get(DriverProfile, driver_profile_id)
    if profile is None or profile.onboarding_status != DriverOnboardingStatus.PENDING.value:
        return
    if application is None:
        profile.onboarding_status = DriverOnboardingStatus.ACTIVE.value
        await session.flush()
        return
    if not await terminalize_driver_application(
        session,
        application=application,
        terminal_status=DriverApplicationStatus.APPROVED,
        actor_user_id=actor_user_id,
        source_entity_type=source_entity_type,
        source_entity_id=source_entity_id,
    ):
        return
    profile.onboarding_status = DriverOnboardingStatus.ACTIVE.value
    await session.flush()
    from app.core.config import get_settings
    from app.services.driver_account_setup import send_account_setup_on_approval

    await send_account_setup_on_approval(
        session,
        application=application,
        reviewer_user_id=actor_user_id,
        settings=settings or get_settings(),
    )


async def has_review_record(session: AsyncSession, *, driver_profile_id: UUID) -> bool:
    """A driver enters document review with an application or a first ID
    submission. Only demo seed drivers have neither: they work on their standing
    and an active car alone. The SQL form is review_record_clause."""
    if await session.scalar(
        select(DriverApplication.id).where(DriverApplication.driver_profile_id == driver_profile_id)
    ):
        return True
    return (
        await session.scalar(
            select(DriverKycSubmission.id)
            .where(DriverKycSubmission.driver_profile_id == driver_profile_id)
            .limit(1)
        )
        is not None
    )


async def ensure_current_driver_vehicle_eligibility(
    session: AsyncSession,
    *,
    driver_profile: DriverProfile,
    vehicle: Vehicle,
    now: datetime,
    lock: bool,
) -> None:
    """Refuse work while the driver's fleet is not active, and enforce current
    approvals once a driver has entered document review."""

    if (await _fleet_active(session, driver_profile_id=driver_profile.id, lock=lock)) is False:
        raise _error(
            "FLEET_NOT_ACTIVE",
            "The driver's fleet is not active",
            status.HTTP_409_CONFLICT,
        )
    if not await has_review_record(session, driver_profile_id=driver_profile.id):
        return
    if not await _current_person_payee_approved(
        session, driver_profile_id=driver_profile.id, lock=lock, now=now
    ):
        raise _error(
            "DRIVER_PERSON_PAYEE_NOT_APPROVED",
            "Current person and payee approval is required for work",
            status.HTTP_409_CONFLICT,
        )
    approved, _, _ = await _vehicle_approved(session, vehicle=vehicle, now=now, lock=lock)
    if not approved or vehicle.status != VehicleStatus.ACTIVE.value:
        raise _error(
            "VEHICLE_APPROVAL_REQUIRED",
            "A current approved active owned car is required for work",
            status.HTTP_409_CONFLICT,
        )


# D221: "approvals current" is decided here once, in two forms. The Python form
# is the work gate above (person, then car); the SQL form below backs every
# list, count, filter and picker, and a parity test holds them together. A
# driver's standing (Waiting, Active, Suspended, Not approved) is separate:
# can take jobs = Active, approvals current and an active login.

# A driver with no usable car gets the first that applies to any of their cars.
CAR_WORK_BLOCKS: tuple[VehicleWorkBlock, ...] = (
    "car_in_review",
    "car_approval_expired",
    "car_rejected",
    "no_approved_car",
)


def _sql_now(now: datetime | None) -> Any:
    return func.now() if now is None else literal(now, DateTime(timezone=True))


def review_record_clause(driver_profile_id: Any) -> ColumnElement[bool]:
    """SQL form of has_review_record for the driver whose id is the column given."""
    return or_(
        exists().where(DriverApplication.driver_profile_id == driver_profile_id),
        exists().where(DriverKycSubmission.driver_profile_id == driver_profile_id),
    )


def _fleet_active_value(driver_profile_id: Any) -> Any:
    """SQL form of _fleet_active: null for a driver of no fleet."""
    profile = aliased(DriverProfile)
    return (
        select(Fleet.status == FleetStatus.ACTIVE.value)
        .join(profile, profile.fleet_id == Fleet.id)
        .where(profile.id == driver_profile_id)
        # The driver may be two SELECTs up, which SQLAlchemy does not correlate by itself.
        .correlate_except(Fleet, profile)
        .scalar_subquery()
    )


def person_approval_current_clause(
    driver_profile_id: Any, now: datetime | None = None
) -> ColumnElement[bool]:
    """SQL form of _current_person_payee_approved: the latest ID submission is
    approved with an approved decision, someone can be paid (an active fleet, or the
    driver at a checked account), and no accepted document has passed its date in
    Lagos."""
    latest = aliased(DriverKycSubmission)
    reviews = func.json_each(DriverKycReviewDecision.document_reviews).table_valued("key", "value")
    outcome = reviews.c.value.op("->>")("status")
    expires_on = cast(reviews.c.value.op("->>")("expires_on"), Date)
    today = func.date(func.timezone("Africa/Lagos", _sql_now(now)))
    expired_document = (
        select(literal(1))
        .select_from(reviews)
        .where(or_(outcome == "expired", and_(outcome == "accepted", expires_on < today)))
        .exists()
    )
    return exists(
        select(literal(1))
        .select_from(DriverKycSubmission)
        .join(
            DriverKycReviewDecision,
            and_(
                DriverKycReviewDecision.submission_id == DriverKycSubmission.id,
                DriverKycReviewDecision.decision == KycSubmissionStatus.APPROVED.value,
            ),
        )
        .where(
            func.coalesce(
                _fleet_active_value(driver_profile_id),
                exists().where(
                    PayeeBankAccountPayoutVerification.bank_account_version_id
                    == DriverKycSubmission.bank_account_version_id
                ),
            ),
            DriverKycSubmission.driver_profile_id == driver_profile_id,
            DriverKycSubmission.status == KycSubmissionStatus.APPROVED.value,
            DriverKycSubmission.version
            == select(func.max(latest.version))
            .where(latest.driver_profile_id == driver_profile_id)
            # The driver is two SELECTs up, which SQLAlchemy does not correlate by itself.
            .correlate_except(latest)
            .scalar_subquery(),
            ~expired_document,
        )
    )


def _latest_vehicle_submission() -> Any:
    latest = aliased(VehicleEvidenceSubmission)
    return (
        select(func.max(latest.version))
        .where(latest.vehicle_id == Vehicle.id)
        # The car is two SELECTs up, which SQLAlchemy does not correlate by itself.
        .correlate_except(latest)
        .scalar_subquery()
    )


def _latest_vehicle_decision(submission: Any) -> Any:
    latest = aliased(VehicleEvidenceReviewDecision)
    return (
        select(func.max(latest.sequence))
        .where(latest.submission_id == submission.id)
        .scalar_subquery()
    )


def car_approval_current_clause(now: datetime | None = None) -> ColumnElement[bool]:
    """SQL form of _vehicle_approved, per Vehicle row: the latest submission is
    approved and trusted, its snapshot equals the car's details (null-safe), and
    its latest decision is an approval that has not ended."""
    submission = VehicleEvidenceSubmission
    decision = VehicleEvidenceReviewDecision
    snapshot = (
        (submission.plate_number_snapshot, Vehicle.plate_number),
        (submission.plate_number_normalized_snapshot, Vehicle.plate_number_normalized),
        (submission.plate_country_code_snapshot, Vehicle.plate_country_code),
        (submission.vehicle_type_snapshot, Vehicle.vehicle_type),
        (submission.make_snapshot, Vehicle.make),
        (submission.model_snapshot, Vehicle.model),
        (submission.year_snapshot, Vehicle.year),
        (submission.color_snapshot, Vehicle.color),
    )
    return and_(
        Vehicle.vehicle_type == VehicleType.CAR.value,
        exists(
            select(literal(1))
            .select_from(submission)
            .join(decision, decision.submission_id == submission.id)
            .where(
                submission.vehicle_id == Vehicle.id,
                submission.version == _latest_vehicle_submission(),
                submission.status == KycSubmissionStatus.APPROVED.value,
                submission.snapshot_trusted.is_(True),
                *(left.is_not_distinct_from(right) for left, right in snapshot),
                decision.sequence == _latest_vehicle_decision(submission),
                decision.decision == KycSubmissionStatus.APPROVED.value,
                decision.valid_until > _sql_now(now),
            )
        ),
    )


def car_work_ready_clause(now: datetime | None = None) -> ColumnElement[bool]:
    """A car can be used for work (Vehicle rows): it is Active and its approval
    is current, or its driver has no review record (demo seeds)."""
    return and_(
        Vehicle.status == VehicleStatus.ACTIVE.value,
        or_(car_approval_current_clause(now), ~review_record_clause(Vehicle.driver_profile_id)),
    )


def car_work_block_expression(now: datetime | None = None) -> Any:
    """Why a car cannot be used for work, or null when it can (Vehicle rows)."""
    submission = VehicleEvidenceSubmission
    decision = VehicleEvidenceReviewDecision
    latest_status = (
        select(submission.status)
        .where(
            submission.vehicle_id == Vehicle.id, submission.version == _latest_vehicle_submission()
        )
        .scalar_subquery()
    )
    approval_ended = exists(
        select(literal(1))
        .select_from(submission)
        .join(decision, decision.submission_id == submission.id)
        .where(
            submission.vehicle_id == Vehicle.id,
            submission.version == _latest_vehicle_submission(),
            decision.sequence == _latest_vehicle_decision(submission),
            or_(
                decision.decision == KycSubmissionStatus.EXPIRED.value,
                and_(
                    decision.decision == KycSubmissionStatus.APPROVED.value,
                    decision.valid_until <= _sql_now(now),
                ),
            ),
        )
    )
    return case(
        (car_work_ready_clause(now), null()),
        (latest_status == KycSubmissionStatus.PENDING_REVIEW.value, "car_in_review"),
        (approval_ended, "car_approval_expired"),
        (latest_status == KycSubmissionStatus.REJECTED.value, "car_rejected"),
        else_="no_approved_car",
    )


def fleet_can_work_clause() -> ColumnElement[bool]:
    """The driver is in no fleet or an active one (DriverProfile rows)."""
    return func.coalesce(_fleet_active_value(DriverProfile.id), true())


def person_work_ready_clause(now: datetime | None = None) -> ColumnElement[bool]:
    """The work gate's checks that are not about a car, per DriverProfile row: no
    fleet or an active one, and a current person approval (or no review record)."""
    return and_(
        fleet_can_work_clause(),
        or_(
            ~review_record_clause(DriverProfile.id),
            person_approval_current_clause(DriverProfile.id, now),
        ),
    )


def driver_approvals_current_clause(now: datetime | None = None) -> ColumnElement[bool]:
    """SQL form of the work gate, per DriverProfile row: the person can work and a
    car is ready."""
    return and_(
        person_work_ready_clause(now),
        exists(
            select(literal(1))
            .select_from(Vehicle)
            .where(Vehicle.driver_profile_id == DriverProfile.id, car_work_ready_clause(now))
        ),
    )


async def vehicle_work_blocks(
    session: AsyncSession, vehicle_ids: list[UUID]
) -> dict[UUID, VehicleWorkBlock | None]:
    """Each car's work blocker (null when it can be used for work)."""
    if not vehicle_ids:
        return {}
    rows = await session.execute(
        select(Vehicle.id, car_work_block_expression()).where(Vehicle.id.in_(vehicle_ids))
    )
    return {vehicle_id: cast_type(VehicleWorkBlock | None, block) for vehicle_id, block in rows}


async def _person_work_block(
    session: AsyncSession, *, driver_profile_id: UUID, now: datetime
) -> DriverWorkBlock:
    from app.services.document_reviews import document_outcomes
    from app.services.kyc import bank_details_missing

    submission = await session.scalar(
        select(DriverKycSubmission)
        .where(DriverKycSubmission.driver_profile_id == driver_profile_id)
        .order_by(DriverKycSubmission.version.desc())
        .limit(1)
    )
    if submission is None:
        return "documents_not_approved"
    if submission.status == KycSubmissionStatus.PENDING_REVIEW.value:
        return "documents_in_review"
    if submission.status == KycSubmissionStatus.REJECTED.value:
        return "documents_rejected"
    decision = await session.scalar(
        select(DriverKycReviewDecision).where(
            DriverKycReviewDecision.submission_id == submission.id
        )
    )
    outcomes = document_outcomes(decision, decision.document_reviews if decision else {}, now)
    expired = {kind for kind, item in outcomes.items() if item["status"] == "expired"}
    if expired or submission.status == KycSubmissionStatus.EXPIRED.value:
        return "licence_expired" if "driver_license" in expired else "documents_expired"
    if bank_details_missing(
        submission.bank_account_version_id, await session.get_one(DriverProfile, driver_profile_id)
    ):
        return "bank_details_missing"
    return "documents_not_approved"


async def driver_work_blocks(
    session: AsyncSession, *, driver_profile_id: UUID, now: datetime | None = None
) -> list[DriverWorkBlock]:
    """Why the driver's approvals are not current, whatever their standing: at
    most one person code and one car code; empty when they are current. The
    yes or no comes from the work gate's own checks; only the wording is
    classified."""
    now = now or await database_clock(session)
    exempt = not await has_review_record(session, driver_profile_id=driver_profile_id)
    blocks: list[DriverWorkBlock] = []
    if (await _fleet_active(session, driver_profile_id=driver_profile_id, lock=False)) is False:
        blocks.append("fleet_not_active")
    elif not exempt and not await _current_person_payee_approved(
        session, driver_profile_id=driver_profile_id, lock=False, now=now
    ):
        blocks.append(
            await _person_work_block(session, driver_profile_id=driver_profile_id, now=now)
        )
    cars = (
        await session.execute(
            select(Vehicle, car_work_block_expression(now))
            .where(
                Vehicle.driver_profile_id == driver_profile_id,
                Vehicle.status != VehicleStatus.INACTIVE.value,
            )
            .order_by(Vehicle.id)
        )
    ).all()
    for vehicle, _block in cars:
        if vehicle.status == VehicleStatus.ACTIVE.value and (
            exempt or (await _vehicle_approved(session, vehicle=vehicle, now=now, lock=False))[0]
        ):
            return blocks
    codes = {block for _vehicle, block in cars}
    blocks.append(
        next(code for code in CAR_WORK_BLOCKS if code in codes or code == "no_approved_car")
    )
    return blocks


def _submission_facts(
    *, payload: ApplicantVehicleSubmissionCreate, documents: dict[str, UUID]
) -> dict[str, object]:
    return {
        "vehicle_id": str(payload.vehicle_id) if payload.vehicle_id else None,
        "plate_number": payload.plate_number.strip(),
        "plate_country_code": payload.plate_country_code.strip().upper(),
        "vehicle_type": payload.vehicle_type.value,
        "make": payload.make.strip() if payload.make else None,
        "model": payload.model.strip() if payload.model else None,
        "year": payload.year,
        "color": payload.color.strip() if payload.color else None,
        "documents": {key: str(value) for key, value in sorted(documents.items())},
    }


def _submission_matches(
    submission: VehicleEvidenceSubmission,
    documents: dict[str, UUID],
    facts: dict[str, object],
) -> bool:
    return (
        (facts["vehicle_id"] is None or facts["vehicle_id"] == str(submission.vehicle_id))
        and facts["plate_number"] == submission.plate_number_snapshot
        and facts["plate_country_code"] == submission.plate_country_code_snapshot
        and facts["vehicle_type"] == submission.vehicle_type_snapshot
        and facts["make"] == submission.make_snapshot
        and facts["model"] == submission.model_snapshot
        and facts["year"] == submission.year_snapshot
        and facts["color"] == submission.color_snapshot
        and documents == facts["documents"]
    )


async def submit_application_vehicle(  # noqa: C901
    session: AsyncSession,
    *,
    payload: ApplicantVehicleSubmissionCreate,
    settings,
) -> VehicleStageView:
    from app.services.users import _lock_users

    application = await application_from_access_token(
        session,
        token=payload.application_access_token.get_secret_value(),
        settings=settings,
        lock=False,
    )
    await _lock_users(session, {application.user_id})
    application = await application_from_access_token(
        session,
        token=payload.application_access_token.get_secret_value(),
        settings=settings,
        lock=True,
    )
    await acquire_work_eligibility_lock(
        session,
        driver_profile_id=application.driver_profile_id,
        vehicle_id=payload.vehicle_id,
    )
    profile = await session.scalar(
        select(DriverProfile)
        .where(DriverProfile.id == application.driver_profile_id)
        .with_for_update()
    )
    if profile is None or profile.user_id != application.user_id:
        raise _error(
            "VEHICLE_ONBOARDING_AUTHORITY_INVALID",
            "Vehicle onboarding authority is unavailable",
            status.HTTP_409_CONFLICT,
        )
    documents = {
        VehicleEvidenceDocumentType.REGISTRATION.value: payload.registration_file_id,
        VehicleEvidenceDocumentType.INSURANCE.value: payload.insurance_file_id,
        VehicleEvidenceDocumentType.VEHICLE_PHOTO.value: payload.vehicle_photo_file_id,
    }
    facts = _submission_facts(payload=payload, documents=documents)
    existing = await session.scalar(
        select(VehicleEvidenceSubmission).where(
            VehicleEvidenceSubmission.created_by_user_id == application.user_id,
            VehicleEvidenceSubmission.client_request_id == payload.client_request_id,
        )
    )
    if existing is not None:
        require_submission_payload(existing)
        existing_documents = await _documents(session, existing.id)
        rendered_documents = {key: str(value) for key, value in existing_documents.items()}
        if not _submission_matches(existing, rendered_documents, facts):
            raise _error(
                "VEHICLE_SUBMISSION_RETRY_CONFLICT",
                "The vehicle retry does not match the original request",
                status.HTTP_409_CONFLICT,
            )
        vehicle = await session.get(Vehicle, existing.vehicle_id)
        return VehicleStageView(
            vehicle,
            existing,
            await _latest_decision(session, existing.id, lock=False),
            existing_documents,
        )
    await _require_files(
        session,
        file_ids=documents,
        actor_user_id=application.user_id,
        purpose=FilePurpose.VEHICLE_EVIDENCE,
    )
    await session.flush()
    normalized_plate = normalize_plate_number(payload.plate_number)
    country_code = payload.plate_country_code.strip().upper()
    if payload.vehicle_id is None:
        await ensure_unique_plate(
            session,
            plate_country_code=country_code,
            plate_number_normalized=normalized_plate,
        )
        vehicle = None
        current_version = 0
    else:
        vehicle = await session.scalar(
            select(Vehicle)
            .where(
                Vehicle.id == payload.vehicle_id,
                Vehicle.driver_profile_id == profile.id,
                Vehicle.status != VehicleStatus.INACTIVE.value,
            )
            .with_for_update()
        )
        if vehicle is None:
            raise _error("VEHICLE_NOT_FOUND", "Vehicle was not found", status.HTTP_404_NOT_FOUND)
        current = await _latest_submission(session, vehicle.id, lock=True)
        if current is not None and current.status == KycSubmissionStatus.PENDING_REVIEW.value:
            raise _error(
                "VEHICLE_REVIEW_PENDING",
                "The current vehicle revision is already pending review",
                status.HTTP_409_CONFLICT,
            )
        if current is not None:
            from app.services.document_reviews import document_outcomes

            previous_documents = await _documents(session, current.id)
            decision = await _latest_decision(session, current.id, lock=True)
            outcomes = document_outcomes(
                decision, previous_documents, await database_clock(session)
            )
            if any(
                item["status"] == "expired" and documents.get(kind) == previous_documents.get(kind)
                for kind, item in outcomes.items()
            ):
                raise _error(
                    "VEHICLE_REPLACEMENTS_REQUIRED",
                    "Replace the documents marked rejected or expired",
                    422,
                )
        await ensure_unique_plate(
            session,
            plate_country_code=country_code,
            plate_number_normalized=normalized_plate,
            exclude_vehicle_id=vehicle.id,
        )
        current_version = int(
            await session.scalar(
                select(func.max(VehicleEvidenceSubmission.version)).where(
                    VehicleEvidenceSubmission.vehicle_id == vehicle.id
                )
            )
            or 0
        )
    try:
        async with session.begin_nested():
            if vehicle is None:
                vehicle = Vehicle(
                    id=uuid4(),
                    driver_profile_id=profile.id,
                    plate_number=payload.plate_number.strip(),
                    plate_number_normalized=normalized_plate,
                    plate_country_code=country_code,
                    vehicle_type=payload.vehicle_type.value,
                    make=payload.make.strip() if payload.make else None,
                    model=payload.model.strip() if payload.model else None,
                    year=payload.year,
                    color=payload.color.strip() if payload.color else None,
                    status=VehicleStatus.PENDING.value,
                    vehicle_metadata={},
                )
                session.add(vehicle)
                await session.flush()
            else:
                vehicle.plate_number = payload.plate_number.strip()
                vehicle.plate_number_normalized = normalized_plate
                vehicle.plate_country_code = country_code
                vehicle.vehicle_type = payload.vehicle_type.value
                vehicle.make = payload.make.strip() if payload.make else None
                vehicle.model = payload.model.strip() if payload.model else None
                vehicle.year = payload.year
                vehicle.color = payload.color.strip() if payload.color else None
                if vehicle.status == VehicleStatus.ACTIVE.value:
                    vehicle.status = VehicleStatus.PENDING.value
            submission = VehicleEvidenceSubmission(
                id=uuid4(),
                vehicle_id=vehicle.id,
                version=current_version + 1,
                client_request_id=payload.client_request_id,
                status=KycSubmissionStatus.PENDING_REVIEW.value,
                snapshot_trusted=True,
                plate_number_snapshot=vehicle.plate_number,
                plate_number_normalized_snapshot=vehicle.plate_number_normalized,
                plate_country_code_snapshot=vehicle.plate_country_code,
                vehicle_type_snapshot=vehicle.vehicle_type,
                make_snapshot=vehicle.make,
                model_snapshot=vehicle.model,
                year_snapshot=vehicle.year,
                color_snapshot=vehicle.color,
                created_by_user_id=application.user_id,
            )
            session.add(submission)
            await session.flush()
    except IntegrityError as exc:
        if integrity_constraint_name(exc) != "uq_vehicles_plate_country_normalized":
            raise
        raise _error(
            "DUPLICATE_VEHICLE_PLATE",
            "A vehicle with this normalized plate already exists in this country",
            status.HTTP_409_CONFLICT,
        ) from exc
    session.add_all(
        VehicleEvidenceDocument(
            submission_id=submission.id,
            document_type=document_type,
            stored_file_id=file_id,
        )
        for document_type, file_id in documents.items()
    )
    await reconcile_driver_work_eligibility(
        session, driver_profile_id=profile.id, now=await database_clock(session)
    )
    await create_audit_event(
        session,
        actor_user_id=application.user_id,
        action="driver.vehicle_profile.submitted",
        entity_type="vehicle_evidence_submission",
        entity_id=str(submission.id),
        metadata={"vehicle_id": str(vehicle.id), "version": submission.version},
    )
    return VehicleStageView(vehicle, submission, None, documents)


async def application_vehicle_view(
    session: AsyncSession, *, application: DriverApplication
) -> VehicleStageView:
    """The car staff see: one awaiting review first, else the latest changed."""
    vehicles = list(
        (
            await session.scalars(
                select(Vehicle)
                .where(
                    Vehicle.driver_profile_id == application.driver_profile_id,
                    Vehicle.status != VehicleStatus.INACTIVE.value,
                )
                .order_by(Vehicle.updated_at.desc(), Vehicle.id)
            )
        ).all()
    )
    if not vehicles:
        return VehicleStageView(None, None, None, {})
    latest = [
        (vehicle, await _latest_submission(session, vehicle.id, lock=False)) for vehicle in vehicles
    ]
    vehicle, submission = next(
        (
            (vehicle, submission)
            for vehicle, submission in latest
            if submission is not None
            and submission.status == KycSubmissionStatus.PENDING_REVIEW.value
        ),
        latest[0],
    )
    if submission is None:
        return VehicleStageView(vehicle, None, None, {})
    decision = await _latest_decision(session, submission.id, lock=False)
    return VehicleStageView(vehicle, submission, decision, await _documents(session, submission.id))


async def applicant_vehicles(
    session: AsyncSession, *, token: str, settings
) -> list[tuple[Vehicle, VehicleEvidenceSubmission | None]]:
    """The applicant's own cars, so a revision is chosen by plate rather than by ID."""
    application = await application_from_access_token(
        session, token=token, settings=settings, lock=False
    )
    vehicles = (
        await session.scalars(
            select(Vehicle)
            .where(
                Vehicle.driver_profile_id == application.driver_profile_id,
                Vehicle.status != VehicleStatus.INACTIVE.value,
            )
            .order_by(Vehicle.created_at, Vehicle.id)
        )
    ).all()
    return [
        (vehicle, await _latest_submission(session, vehicle.id, lock=False)) for vehicle in vehicles
    ]


def _decision_fingerprint(
    *, application_id: UUID, submission_id: UUID, payload: VehicleReviewDecisionCreate
) -> str:
    document = {
        "application_id": str(application_id),
        "submission_id": str(submission_id),
        **payload.model_dump(mode="json"),
    }
    return hashlib.sha256(
        json.dumps(document, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def approval_valid_until(payload: VehicleReviewDecisionCreate) -> datetime:
    """The approval's end: the last moment (Nigeria time) of the earliest document
    expiry date the reviewer entered, unless an explicit end is given. There is
    no default validity period."""
    if payload.valid_until is not None:
        return payload.valid_until
    dates = [item.expires_on for item in payload.document_reviews.values() if item.expires_on]
    if not dates:
        raise _error(
            "VEHICLE_DOCUMENT_EXPIRY_REQUIRED",
            "Enter the documents' expiry dates to approve this car",
            status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    # The last moment of the entered day, so the car is approved through it
    # and every display shows that date (walk fault 12).
    return datetime.combine(min(dates) + timedelta(days=1), time.min, LAGOS) - timedelta(
        microseconds=1
    )


def _validate_decision(payload: VehicleReviewDecisionCreate, *, now: datetime) -> None:
    confirmations = (
        payload.owner_match_confirmed,
        payload.vehicle_identity_confirmed,
        payload.roadworthy_confirmed,
        payload.pilot_car_confirmed,
        payload.documents_readable_confirmed,
    )
    if payload.decision == KycSubmissionStatus.APPROVED:
        valid_until = approval_valid_until(payload)
        if (
            payload.reason_code != VehicleReviewReason.COMPLETE_CURRENT_EVIDENCE
            or not all(confirmations)
            or valid_until <= now
        ):
            raise _error(
                "VEHICLE_APPROVAL_FACTS_REQUIRED",
                "Approval requires complete current vehicle facts and future validity",
                status.HTTP_409_CONFLICT,
            )
    elif payload.reason_code == VehicleReviewReason.COMPLETE_CURRENT_EVIDENCE:
        raise _error(
            "VEHICLE_DECISION_REASON_INVALID",
            "A terminal vehicle evidence reason is required",
            status.HTTP_409_CONFLICT,
        )


async def _require_review_reads(
    session: AsyncSession,
    *,
    submission: VehicleEvidenceSubmission,
    actor_user_id: UUID,
    document_file_ids: dict[str, UUID],
) -> None:
    required_file_ids = tuple(str(file_id) for file_id in document_file_ids.values())
    reviewed = set(
        (
            await session.scalars(
                select(AuditEvent.entity_id)
                .distinct()
                .where(
                    AuditEvent.actor_user_id == actor_user_id,
                    AuditEvent.action == "stored_file.read",
                    AuditEvent.entity_type == "stored_file",
                    AuditEvent.entity_id.in_(required_file_ids),
                    AuditEvent.event_metadata["file_purpose"].as_string()
                    == FilePurpose.VEHICLE_EVIDENCE.value,
                    AuditEvent.event_metadata["access_purpose"].as_string() == "kyc_review",
                    AuditEvent.event_metadata["reason"].as_string()
                    == f"vehicle_approval:{submission.id}",
                )
                .limit(len(required_file_ids))
            )
        ).all()
    )
    if not set(required_file_ids).issubset(reviewed):
        raise _error(
            "VEHICLE_REVIEW_EVIDENCE_INCOMPLETE",
            "Approval requires audited reads of every exact current vehicle document",
            status.HTTP_409_CONFLICT,
        )


async def _decision_retry_view(
    session: AsyncSession,
    *,
    submission_id: UUID,
    client_request_id: UUID,
    fingerprint: str,
) -> VehicleStageView | None:
    retry = await session.scalar(
        select(VehicleEvidenceReviewDecision).where(
            VehicleEvidenceReviewDecision.client_request_id == client_request_id
        )
    )
    if retry is None:
        return None
    original = await session.get(VehicleEvidenceSubmission, retry.submission_id)
    if original is None or original.id != submission_id or retry.request_fingerprint != fingerprint:
        raise _error(
            "VEHICLE_DECISION_RETRY_CONFLICT",
            "The vehicle decision retry does not match the original request",
            status.HTTP_409_CONFLICT,
        )
    vehicle = await session.get(Vehicle, original.vehicle_id)
    return VehicleStageView(vehicle, original, retry, await _documents(session, original.id))


async def review_application_vehicle(  # noqa: C901
    session: AsyncSession,
    *,
    application_id: UUID | None = None,
    driver_profile_id: UUID | None = None,
    vehicle_id: UUID,
    submission_id: UUID,
    actor_user_id: UUID,
    payload: VehicleReviewDecisionCreate,
    settings: Settings,
) -> VehicleStageView:
    from app.services.driver_onboarding import _lock_review_users

    await _lock_review_users(
        session,
        actor_user_id=actor_user_id,
        application_id=application_id,
        driver_profile_id=driver_profile_id,
        capability=Capability.VEHICLE_DOCUMENTS_DECIDE,
    )
    now = await database_clock(session)
    authority_id = application_id or driver_profile_id
    if authority_id is None:
        raise _error("DRIVER_PROFILE_NOT_FOUND", "Driver documents were not found", 404)
    fingerprint = _decision_fingerprint(
        application_id=authority_id,
        submission_id=submission_id,
        payload=payload,
    )
    retry_view = await _decision_retry_view(
        session,
        submission_id=submission_id,
        client_request_id=payload.client_request_id,
        fingerprint=fingerprint,
    )
    if retry_view is None:
        _validate_decision(payload, now=now)
    application = await session.scalar(
        select(DriverApplication)
        .where(
            DriverApplication.id == application_id
            if application_id
            else DriverApplication.driver_profile_id == driver_profile_id
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if application_id and application is None:
        raise _error("DRIVER_APPLICATION_NOT_FOUND", "Driver application was not found", 404)
    profile_id = application.driver_profile_id if application else authority_id
    await acquire_work_eligibility_lock(
        session, driver_profile_id=profile_id, vehicle_id=vehicle_id
    )
    profile = await session.scalar(
        select(DriverProfile).where(DriverProfile.id == profile_id).with_for_update()
    )
    vehicle = await session.scalar(
        select(Vehicle)
        .where(Vehicle.id == vehicle_id, Vehicle.driver_profile_id == profile_id)
        .with_for_update()
    )
    submission = await session.scalar(
        select(VehicleEvidenceSubmission)
        .where(
            VehicleEvidenceSubmission.id == submission_id,
            VehicleEvidenceSubmission.vehicle_id == vehicle_id,
        )
        .with_for_update()
    )
    if profile is None or vehicle is None or submission is None:
        raise _error("VEHICLE_NOT_FOUND", "Vehicle was not found", status.HTTP_404_NOT_FOUND)
    await require_evidence_review_open(session, profile.id)
    retry_view = await _decision_retry_view(
        session,
        submission_id=submission_id,
        client_request_id=payload.client_request_id,
        fingerprint=fingerprint,
    )
    if retry_view is not None:
        await reconcile_application_approval(
            session,
            application=application,
            driver_profile_id=profile.id,
            actor_user_id=actor_user_id,
            source_entity_type="vehicle_evidence_submission",
            source_entity_id=submission.id,
            settings=settings,
        )
        return retry_view
    current = await _latest_submission(session, vehicle.id, lock=True)
    if current is None or current.id != submission.id:
        raise _error(
            "VEHICLE_REVISION_STALE",
            "Only the current vehicle revision can be reviewed",
            status.HTTP_409_CONFLICT,
        )
    previous = await _latest_decision(session, submission.id, lock=True)
    require_submission_payload(submission)
    if previous is None:
        if submission.status != KycSubmissionStatus.PENDING_REVIEW.value:
            raise _error(
                "VEHICLE_LEGACY_REVISION_UNTRUSTED",
                "Legacy vehicle evidence requires a fresh revision",
                status.HTTP_409_CONFLICT,
            )
        sequence = 1
    elif (
        previous.decision == KycSubmissionStatus.APPROVED.value
        and payload.decision == KycSubmissionStatus.EXPIRED
    ):
        sequence = previous.sequence + 1
    else:
        raise _error(
            "VEHICLE_ALREADY_DECIDED",
            "The current vehicle revision already has a terminal decision",
            status.HTTP_409_CONFLICT,
        )
    documents = await _documents(session, submission.id)
    if payload.decision == KycSubmissionStatus.APPROVED:
        if vehicle.vehicle_type != VehicleType.CAR.value or not _snapshot_matches(
            vehicle, submission
        ):
            raise _error(
                "VEHICLE_CURRENT_EVIDENCE_MISMATCH",
                "Approval requires the current owned pilot car revision",
                status.HTTP_409_CONFLICT,
            )
        # D226: a car recorded before the year rule cannot be approved.
        if vehicle.year is None or vehicle.year < MIN_CAR_YEAR:
            raise _error("VEHICLE_YEAR_NOT_ACCEPTED", CAR_YEAR_MESSAGE, status.HTTP_409_CONFLICT)
        await _require_files(
            session,
            file_ids=documents,
            actor_user_id=profile.user_id,
            purpose=FilePurpose.VEHICLE_EVIDENCE,
        )
        await _require_review_reads(
            session,
            submission=submission,
            actor_user_id=actor_user_id,
            document_file_ids=documents,
        )
    from app.services.document_reviews import document_outcomes, validate_document_reviews

    if previous is not None:
        # The only subsequent decision allowed above expires an approval.
        # Preserve its facts; this actor is not accepting the documents again.
        document_reviews = document_outcomes(previous, documents)
        valid_until = previous.valid_until
    else:
        await validate_document_reviews(
            session,
            payload=payload,
            documents=documents,
            submission_id=submission.id,
            actor_user_id=actor_user_id,
            vehicle=True,
        )
        document_reviews = {
            key: item.model_dump(mode="json") for key, item in payload.document_reviews.items()
        }
        valid_until = (
            approval_valid_until(payload)
            if payload.decision == KycSubmissionStatus.APPROVED
            else payload.valid_until
        )
    decision = VehicleEvidenceReviewDecision(
        submission_id=submission.id,
        sequence=sequence,
        client_request_id=payload.client_request_id,
        request_fingerprint=fingerprint,
        document_reviews=document_reviews,
        decision=payload.decision.value,
        reason_code=payload.reason_code.value,
        owner_match_confirmed=payload.owner_match_confirmed,
        vehicle_identity_confirmed=payload.vehicle_identity_confirmed,
        roadworthy_confirmed=payload.roadworthy_confirmed,
        pilot_car_confirmed=payload.pilot_car_confirmed,
        documents_readable_confirmed=payload.documents_readable_confirmed,
        valid_until=valid_until,
        decided_by_user_id=actor_user_id,
    )
    session.add(decision)
    submission.status = payload.decision.value
    await session.flush()
    from app.services.driver_review_notifications import create_driver_review_notices

    await create_driver_review_notices(
        session,
        profile=profile,
        decision_id=decision.id,
        vehicle=True,
        decision=payload.decision,
        settings=settings,
    )
    await reconcile_application_approval(
        session,
        application=application,
        driver_profile_id=profile.id,
        actor_user_id=actor_user_id,
        source_entity_type="vehicle_evidence_submission",
        source_entity_id=submission.id,
        settings=settings,
    )
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=f"admin.driver_vehicle.{payload.decision.value}",
        entity_type="vehicle_evidence_submission",
        entity_id=str(submission.id),
        metadata={
            "driver_profile_id": str(profile.id),
            "vehicle_id": str(vehicle.id),
            "version": submission.version,
            "sequence": sequence,
            "reason_code": payload.reason_code.value,
            "valid_until": decision.valid_until.isoformat() if decision.valid_until else None,
        },
    )
    return VehicleStageView(vehicle, submission, decision, documents)


async def expire_due_vehicle_approvals(sessionmaker: Any, *, limit: int = 100) -> dict[str, int]:
    """Expire due car approvals, each in its own transaction.

    An approval that fails or waits on a lock is rolled back whole, counted
    and reported, and the next run tries it again; the others still expire.
    An approval counts as expired only after its commit."""
    expired = busy = failed = 0
    async with sessionmaker() as session:
        approval_ids = await _due_vehicle_approval_ids(session, limit=limit)
    for approval_id in approval_ids:
        async with sessionmaker() as session:
            try:
                changed = await _expire_vehicle_approval(session, approval_id)
                await session.commit()
            except Exception as exc:
                await session.rollback()
                if database_sqlstate(exc) == LOCK_NOT_AVAILABLE:
                    busy += 1
                else:
                    failed += 1
                report_unexpected(exc)
                continue
            expired += changed
    return {"expired": expired, "busy": busy, "failed": failed}


async def _due_vehicle_approval_ids(session: AsyncSession, *, limit: int) -> list[UUID]:
    """Approved decisions past their date with no later decision, oldest first."""
    now = await database_clock(session)
    later = aliased(VehicleEvidenceReviewDecision)
    return list(
        (
            await session.scalars(
                select(VehicleEvidenceReviewDecision.id)
                .where(
                    VehicleEvidenceReviewDecision.decision == KycSubmissionStatus.APPROVED.value,
                    VehicleEvidenceReviewDecision.valid_until <= now,
                    ~select(later.id)
                    .where(
                        later.submission_id == VehicleEvidenceReviewDecision.submission_id,
                        later.sequence > VehicleEvidenceReviewDecision.sequence,
                    )
                    .exists(),
                )
                .order_by(
                    VehicleEvidenceReviewDecision.valid_until,
                    VehicleEvidenceReviewDecision.id,
                )
                .limit(limit)
            )
        ).all()
    )


async def _expire_vehicle_approval(session: AsyncSession, approval_id: UUID) -> bool:
    """Expire one due approval if it is still the latest decision on its
    submission. The caller commits."""
    now = await database_clock(session)
    approved = await session.get(VehicleEvidenceReviewDecision, approval_id)
    if approved is None:
        return False
    submission = await session.get(VehicleEvidenceSubmission, approved.submission_id)
    if submission is None:
        return False
    vehicle = await session.get(Vehicle, submission.vehicle_id)
    if vehicle is None:
        return False
    profile = await session.get(DriverProfile, vehicle.driver_profile_id)
    if profile is None:
        return False
    await acquire_work_eligibility_lock(
        session, driver_profile_id=profile.id, vehicle_id=vehicle.id
    )
    submission = await session.scalar(
        select(VehicleEvidenceSubmission)
        .where(VehicleEvidenceSubmission.id == submission.id)
        .with_for_update()
    )
    latest = await _latest_decision(session, approved.submission_id, lock=True)
    if (
        submission is None
        or submission.status != KycSubmissionStatus.APPROVED.value
        or latest is None
        or latest.id != approved.id
        or latest.valid_until is None
        or _aware_utc(latest.valid_until) > _aware_utc(now)
    ):
        return False
    await end_vehicle_approval(
        session, approved=approved, submission=submission, driver_profile_id=profile.id
    )
    await reconcile_driver_work_eligibility(session, driver_profile_id=profile.id, now=now)
    return True


async def end_vehicle_approval(
    session: AsyncSession,
    *,
    approved: VehicleEvidenceReviewDecision,
    submission: VehicleEvidenceSubmission,
    driver_profile_id: UUID,
    actor_user_id: UUID | None = None,
) -> None:
    """Record that a locked submission's approval has ended: past its date, or by the
    staff member named. The car needs new papers from then on."""
    application_id = await session.scalar(
        select(DriverApplication.id).where(DriverApplication.driver_profile_id == driver_profile_id)
    )
    from app.services.document_reviews import document_outcomes

    request_id = uuid4()
    payload = VehicleReviewDecisionCreate(
        client_request_id=request_id,
        decision=KycSubmissionStatus.EXPIRED,
        reason_code=VehicleReviewReason.EXPIRED_EVIDENCE,
    )
    session.add(
        VehicleEvidenceReviewDecision(
            submission_id=submission.id,
            sequence=approved.sequence + 1,
            client_request_id=request_id,
            request_fingerprint=_decision_fingerprint(
                # As in the manual review: a driver without an application is decided
                # on their profile.
                application_id=application_id or driver_profile_id,
                submission_id=submission.id,
                payload=payload,
            ),
            decision=KycSubmissionStatus.EXPIRED.value,
            reason_code=VehicleReviewReason.EXPIRED_EVIDENCE.value,
            owner_match_confirmed=False,
            vehicle_identity_confirmed=False,
            roadworthy_confirmed=False,
            pilot_car_confirmed=False,
            documents_readable_confirmed=False,
            valid_until=approved.valid_until,
            document_reviews=document_outcomes(approved, await _documents(session, submission.id)),
            decided_by_user_id=actor_user_id,
        )
    )
    submission.status = KycSubmissionStatus.EXPIRED.value
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=f"{'admin' if actor_user_id else 'system'}.driver_vehicle.expired",
        entity_type="vehicle_evidence_submission",
        entity_id=str(submission.id),
        metadata={
            "application_id": str(application_id) if application_id else None,
            "driver_profile_id": str(driver_profile_id),
            "vehicle_id": str(submission.vehicle_id),
            "version": submission.version,
            "sequence": approved.sequence + 1,
            "reason_code": VehicleReviewReason.EXPIRED_EVIDENCE.value,
        },
    )
