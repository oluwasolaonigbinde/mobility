import hashlib
import json
import re
from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import datetime
from typing import NoReturn
from uuid import UUID, uuid4

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from starlette import status

from app.adapters.crypto import (
    AssociatedData,
    CiphertextEnvelope,
    CryptoOperationError,
    CryptoProvider,
)
from app.core.errors import AppError
from app.core.staff_access import Capability, department_refusal
from app.models.driver import DriverProfile
from app.models.fleet import Fleet
from app.models.kyc import DriverKycSubmission, KycSubmissionStatus
from app.models.notification import NotificationType
from app.models.payee import (
    Payee,
    PayeeBankAccount,
    PayeeBankAccountPayoutVerification,
    PayeeBankAccountVersion,
    PayeeType,
    PayeeVersion,
)
from app.models.user import User, UserRole, UserStatus
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.driver_applications import require_evidence_review_open
from app.services.notifications import create_account_email
from app.services.payout_balances import drivers_owed_own_pay
from app.services.users import _lock_users

BANK_ACCOUNT_DETAILS_FIELD = "bank_account.details"
PURPOSE_PATTERN = re.compile(r"^[a-z][a-z0-9_]{2,63}$")


@dataclass(frozen=True, slots=True)
class VerifiedBankAccountDetails:
    account_name: str = field(repr=False)
    account_number: str = field(repr=False)
    bank_code: str = field(repr=False)

    def __repr__(self) -> str:
        return "VerifiedBankAccountDetails(<redacted>)"


async def create_driver_payee(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    actor_user_id: UUID,
) -> tuple[Payee, PayeeVersion]:
    """Create or return a driver's own payee, for staff."""

    await require_active_admin(session, actor_user_id, capability=Capability.BANK_MANAGE)
    profile = await session.scalar(
        select(DriverProfile).where(DriverProfile.id == driver_profile_id).with_for_update()
    )
    if profile is None:
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    driver_user = await session.scalar(select(User).where(User.id == profile.user_id))
    if driver_user is None or driver_user.role != UserRole.DRIVER:
        raise AppError(
            "PAYEE_SUBJECT_INVALID",
            "A driver payee needs a driver profile owned by a driver user",
            status_code=status.HTTP_409_CONFLICT,
        )

    return await create_payee(
        session,
        payee_type=PayeeType.DRIVER,
        subject_id=profile.id,
        owner_user_id=driver_user.id,
        actor_user_id=actor_user_id,
        audit_action="admin.payee.created",
    )


async def create_applicant_payee(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    actor_user_id: UUID,
) -> tuple[Payee, PayeeVersion]:
    """Create or return the payee of the driver who is acting."""

    profile = await session.scalar(
        select(DriverProfile).where(DriverProfile.id == driver_profile_id).with_for_update()
    )
    driver_user = await session.scalar(
        select(User).where(User.id == actor_user_id).with_for_update()
    )
    if (
        profile is None
        or profile.user_id != actor_user_id
        or driver_user is None
        or driver_user.role != UserRole.DRIVER
        or driver_user.status not in {UserStatus.INVITED, UserStatus.ACTIVE}
    ):
        raise AppError(
            "PAYEE_SUBJECT_INVALID",
            "A driver payee needs the referenced driver application",
            status_code=status.HTTP_409_CONFLICT,
        )
    return await create_payee(
        session,
        payee_type=PayeeType.DRIVER,
        subject_id=profile.id,
        owner_user_id=driver_user.id,
        actor_user_id=actor_user_id,
        audit_action="driver_application.payee.created",
    )


async def create_payee(
    session: AsyncSession,
    *,
    payee_type: PayeeType,
    subject_id: UUID,
    owner_user_id: UUID,
    actor_user_id: UUID,
    audit_action: str,
) -> tuple[Payee, PayeeVersion]:
    """Create or return the payee of a driver or a fleet; the caller locks that subject."""
    payee = await session.scalar(
        select(Payee).where(
            Payee.tenant_id == owner_user_id,
            Payee.payee_type == payee_type,
            Payee.subject_id == subject_id,
        )
    )
    if payee is not None:
        version = await _current_payee_version(session, payee.id)
        return payee, version

    payee = Payee(
        tenant_id=owner_user_id,
        payee_type=payee_type,
        subject_id=subject_id,
        created_by_user_id=actor_user_id,
    )
    session.add(payee)
    await session.flush()
    version = PayeeVersion(
        payee_id=payee.id,
        version=1,
        payee_type=payee.payee_type,
        subject_id=payee.subject_id,
        created_by_user_id=actor_user_id,
    )
    session.add(version)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=audit_action,
        entity_type="payee",
        entity_id=str(payee.id),
        metadata={"payee_type": payee_type, "payee_version": 1},
    )
    return payee, version


async def add_verified_bank_account_version(
    session: AsyncSession,
    *,
    payee_id: UUID,
    details: VerifiedBankAccountDetails,
    verification_reference: str,
    actor_user_id: UUID,
    crypto: CryptoProvider,
) -> PayeeBankAccountVersion:
    """Append an encrypted verified account version under the stable payee lock."""

    payee = await session.get(Payee, payee_id)
    if payee is not None:
        await _lock_users(session, {actor_user_id, payee.tenant_id})
    await require_active_admin(session, actor_user_id, capability=Capability.BANK_MANAGE)
    if payee is not None:
        await _require_driver_payee_open(session, payee)
    version = await _add_verified_bank_account_version_authorized(
        session,
        payee_id=payee_id,
        details=details,
        verification_reference=verification_reference,
        actor_user_id=actor_user_id,
        crypto=crypto,
        audit_action="admin.bank_account.verified",
        payout_authoritative=True,
    )
    owner_user_id = await session.scalar(select(Payee.tenant_id).where(Payee.id == payee_id))
    assert owner_user_id is not None
    await create_account_email(
        session,
        recipient_user_id=owner_user_id,
        type_key=NotificationType.DRIVER_BANK_ACCOUNT_ADDED,
        event_id=version.id,
    )
    return version


async def _require_driver_payee_open(session: AsyncSession, payee: Payee) -> None:
    """These routes are for drivers; a fleet's account has its own check, which also
    settles the fleet (D235)."""
    if payee.payee_type != PayeeType.DRIVER:
        raise AppError(
            "FLEET_BANK_ACCOUNT",
            "Check a fleet's bank account from the fleet list",
            status_code=status.HTTP_409_CONFLICT,
        )
    await require_evidence_review_open(session, payee.subject_id, lock=True)


async def add_own_bank_account_version(
    session: AsyncSession,
    *,
    payee_id: UUID,
    details: VerifiedBankAccountDetails,
    verification_reference: str,
    actor_user_id: UUID,
    crypto: CryptoProvider,
) -> PayeeBankAccountVersion:
    """Keep the account a payee's owner sends; Finance still has to check it."""

    actor = await session.scalar(select(User).where(User.id == actor_user_id).with_for_update())
    payee = await session.scalar(select(Payee).where(Payee.id == payee_id).with_for_update())
    if (
        actor is None
        or actor.status not in {UserStatus.INVITED, UserStatus.ACTIVE}
        or payee is None
        or payee.tenant_id != actor_user_id
    ):
        raise AppError(
            "PAYEE_ACCESS_FORBIDDEN",
            "This login does not own this payee",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return await _add_verified_bank_account_version_authorized(
        session,
        payee_id=payee_id,
        details=details,
        verification_reference=verification_reference,
        actor_user_id=actor_user_id,
        crypto=crypto,
        audit_action=(
            "driver_application.bank_account.captured"
            if payee.payee_type == PayeeType.DRIVER
            else "fleet.bank_account.captured"
        ),
        locked_payee=payee,
        payout_authoritative=False,
    )


async def _add_verified_bank_account_version_authorized(
    session: AsyncSession,
    *,
    payee_id: UUID,
    details: VerifiedBankAccountDetails,
    verification_reference: str,
    actor_user_id: UUID,
    crypto: CryptoProvider,
    audit_action: str,
    locked_payee: Payee | None = None,
    payout_authoritative: bool,
) -> PayeeBankAccountVersion:
    normalized_details = _validate_details(details)
    verification_hash = verification_reference_hash(verification_reference)
    payee = locked_payee or await session.scalar(
        select(Payee).where(Payee.id == payee_id).with_for_update()
    )
    if payee is None:
        raise AppError(
            "PAYEE_NOT_FOUND", "Payee was not found", status_code=status.HTTP_404_NOT_FOUND
        )
    payee_version = await _current_payee_version(session, payee.id)

    account = await session.scalar(
        select(PayeeBankAccount).where(PayeeBankAccount.payee_id == payee.id)
    )
    if account is None:
        account = PayeeBankAccount(payee_id=payee.id, created_by_user_id=actor_user_id)
        session.add(account)
        await session.flush()
        next_version = 1
    else:
        account = await session.scalar(
            select(PayeeBankAccount).where(PayeeBankAccount.id == account.id).with_for_update()
        )
        if account is None:  # pragma: no cover - protected by the payee lock and FK
            raise RuntimeError("Bank-account authority disappeared while locked")
        current = await current_bank_account_version(session, account.id)
        next_version = current.version + 1

    plaintext = json.dumps(
        {
            "account_name": normalized_details.account_name,
            "account_number": normalized_details.account_number,
            "bank_code": normalized_details.bank_code,
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    aad = AssociatedData(
        tenant_id=payee.tenant_id,
        record_id=account.id,
        field_name=BANK_ACCOUNT_DETAILS_FIELD,
    )
    envelope = crypto.encrypt(plaintext, aad)
    account_version = PayeeBankAccountVersion(
        id=uuid4(),
        bank_account_id=account.id,
        payee_version_id=payee_version.id,
        version=next_version,
        encrypted_details=envelope.to_mapping(),
        encryption_algorithm=envelope.data_algorithm,
        encryption_key_version=envelope.key_version,
        verification_reference_sha256=verification_hash,
        verified_by_user_id=actor_user_id,
    )
    session.add(account_version)
    await session.flush()
    if payout_authoritative:
        await record_payout_verification(
            session,
            account_version=account_version,
            verification_hash=verification_hash,
            actor_user_id=actor_user_id,
        )
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=audit_action,
        entity_type="payee_bank_account",
        entity_id=str(account.id),
        metadata={
            "payee_id": str(payee.id),
            "payee_version": payee_version.version,
            "bank_account_version": next_version,
            "key_version": envelope.key_version,
        },
    )
    return account_version


@dataclass(frozen=True, slots=True)
class OwnAccount:
    payee_id: UUID
    bank_account_version_id: UUID
    sent_at: datetime
    checked: bool


async def own_accounts_still_owed(
    session: AsyncSession, *, driver_ids: Collection[UUID] | None = None, unchecked: bool = False
) -> dict[UUID, OwnAccount]:
    """The newest own account of each fleet driver who is still owed pay from jobs they
    accepted alone. They can't send bank details any more, so Finance settles it (D235)."""
    version = PayeeBankAccountVersion
    newer = aliased(PayeeBankAccountVersion)
    checked = exists().where(
        PayeeBankAccountPayoutVerification.bank_account_version_id == version.id
    )
    query = (
        select(DriverProfile.id, Payee.id, version.id, version.created_at, checked)
        .join(Payee, Payee.subject_id == DriverProfile.id)
        .join(PayeeBankAccount, PayeeBankAccount.payee_id == Payee.id)
        .join(version, version.bank_account_id == PayeeBankAccount.id)
        .where(
            DriverProfile.fleet_id.is_not(None),
            Payee.payee_type == PayeeType.DRIVER.value,
            ~exists().where(
                newer.bank_account_id == version.bank_account_id, newer.version > version.version
            ),
        )
    )
    if driver_ids is not None:
        query = query.where(DriverProfile.id.in_(driver_ids))
    if unchecked:
        query = query.where(~checked)
    accounts = {
        driver_id: OwnAccount(payee_id, version_id, sent_at, is_checked)
        for driver_id, payee_id, version_id, sent_at, is_checked in (
            await session.execute(query)
        ).tuples()
    }
    owed = await drivers_owed_own_pay(session, accounts) if accounts else set()
    return {driver_id: account for driver_id, account in accounts.items() if driver_id in owed}


async def record_payout_verification(
    session: AsyncSession,
    *,
    account_version: PayeeBankAccountVersion,
    verification_hash: str,
    actor_user_id: UUID,
) -> tuple[PayeeBankAccountPayoutVerification, bool]:
    existing = await session.scalar(
        select(PayeeBankAccountPayoutVerification).where(
            PayeeBankAccountPayoutVerification.bank_account_version_id == account_version.id
        )
    )
    if existing is not None:
        if existing.verification_reference_sha256 != verification_hash:
            raise AppError(
                "BANK_ACCOUNT_PAYOUT_VERIFICATION_CONFLICT",
                "Payout verification conflicts with the accepted exact-version evidence",
                status_code=status.HTTP_409_CONFLICT,
            )
        return existing, False
    verification = PayeeBankAccountPayoutVerification(
        bank_account_version_id=account_version.id,
        verification_reference_sha256=verification_hash,
        verified_by_user_id=actor_user_id,
    )
    session.add(verification)
    await session.flush()
    return verification, True


async def verify_bank_account_version_for_payout(
    session: AsyncSession,
    *,
    bank_account_version_id: UUID,
    verification_reference: str,
    actor_user_id: UUID,
) -> tuple[PayeeBankAccountVersion, PayeeBankAccountPayoutVerification]:
    """Append immutable admin/provider authority for one exact account version."""

    await require_active_admin(session, actor_user_id, capability=Capability.BANK_MANAGE)
    probe = await session.execute(
        select(PayeeBankAccountVersion, PayeeBankAccount, Payee)
        .join(PayeeBankAccount, PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id)
        .join(Payee, Payee.id == PayeeBankAccount.payee_id)
        .where(PayeeBankAccountVersion.id == bank_account_version_id)
    )
    row = probe.one_or_none()
    if row is None:
        raise AppError(
            "BANK_ACCOUNT_VERSION_NOT_FOUND",
            "Bank-account version was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    version_probe, account_probe, payee_probe = row
    await _require_driver_payee_open(session, payee_probe)
    await session.scalar(select(Payee).where(Payee.id == payee_probe.id).with_for_update())
    await session.scalar(
        select(PayeeBankAccount).where(PayeeBankAccount.id == account_probe.id).with_for_update()
    )
    account_version = await session.scalar(
        select(PayeeBankAccountVersion)
        .where(PayeeBankAccountVersion.id == version_probe.id)
        .with_for_update()
    )
    if account_version is None:  # pragma: no cover - protected by locks/FKs
        raise RuntimeError("Bank-account version disappeared while locked")
    verification, created = await record_payout_verification(
        session,
        account_version=account_version,
        verification_hash=verification_reference_hash(verification_reference),
        actor_user_id=actor_user_id,
    )
    if created:
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="admin.bank_account.payout_verified",
            entity_type="payee_bank_account",
            entity_id=str(account_version.bank_account_id),
            metadata={
                "bank_account_version": account_version.version,
                "bank_account_version_id": str(account_version.id),
            },
        )
    return account_version, verification


async def bank_account_payout_verification(
    session: AsyncSession, bank_account_version_id: UUID
) -> PayeeBankAccountPayoutVerification | None:
    return await session.scalar(
        select(PayeeBankAccountPayoutVerification).where(
            PayeeBankAccountPayoutVerification.bank_account_version_id == bank_account_version_id
        )
    )


async def read_verified_bank_account(
    session: AsyncSession,
    *,
    bank_account_version_id: UUID,
    actor_user_id: UUID,
    crypto: CryptoProvider,
    purpose: str,
    capability: Capability = Capability.BANK_REVEAL,
) -> VerifiedBankAccountDetails:
    """Return plaintext only after service-level RBAC and stage a redacted audit.

    `capability` is the caller's authority: bank.reveal for the reveal route,
    payouts.prepare for a payment replacement. REQ-346 M5: Compliance
    (identity.decide) may reveal only the exact bank account version on the
    subject's latest identity-and-bank submission awaiting review, for
    purpose person_payee_approval.
    """

    held = await require_active_admin(session, actor_user_id, capability=Capability.STAFF_READ)
    if capability not in held and not (
        capability is Capability.BANK_REVEAL
        and Capability.IDENTITY_DECIDE in held
        and _normalize_purpose(purpose) == "person_payee_approval"
        and await _version_awaits_person_payee_review(session, bank_account_version_id)
    ):
        raise department_refusal((capability,))
    return await _read_verified_bank_account_authorized(
        session,
        bank_account_version_id=bank_account_version_id,
        actor_user_id=actor_user_id,
        crypto=crypto,
        purpose=purpose,
        audit_action="admin.bank_account.read",
        staff=True,
    )


async def _version_awaits_person_payee_review(
    session: AsyncSession, bank_account_version_id: UUID
) -> bool:
    profile_id = await session.scalar(
        select(DriverKycSubmission.driver_profile_id).where(
            DriverKycSubmission.bank_account_version_id == bank_account_version_id
        )
    )
    if profile_id is None:
        return False
    latest = (
        await session.execute(
            select(DriverKycSubmission.status, DriverKycSubmission.bank_account_version_id)
            .where(DriverKycSubmission.driver_profile_id == profile_id)
            .order_by(DriverKycSubmission.version.desc())
            .limit(1)
        )
    ).one_or_none()
    return bool(
        latest is not None
        and latest.status == KycSubmissionStatus.PENDING_REVIEW.value
        and latest.bank_account_version_id == bank_account_version_id
    )


async def read_frozen_payout_bank_account(
    session: AsyncSession,
    *,
    payee_version_id: UUID,
    bank_account_version_id: UUID,
    crypto: CryptoProvider,
) -> VerifiedBankAccountDetails:
    """Read the exact verified destination frozen into a payout instruction.

    This is the system-worker path. It deliberately has no person actor: the
    immutable payee/account binding and payout-verification row are its
    authority, and the plaintext access is still recorded in the audit log.
    """

    authority = (
        await session.execute(
            select(PayeeBankAccountVersion.id)
            .join(
                PayeeBankAccount,
                PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id,
            )
            .join(Payee, Payee.id == PayeeBankAccount.payee_id)
            .join(
                PayeeVersion,
                PayeeVersion.id == PayeeBankAccountVersion.payee_version_id,
            )
            .join(
                PayeeBankAccountPayoutVerification,
                PayeeBankAccountPayoutVerification.bank_account_version_id
                == PayeeBankAccountVersion.id,
            )
            .where(
                PayeeBankAccountVersion.id == bank_account_version_id,
                PayeeBankAccountVersion.payee_version_id == payee_version_id,
                PayeeVersion.id == payee_version_id,
                PayeeVersion.payee_id == Payee.id,
            )
        )
    ).scalar_one_or_none()
    if authority is None:
        raise AppError(
            "PAYOUT_DESTINATION_AUTHORITY_INVALID",
            "The frozen payout destination is missing, mismatched or not verified",
            status_code=status.HTTP_409_CONFLICT,
        )
    return await _read_verified_bank_account_authorized(
        session,
        bank_account_version_id=bank_account_version_id,
        actor_user_id=None,
        crypto=crypto,
        purpose="provider_payout_submission",
        audit_action="worker.bank_account.payout_read",
    )


async def read_applicant_verified_bank_account(
    session: AsyncSession,
    *,
    bank_account_version_id: UUID,
    actor_user_id: UUID,
    crypto: CryptoProvider,
    purpose: str,
) -> VerifiedBankAccountDetails:
    actor = await session.scalar(select(User).where(User.id == actor_user_id))
    owned = await session.scalar(
        select(PayeeBankAccountVersion.id)
        .join(
            PayeeBankAccount,
            PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id,
        )
        .join(Payee, Payee.id == PayeeBankAccount.payee_id)
        .where(
            PayeeBankAccountVersion.id == bank_account_version_id,
            Payee.tenant_id == actor_user_id,
        )
    )
    if (
        actor is None
        or actor.role != UserRole.DRIVER
        or actor.status not in {UserStatus.INVITED, UserStatus.ACTIVE}
        or owned is None
    ):
        raise AppError(
            "PAYEE_ACCESS_FORBIDDEN",
            "The referenced application does not own this bank account",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return await _read_verified_bank_account_authorized(
        session,
        bank_account_version_id=bank_account_version_id,
        actor_user_id=actor_user_id,
        crypto=crypto,
        purpose=purpose,
        audit_action="driver_application.bank_account.retry_read",
    )


async def _read_verified_bank_account_authorized(
    session: AsyncSession,
    *,
    bank_account_version_id: UUID,
    actor_user_id: UUID | None,
    crypto: CryptoProvider,
    purpose: str,
    audit_action: str,
    staff: bool = False,
) -> VerifiedBankAccountDetails:
    purpose = _normalize_purpose(purpose)
    result = await session.execute(
        select(PayeeBankAccountVersion, PayeeBankAccount, Payee)
        .join(
            PayeeBankAccount,
            PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id,
        )
        .join(Payee, Payee.id == PayeeBankAccount.payee_id)
        .where(PayeeBankAccountVersion.id == bank_account_version_id)
    )
    row = result.one_or_none()
    if row is None:
        raise AppError(
            "BANK_ACCOUNT_VERSION_NOT_FOUND",
            "Bank-account version was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    account_version, account, payee = row
    if staff and payee.payee_type == PayeeType.DRIVER:
        await require_evidence_review_open(session, payee.subject_id)
    if purpose == "person_payee_approval":
        await session.execute(select(Payee.id).where(Payee.id == payee.id).with_for_update())
        await session.execute(
            select(PayeeBankAccount.id).where(PayeeBankAccount.id == account.id).with_for_update()
        )
        current = await current_bank_account_version(session, account.id)
        if current.id != bank_account_version_id:
            raise AppError(
                "BANK_ACCOUNT_VERSION_STALE",
                "The bank account changed. Refresh the application before reviewing it.",
                status_code=status.HTTP_409_CONFLICT,
            )
    envelope = _parse_envelope(account_version.encrypted_details)
    aad = AssociatedData(
        tenant_id=payee.tenant_id,
        record_id=account.id,
        field_name=BANK_ACCOUNT_DETAILS_FIELD,
    )
    try:
        plaintext = crypto.decrypt(envelope, aad)
        decoded = json.loads(plaintext)
        details = VerifiedBankAccountDetails(
            account_name=decoded["account_name"],
            account_number=decoded["account_number"],
            bank_code=decoded["bank_code"],
        )
        details = _validate_details(details)
    except (CryptoOperationError, KeyError, TypeError, ValueError, json.JSONDecodeError):
        raise AppError(
            "BANK_ACCOUNT_DECRYPTION_FAILED",
            "Bank-account details could not be authenticated",
            status_code=status.HTTP_409_CONFLICT,
        ) from None
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=audit_action,
        entity_type="payee_bank_account",
        entity_id=str(account.id),
        metadata={
            "bank_account_version": account_version.version,
            "purpose": purpose,
        },
    )
    return details


async def rewrap_bank_account(
    session: AsyncSession,
    *,
    bank_account_id: UUID,
    actor_user_id: UUID,
    crypto: CryptoProvider,
) -> PayeeBankAccountVersion:
    """Append one rewrapped version; exact retries converge on the active key."""

    account_probe = await session.scalar(
        select(PayeeBankAccount).where(PayeeBankAccount.id == bank_account_id)
    )
    if account_probe is not None:
        payee_probe = await session.get_one(Payee, account_probe.payee_id)
        await _lock_users(session, {actor_user_id, payee_probe.tenant_id})
    await require_active_admin(session, actor_user_id, capability=Capability.SYSTEM_TOOLS)
    if account_probe is None:
        raise AppError(
            "BANK_ACCOUNT_NOT_FOUND",
            "Bank account was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    fleet = await session.scalar(
        select(Fleet)
        .join(Payee, Payee.subject_id == Fleet.id)
        .where(Payee.id == account_probe.payee_id)
        .with_for_update(of=Fleet)
        .execution_options(populate_existing=True)
    )
    payee = await session.scalar(
        select(Payee).where(Payee.id == account_probe.payee_id).with_for_update()
    )
    account = await session.scalar(
        select(PayeeBankAccount)
        .where(
            PayeeBankAccount.id == bank_account_id,
            PayeeBankAccount.payee_id == payee.id,
        )
        .with_for_update()
    )
    if account is None:  # pragma: no cover - stable FK and locked payee make this unreachable
        raise RuntimeError("Bank-account authority disappeared while locked")
    current = await current_bank_account_version(session, account.id)
    if current.encryption_key_version == crypto.active_key_version:
        return current
    payout_verification = await bank_account_payout_verification(session, current.id)

    envelope = _parse_envelope(current.encrypted_details)
    aad = AssociatedData(
        tenant_id=payee.tenant_id,
        record_id=account.id,
        field_name=BANK_ACCOUNT_DETAILS_FIELD,
    )
    try:
        rotated = crypto.rotate(envelope, aad)
    except CryptoOperationError:
        raise AppError(
            "BANK_ACCOUNT_REWRAP_FAILED",
            "Bank-account encryption could not be rotated",
            status_code=status.HTTP_409_CONFLICT,
        ) from None
    new_version = PayeeBankAccountVersion(
        id=uuid4(),
        bank_account_id=account.id,
        payee_version_id=current.payee_version_id,
        version=current.version + 1,
        encrypted_details=rotated.to_mapping(),
        encryption_algorithm=rotated.data_algorithm,
        encryption_key_version=rotated.key_version,
        verification_reference_sha256=current.verification_reference_sha256,
        verified_at=current.verified_at,
        verified_by_user_id=current.verified_by_user_id,
    )
    session.add(new_version)
    await session.flush()
    if payout_verification is not None:
        # Re-encrypting carries an earlier check over; it is not a new one.
        session.add(
            PayeeBankAccountPayoutVerification(
                bank_account_version_id=new_version.id,
                verification_reference_sha256=payout_verification.verification_reference_sha256,
                verified_by_user_id=payout_verification.verified_by_user_id,
            )
        )
        await session.flush()
    if fleet is not None and fleet.refused_bank_version_id == current.id:
        # The same details stay refused: Finance does not check them again.
        fleet.refused_bank_version_id = new_version.id
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.bank_account.rewrapped",
        entity_type="payee_bank_account",
        entity_id=str(account.id),
        metadata={
            "bank_account_version": new_version.version,
            "from_key_version": current.encryption_key_version,
            "to_key_version": new_version.encryption_key_version,
        },
    )
    return new_version


async def _current_payee_version(session: AsyncSession, payee_id: UUID) -> PayeeVersion:
    version = await session.scalar(
        select(PayeeVersion)
        .where(PayeeVersion.payee_id == payee_id)
        .order_by(PayeeVersion.version.desc())
        .limit(1)
    )
    if version is None:
        _broken_authority("Payee has no immutable version")
    return version


async def current_bank_account_version(
    session: AsyncSession, bank_account_id: UUID
) -> PayeeBankAccountVersion:
    version = await session.scalar(
        select(PayeeBankAccountVersion)
        .where(PayeeBankAccountVersion.bank_account_id == bank_account_id)
        .order_by(PayeeBankAccountVersion.version.desc())
        .limit(1)
    )
    if version is None:
        _broken_authority("Bank account has no immutable version")
    return version


def _validate_details(details: VerifiedBankAccountDetails) -> VerifiedBankAccountDetails:
    account_name = details.account_name.strip()
    if not 2 <= len(account_name) <= 160:
        _invalid_details()
    if len(details.account_number) != 10 or not details.account_number.isascii():
        _invalid_details()
    if not details.account_number.isdigit():
        _invalid_details()
    if not 3 <= len(details.bank_code) <= 10 or not details.bank_code.isascii():
        _invalid_details()
    if not details.bank_code.isdigit():
        _invalid_details()
    return VerifiedBankAccountDetails(
        account_name=account_name,
        account_number=details.account_number,
        bank_code=details.bank_code,
    )


def verification_reference_hash(reference: str) -> str:
    import unicodedata

    normalized = reference.strip() if isinstance(reference, str) else ""
    try:
        encoded = normalized.encode("utf-8")
    except UnicodeError:
        encoded = b""
    if (
        not encoded
        or len(normalized) > 512
        or any(unicodedata.category(character) in {"Cc", "Cf"} for character in reference)
    ):
        raise AppError(
            "VERIFICATION_REFERENCE_INVALID",
            "Enter the bank test-transfer reference, from 1 to 512 characters",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    return hashlib.sha256(encoded).hexdigest()


def _normalize_purpose(purpose: str) -> str:
    normalized = purpose.strip()
    if PURPOSE_PATTERN.fullmatch(normalized) is None:
        raise AppError(
            "BANK_ACCOUNT_READ_PURPOSE_INVALID",
            "A valid bank-account access purpose is required",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    return normalized


def _parse_envelope(value: dict[str, object]) -> CiphertextEnvelope:
    try:
        return CiphertextEnvelope.from_mapping(value)
    except CryptoOperationError:
        raise AppError(
            "BANK_ACCOUNT_DECRYPTION_FAILED",
            "Bank-account details could not be authenticated",
            status_code=status.HTTP_409_CONFLICT,
        ) from None


def _invalid_details() -> NoReturn:
    raise AppError(
        "BANK_ACCOUNT_DETAILS_INVALID",
        "Bank-account details are invalid",
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
    )


def _broken_authority(message: str) -> NoReturn:
    raise RuntimeError(message)
