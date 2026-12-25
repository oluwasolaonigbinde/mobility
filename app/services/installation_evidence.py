import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.db.integrity import integrity_constraint_name
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.driver import DriverProfile
from app.models.installation_evidence import (
    InstallationEvidencePhoto,
    InstallationEvidenceStatus,
    InstallationEvidenceSubmission,
)
from app.models.stored_file import FilePurpose, FileScanStatus, StoredFile
from app.models.vehicle import Vehicle
from app.schemas.campaign_assignments import AssignmentReadinessRead, CampaignAssignmentTransition
from app.schemas.installation_evidence import (
    InstallationEvidenceCreate,
)
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.campaign_lifecycle import assignment_window_open, job_has_ended
from app.services.design_changes import job_designs
from app.services.payout_rule_serialization import acquire_campaign_terms_lock, database_clock
from app.services.vehicle_onboarding import acquire_work_eligibility_lock

# Client rule (installation photos, client answers item 4): the driver or an admin uploads
# these five views, and an approval is valid for seven days.
INSTALLATION_EVIDENCE_VIEWS = ("front", "back", "left", "right", "close_up")
INSTALLATION_PHOTO_VALIDITY_HOURS = 168


def _error(code: str, message: str, status_code: int) -> AppError:
    return AppError(code, message, status_code=status_code)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


async def _assignment_context(
    session: AsyncSession,
    *,
    assignment_id: UUID,
    lock: bool,
) -> tuple[CampaignAssignment, DriverProfile, Vehicle]:
    query = select(CampaignAssignment).where(CampaignAssignment.id == assignment_id)
    if lock:
        query = query.with_for_update()
    assignment = await session.scalar(query)
    if assignment is None:
        raise _error(
            "CAMPAIGN_ASSIGNMENT_NOT_FOUND",
            "Campaign assignment was not found",
            status.HTTP_404_NOT_FOUND,
        )
    profile_query = select(DriverProfile).where(DriverProfile.id == assignment.driver_profile_id)
    vehicle_query = select(Vehicle).where(Vehicle.id == assignment.vehicle_id)
    if lock:
        profile_query = profile_query.with_for_update()
        vehicle_query = vehicle_query.with_for_update()
    profile = await session.scalar(profile_query)
    vehicle = await session.scalar(vehicle_query)
    if profile is None or vehicle is None or vehicle.driver_profile_id != profile.id:
        raise _error(
            "CAMPAIGN_ASSIGNMENT_NOT_FOUND",
            "Campaign assignment was not found",
            status.HTTP_404_NOT_FOUND,
        )
    return assignment, profile, vehicle


def _submission_fingerprint(payload: InstallationEvidenceCreate, creative_id: UUID | None) -> str:
    document = {
        "creative_id": str(creative_id),
        "device_id": str(payload.device_id),
        "captured_at": payload.captured_at.isoformat(),
        "photos": sorted(
            (
                {"view": photo.view, "stored_file_id": str(photo.stored_file_id)}
                for photo in payload.photos
            ),
            key=lambda row: row["view"],
        ),
        "metadata": payload.metadata,
    }
    return hashlib.sha256(
        json.dumps(document, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


async def submit_installation_evidence(  # noqa: C901
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    actor_role: Literal["driver", "admin"],
    assignment_id: UUID,
    payload: InstallationEvidenceCreate,
    settings: Settings,
) -> InstallationEvidenceSubmission:
    views = INSTALLATION_EVIDENCE_VIEWS
    campaign_id = await session.scalar(
        select(CampaignAssignment.campaign_id).where(CampaignAssignment.id == assignment_id)
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    if actor_role == "admin":
        await require_active_admin(
            session, actor_user_id, capability=Capability.INSTALLATION_SUBMIT
        )
    if campaign_id is None:
        raise _error(
            "CAMPAIGN_ASSIGNMENT_NOT_FOUND",
            "Campaign assignment was not found",
            status.HTTP_404_NOT_FOUND,
        )
    assignment, profile, _vehicle = await _assignment_context(
        session, assignment_id=assignment_id, lock=True
    )
    if actor_role == "driver" and profile.user_id != actor_user_id:
        raise _error(
            "CAMPAIGN_ASSIGNMENT_NOT_FOUND",
            "Campaign assignment was not found",
            status.HTTP_404_NOT_FOUND,
        )
    if assignment.status not in {
        CampaignAssignmentStatus.ACCEPTED.value,
        CampaignAssignmentStatus.ACTIVE.value,
    }:
        raise _error(
            "INSTALLATION_EVIDENCE_NOT_ALLOWED",
            "Installation evidence is not allowed in this assignment state",
            status.HTTP_409_CONFLICT,
        )

    existing = await session.scalar(
        select(InstallationEvidenceSubmission).where(
            InstallationEvidenceSubmission.assignment_id == assignment.id,
            InstallationEvidenceSubmission.submitted_by_user_id == actor_user_id,
            InstallationEvidenceSubmission.client_request_id == payload.client_request_id,
        )
    )
    designs = await job_designs(session, assignment.id)
    # A retry that names no design means the one it first sent, even if the car changed since.
    creative_id = payload.creative_id or (
        existing.creative_id if existing is not None else designs.on_car
    )
    fingerprint = _submission_fingerprint(payload, creative_id)
    if existing is not None:
        if existing.request_fingerprint != fingerprint:
            raise _error(
                "INSTALLATION_EVIDENCE_RETRY_CONFLICT",
                "The retry does not match the original evidence submission",
                status.HTTP_409_CONFLICT,
            )
        return existing
    open_job = select(assignment_window_open()).where(CampaignAssignment.id == assignment.id)
    if not await session.scalar(open_job):
        raise _error(
            "JOB_NOT_OPEN",
            "This job has ended, so it needs no more photos",
            status.HTTP_409_CONFLICT,
        )

    pending = await session.scalar(
        select(InstallationEvidenceSubmission.id).where(
            InstallationEvidenceSubmission.assignment_id == assignment.id,
            InstallationEvidenceSubmission.status
            == InstallationEvidenceStatus.PENDING_REVIEW.value,
        )
    )
    if pending is not None:
        raise _error(
            "INSTALLATION_EVIDENCE_REVIEW_PENDING",
            "Installation evidence is already pending review",
            status.HTTP_409_CONFLICT,
        )
    if not designs.allow(creative_id):
        raise _error(
            "INSTALLATION_EVIDENCE_DESIGN_INVALID",
            "These photos must show the design on this car or the one replacing it",
            status.HTTP_409_CONFLICT,
        )
    submitted_views = [photo.view for photo in payload.photos]
    if len(submitted_views) != len(set(submitted_views)) or set(submitted_views) != set(views):
        raise _error(
            "INSTALLATION_EVIDENCE_VIEWS_INVALID",
            "Evidence must contain exactly the required views",
            status.HTTP_422_UNPROCESSABLE_ENTITY,
        )
    now = await database_clock(session)
    if _aware(payload.captured_at) > _aware(now):
        raise _error(
            "INSTALLATION_EVIDENCE_CAPTURE_TIME_INVALID",
            "Evidence capture time cannot be in the future",
            status.HTTP_422_UNPROCESSABLE_ENTITY,
        )
    file_ids = [photo.stored_file_id for photo in payload.photos]
    files = list(
        (
            await session.scalars(
                select(StoredFile)
                .where(StoredFile.id.in_(file_ids))
                .order_by(StoredFile.id)
                .with_for_update()
            )
        ).all()
    )
    if len(files) != len(file_ids) or any(
        stored_file.subject_user_id != profile.user_id
        or stored_file.purpose != FilePurpose.INSTALLATION_EVIDENCE.value
        or stored_file.scan_status != FileScanStatus.CLEAN.value
        or not stored_file.content_type.startswith("image/")
        for stored_file in files
    ):
        raise _error(
            "INSTALLATION_EVIDENCE_FILE_INVALID",
            "Every evidence photo must be a clean assignment-driver image",
            status.HTTP_409_CONFLICT,
        )
    revision = (
        await session.scalar(
            select(func.max(InstallationEvidenceSubmission.revision)).where(
                InstallationEvidenceSubmission.assignment_id == assignment.id
            )
        )
        or 0
    ) + 1
    submission = InstallationEvidenceSubmission(
        assignment_id=assignment.id,
        campaign_id=assignment.campaign_id,
        creative_id=creative_id,
        driver_profile_id=assignment.driver_profile_id,
        vehicle_id=assignment.vehicle_id,
        submitted_by_user_id=actor_user_id,
        revision=revision,
        client_request_id=payload.client_request_id,
        request_fingerprint=fingerprint,
        device_id=payload.device_id,
        captured_at=payload.captured_at,
        required_views=list(views),
        status=InstallationEvidenceStatus.PENDING_REVIEW.value,
        evidence_metadata=payload.metadata,
        submitted_at=now,
    )
    try:
        async with session.begin_nested():
            session.add(submission)
            await session.flush()
    except IntegrityError as exc:
        raced = await session.scalar(
            select(InstallationEvidenceSubmission).where(
                InstallationEvidenceSubmission.assignment_id == assignment.id,
                InstallationEvidenceSubmission.submitted_by_user_id == actor_user_id,
                InstallationEvidenceSubmission.client_request_id == payload.client_request_id,
            )
        )
        if raced is not None:
            if raced.request_fingerprint != fingerprint:
                raise _error(
                    "INSTALLATION_EVIDENCE_RETRY_CONFLICT",
                    "The retry does not match the original evidence submission",
                    status.HTTP_409_CONFLICT,
                ) from None
            return raced
        if integrity_constraint_name(exc) == "uq_installation_evidence_assignment_pending":
            raise _error(
                "INSTALLATION_EVIDENCE_REVIEW_PENDING",
                "Installation evidence is already pending review",
                status.HTTP_409_CONFLICT,
            ) from None
        raise
    for photo in payload.photos:
        session.add(
            InstallationEvidencePhoto(
                submission_id=submission.id,
                view_code=photo.view,
                stored_file_id=photo.stored_file_id,
            )
        )
    try:
        await session.flush()
    except IntegrityError as exc:
        if integrity_constraint_name(exc) == "uq_installation_evidence_photo_file":
            raise _error(
                "INSTALLATION_EVIDENCE_FILE_ALREADY_USED",
                "An evidence file is already bound to another immutable submission",
                status.HTTP_409_CONFLICT,
            ) from None
        raise
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="installation_evidence.submitted",
        entity_type="installation_evidence_submission",
        entity_id=str(submission.id),
        metadata={
            "assignment_id": str(assignment.id),
            "vehicle_id": str(assignment.vehicle_id),
            "creative_id": str(creative_id),
            "revision": revision,
            "views": list(views),
        },
    )
    return submission


async def list_evidence(
    session: AsyncSession,
    *,
    assignment_id: UUID | None = None,
    pending_only: bool = False,
) -> list[InstallationEvidenceSubmission]:
    query = select(InstallationEvidenceSubmission)
    if assignment_id is not None:
        query = query.where(InstallationEvidenceSubmission.assignment_id == assignment_id)
    if pending_only:
        query = query.where(
            InstallationEvidenceSubmission.status == InstallationEvidenceStatus.PENDING_REVIEW.value
        )
    return list(
        (
            await session.scalars(
                query.order_by(
                    InstallationEvidenceSubmission.submitted_at,
                    InstallationEvidenceSubmission.id,
                )
            )
        ).all()
    )


async def list_photos(
    session: AsyncSession, submission_id: UUID
) -> list[InstallationEvidencePhoto]:
    return list(
        (
            await session.scalars(
                select(InstallationEvidencePhoto)
                .where(InstallationEvidencePhoto.submission_id == submission_id)
                .order_by(InstallationEvidencePhoto.view_code)
            )
        ).all()
    )


async def review_installation_evidence(  # noqa: C901
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    submission_id: UUID,
    approve: bool,
    reason: str | None,
    settings: Settings,
) -> tuple[InstallationEvidenceSubmission, AssignmentReadinessRead | None]:
    context = (
        await session.execute(
            select(
                InstallationEvidenceSubmission.campaign_id,
                InstallationEvidenceSubmission.driver_profile_id,
                InstallationEvidenceSubmission.vehicle_id,
            ).where(InstallationEvidenceSubmission.id == submission_id)
        )
    ).one_or_none()
    campaign_id = context[0] if context else None
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.INSTALLATION_REVIEW)
    if campaign_id is None:
        raise _error(
            "INSTALLATION_EVIDENCE_NOT_FOUND",
            "Installation evidence was not found",
            status.HTTP_404_NOT_FOUND,
        )
    assert context is not None
    await acquire_work_eligibility_lock(
        session, driver_profile_id=context[1], vehicle_id=context[2]
    )
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == campaign_id).with_for_update()
    )
    submission = await session.scalar(
        select(InstallationEvidenceSubmission)
        .where(InstallationEvidenceSubmission.id == submission_id)
        .with_for_update()
    )
    assert campaign is not None and submission is not None
    assignment, _, _ = await _assignment_context(
        session, assignment_id=submission.assignment_id, lock=True
    )
    # Photos of a cancelled or ended campaign, or of a job no longer accepted
    # or active, take no decision (as artwork; walk fault 3).
    from app.services.campaigns import ensure_campaign_open_for_review

    now = await database_clock(session)
    ensure_campaign_open_for_review(campaign, now=now)
    if assignment.status not in {"accepted", "active"} or await job_has_ended(
        session, assignment.id, now=now
    ):
        raise _error(
            "JOB_NOT_OPEN",
            "This job was cancelled or has ended, so its photos cannot be decided",
            status.HTTP_409_CONFLICT,
        )
    if submission.status != InstallationEvidenceStatus.PENDING_REVIEW.value:
        raise _error(
            "INSTALLATION_EVIDENCE_ALREADY_REVIEWED",
            "Installation evidence has already been reviewed",
            status.HTTP_409_CONFLICT,
        )
    if not approve and not reason:
        raise _error(
            "INSTALLATION_EVIDENCE_REJECTION_REASON_REQUIRED",
            "A rejection reason is required",
            status.HTTP_422_UNPROCESSABLE_ENTITY,
        )
    if approve and not (await job_designs(session, assignment.id)).allow(submission.creative_id):
        raise _error(
            "INSTALLATION_EVIDENCE_DESIGN_INVALID",
            "This car has a newer design now, so these photos can't be approved. Send them back",
            status.HTTP_409_CONFLICT,
        )
    photos = await list_photos(session, submission.id)
    files = list(
        (
            await session.scalars(
                select(StoredFile)
                .where(StoredFile.id.in_([photo.stored_file_id for photo in photos]))
                .order_by(StoredFile.id)
                .with_for_update()
            )
        ).all()
    )
    subject_user_id = await session.scalar(
        select(DriverProfile.user_id).where(DriverProfile.id == submission.driver_profile_id)
    )
    if approve and (
        len(files) != len(photos)
        or any(
            stored_file.subject_user_id != subject_user_id
            or stored_file.purpose != FilePurpose.INSTALLATION_EVIDENCE.value
            or stored_file.scan_status != FileScanStatus.CLEAN.value
            or not stored_file.content_type.startswith("image/")
            for stored_file in files
        )
    ):
        raise _error(
            "INSTALLATION_EVIDENCE_FILE_INVALID",
            "The exact submitted evidence files are no longer clean and valid",
            status.HTTP_409_CONFLICT,
        )
    now = await database_clock(session)
    if approve:
        prior = list(
            (
                await session.scalars(
                    select(InstallationEvidenceSubmission)
                    .where(
                        InstallationEvidenceSubmission.assignment_id == submission.assignment_id,
                        InstallationEvidenceSubmission.status
                        == InstallationEvidenceStatus.APPROVED.value,
                    )
                    .order_by(InstallationEvidenceSubmission.id)
                    .with_for_update()
                )
            ).all()
        )
        for old_submission in prior:
            old_submission.status = InstallationEvidenceStatus.EXPIRED.value
        submission.status = InstallationEvidenceStatus.APPROVED.value
        submission.approved_until = now + timedelta(hours=INSTALLATION_PHOTO_VALIDITY_HOURS)
        action = "installation_evidence.approved"
    else:
        submission.status = InstallationEvidenceStatus.REJECTED.value
        submission.rejection_reason = reason
        action = "installation_evidence.rejected"
    submission.reviewed_by_user_id = actor_user_id
    submission.reviewed_at = now
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=action,
        entity_type="installation_evidence_submission",
        entity_id=str(submission.id),
        metadata={
            "assignment_id": str(submission.assignment_id),
            "revision": submission.revision,
            "reason": reason if not approve else None,
        },
    )
    activation = None
    if approve:
        await session.flush()
        activation = await _activate_approved_installation(
            session,
            actor_user_id=actor_user_id,
            assignment_id=submission.assignment_id,
            settings=settings,
        )
    return submission, activation


async def _activate_approved_installation(
    session: AsyncSession, *, actor_user_id: UUID, assignment_id: UUID, settings: Settings
) -> AssignmentReadinessRead:
    from app.services.campaign_assignments import activate_admin_assignment

    # Only activation rolls back: approval and its audit were flushed first.
    try:
        async with session.begin_nested():
            await activate_admin_assignment(
                session,
                admin_user_id=actor_user_id,
                assignment_id=assignment_id,
                payload=CampaignAssignmentTransition(),
                settings=settings,
                capability=Capability.INSTALLATION_REVIEW,
            )
    except AppError as exc:
        if exc.status_code in {401, 403, 404}:
            raise
        from app.services.campaign_assignments import activation_blocker

        return activation_blocker(assignment_id, exc)
    return AssignmentReadinessRead(
        assignment_id=assignment_id,
        ready=True,
        message="Installation approved and job started.",
    )


async def ensure_current_approved_installation_evidence(
    session: AsyncSession,
    *,
    assignment: CampaignAssignment,
    settings: Settings,
    now: datetime,
    lock: bool = False,
) -> InstallationEvidenceSubmission:
    query = (
        select(InstallationEvidenceSubmission)
        .where(
            InstallationEvidenceSubmission.assignment_id == assignment.id,
            InstallationEvidenceSubmission.campaign_id == assignment.campaign_id,
            InstallationEvidenceSubmission.driver_profile_id == assignment.driver_profile_id,
            InstallationEvidenceSubmission.vehicle_id == assignment.vehicle_id,
            InstallationEvidenceSubmission.status == InstallationEvidenceStatus.APPROVED.value,
        )
        .order_by(
            InstallationEvidenceSubmission.revision.desc(),
            InstallationEvidenceSubmission.id.desc(),
        )
        .limit(1)
    )
    if lock:
        query = query.with_for_update()
    evidence = await session.scalar(query)
    if evidence is None or evidence.approved_until is None:
        raise _error(
            "APPROVED_INSTALLATION_EVIDENCE_REQUIRED",
            "Current approved installation evidence is required",
            status.HTTP_409_CONFLICT,
        )
    if _aware(evidence.approved_until) <= _aware(now):
        raise _error(
            "INSTALLATION_EVIDENCE_EXPIRED",
            "Installation evidence has expired",
            status.HTTP_409_CONFLICT,
        )
    return evidence
