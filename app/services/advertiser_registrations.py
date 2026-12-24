"""An advertiser registers their own company (REQ-406).

Registering stores one pending row and emails its link; every email address gets
the same answer. The user, company and membership are created only when the link
is used. It never touches an existing user, company or staff invitation.
"""

import hashlib
import hmac
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.core.security import hash_password_async
from app.models.advertiser_registration import AdvertiserRegistration
from app.models.notification import Notification, NotificationChannel, NotificationType
from app.models.user import User, UserRole, UserStatus
from app.schemas.organizations import AdvertiserOrganizationCreate, AdvertiserRegistrationCreate
from app.services.account_recovery import _token_id, _utc, signed_token
from app.services.advertiser_invites import ADVERTISER_INVITE_LIFETIME
from app.services.audit import create_audit_event
from app.services.driver_applications import _is_user_email_conflict
from app.services.email_availability import REGISTRATION_UNAVAILABLE, require_email
from app.services.notifications import create_notification
from app.services.organizations import create_advertiser_organization
from app.services.payout_rule_serialization import database_clock
from app.services.users import get_user_by_email, validate_password_length

REGISTRATION_RESPONSE = "Check your email for a link to finish."
REGISTRATION_COOLDOWN = timedelta(minutes=10)
SELF_REGISTRATION = "self_registration"


async def _lock_email(session: AsyncSession, email: str) -> None:
    key = int.from_bytes(
        hashlib.sha256(f"advertiser-registration:{email}".encode()).digest()[:8],
        byteorder="big",
        signed=True,
    )
    await session.execute(select(func.pg_advisory_xact_lock(key)))


def _token_value(row: AdvertiserRegistration, settings: Settings) -> str:
    expires = int(_utc(row.expires_at).timestamp())
    return signed_token(row.id, f"advertiser-registration:v1:{row.id}:{expires}", settings)


def registration_token_for_delivery(row: AdvertiserRegistration, settings: Settings) -> str:
    token = _token_value(row, settings)
    if not hmac.compare_digest(hashlib.sha256(token.encode()).hexdigest(), row.token_hash):
        raise RuntimeError("advertiser registration token evidence mismatch")
    return token


async def registration_for_notice(
    session: AsyncSession, notice: Notification, now: datetime
) -> AdvertiserRegistration | None:
    """The row this email was issued for, or None once its link can no longer be used.

    Mail already with the provider still arrives; its link is refused.
    """
    try:
        registration_id = UUID(str(notice.payload["advertiser_registration_id"]))
    except (KeyError, TypeError, ValueError):
        return None
    row = await session.get(AdvertiserRegistration, registration_id)
    if row is None or _utc(now) >= _utc(row.expires_at):
        return None
    return row if await get_user_by_email(session, row.email) is None else None


async def _issue(
    session: AsyncSession, payload: AdvertiserRegistrationCreate, now: datetime, settings: Settings
) -> None:
    await session.execute(
        delete(AdvertiserRegistration).where(AdvertiserRegistration.email == payload.email)
    )
    row = AdvertiserRegistration(
        id=uuid4(),
        email=payload.email,
        company_name=payload.company_name,
        contact_name=payload.contact_name,
        phone=payload.phone,
        token_hash="0" * 64,
        created_at=now,
        expires_at=now + ADVERTISER_INVITE_LIFETIME,
    )
    row.token_hash = hashlib.sha256(_token_value(row, settings).encode()).hexdigest()
    session.add(row)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=None,
        action="advertiser.registration.requested",
        entity_type="advertiser_registration",
        entity_id=str(row.id),
    )
    await create_notification(
        session,
        recipient_user_id=None,
        type_key=NotificationType.ADVERTISER_REGISTRATION,
        channel=NotificationChannel.TRANSACTIONAL_EMAIL,
        dedupe_key=f"advertiser_registration:v1:{row.id}",
        payload={"advertiser_registration_id": str(row.id)},
    )


async def request_advertiser_registration(
    session: AsyncSession, *, payload: AdvertiserRegistrationCreate, settings: Settings
) -> None:
    """Email a new link, unless the email has a user or got a link in the last 10 minutes.

    The caller commits either way and gives every address the same answer.
    """
    require_email(settings, REGISTRATION_UNAVAILABLE)
    await _lock_email(session, payload.email)
    now = await database_clock(session)
    user = await get_user_by_email(session, payload.email)
    issued_at = await session.scalar(
        select(AdvertiserRegistration.created_at).where(
            AdvertiserRegistration.email == payload.email
        )
    )
    cooling = issued_at is not None and now < _utc(issued_at) + REGISTRATION_COOLDOWN
    # Every address does the same writes, undone when nothing may change, so the
    # time taken doesn't tell a stranger which emails are known.
    async with session.begin_nested() as issue:
        await _issue(session, payload, now, settings)
        if user is not None or cooling:
            await issue.rollback()


def invalid_registration() -> AppError:
    return AppError(
        "ADVERTISER_REGISTRATION_INVALID", "This link is no longer valid.", status_code=400
    )


async def complete_advertiser_registration(
    session: AsyncSession, *, token: str, new_password: str, settings: Settings
) -> User:
    """Create the active user, company and membership, and use up the link."""
    validate_password_length(new_password, settings)
    registration_id = _token_id(token)
    email = (
        await session.scalar(
            select(AdvertiserRegistration.email).where(AdvertiserRegistration.id == registration_id)
        )
        if registration_id is not None
        else None
    )
    if email is None:
        raise invalid_registration()
    # The same order as registering: the email's lock, then its row.
    await _lock_email(session, email)
    pending = await session.scalar(
        select(AdvertiserRegistration)
        .where(AdvertiserRegistration.id == registration_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    now = await database_clock(session)
    if (
        pending is None
        or now >= _utc(pending.expires_at)
        or not hmac.compare_digest(hashlib.sha256(token.encode()).hexdigest(), pending.token_hash)
    ):
        raise invalid_registration()
    user = User(
        email=pending.email,
        password_hash=await hash_password_async(new_password),
        full_name=pending.contact_name,
        role=UserRole.ADVERTISER.value,
        status=UserStatus.ACTIVE.value,
    )
    try:
        async with session.begin_nested():
            session.add(user)
            await session.flush()
    except IntegrityError as exc:
        # Someone with this email became a user after registering.
        if not _is_user_email_conflict(exc):
            raise
        raise invalid_registration() from exc
    organization, _ = await create_advertiser_organization(
        session,
        AdvertiserOrganizationCreate(
            name=pending.company_name, billing_email=pending.email, owner_user_id=user.id
        ),
        settings,
    )
    organization.operational_contact_name = pending.contact_name
    organization.operational_contact_email = pending.email
    organization.operational_contact_phone = pending.phone
    await session.delete(pending)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=user.id,
        action="advertiser.registration.completed",
        entity_type="advertiser_registration",
        entity_id=str(registration_id),
        metadata={"organization_id": str(organization.id)},
    )
    await create_audit_event(
        session,
        actor_user_id=user.id,
        action="advertiser_organization.created",
        entity_type="advertiser_organization",
        entity_id=str(organization.id),
        metadata={"source": SELF_REGISTRATION},
    )
    return user
