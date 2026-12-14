import hashlib
import json
import logging
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import and_, case, delete, func, literal_column, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased
from starlette import status

from app.adapters.storage import (
    StorageObjectConflict,
    StorageObjectNotFound,
    StorageProvider,
    StorageUnavailable,
)
from app.core.errors import AppError
from app.models.campaign import CampaignCreative
from app.models.installation_evidence import InstallationEvidencePhoto
from app.models.kyc import (
    DriverKycDocument,
    DriverKycReviewDecision,
    DriverKycSubmission,
    KycSubmissionStatus,
    VehicleEvidenceDocument,
    VehicleEvidenceReviewDecision,
    VehicleEvidenceSubmission,
)
from app.models.report_issuance import ReportArtifact
from app.models.stored_file import (
    FileUploadIntent,
    StoredFile,
    StoredObjectDeletion,
    StoredObjectDeletionState,
    UploadIntentStatus,
)
from app.services.audit import create_audit_event
from app.services.unexpected_errors import report_unexpected

logger = logging.getLogger(__name__)

_TERMINAL_KYC_STATUSES = {
    KycSubmissionStatus.REJECTED.value,
    KycSubmissionStatus.EXPIRED.value,
}
FILE_KYC_RETENTION_MONTHS = 6

KycSubmissionModel = type[DriverKycSubmission] | type[VehicleEvidenceSubmission]


def kyc_retention_start(model: KycSubmissionModel):
    """When a rejected or expired submission stopped being in use (D215).

    A person submission: its review decision, or for a version an identity key
    rotation copied (no decision of its own), the latest decision on an earlier
    version of the same NIN record. A car: its latest decision; when that
    expires an earlier approval, the approval's own end date if that came
    first. No decision: NULL, so the submission is kept."""
    if model is DriverKycSubmission:
        decided = aliased(DriverKycSubmission)
        return (
            select(DriverKycReviewDecision.created_at)
            .join(decided, decided.id == DriverKycReviewDecision.submission_id)
            .where(
                decided.nin_record_id == DriverKycSubmission.nin_record_id,
                decided.version <= DriverKycSubmission.version,
            )
            .order_by(decided.version.desc())
            .limit(1)
            .scalar_subquery()
        )
    decision = VehicleEvidenceReviewDecision
    return (
        select(
            case(
                (
                    and_(
                        decision.decision == KycSubmissionStatus.EXPIRED.value,
                        decision.sequence > 1,
                    ),
                    func.least(decision.valid_until, decision.created_at),
                ),
                else_=decision.created_at,
            )
        )
        .where(decision.submission_id == VehicleEvidenceSubmission.id)
        .order_by(decision.sequence.desc())
        .limit(1)
        .scalar_subquery()
    )


def kyc_retention_due(model: KycSubmissionModel, now: datetime):
    """The submission is rejected or expired, and `now` is at least six
    calendar months (UTC, month-end clamped) after it stopped being in use."""
    utc = literal_column("'UTC'")
    period = literal_column(f"interval '{FILE_KYC_RETENTION_MONTHS} months'")
    ends = func.timezone(utc, func.timezone(utc, kyc_retention_start(model)) + period)
    return and_(model.status.in_(_TERMINAL_KYC_STATUSES), ends <= now)


def _fingerprint(document: dict[str, str]) -> str:
    return hashlib.sha256(
        json.dumps(document, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


async def ensure_stored_object_deletion(
    session: AsyncSession,
    *,
    storage_key: str,
    object_checksum_sha256: str,
    reason: str,
    owner_type: str,
    owner_id: UUID,
    organization_id: UUID | None,
    subject_user_id: UUID | None,
    stored_file_id: UUID | None = None,
    upload_intent_id: UUID | None = None,
) -> StoredObjectDeletion:
    document = {
        "storage_key": storage_key,
        "object_checksum_sha256": object_checksum_sha256,
        "reason": reason,
        "owner_type": owner_type,
        "owner_id": str(owner_id),
        "organization_id": str(organization_id) if organization_id else None,
        "subject_user_id": str(subject_user_id) if subject_user_id else None,
    }
    request_fingerprint = _fingerprint(document)
    existing = await session.scalar(
        select(StoredObjectDeletion).where(
            StoredObjectDeletion.request_fingerprint == request_fingerprint
        )
    )
    if existing is not None:
        return existing
    intent = StoredObjectDeletion(
        stored_file_id=stored_file_id,
        upload_intent_id=upload_intent_id,
        organization_id=organization_id,
        subject_user_id=subject_user_id,
        owner_type=owner_type,
        owner_id=owner_id,
        storage_key=storage_key,
        storage_key_sha256=hashlib.sha256(storage_key.encode()).hexdigest(),
        object_checksum_sha256=object_checksum_sha256.lower(),
        reason=reason,
        request_fingerprint=request_fingerprint,
    )
    session.add(intent)
    await session.flush()
    return intent


async def delete_stored_object(
    session: AsyncSession,
    *,
    intent: StoredObjectDeletion,
    storage: StorageProvider,
) -> None:
    # The caller's copy may be stale: the recovery job can advance the row after
    # the caller's authorization commit (REQ-385), so read the committed state.
    locked = await session.scalar(
        select(StoredObjectDeletion)
        .where(StoredObjectDeletion.id == intent.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if locked is None:
        return
    intent = locked
    if intent.state in {
        StoredObjectDeletionState.PROVIDER_DELETED.value,
        StoredObjectDeletionState.COMPLETED.value,
    }:
        # Nothing to do: release the row lock before the caller moves to the
        # next file, so it cannot wait on the recovery job while holding it.
        await session.commit()
        return
    owner_model = {
        "driver_kyc_submission": DriverKycSubmission,
        "vehicle_evidence_submission": VehicleEvidenceSubmission,
    }.get(intent.owner_type)
    # Checked again here, on the clock as it is now, for every KYC object:
    # a request already queued is held to the same six months (D215).
    if (
        owner_model is not None
        and await session.scalar(
            select(owner_model.id).where(
                owner_model.id == intent.owner_id,
                owner_model.purged_at.is_not(None),
                kyc_retention_due(owner_model, datetime.now(UTC)),
            )
        )
        is None
    ):
        raise AppError(
            "KYC_RETENTION_AUTHORITY_REQUIRED",
            "KYC payload retirement must commit, and the retention period must end, "
            "before object deletion",
            status_code=status.HTTP_409_CONFLICT,
        )
    retired_agreement = intent.owner_type == "retired_driver_agreement"
    if retired_agreement:
        await session.scalar(
            select(StoredFile.id).where(StoredFile.id == intent.owner_id).with_for_update()
        )
    if retired_agreement and await _file_is_referenced(session, intent.owner_id):
        raise AppError(
            "FILE_RETIREMENT_REFERENCED",
            "The file is still needed by another record",
            status_code=409,
        )
    intent.attempts += 1
    intent.last_error_code = None
    try:
        if owner_model is not None or retired_agreement:
            await storage.delete_all_versions(intent.storage_key)
        else:
            await storage.delete(intent.storage_key)
    except StorageObjectNotFound:
        pass
    except (StorageUnavailable, StorageObjectConflict) as error:
        intent.last_error_code = (
            "storage_object_remains"
            if isinstance(error, StorageObjectConflict)
            else "storage_unavailable"
        )
        await session.commit()
        raise AppError(
            "FILE_STORAGE_UNAVAILABLE",
            "Private file storage is unavailable",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        ) from None
    intent.state = StoredObjectDeletionState.PROVIDER_DELETED.value
    intent.provider_deleted_at = datetime.now(UTC)
    await session.commit()


async def _file_is_referenced(
    session: AsyncSession,
    file_id: UUID,
    *,
    driver_submission_id: UUID | None = None,
    vehicle_submission_id: UUID | None = None,
) -> bool:
    checks = (
        select(DriverKycDocument.id).where(
            DriverKycDocument.stored_file_id == file_id,
            DriverKycDocument.submission_id != driver_submission_id
            if driver_submission_id
            else True,
        ),
        select(VehicleEvidenceDocument.id).where(
            VehicleEvidenceDocument.stored_file_id == file_id,
            VehicleEvidenceDocument.submission_id != vehicle_submission_id
            if vehicle_submission_id
            else True,
        ),
        select(CampaignCreative.id).where(CampaignCreative.stored_file_id == file_id),
        select(InstallationEvidencePhoto.id).where(
            InstallationEvidencePhoto.stored_file_id == file_id
        ),
        select(ReportArtifact.id).where(ReportArtifact.stored_file_id == file_id),
    )
    for statement in checks:
        if await session.scalar(statement.limit(1)) is not None:
            return True
    return False


async def _finalize_kyc_owner(  # noqa: C901
    session: AsyncSession,
    *,
    intent: StoredObjectDeletion,
    actor_user_id: UUID | None,
) -> bool:
    owner_config = {
        "driver_kyc_submission": (
            DriverKycSubmission,
            DriverKycDocument,
            "driver.kyc.purged",
        ),
        "vehicle_evidence_submission": (
            VehicleEvidenceSubmission,
            VehicleEvidenceDocument,
            "driver.vehicle_evidence.purged",
        ),
    }.get(intent.owner_type)
    if owner_config is None:
        return False
    submission_model, document_model, audit_action = owner_config
    siblings = list(
        await session.scalars(
            select(StoredObjectDeletion)
            .where(
                StoredObjectDeletion.owner_type == intent.owner_type,
                StoredObjectDeletion.owner_id == intent.owner_id,
            )
            .order_by(StoredObjectDeletion.id)
            .with_for_update()
        )
    )
    if any(
        sibling.state
        not in {
            StoredObjectDeletionState.PROVIDER_DELETED.value,
            StoredObjectDeletionState.COMPLETED.value,
        }
        for sibling in siblings
    ):
        return False
    submission = await session.scalar(
        select(submission_model)
        .where(
            submission_model.id == intent.owner_id,
            submission_model.status.in_(_TERMINAL_KYC_STATUSES),
            submission_model.purged_at.is_not(None),
        )
        .with_for_update()
    )
    if submission is None:
        return False
    documents = list(
        await session.scalars(
            select(document_model)
            .where(document_model.submission_id == submission.id)
            .order_by(document_model.id)
            .with_for_update()
        )
    )
    if documents:
        return False
    upload_intent_ids = {
        sibling.upload_intent_id for sibling in siblings if sibling.upload_intent_id is not None
    }
    for sibling in siblings:
        if sibling.stored_file_id is None:
            continue
        stored_file = await session.scalar(
            select(StoredFile).where(StoredFile.id == sibling.stored_file_id).with_for_update()
        )
        if stored_file is not None and not await _file_is_referenced(session, stored_file.id):
            await create_audit_event(
                session,
                actor_user_id=actor_user_id,
                action="stored_file.purged",
                entity_type="stored_file",
                entity_id=str(stored_file.id),
                metadata={"purpose": stored_file.purpose, "reason": sibling.reason},
            )
            await session.delete(stored_file)
    await session.flush()
    for sibling in siblings:
        sibling.stored_file_id = None
        sibling.upload_intent_id = None
    await session.flush()
    if upload_intent_ids:
        deletion_result = await session.execute(
            delete(FileUploadIntent).where(FileUploadIntent.id.in_(upload_intent_ids))
        )
        if deletion_result.rowcount != len(upload_intent_ids):
            raise RuntimeError("KYC purge could not remove every owned upload intent")
    for sibling in siblings:
        sibling.state = StoredObjectDeletionState.COMPLETED.value
        sibling.completed_at = datetime.now(UTC)
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=audit_action,
        entity_type=intent.owner_type,
        entity_id=str(submission.id),
        metadata={
            "status": submission.status,
            "version": submission.version,
            "reason": intent.reason,
        },
    )
    return True


async def finalize_stored_object_deletion(  # noqa: C901
    session: AsyncSession,
    *,
    intent: StoredObjectDeletion,
    actor_user_id: UUID | None = None,
) -> bool:
    if intent.state == StoredObjectDeletionState.COMPLETED.value:
        return True
    if intent.state != StoredObjectDeletionState.PROVIDER_DELETED.value:
        return False
    if intent.owner_type in {"driver_kyc_submission", "vehicle_evidence_submission"}:
        return await _finalize_kyc_owner(
            session,
            intent=intent,
            actor_user_id=actor_user_id,
        )
    now = datetime.now(UTC)
    if intent.stored_file_id is not None:
        stored_file = await session.scalar(
            select(StoredFile).where(StoredFile.id == intent.stored_file_id).with_for_update()
        )
        if stored_file is not None:
            if await _file_is_referenced(session, stored_file.id):
                return False
            upload_intent_id = stored_file.upload_intent_id
            await create_audit_event(
                session,
                actor_user_id=actor_user_id,
                action="stored_file.purged",
                entity_type="stored_file",
                entity_id=str(stored_file.id),
                metadata={"purpose": stored_file.purpose, "reason": intent.reason},
            )
            await session.delete(stored_file)
            await session.flush()
            if upload_intent_id is not None:
                other_file_count = int(
                    await session.scalar(
                        select(func.count(StoredFile.id)).where(
                            StoredFile.upload_intent_id == upload_intent_id
                        )
                    )
                    or 0
                )
                if other_file_count == 0:
                    upload_intent = await session.get(FileUploadIntent, upload_intent_id)
                    if upload_intent is not None:
                        await session.delete(upload_intent)
    elif intent.upload_intent_id is not None:
        siblings = list(
            await session.scalars(
                select(StoredObjectDeletion)
                .where(
                    StoredObjectDeletion.owner_type == intent.owner_type,
                    StoredObjectDeletion.owner_id == intent.owner_id,
                )
                .with_for_update()
            )
        )
        if any(
            sibling.state
            not in {
                StoredObjectDeletionState.PROVIDER_DELETED.value,
                StoredObjectDeletionState.COMPLETED.value,
            }
            for sibling in siblings
        ):
            return False
        upload_intent = await session.scalar(
            select(FileUploadIntent)
            .where(FileUploadIntent.id == intent.upload_intent_id)
            .with_for_update()
        )
        if upload_intent is not None:
            upload_intent.status = UploadIntentStatus.EXPIRED.value
            await create_audit_event(
                session,
                actor_user_id=actor_user_id,
                action="stored_file.upload_expired",
                entity_type="file_upload_intent",
                entity_id=str(upload_intent.id),
                metadata={"purpose": upload_intent.purpose},
            )
        for sibling in siblings:
            sibling.state = StoredObjectDeletionState.COMPLETED.value
            sibling.completed_at = now
        return True
    intent.state = StoredObjectDeletionState.COMPLETED.value
    intent.completed_at = now
    return True


async def process_stored_object_deletions(
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    storage: StorageProvider,
    limit: int,
    failed_ids: list[UUID] | None = None,
) -> int:
    """Work through the deletion queue, one row per transaction.

    A KYC row waits until its submission's six-month retention period has
    ended (D215).

    Rows are taken in order of their last try (REQ-391). A row is looked at once
    per run at most. A row that fails is rolled back
    to its last commit (a provider deletion receipt already recorded is kept),
    added to `failed_ids` when the caller passes a list, and tried again by
    the next run; the rows after it are still processed. Each error code is
    reported once per run, so a storage outage is one report and not one per
    file. Returns the completions that were committed."""
    completed = 0
    seen: set[UUID] = set()
    reported: set[str] = set()
    now = datetime.now(UTC)
    for _ in range(limit):
        async with sessionmaker() as session:
            intent = await session.scalar(
                select(StoredObjectDeletion)
                .where(
                    StoredObjectDeletion.id.not_in(seen),
                    StoredObjectDeletion.state.in_(
                        [
                            StoredObjectDeletionState.PENDING.value,
                            StoredObjectDeletionState.PROVIDER_DELETED.value,
                        ]
                    ),
                    or_(
                        StoredObjectDeletion.owner_type.not_in(
                            ["driver_kyc_submission", "vehicle_evidence_submission"]
                        ),
                        and_(
                            StoredObjectDeletion.owner_type == "driver_kyc_submission",
                            select(DriverKycSubmission.id)
                            .where(
                                DriverKycSubmission.id == StoredObjectDeletion.owner_id,
                                DriverKycSubmission.purged_at.is_not(None),
                                kyc_retention_due(DriverKycSubmission, now),
                            )
                            .exists(),
                        ),
                        and_(
                            StoredObjectDeletion.owner_type == "vehicle_evidence_submission",
                            select(VehicleEvidenceSubmission.id)
                            .where(
                                VehicleEvidenceSubmission.id == StoredObjectDeletion.owner_id,
                                VehicleEvidenceSubmission.purged_at.is_not(None),
                                kyc_retention_due(VehicleEvidenceSubmission, now),
                            )
                            .exists(),
                        ),
                    ),
                )
                .order_by(StoredObjectDeletion.updated_at, StoredObjectDeletion.id)
                .with_for_update(skip_locked=True)
                .limit(1)
            )
            if intent is None:
                break
            intent_id = intent.id
            seen.add(intent_id)
            # Stamp the try first: a row that keeps failing, or keeps waiting
            # for its sibling, goes behind the rest (REQ-391).
            intent.updated_at = func.now()
            await session.commit()
            try:
                await delete_stored_object(session, intent=intent, storage=storage)
                # The receipt commit released the row: read it again as it is
                # now, under its lock.
                intent = await session.scalar(
                    select(StoredObjectDeletion)
                    .where(StoredObjectDeletion.id == intent_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                finalized = (
                    intent is not None
                    # Completed meanwhile by another worker: nothing left to do.
                    and intent.state != StoredObjectDeletionState.COMPLETED.value
                    and await finalize_stored_object_deletion(session, intent=intent)
                )
                await session.commit()
            except Exception as exc:
                await session.rollback()
                error_code = exc.code if isinstance(exc, AppError) else type(exc).__name__
                logger.warning(
                    "job=recover_stored_object_deletions deletion_id=%s outcome=failed "
                    "error_code=%s",
                    intent_id,
                    error_code,
                )
                if error_code not in reported:
                    reported.add(error_code)
                    # A retired agreement still needed elsewhere is kept, and
                    # its row waits for ever: a refusal someone must look at.
                    report_unexpected(
                        exc,
                        expected_codes=frozenset()
                        if error_code == "FILE_RETIREMENT_REFERENCED"
                        else None,
                    )
                if failed_ids is not None:
                    failed_ids.append(intent_id)
                continue
            completed += finalized
    return completed
