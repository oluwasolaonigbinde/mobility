from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, status
from sqlalchemy import select

from app.api.v1.dependencies import (
    DriverUserDependency,
    SessionDependency,
    SettingsDependency,
    StorageDependency,
    staff,
)
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverProfile
from app.models.evidence_verification import (
    EvidenceVerification,
    EvidenceVerificationStatus,
    EvidenceVerificationType,
)
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.models.stored_file import StoredFile
from app.models.user import User
from app.schemas.evidence_verification import (
    AdminEvidenceVerificationList,
    EvidenceVerificationRead,
    PhysicalSpotCheckCreate,
)
from app.schemas.installation_evidence import (
    DriverInstallationEvidenceList,
    DriverInstallationEvidenceRead,
    InstallationEvidenceCreate,
    InstallationEvidenceDecision,
    InstallationEvidenceList,
    InstallationEvidencePhotoRead,
    InstallationEvidencePolicyRead,
    InstallationEvidenceRead,
)
from app.schemas.stored_files import (
    FileUploadCreate,
    FileUploadRead,
    PresignedPostRead,
    StoredFileRead,
)
from app.services.audit import create_audit_event
from app.services.evidence_verification import (
    list_admin_verifications,
    record_physical_spot_check,
)
from app.services.installation_evidence import (
    INSTALLATION_EVIDENCE_VIEWS,
    INSTALLATION_PHOTO_VALIDITY_HOURS,
    list_evidence,
    list_photos,
    review_installation_evidence,
    submit_installation_evidence,
)
from app.services.stored_files import (
    confirm_admin_installation_upload,
    create_admin_installation_upload_intent,
)

router = APIRouter(tags=["Installation evidence"])


async def require_history_assignment(
    session: SessionDependency,
    *,
    assignment_id: UUID,
    driver_user_id: UUID | None = None,
) -> None:
    query = select(CampaignAssignment.id).where(CampaignAssignment.id == assignment_id)
    if driver_user_id is not None:
        query = query.join(
            DriverProfile, DriverProfile.id == CampaignAssignment.driver_profile_id
        ).where(DriverProfile.user_id == driver_user_id)
    if await session.scalar(query) is None:
        raise AppError(
            "CAMPAIGN_ASSIGNMENT_NOT_FOUND",
            "Campaign assignment was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )


async def evidence_response(
    session: SessionDependency,
    submission: InstallationEvidenceSubmission,
    photos: list | None = None,
) -> InstallationEvidenceRead:
    if photos is None:
        photos = await list_photos(session, submission.id)
    return InstallationEvidenceRead(
        id=submission.id,
        assignment_id=submission.assignment_id,
        campaign_id=submission.campaign_id,
        creative_id=submission.creative_id,
        driver_profile_id=submission.driver_profile_id,
        vehicle_id=submission.vehicle_id,
        submitted_by_user_id=submission.submitted_by_user_id,
        reviewed_by_user_id=submission.reviewed_by_user_id,
        revision=submission.revision,
        device_id=submission.device_id,
        captured_at=submission.captured_at,
        status=submission.status,
        rejection_reason=submission.rejection_reason,
        reviewed_at=submission.reviewed_at,
        approved_until=submission.approved_until,
        photos=[
            InstallationEvidencePhotoRead(view=photo.view_code, stored_file_id=photo.stored_file_id)
            for photo in photos
        ],
        metadata=submission.evidence_metadata,
        submitted_at=submission.submitted_at,
    )


async def driver_evidence_response(
    session: SessionDependency,
    submission: InstallationEvidenceSubmission,
    *,
    driver_user_id: UUID,
) -> DriverInstallationEvidenceRead:
    read = DriverInstallationEvidenceRead.model_validate(
        await evidence_response(session, submission), from_attributes=True
    )
    if submission.submitted_by_user_id != driver_user_id:
        # REQ-385 (D162): a set staff submitted shows the driver no staff device.
        read = read.model_copy(update={"device_id": None})
    return read


def verification_response(row: EvidenceVerification) -> EvidenceVerificationRead:
    return EvidenceVerificationRead(
        id=row.id,
        assignment_id=row.assignment_id,
        campaign_id=row.campaign_id,
        driver_profile_id=row.driver_profile_id,
        vehicle_id=row.vehicle_id,
        source_trip_session_id=row.source_trip_session_id,
        verification_type=row.verification_type,
        status=row.status,
        issued_by_user_id=row.issued_by_user_id,
        resolved_by_user_id=row.resolved_by_user_id,
        fraud_flag_id=row.fraud_flag_id,
        result_note=row.result_note,
        metadata=row.verification_metadata,
        issued_at=row.issued_at,
        resolved_at=row.resolved_at,
    )


@router.get(
    "/driver/installation-evidence/policy",
    response_model=InstallationEvidencePolicyRead,
)
async def driver_evidence_policy(
    _user: DriverUserDependency,
    settings: SettingsDependency,
) -> InstallationEvidencePolicyRead:
    return InstallationEvidencePolicyRead(
        required_views=list(INSTALLATION_EVIDENCE_VIEWS),
        evidence_validity_hours=INSTALLATION_PHOTO_VALIDITY_HOURS,
    )


@router.post(
    "/driver/campaign-assignments/{assignment_id}/installation-evidence",
    response_model=DriverInstallationEvidenceRead,
    status_code=status.HTTP_201_CREATED,
)
async def driver_submit_evidence(
    assignment_id: UUID,
    payload: InstallationEvidenceCreate,
    user: DriverUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> DriverInstallationEvidenceRead:
    submission = await submit_installation_evidence(
        session,
        actor_user_id=user.id,
        actor_role="driver",
        assignment_id=assignment_id,
        payload=payload,
        settings=settings,
    )
    await session.commit()
    return await driver_evidence_response(session, submission, driver_user_id=user.id)


@router.get(
    "/driver/campaign-assignments/{assignment_id}/installation-evidence",
    response_model=DriverInstallationEvidenceList,
)
async def driver_list_evidence(
    assignment_id: UUID,
    user: DriverUserDependency,
    session: SessionDependency,
) -> DriverInstallationEvidenceList:
    await require_history_assignment(
        session,
        assignment_id=assignment_id,
        driver_user_id=user.id,
    )
    rows = await list_evidence(session, assignment_id=assignment_id)
    await create_audit_event(
        session,
        actor_user_id=user.id,
        action="installation_evidence.read",
        entity_type="campaign_assignment",
        entity_id=str(assignment_id),
        metadata={"result_count": len(rows)},
    )
    await session.commit()
    # REQ-315 N5, REQ-385: the driver never sees which staff member reviewed or
    # submitted the photos.
    return DriverInstallationEvidenceList(
        items=[await driver_evidence_response(session, row, driver_user_id=user.id) for row in rows]
    )


@router.post(
    "/admin/campaign-assignments/{assignment_id}/files/uploads",
    response_model=FileUploadRead,
    status_code=status.HTTP_201_CREATED,
)
async def admin_create_evidence_upload(
    assignment_id: UUID,
    payload: FileUploadCreate,
    user: Annotated[User, staff(Capability.INSTALLATION_SUBMIT)],
    session: SessionDependency,
    storage: StorageDependency,
    settings: SettingsDependency,
) -> FileUploadRead:
    intent, post = await create_admin_installation_upload_intent(
        session,
        actor_user_id=user.id,
        assignment_id=assignment_id,
        payload=payload,
        storage=storage,
        settings=settings,
    )
    await session.commit()
    return FileUploadRead(
        upload_id=intent.id,
        expires_at=intent.expires_at,
        upload=PresignedPostRead(url=post.url, fields=post.fields),
    )


@router.post(
    "/admin/campaign-assignments/{assignment_id}/files/uploads/{upload_id}/confirm",
    response_model=StoredFileRead,
    status_code=status.HTTP_201_CREATED,
)
async def admin_confirm_evidence_upload(
    assignment_id: UUID,
    upload_id: UUID,
    user: Annotated[User, staff(Capability.INSTALLATION_SUBMIT)],
    session: SessionDependency,
    storage: StorageDependency,
    settings: SettingsDependency,
) -> StoredFileRead:
    stored_file: StoredFile = await confirm_admin_installation_upload(
        session,
        actor_user_id=user.id,
        assignment_id=assignment_id,
        upload_id=upload_id,
        storage=storage,
        settings=settings,
    )
    await session.commit()
    return StoredFileRead.model_validate(stored_file)


@router.post(
    "/admin/campaign-assignments/{assignment_id}/installation-evidence",
    response_model=InstallationEvidenceRead,
    status_code=status.HTTP_201_CREATED,
)
async def admin_submit_evidence(
    assignment_id: UUID,
    payload: InstallationEvidenceCreate,
    user: Annotated[User, staff(Capability.INSTALLATION_SUBMIT)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> InstallationEvidenceRead:
    submission = await submit_installation_evidence(
        session,
        actor_user_id=user.id,
        actor_role="admin",
        assignment_id=assignment_id,
        payload=payload,
        settings=settings,
    )
    await session.commit()
    return await evidence_response(session, submission)


@router.get(
    "/admin/installation-evidence/pending",
    response_model=InstallationEvidenceList,
)
async def admin_pending_evidence(
    user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> InstallationEvidenceList:
    from sqlalchemy import func

    from app.models.installation_evidence import InstallationEvidencePhoto
    from app.services.admin_worklist_reads import staff_names
    from app.services.work_sources import photos_waiting_clause

    # The `photos` work predicate: unfinished jobs on open campaigns only.
    query = select(InstallationEvidenceSubmission).where(photos_waiting_clause())
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    rows = list(
        (
            await session.scalars(
                query.order_by(
                    InstallationEvidenceSubmission.submitted_at, InstallationEvidenceSubmission.id
                )
                .limit(limit)
                .offset(offset)
            )
        ).all()
    )
    drivers, campaigns = await staff_names(
        session, {row.driver_profile_id for row in rows}, {row.campaign_id for row in rows}
    )
    from collections import defaultdict

    photos = defaultdict(list)
    for photo in (
        await session.scalars(
            select(InstallationEvidencePhoto)
            .where(InstallationEvidencePhoto.submission_id.in_({row.id for row in rows}))
            .order_by(InstallationEvidencePhoto.view_code)
        )
    ).all():
        photos[photo.submission_id].append(photo)
    await create_audit_event(
        session,
        actor_user_id=user.id,
        action="installation_evidence.queue_read",
        entity_type="installation_evidence_submission",
        entity_id="pending",
        metadata={"result_count": len(rows)},
    )
    await session.commit()
    return InstallationEvidenceList(
        items=[
            (await evidence_response(session, row, photos=photos[row.id])).model_copy(
                update={
                    "driver_name": drivers.get(row.driver_profile_id),
                    "campaign_name": campaigns.get(row.campaign_id),
                }
            )
            for row in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/admin/campaign-assignments/{assignment_id}/installation-evidence",
    response_model=InstallationEvidenceList,
)
async def admin_evidence_history(
    assignment_id: UUID,
    user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> InstallationEvidenceList:
    await require_history_assignment(session, assignment_id=assignment_id)
    rows = await list_evidence(session, assignment_id=assignment_id)
    await create_audit_event(
        session,
        actor_user_id=user.id,
        action="installation_evidence.history_read",
        entity_type="campaign_assignment",
        entity_id=str(assignment_id),
        metadata={"result_count": len(rows)},
    )
    await session.commit()
    return InstallationEvidenceList(items=[await evidence_response(session, row) for row in rows])


@router.post(
    "/admin/installation-evidence/{submission_id}/approve",
    response_model=InstallationEvidenceRead,
)
async def admin_approve_evidence(
    submission_id: UUID,
    payload: InstallationEvidenceDecision,
    user: Annotated[User, staff(Capability.INSTALLATION_REVIEW)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> InstallationEvidenceRead:
    submission, activation = await review_installation_evidence(
        session,
        actor_user_id=user.id,
        submission_id=submission_id,
        approve=True,
        reason=payload.reason,
        settings=settings,
    )
    await session.commit()
    return (await evidence_response(session, submission)).model_copy(
        update={"activation": activation}
    )


@router.post(
    "/admin/installation-evidence/{submission_id}/reject",
    response_model=InstallationEvidenceRead,
)
async def admin_reject_evidence(
    submission_id: UUID,
    payload: InstallationEvidenceDecision,
    user: Annotated[User, staff(Capability.INSTALLATION_REVIEW)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> InstallationEvidenceRead:
    submission, _ = await review_installation_evidence(
        session,
        actor_user_id=user.id,
        submission_id=submission_id,
        approve=False,
        reason=payload.reason,
        settings=settings,
    )
    await session.commit()
    return await evidence_response(session, submission)


@router.get(
    "/admin/evidence-verifications",
    response_model=AdminEvidenceVerificationList,
    summary="List physical spot checks",
)
async def admin_evidence_verifications(
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    verification_status: Annotated[EvidenceVerificationStatus | None, Query(alias="status")] = None,
    verification_type: EvidenceVerificationType | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
    oldest_first: bool = False,
    verification_id: UUID | None = None,
    driver_profile_id: UUID | None = None,
    campaign_id: UUID | None = None,
    trip_session_id: UUID | None = None,
) -> AdminEvidenceVerificationList:
    rows, total = await list_admin_verifications(
        session,
        oldest_first=oldest_first,
        verification_id=verification_id,
        driver_profile_id=driver_profile_id,
        campaign_id=campaign_id,
        trip_session_id=trip_session_id,
        verification_status=(verification_status.value if verification_status else None),
        verification_type=(verification_type.value if verification_type else None),
        limit=limit,
        offset=offset,
    )
    from app.schemas.evidence_verification import AdminEvidenceVerificationRead
    from app.services.admin_worklist_reads import trip_contexts

    context = await trip_contexts(session, {row.source_trip_session_id for row in rows})
    return AdminEvidenceVerificationList(
        items=[
            AdminEvidenceVerificationRead(
                **{
                    **verification_response(row).model_dump(),
                    **{
                        key: value
                        for key, value in context.get(row.source_trip_session_id, {}).items()
                        if key
                        in {"driver_name", "campaign_name", "vehicle_plate", "trip_started_at"}
                    },
                }
            )
            for row in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/admin/evidence-verifications/physical-spot-checks",
    response_model=EvidenceVerificationRead,
    status_code=status.HTTP_201_CREATED,
    summary="Record passed or failed physical spot check",
)
async def admin_record_physical_spot_check(
    payload: PhysicalSpotCheckCreate,
    user: Annotated[User, staff(Capability.TRIP_CHECKS_DECIDE)],
    session: SessionDependency,
) -> EvidenceVerificationRead:
    row = await record_physical_spot_check(
        session,
        actor_user_id=user.id,
        assignment_id=payload.assignment_id,
        trip_session_id=payload.trip_session_id,
        client_request_id=payload.client_request_id,
        note=payload.note,
        outcome=payload.outcome,
    )
    await session.commit()
    return verification_response(row)
