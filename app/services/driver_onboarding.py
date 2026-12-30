import hashlib
import json
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.adapters.crypto import CryptoProvider
from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.audit import AuditEvent
from app.models.driver import DriverProfile
from app.models.driver_application import DriverApplication
from app.models.kyc import (
    DriverKycReviewDecision,
    DriverKycSubmission,
    KycReviewReason,
    KycSubmissionStatus,
)
from app.models.payee import (
    PayeeBankAccountPayoutVerification,
    PayeeBankAccountVersion,
)
from app.models.stored_file import FilePurpose, StoredFile
from app.schemas.driver_onboarding import (
    DetailsToSendRead,
    PersonDocument,
    PersonPayeeRenewalCreate,
    PersonPayeeReviewDecisionCreate,
    PersonPayeeStageStatus,
    PersonPayeeSubmissionCreate,
)
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.bank_capture import digest, require_bank_check
from app.services.driver_agreement import (
    agreement_current,
    require_agreement,
    require_recorded_agreement,
)
from app.services.driver_applications import (
    application_from_access_token,
    require_evidence_review_open,
)
from app.services.kyc import (
    _require_files,
    bank_details_missing,
    require_bank_details_rule,
    require_submission_payload,
    submit_driver_kyc,
    validate_driver_kyc_for_approval,
)
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_own_bank_account_version,
    create_applicant_payee,
    read_applicant_verified_bank_account,
    verification_reference_hash,
)
from app.services.vehicle_onboarding import reconcile_application_approval

PERSON_DOCUMENTS: tuple[PersonDocument, ...] = ("driver_license", "driver_photo")


@dataclass(frozen=True, slots=True)
class PersonPayeeView:
    submission: DriverKycSubmission | None
    decision: DriverKycReviewDecision | None
    document_file_ids: dict[str, UUID]
    bank_account_verified: bool = False
    # The driver must send bank details with their next papers.
    replace_bank: bool = False

    @property
    def status(self) -> PersonPayeeStageStatus:
        if self.submission is None:
            return PersonPayeeStageStatus.NOT_SUBMITTED
        return PersonPayeeStageStatus(self.submission.status)


def _error(code: str, message: str, status_code: int) -> AppError:
    return AppError(code, message, status_code=status_code)


async def _acquire_work_eligibility_authority(
    session: AsyncSession, *, driver_profile_id: UUID
) -> None:
    from app.services.vehicle_onboarding import acquire_work_eligibility_lock

    await acquire_work_eligibility_lock(session, driver_profile_id=driver_profile_id)


async def _documents(session: AsyncSession, submission_id: UUID) -> dict[str, UUID]:
    from app.models.kyc import DriverKycDocument

    rows = list(
        (
            await session.scalars(
                select(DriverKycDocument).where(DriverKycDocument.submission_id == submission_id)
            )
        ).all()
    )
    return {row.document_type: row.stored_file_id for row in rows}


async def _view_for_profile(session: AsyncSession, *, profile_id: UUID) -> PersonPayeeView:
    submission = await session.scalar(
        select(DriverKycSubmission)
        .where(DriverKycSubmission.driver_profile_id == profile_id)
        .order_by(DriverKycSubmission.version.desc())
        .limit(1)
    )
    if submission is None:
        return PersonPayeeView(None, None, {})
    decision = await session.scalar(
        select(DriverKycReviewDecision).where(
            DriverKycReviewDecision.submission_id == submission.id
        )
    )
    return await _submission_view(session, submission, decision)


async def _submission_view(
    session: AsyncSession,
    submission: DriverKycSubmission,
    decision: DriverKycReviewDecision | None = None,
) -> PersonPayeeView:
    profile = await session.get_one(DriverProfile, submission.driver_profile_id)
    payout_verification = await session.scalar(
        select(PayeeBankAccountPayoutVerification.id).where(
            PayeeBankAccountPayoutVerification.bank_account_version_id
            == submission.bank_account_version_id
        )
    )
    return PersonPayeeView(
        submission,
        decision,
        await _documents(session, submission.id),
        payout_verification is not None,
        _bank_replacement_required(submission, decision, profile),
    )


def _bank_replacement_required(
    submission: DriverKycSubmission,
    decision: DriverKycReviewDecision | None,
    profile: DriverProfile,
) -> bool:
    return profile.fleet_id is None and (
        submission.purged_at is not None
        or bank_details_missing(submission.bank_account_version_id, profile)
        or bool(decision and decision.reason_code == KycReviewReason.BANK_ACCOUNT_MISMATCH)
    )


def _bank_details(
    payload: PersonPayeeSubmissionCreate | PersonPayeeRenewalCreate,
) -> VerifiedBankAccountDetails | None:
    if payload.account_name and payload.account_number and payload.bank_code:
        return VerifiedBankAccountDetails(
            account_name=payload.account_name.get_secret_value().strip(),
            account_number=payload.account_number.get_secret_value(),
            bank_code=payload.bank_code.get_secret_value(),
        )
    if payload.account_name or payload.account_number or payload.bank_code:
        raise _error(
            "PERSON_PAYEE_BANK_DETAILS_REQUIRED",
            "Enter the account name, number and bank together",
            422,
        )
    return None


async def _lock_review_users(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    application_id: UUID | None,
    driver_profile_id: UUID | None,
    capability: Capability,
) -> None:
    from app.services.users import _lock_users

    query = select(DriverProfile.user_id)
    if application_id is not None:
        query = query.join(
            DriverApplication, DriverApplication.driver_profile_id == DriverProfile.id
        ).where(DriverApplication.id == application_id)
    else:
        query = query.where(DriverProfile.id == driver_profile_id)
    subject = await session.scalar(query)
    await _lock_users(session, {actor_user_id, subject} if subject else {actor_user_id})
    await require_active_admin(session, actor_user_id, capability=capability)


async def _capture_identity(
    session: AsyncSession,
    payload: PersonPayeeSubmissionCreate | PersonPayeeRenewalCreate,
    actor_user_id: UUID | None,
    settings: Settings,
) -> tuple[UUID, UUID]:
    from app.services.users import _lock_users

    if isinstance(payload, PersonPayeeSubmissionCreate):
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
        return application.user_id, application.driver_profile_id
    from app.services.kyc import _driver_profile

    if actor_user_id is None:
        raise _error("KYC_SCOPE_NOT_FOUND", "Driver documents were not found", 404)
    await _lock_users(session, {actor_user_id})
    profile_id = await session.scalar(
        select(DriverProfile.id).where(DriverProfile.user_id == actor_user_id)
    )
    if profile_id is None:
        raise _error("KYC_SCOPE_NOT_FOUND", "Driver documents were not found", 404)
    await _acquire_work_eligibility_authority(session, driver_profile_id=profile_id)
    profile = await _driver_profile(session, actor_user_id=actor_user_id, lock=True)
    return profile.user_id, profile.id


async def submit_application_person_payee(
    session: AsyncSession,
    *,
    payload: PersonPayeeSubmissionCreate | PersonPayeeRenewalCreate,
    actor_user_id: UUID | None = None,
    crypto: CryptoProvider,
    settings: Settings,
) -> PersonPayeeView:
    user_id, profile_id = await _capture_identity(session, payload, actor_user_id, settings)
    await _acquire_work_eligibility_authority(session, driver_profile_id=profile_id)
    profile = await session.scalar(
        select(DriverProfile).where(DriverProfile.id == profile_id).with_for_update()
    )
    if profile is None or profile.user_id != user_id:
        raise _error("PERSON_PAYEE_AUTHORITY_INVALID", "Driver documents are unavailable", 409)
    if isinstance(payload, PersonPayeeRenewalCreate):
        return await _submit_partial_person_renewal(
            session, profile=profile, payload=payload, crypto=crypto, settings=settings
        )
    existing = await session.scalar(
        select(DriverKycSubmission).where(
            DriverKycSubmission.driver_profile_id == profile.id,
            DriverKycSubmission.client_request_id == payload.client_request_id,
        )
    )
    sent_before = await session.scalar(
        select(DriverKycSubmission.id)
        .where(DriverKycSubmission.driver_profile_id == profile.id)
        .limit(1)
    )
    correcting = existing.version > 1 if existing is not None else sent_before is not None
    if correcting:
        # Asked for again: only the parts staff marked, by the driver's own renewal rules.
        return await _submit_partial_person_renewal(
            session, profile=profile, payload=payload, crypto=crypto, settings=settings
        )
    if not (payload.nin and payload.driver_license_file_id and payload.driver_photo_file_id):
        raise _error("PERSON_PAYEE_INCOMPLETE", "Send your NIN, driving licence and photo", 422)
    documents = {
        "driver_license": payload.driver_license_file_id,
        "driver_photo": payload.driver_photo_file_id,
    }
    details = _bank_details(payload)
    if existing is not None:
        require_submission_payload(existing)
        if not payload.agreement_accepted or payload.agreement_version != (
            existing.agreement_version
        ):
            raise _error("PERSON_PAYEE_RETRY_CONFLICT", "The retry does not match", 409)
        _require_same_bank_check(existing, payload)
        same_bank = details is None and existing.bank_account_version_id is None
        if details is not None and existing.bank_account_version_id is not None:
            stored_details = await read_applicant_verified_bank_account(
                session,
                bank_account_version_id=existing.bank_account_version_id,
                actor_user_id=user_id,
                crypto=crypto,
                purpose="onboarding_exact_retry",
            )
            account_version = await session.get_one(
                PayeeBankAccountVersion, existing.bank_account_version_id
            )
            same_bank = (
                stored_details == details
                and account_version.verification_reference_sha256
                == verification_reference_hash(_capture_reference(payload.client_request_id))
            )
        if not same_bank:
            raise _error(
                "PERSON_PAYEE_RETRY_CONFLICT",
                "The onboarding retry does not match the original request",
                status.HTTP_409_CONFLICT,
            )
        view = await submit_driver_kyc(
            session,
            actor_user_id=user_id,
            client_request_id=payload.client_request_id,
            nin=payload.nin.get_secret_value(),
            bank_account_version_id=existing.bank_account_version_id,
            document_file_ids=documents,
            crypto=crypto,
            settings=settings,
            allow_invited_actor=True,
            allow_document_renewal=True,
            agreement_version=payload.agreement_version,
            agreement_accepted=payload.agreement_accepted,
        )
        return await _submission_view(session, view.submission)

    require_agreement(payload.agreement_version, payload.agreement_accepted)
    require_bank_details_rule(profile, sent=details is not None)
    receipt_sha256 = (
        require_bank_check(payload, user_id=user_id, settings=settings) if details else None
    )
    bank_id = (
        await _save_bank_details(
            session, profile, details, client_request_id=payload.client_request_id, crypto=crypto
        )
        if details
        else None
    )
    kyc_view = await submit_driver_kyc(
        session,
        actor_user_id=user_id,
        client_request_id=payload.client_request_id,
        nin=payload.nin.get_secret_value(),
        bank_account_version_id=bank_id,
        document_file_ids=documents,
        crypto=crypto,
        settings=settings,
        allow_invited_actor=True,
        allow_document_renewal=True,
        agreement_version=payload.agreement_version,
        agreement_accepted=payload.agreement_accepted,
    )
    kyc_view.submission.bank_check_receipt_sha256 = receipt_sha256
    kyc_view.submission.bank_name_confirmed = payload.account_name_confirmed
    application = await session.scalar(
        select(DriverApplication).where(DriverApplication.driver_profile_id == profile.id)
    )
    if application is not None and application.agreement_accepted_at is None:
        application.agreement_version = kyc_view.submission.agreement_version
        application.agreement_accepted_at = kyc_view.submission.agreement_accepted_at
    return await _submission_view(session, kyc_view.submission)


def _require_same_bank_check(
    existing: DriverKycSubmission, payload: PersonPayeeSubmissionCreate
) -> None:
    receipt = payload.bank_check_receipt
    if (
        existing.bank_check_receipt_sha256
        != (digest(receipt.get_secret_value()) if receipt else None)
        or payload.account_name_confirmed != existing.bank_name_confirmed
    ):
        raise _error("PERSON_PAYEE_RETRY_CONFLICT", "The retry does not match", 409)


def _correction_bank_check(profile, existing, payload, settings) -> str | None:
    if existing is not None:
        _require_same_bank_check(existing, payload)
        return existing.bank_check_receipt_sha256
    if _bank_details(payload) is None:
        return None
    return require_bank_check(payload, user_id=profile.user_id, settings=settings)


def _capture_reference(client_request_id: UUID) -> str:
    return f"driver-application-capture-v1:{client_request_id}"


async def _save_bank_details(
    session: AsyncSession,
    profile: DriverProfile,
    details: VerifiedBankAccountDetails,
    *,
    client_request_id: UUID,
    crypto: CryptoProvider,
) -> UUID:
    payee, _ = await create_applicant_payee(
        session, driver_profile_id=profile.id, actor_user_id=profile.user_id
    )
    account = await add_own_bank_account_version(
        session,
        payee_id=payee.id,
        details=details,
        verification_reference=_capture_reference(client_request_id),
        actor_user_id=profile.user_id,
        crypto=crypto,
    )
    return account.id


async def _renewed_submission(
    session: AsyncSession,
    profile: DriverProfile,
    payload: PersonPayeeSubmissionCreate | PersonPayeeRenewalCreate,
) -> tuple[DriverKycSubmission, DriverKycSubmission | None]:
    """The submission this answers, and the one it already made if it was sent before."""
    existing = await session.scalar(
        select(DriverKycSubmission).where(
            DriverKycSubmission.driver_profile_id == profile.id,
            DriverKycSubmission.client_request_id == payload.client_request_id,
        )
    )
    current = await session.scalar(
        select(DriverKycSubmission)
        .where(
            DriverKycSubmission.driver_profile_id == profile.id,
        )
        .order_by(DriverKycSubmission.version.desc())
        .limit(1)
    )
    if isinstance(payload, PersonPayeeRenewalCreate):
        original = await session.get(DriverKycSubmission, payload.expected_submission_id)
    elif existing is None:
        # The link names no submission: it answers their latest, read under its lock.
        original = current
    else:
        original = await session.scalar(
            select(DriverKycSubmission).where(
                DriverKycSubmission.driver_profile_id == profile.id,
                DriverKycSubmission.version == existing.version - 1,
            )
        )
    if original is None or original.driver_profile_id != profile.id:
        raise _error(
            "PERSON_PAYEE_REVISION_STALE",
            "Your documents changed. Refresh before uploading again",
            409,
        )
    if existing is not None:
        if original.version != existing.version - 1:
            raise _error(
                "PERSON_PAYEE_RETRY_CONFLICT",
                "The document retry does not match the original request",
                409,
            )
    elif current is None or current.id != original.id:
        raise _error(
            "PERSON_PAYEE_REVISION_STALE",
            "Your documents changed. Refresh before uploading again",
            409,
        )
    if original.status not in {
        KycSubmissionStatus.REJECTED,
        KycSubmissionStatus.EXPIRED,
        KycSubmissionStatus.APPROVED,
    }:
        raise _error(
            "PERSON_PAYEE_RESUBMISSION_NOT_ALLOWED",
            "Only rejected or expired evidence can be resubmitted",
            409,
        )
    return original, existing


async def _submit_partial_person_renewal(session, *, profile, payload, crypto, settings):
    from app.services.document_reviews import document_outcomes

    applicant = isinstance(payload, PersonPayeeSubmissionCreate)
    original, existing = await _renewed_submission(session, profile, payload)
    previous_documents = await _documents(session, original.id)
    decision = await session.scalar(
        select(DriverKycReviewDecision).where(DriverKycReviewDecision.submission_id == original.id)
    )
    from app.services.payout_rule_serialization import database_clock

    outcomes = document_outcomes(decision, previous_documents, await database_clock(session))
    if (
        existing is None
        and original.status == KycSubmissionStatus.APPROVED
        and not any(item["status"] == "expired" for item in outcomes.values())
        # A new agreement alone reopens an approved driver's details, not an applicant's.
        and (
            applicant
            or agreement_current(original.agreement_version, original.agreement_accepted_at)
        )
        and not bank_details_missing(original.bank_account_version_id, profile)
    ):
        raise _error(
            "PERSON_PAYEE_RESUBMISSION_NOT_ALLOWED",
            "Only rejected or expired documents can be replaced",
            409,
        )
    if applicant:
        # Whatever else is sent, an older app's whole form included, the rest stays as it was.
        asked = _parts_to_send(original, decision, outcomes, profile)
        payload = _only_asked_for(payload, asked)
        if existing is None:
            await _require_applicant_changes(
                session, profile, original, decision, previous_documents, outcomes, payload, crypto
            )
    documents = _renewal_person_documents(
        original, payload, previous_documents, outcomes, exact_retry=existing is not None
    )
    receipt_sha256 = (
        _correction_bank_check(profile, existing, payload, settings) if applicant else None
    )
    nin = await _renewal_nin(session, profile, original, decision, payload, crypto)
    bank_id = await _renewal_bank_version(
        session, profile, original, decision, existing, payload, crypto
    )
    view = await submit_driver_kyc(
        session,
        actor_user_id=profile.user_id,
        client_request_id=payload.client_request_id,
        nin=nin,
        bank_account_version_id=bank_id,
        document_file_ids=documents,
        crypto=crypto,
        settings=settings,
        allow_invited_actor=True,
        allow_document_renewal=True,
        agreement_version=payload.agreement_version,
        agreement_accepted=payload.agreement_accepted,
    )
    if applicant:
        view.submission.bank_check_receipt_sha256 = receipt_sha256
        view.submission.bank_name_confirmed = payload.account_name_confirmed
    from app.services.vehicle_onboarding import reconcile_driver_work_eligibility

    await reconcile_driver_work_eligibility(session, driver_profile_id=profile.id)
    return await _submission_view(session, view.submission)


def _nin_replacement_required(
    submission: DriverKycSubmission, decision: DriverKycReviewDecision | None
) -> bool:
    return submission.purged_at is not None or bool(
        decision and decision.reason_code == KycReviewReason.IDENTITY_MISMATCH
    )


def _documents_to_send(
    submission: DriverKycSubmission,
    decision: DriverKycReviewDecision | None,
    outcomes: dict[str, dict],
    profile: DriverProfile,
) -> list[PersonDocument]:
    """What an applicant's link asks for: the documents marked, or both when the refusal
    marked no part or the files are gone."""
    marked: list[PersonDocument] = [
        kind
        for kind in PERSON_DOCUMENTS
        if outcomes.get(kind, {"status": "rejected"})["status"] in {"rejected", "expired"}
    ]
    refused = submission.status in {KycSubmissionStatus.REJECTED, KycSubmissionStatus.EXPIRED}
    unnamed = refused and not (
        marked
        or _nin_replacement_required(submission, decision)
        or _bank_replacement_required(submission, decision, profile)
    )
    return list(PERSON_DOCUMENTS) if unnamed or submission.purged_at is not None else marked


def _parts_to_send(
    submission: DriverKycSubmission,
    decision: DriverKycReviewDecision | None,
    outcomes: dict[str, dict],
    profile: DriverProfile,
) -> DetailsToSendRead:
    return DetailsToSendRead(
        documents=_documents_to_send(submission, decision, outcomes, profile),
        nin=_nin_replacement_required(submission, decision),
        bank=_bank_replacement_required(submission, decision, profile),
        agreement=not agreement_current(
            submission.agreement_version, submission.agreement_accepted_at
        ),
    )


def _only_asked_for(
    payload: PersonPayeeSubmissionCreate, asked: DetailsToSendRead
) -> PersonPayeeSubmissionCreate:
    unasked: dict[str, object] = {
        f"{kind}_file_id": None for kind in PERSON_DOCUMENTS if kind not in asked.documents
    }
    if not asked.nin:
        unasked["nin"] = None
    if not asked.bank:
        unasked |= dict.fromkeys(
            ("account_name", "account_number", "bank_code", "bank_check_receipt")
        )
        unasked["account_name_confirmed"] = False
    if not asked.agreement:
        unasked |= {"agreement_version": None, "agreement_accepted": False}
    return payload.model_copy(update=unasked)


async def details_to_send(session: AsyncSession, *, driver_profile_id: UUID) -> DetailsToSendRead:
    """The parts an applicant's link asks for again (D243); never what was sent."""
    from app.services.document_reviews import document_outcomes
    from app.services.payout_rule_serialization import database_clock

    view = await _view_for_profile(session, profile_id=driver_profile_id)
    submission = view.submission
    assert submission is not None
    profile = await session.get_one(DriverProfile, driver_profile_id)
    outcomes = document_outcomes(
        view.decision, view.document_file_ids, await database_clock(session)
    )
    return _parts_to_send(submission, view.decision, outcomes, profile)


async def _require_applicant_changes(
    session, profile, original, decision, previous_documents, outcomes, payload, crypto
):
    """Everything their link asks for is here, and nothing staff refused comes back as it was."""
    asked = _documents_to_send(original, decision, outcomes, profile)
    supplied = {kind: getattr(payload, f"{kind}_file_id") for kind in asked}
    if not all(supplied.values()):
        raise _replacements_required()
    if supplied:
        # Theirs first: another person's file and one that doesn't exist get the same answer.
        await _require_files(
            session,
            file_ids=supplied,
            actor_user_id=profile.user_id,
            purpose=FilePurpose.DRIVER_KYC,
        )
    if original.purged_at is not None:
        return
    unchanged = {
        kind
        for kind in asked
        if kind in previous_documents
        and await _same_content(session, supplied[kind], previous_documents[kind])
    }
    marked = {kind for kind, item in outcomes.items() if item["status"] in {"rejected", "expired"}}
    # A refusal that marked no part asks for both, and at least one must be new.
    if unchanged & marked or (asked and unchanged == set(asked)):
        raise _replacements_required()
    reason = decision.reason_code if decision else None
    if (
        reason == KycReviewReason.IDENTITY_MISMATCH
        and payload.nin
        and payload.nin.get_secret_value()
        == await _saved_nin(session, profile, original, crypto, "driver.kyc.retry_read")
    ):
        raise _error("PERSON_PAYEE_NIN_REQUIRED", "Enter your corrected NIN", 422)
    details = _bank_details(payload)
    if (
        reason == KycReviewReason.BANK_ACCOUNT_MISMATCH
        and details is not None
        and original.bank_account_version_id is not None
        and details
        == await read_applicant_verified_bank_account(
            session,
            bank_account_version_id=original.bank_account_version_id,
            actor_user_id=profile.user_id,
            crypto=crypto,
            purpose="onboarding_correction",
        )
    ):
        raise _error("PERSON_PAYEE_BANK_DETAILS_REQUIRED", "Enter your corrected bank details", 422)


async def _same_content(session: AsyncSession, first: UUID, second: UUID) -> bool:
    checksums = select(StoredFile.checksum_sha256).where(StoredFile.id.in_({first, second}))
    return first == second or len(set(await session.scalars(checksums))) == 1


def _replacements_required() -> AppError:
    return _error(
        "PERSON_PAYEE_REPLACEMENTS_REQUIRED",
        "Replace the documents marked rejected or expired",
        422,
    )


def _renewal_person_documents(
    original, payload, previous_documents, outcomes, *, exact_retry=False
):
    supplied_documents = {
        kind: value
        for kind in PERSON_DOCUMENTS
        if (value := getattr(payload, f"{kind}_file_id")) is not None
    }
    required = {
        kind
        for kind, item in outcomes.items()
        if not exact_retry and item["status"] in {"rejected", "expired"}
    }
    required.update(set(PERSON_DOCUMENTS) - set(previous_documents))
    if original.purged_at is not None:
        required.update(PERSON_DOCUMENTS)
    reuses_expired_file = any(
        not exact_retry
        and item["status"] == "expired"
        and supplied_documents.get(kind) == previous_documents.get(kind)
        for kind, item in outcomes.items()
    )
    if not required.issubset(supplied_documents) or reuses_expired_file:
        raise _replacements_required()
    return {**previous_documents, **supplied_documents}


async def _renewal_nin(session, profile, original, decision, payload, crypto):
    if payload.nin is not None:
        return payload.nin.get_secret_value()
    if _nin_replacement_required(original, decision):
        raise _error("PERSON_PAYEE_NIN_REQUIRED", "Enter your corrected NIN", 422)
    return await _saved_nin(session, profile, original, crypto, "driver.kyc.renewal_reuse")


async def _saved_nin(session, profile, original, crypto, audit_action: str) -> str:
    from app.adapters.crypto import AssociatedData, CryptoOperationError
    from app.services.kyc import DRIVER_NIN_FIELD, _envelope

    try:
        nin = crypto.decrypt(
            _envelope(original.encrypted_nin),
            AssociatedData(
                tenant_id=profile.user_id,
                record_id=original.nin_record_id,
                field_name=DRIVER_NIN_FIELD,
            ),
        ).decode("ascii")
    except (CryptoOperationError, UnicodeDecodeError):
        raise _error(
            "KYC_DECRYPTION_FAILED", "Saved identity details could not be authenticated", 409
        ) from None
    await create_audit_event(
        session,
        actor_user_id=profile.user_id,
        action=audit_action,
        entity_type="driver_kyc_submission",
        entity_id=str(original.id),
        metadata={"version": original.version},
    )
    return nin


async def _renewal_bank_version(session, profile, original, decision, existing, payload, crypto):
    details = _bank_details(payload)
    if details is None and _bank_replacement_required(original, decision, profile):
        raise _error("PERSON_PAYEE_BANK_DETAILS_REQUIRED", "Enter your corrected bank details", 422)
    if profile.fleet_id is not None:
        require_bank_details_rule(profile, sent=details is not None)
        return None
    if details is None:
        return original.bank_account_version_id
    if existing is None:
        return await _save_bank_details(
            session, profile, details, client_request_id=payload.client_request_id, crypto=crypto
        )
    stored = existing.bank_account_version_id and await read_applicant_verified_bank_account(
        session,
        bank_account_version_id=existing.bank_account_version_id,
        actor_user_id=profile.user_id,
        crypto=crypto,
        purpose="onboarding_exact_retry",
    )
    if stored != details:
        raise _error(
            "PERSON_PAYEE_RETRY_CONFLICT",
            "The document retry does not match the original request",
            409,
        )
    return existing.bank_account_version_id


def _decision_fingerprint(*, application_id: UUID, payload: PersonPayeeReviewDecisionCreate) -> str:
    document = {
        "application_id": str(application_id),
        **payload.model_dump(mode="json"),
    }
    return hashlib.sha256(
        json.dumps(document, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _validate_decision_facts(
    payload: PersonPayeeReviewDecisionCreate, submission: DriverKycSubmission
) -> None:
    has_bank = submission.bank_account_version_id is not None
    if not has_bank and (
        payload.bank_account_match_confirmed is not None
        or payload.reason_code == KycReviewReason.BANK_ACCOUNT_MISMATCH
    ):
        raise _error(
            "PERSON_PAYEE_DECISION_REASON_INVALID",
            "This driver sent no bank details, because their fleet is paid",
            status.HTTP_409_CONFLICT,
        )
    approvals = (
        payload.identity_match_confirmed,
        payload.bank_account_match_confirmed or not has_bank,
        payload.documents_readable_confirmed,
    )
    if payload.decision == KycSubmissionStatus.APPROVED:
        if payload.reason_code != KycReviewReason.COMPLETE_CURRENT_EVIDENCE or not all(approvals):
            raise _error(
                "PERSON_PAYEE_APPROVAL_FACTS_REQUIRED",
                "Approval requires complete identity, account and readability checks",
                status.HTTP_409_CONFLICT,
            )
    elif payload.reason_code == KycReviewReason.COMPLETE_CURRENT_EVIDENCE:
        raise _error(
            "PERSON_PAYEE_DECISION_REASON_INVALID",
            "A terminal evidence reason is required",
            status.HTTP_409_CONFLICT,
        )


_REVIEW_PURPOSE = "person_payee_approval"


async def _bank_account_read(
    session: AsyncSession, bank_account_version_id: UUID, *, actor_user_id: UUID
) -> bool:
    """The staff member opened this account for this review, after Finance checked it."""
    checked = await session.scalar(
        select(PayeeBankAccountPayoutVerification.id).where(
            PayeeBankAccountPayoutVerification.bank_account_version_id == bank_account_version_id
        )
    )
    if checked is None:
        raise _error(
            "PERSON_PAYEE_BANK_ACCOUNT_UNVERIFIED",
            "Check and confirm the driver's current bank details before approving",
            status.HTTP_409_CONFLICT,
        )
    account_version = await session.get_one(PayeeBankAccountVersion, bank_account_version_id)
    return bool(
        await session.scalar(
            select(
                select(AuditEvent.id)
                .where(
                    AuditEvent.actor_user_id == actor_user_id,
                    AuditEvent.action == "admin.bank_account.read",
                    AuditEvent.entity_type == "payee_bank_account",
                    AuditEvent.entity_id == str(account_version.bank_account_id),
                    AuditEvent.event_metadata["bank_account_version"].as_integer()
                    == account_version.version,
                    AuditEvent.event_metadata["purpose"].as_string() == _REVIEW_PURPOSE,
                )
                .limit(1)
                .exists()
            )
        )
    )


async def _require_exact_review_evidence(
    session: AsyncSession,
    *,
    submission: DriverKycSubmission,
    document_file_ids: dict[str, UUID],
    actor_user_id: UUID,
) -> None:
    require_recorded_agreement(submission.agreement_version, submission.agreement_accepted_at)
    nin_read = bool(
        await session.scalar(
            select(
                select(AuditEvent.id)
                .where(
                    AuditEvent.actor_user_id == actor_user_id,
                    AuditEvent.action == "admin.kyc.nin_read",
                    AuditEvent.entity_type == "driver_kyc_submission",
                    AuditEvent.entity_id == str(submission.id),
                    AuditEvent.event_metadata["purpose"].as_string() == _REVIEW_PURPOSE,
                )
                .limit(1)
                .exists()
            )
        )
    )
    required_file_ids = tuple(str(file_id) for file_id in document_file_ids.values())
    reviewed_files = set(
        (
            await session.scalars(
                select(AuditEvent.entity_id)
                .distinct()
                .where(
                    AuditEvent.actor_user_id == actor_user_id,
                    AuditEvent.action == "stored_file.read",
                    AuditEvent.entity_type == "stored_file",
                    AuditEvent.entity_id.in_(required_file_ids),
                    AuditEvent.event_metadata["file_purpose"].as_string() == "driver_kyc",
                    AuditEvent.event_metadata["access_purpose"].as_string() == "kyc_review",
                    AuditEvent.event_metadata["reason"].as_string()
                    == f"person_payee_approval:{submission.id}",
                )
                .limit(len(required_file_ids))
            )
        ).all()
    )
    account_read = submission.bank_account_version_id is None or await _bank_account_read(
        session, submission.bank_account_version_id, actor_user_id=actor_user_id
    )
    if not nin_read or not account_read or not set(required_file_ids).issubset(reviewed_files):
        raise _error(
            "PERSON_PAYEE_REVIEW_EVIDENCE_INCOMPLETE",
            "Approval requires exact current identity, account and document review evidence",
            status.HTTP_409_CONFLICT,
        )


async def review_application_person_payee(
    session: AsyncSession,
    *,
    application_id: UUID | None = None,
    driver_profile_id: UUID | None = None,
    actor_user_id: UUID,
    payload: PersonPayeeReviewDecisionCreate,
    settings: Settings,
) -> PersonPayeeView:
    authority_id = application_id or driver_profile_id
    if authority_id is None:
        raise _error("DRIVER_PROFILE_NOT_FOUND", "Driver documents were not found", 404)
    await _lock_review_users(
        session,
        actor_user_id=actor_user_id,
        application_id=application_id,
        driver_profile_id=driver_profile_id,
        capability=Capability.IDENTITY_DECIDE,
    )
    fingerprint = _decision_fingerprint(application_id=authority_id, payload=payload)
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
    await _acquire_work_eligibility_authority(session, driver_profile_id=profile_id)
    profile = await session.scalar(
        select(DriverProfile).where(DriverProfile.id == profile_id).with_for_update()
    )
    if profile is None:
        code, message, status_code = (
            ("DRIVER_PROFILE_NOT_FOUND", "Driver profile not found", 404)
            if driver_profile_id is not None
            else ("PERSON_PAYEE_INCOMPLETE", "Driver documents are unavailable", 409)
        )
        raise _error(code, message, status_code)
    await require_evidence_review_open(session, profile.id)
    retry = await session.scalar(
        select(DriverKycReviewDecision).where(
            DriverKycReviewDecision.client_request_id == payload.client_request_id
        )
    )
    if retry is not None:
        original_submission = await session.scalar(
            select(DriverKycSubmission)
            .where(
                DriverKycSubmission.id == retry.submission_id,
                DriverKycSubmission.driver_profile_id == profile_id,
            )
            .with_for_update()
        )
        if (
            original_submission is None
            or retry.request_fingerprint != fingerprint
            or original_submission.id != payload.submission_id
        ):
            raise _error(
                "PERSON_PAYEE_DECISION_RETRY_CONFLICT",
                "The decision retry does not match the original request",
                status.HTTP_409_CONFLICT,
            )
        await reconcile_application_approval(
            session,
            application=application,
            driver_profile_id=profile.id,
            actor_user_id=actor_user_id,
            source_entity_type="driver_kyc_submission",
            source_entity_id=original_submission.id,
            settings=settings,
        )
        return await _submission_view(session, original_submission, retry)
    submission = await session.scalar(
        select(DriverKycSubmission)
        .where(DriverKycSubmission.driver_profile_id == profile_id)
        .order_by(DriverKycSubmission.version.desc())
        .limit(1)
        .with_for_update()
    )
    if submission is None:
        raise _error(
            "PERSON_PAYEE_INCOMPLETE",
            "A complete current person/payee submission is required",
            status.HTTP_409_CONFLICT,
        )
    if submission.id != payload.submission_id:
        raise _error(
            "PERSON_PAYEE_REVISION_STALE", "Documents changed. Refresh before reviewing them", 409
        )
    require_submission_payload(submission)
    if submission.status != KycSubmissionStatus.PENDING_REVIEW:
        raise _error(
            "PERSON_PAYEE_ALREADY_DECIDED",
            "The current person/payee submission already has a decision",
            status.HTTP_409_CONFLICT,
        )
    _validate_decision_facts(payload, submission)
    documents = await _documents(session, submission.id)
    if payload.decision == KycSubmissionStatus.APPROVED:
        documents = await validate_driver_kyc_for_approval(
            session,
            submission=submission,
            profile=profile,
        )
        await _require_exact_review_evidence(
            session,
            submission=submission,
            document_file_ids=documents,
            actor_user_id=actor_user_id,
        )
    from app.services.document_reviews import validate_document_reviews

    await validate_document_reviews(
        session,
        payload=payload,
        documents=documents,
        submission_id=submission.id,
        actor_user_id=actor_user_id,
    )
    bank_match = (
        bool(payload.bank_account_match_confirmed) if submission.bank_account_version_id else None
    )
    decision = DriverKycReviewDecision(
        submission_id=submission.id,
        client_request_id=payload.client_request_id,
        request_fingerprint=fingerprint,
        document_reviews={
            key: item.model_dump(mode="json") for key, item in payload.document_reviews.items()
        },
        decision=payload.decision,
        reason_code=payload.reason_code,
        identity_match_confirmed=payload.identity_match_confirmed,
        bank_account_match_confirmed=bank_match,
        documents_readable_confirmed=payload.documents_readable_confirmed,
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
        vehicle=False,
        decision=payload.decision,
        settings=settings,
    )
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=f"admin.driver_person_payee.{payload.decision.value}",
        entity_type="driver_kyc_submission",
        entity_id=str(submission.id),
        metadata={
            "driver_profile_id": str(profile.id),
            "version": submission.version,
            "reason_code": payload.reason_code.value,
            "identity_match_confirmed": payload.identity_match_confirmed,
            "bank_account_match_confirmed": bank_match,
            "documents_readable_confirmed": payload.documents_readable_confirmed,
        },
    )
    await reconcile_application_approval(
        session,
        application=application,
        driver_profile_id=profile.id,
        actor_user_id=actor_user_id,
        source_entity_type="driver_kyc_submission",
        source_entity_id=submission.id,
        settings=settings,
    )
    return await _submission_view(session, submission, decision)


async def application_person_payee_view(
    session: AsyncSession, *, application: DriverApplication
) -> PersonPayeeView:
    return await _view_for_profile(session, profile_id=application.driver_profile_id)
