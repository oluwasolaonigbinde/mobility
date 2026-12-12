from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import Select, exists, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.config import Settings
from app.core.errors import AppError
from app.core.security import hash_password_async, verify_password_async
from app.core.staff_access import (
    Capability,
    StaffDepartment,
    capabilities_of,
    department_refusal,
    sorted_departments,
)
from app.models.audit import AuditEvent
from app.models.contact import PasswordResetToken
from app.models.disbursement import CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID
from app.models.driver import DriverProfile
from app.models.driver_application import DriverAccountSetupToken, DriverApplication
from app.models.organization import OrganizationMembership
from app.models.user import User, UserRole, UserStatus
from app.schemas.users import TemporaryPasswordSet, UserCreate, UserUpdate
from app.services.operator_search import operator_search
from app.services.report_authorization import REPORT_ACTOR_ID

if TYPE_CHECKING:
    from app.core.rate_limit import LoginRateLimiter


def normalize_email(email: str) -> str:
    return email.strip().lower()


def validate_password_length(password: str, settings: Settings) -> None:
    if len(password) < settings.password_min_length:
        raise AppError(
            "PASSWORD_TOO_SHORT",
            f"Password must be at least {settings.password_min_length} characters long",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


async def get_user_by_email(session: AsyncSession, email: str) -> User | None:
    result = await session.execute(select(User).where(User.email == normalize_email(email)))
    return result.scalar_one_or_none()


async def get_user_by_id(session: AsyncSession, user_id: UUID) -> User | None:
    result = await session.execute(select(User).where(User.id == user_id))
    return result.scalar_one_or_none()


async def _lock_users(session: AsyncSession, user_ids: set[UUID]) -> dict[UUID, User]:
    # All administrative actor/target commands take the same UUID order.
    users = await session.scalars(
        select(User)
        .where(User.id.in_(user_ids))
        .order_by(User.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return {user.id: user for user in users}


def _require_admin_actor(actor: User | None, actor_session_version: int | None) -> User:
    if actor is None:
        raise AppError(
            "INVALID_TOKEN",
            "Invalid authentication token",
            status_code=status.HTTP_401_UNAUTHORIZED,
        )
    if actor.status != UserStatus.ACTIVE:
        raise AppError(
            "USER_NOT_ACTIVE",
            "User account is not active",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    if actor.role != UserRole.ADMIN:
        raise AppError(
            "FORBIDDEN_ROLE",
            "Admin role is required",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    if actor.session_version != actor_session_version:
        raise AppError(
            "SESSION_REVOKED",
            "Session is no longer valid",
            status_code=status.HTTP_401_UNAUTHORIZED,
        )
    return actor


def _require_actor_capabilities(actor: User, *capabilities: Capability) -> None:
    """Check the locked actor row holds every capability the command implicates."""
    held = capabilities_of(actor.staff_departments)
    missing = [capability for capability in capabilities if capability not in held]
    if missing:
        raise department_refusal(missing)


AUTOMATIC_ACCOUNT_IDS = frozenset({CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID, REPORT_ACTOR_ID})


def _is_active_super_admin(user: User) -> bool:
    return (
        user.role == UserRole.ADMIN
        and user.status == UserStatus.ACTIVE
        and StaffDepartment.SUPER_ADMIN.value in (user.staff_departments or [])
    )


async def active_super_admin_count(session: AsyncSession) -> int:
    return int(
        await session.scalar(
            select(func.count())
            .select_from(User)
            .where(
                User.role == UserRole.ADMIN,
                User.status == UserStatus.ACTIVE,
                User.staff_departments.contains([StaffDepartment.SUPER_ADMIN.value]),
                User.id.not_in(AUTOMATIC_ACCOUNT_IDS),
            )
        )
        or 0
    )


async def staff_change_permissions(
    session: AsyncSession, *, target: User, actor_user_id: UUID
) -> tuple[bool, bool]:
    """(can_change_departments, can_change_status) for staff management screens."""
    if target.id == actor_user_id or target.id in AUTOMATIC_ACCOUNT_IDS:
        return False, False
    if _is_active_super_admin(target) and await active_super_admin_count(session) <= 1:
        return False, False
    return target.role == UserRole.ADMIN, True


async def _reauthenticate_admin(
    actor: User,
    current_password: str | None,
    *,
    rate_limiter: LoginRateLimiter | None,
    client_ip: str | None,
) -> None:
    if rate_limiter is None or client_ip is None:
        raise AppError(
            "RATE_LIMIT_UNAVAILABLE",
            "Authentication service is temporarily unavailable",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            headers={"Retry-After": "60"},
        )
    decision = await rate_limiter.reserve(client_ip, actor.email)
    if decision.storage_available is False:
        raise AppError(
            "RATE_LIMIT_UNAVAILABLE",
            "Authentication service is temporarily unavailable",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            headers={"Retry-After": str(max(decision.retry_after_seconds, 1))},
        )
    if not decision.allowed:
        raise AppError(
            "RATE_LIMITED",
            "Too many administrator elevation attempts",
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            details={"retry_after_seconds": decision.retry_after_seconds},
            headers={"Retry-After": str(decision.retry_after_seconds)},
        )
    if current_password is None or not await verify_password_async(
        current_password, actor.password_hash
    ):
        await rate_limiter.record_failure(client_ip, actor.email)
        raise AppError(
            "INVALID_CREDENTIALS",
            "Invalid email or password",
            status_code=status.HTTP_401_UNAUTHORIZED,
        )
    await rate_limiter.release_success(client_ip, actor.email)


async def create_user(
    session: AsyncSession,
    payload: UserCreate,
    settings: Settings,
    *,
    actor_user_id: UUID,
    actor_session_version: int,
    rate_limiter: LoginRateLimiter | None = None,
    client_ip: str | None = None,
) -> User:
    actor = _require_admin_actor(
        (await _lock_users(session, {actor_user_id})).get(actor_user_id), actor_session_version
    )
    # REQ-346 M1: creating staff is Super Admin's. Drivers are added through
    # their application (`POST /admin/drivers`), never with a temporary password.
    _require_actor_capabilities(actor, Capability.STAFF_MANAGE)
    await _reauthenticate_admin(
        actor, payload.current_password, rate_limiter=rate_limiter, client_ip=client_ip
    )
    validate_password_length(payload.password, settings)
    normalized_email = normalize_email(payload.email)
    if await get_user_by_email(session, normalized_email):
        raise AppError(
            "DUPLICATE_EMAIL",
            "A user with this email already exists",
            status_code=status.HTTP_409_CONFLICT,
        )

    user = User(
        email=normalized_email,
        password_hash=await hash_password_async(payload.password),
        full_name=payload.full_name,
        phone=payload.phone,
        role=payload.role,
        status=payload.status,
        staff_departments=sorted_departments(payload.staff_departments or []),
        must_change_password=True,
    )
    session.add(user)
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        raise AppError(
            "DUPLICATE_EMAIL",
            "A user with this email already exists",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    return user


def can_set_temporary_password(target: User, *, actor_user_id: UUID) -> bool:
    return (
        target.role == UserRole.ADMIN
        and target.status == UserStatus.ACTIVE
        and target.id != actor_user_id
        and target.id not in AUTOMATIC_ACCOUNT_IDS
    )


async def set_temporary_password(
    session: AsyncSession,
    user_id: UUID,
    payload: TemporaryPasswordSet,
    settings: Settings,
    *,
    actor_user_id: UUID,
    actor_session_version: int,
    rate_limiter: LoginRateLimiter | None = None,
    client_ip: str | None = None,
) -> User:
    """REQ-365: a Super Admin replaces another active staff member's password.

    The staff member is signed out everywhere and must choose their own
    password at the next sign-in, exactly as after `create_user`."""
    locked = await _lock_users(session, {user_id, actor_user_id})
    actor = _require_admin_actor(locked.get(actor_user_id), actor_session_version)
    _require_actor_capabilities(actor, Capability.STAFF_MANAGE)
    user = locked.get(user_id)
    if user is None or user.id in AUTOMATIC_ACCOUNT_IDS:
        raise AppError("USER_NOT_FOUND", "User not found", status_code=status.HTTP_404_NOT_FOUND)
    if user.id == actor.id:
        raise AppError(
            "SELF_LOGIN_CHANGE_FORBIDDEN",
            "Change your own password from Change password",
            status_code=status.HTTP_409_CONFLICT,
        )
    if user.role != UserRole.ADMIN:
        raise AppError(
            "STAFF_LOGIN_REQUIRED",
            "A temporary password can be set only on a staff login",
            status_code=status.HTTP_409_CONFLICT,
        )
    if user.status != UserStatus.ACTIVE:
        raise AppError(
            "USER_NOT_ACTIVE",
            "A temporary password can be set only on an active login",
            status_code=status.HTTP_409_CONFLICT,
        )
    await _reauthenticate_admin(
        actor, payload.current_password, rate_limiter=rate_limiter, client_ip=client_ip
    )
    validate_password_length(payload.password, settings)
    if await verify_password_async(payload.password, user.password_hash):
        # Re-entering the password already in use would leave it working.
        raise AppError(
            "PASSWORD_REUSE",
            "New password must be different from the current password",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    user.password_hash = await hash_password_async(payload.password)
    user.must_change_password = True
    # Ends every session and every reset link issued before this moment.
    user.session_version += 1
    await session.flush()
    return user


async def list_users(
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
    role: str | None,
    user_status: str | None,
    q: str | None = None,
    department: StaffDepartment | None = None,
    include_staff: bool = True,
) -> tuple[list[User], int]:
    human_account = User.id.not_in([CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID, REPORT_ACTOR_ID])
    if not include_staff:
        human_account = human_account & (User.role != UserRole.ADMIN.value)
    statement: Select[tuple[User]] = select(User).where(human_account)
    count_statement = select(func.count()).select_from(User).where(human_account)
    if q and q.strip():
        search = operator_search(q, User.full_name, User.email)
        statement = statement.where(search)
        count_statement = count_statement.where(search)
    if role is not None:
        statement = statement.where(User.role == role)
        count_statement = count_statement.where(User.role == role)
    if user_status is not None:
        statement = statement.where(User.status == user_status)
        count_statement = count_statement.where(User.status == user_status)
    if department is not None:
        in_department = User.staff_departments.contains([department.value])
        statement = statement.where(in_department)
        count_statement = count_statement.where(in_department)

    total = await session.scalar(count_statement)
    result = await session.execute(
        statement.order_by(User.created_at.desc(), User.id).limit(limit).offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)


@dataclass(frozen=True)
class UserUpdateResult:
    user: User
    changed_fields: list[str]
    sessions_revoked: bool
    departments_before: list[str]
    departments_after: list[str]


async def _driver_setup_outstanding(session: AsyncSession, user_id: UUID) -> bool:
    """True when the user applied publicly and has never completed account setup."""
    applied = await session.scalar(select(exists().where(DriverApplication.user_id == user_id)))
    if not applied:
        return False
    completed = await session.scalar(
        select(
            exists().where(
                DriverAccountSetupToken.user_id == user_id,
                DriverAccountSetupToken.used_at.is_not(None),
            )
        )
    )
    return not completed


async def _guard_advertiser_invite_transition(
    session: AsyncSession, user: User, changes: dict
) -> None:
    role_changed = "role" in changes and changes["role"] != user.role
    activates = changes.get("status") == UserStatus.ACTIVE and user.status != UserStatus.ACTIVE
    outstanding = False
    if activates or role_changed:
        # Token consumption also covers resend/replacement, so only the durable
        # completion audit proves that this advertiser chose their first password.
        outstanding = bool(
            await session.scalar(
                select(
                    exists().where(
                        PasswordResetToken.user_id == user.id,
                        PasswordResetToken.purpose == "advertiser_invite",
                    )
                )
            )
        ) and not bool(
            await session.scalar(
                select(
                    exists().where(
                        AuditEvent.entity_type == "user",
                        AuditEvent.entity_id == str(user.id),
                        AuditEvent.action == "advertiser.login_invite.completed",
                    )
                )
            )
        )
    if (role_changed and changes["role"] == UserRole.ADVERTISER) or (
        outstanding and (role_changed or activates)
    ):
        raise AppError(
            "ADVERTISER_ACTIVATION_REQUIRES_INVITE",
            "Advertiser logins are created and activated through a company login invite.",
            status_code=status.HTTP_409_CONFLICT,
        )


async def _owns_company_or_driver_record(session: AsyncSession, user_id: UUID) -> bool:
    """A company link (any status) or a driver record stays with its login."""
    return bool(
        await session.scalar(
            select(
                exists().where(OrganizationMembership.user_id == user_id)
                | exists().where(DriverProfile.user_id == user_id)
            )
        )
    )


async def update_user(  # noqa: C901
    session: AsyncSession,
    user_id: UUID,
    payload: UserUpdate,
    *,
    actor_user_id: UUID | None = None,
    actor_session_version: int | None = None,
    rate_limiter: LoginRateLimiter | None = None,
    client_ip: str | None = None,
) -> UserUpdateResult:
    """Serialize current actor authority and one global target revocation per transition."""
    user_ids = {user_id}
    if actor_user_id is not None:
        user_ids.add(actor_user_id)
    locked = await _lock_users(session, user_ids)
    user = locked.get(user_id)
    if user is None:
        raise AppError("USER_NOT_FOUND", "User not found", status_code=status.HTTP_404_NOT_FOUND)
    actor = None
    if actor_user_id is not None:
        actor = _require_admin_actor(locked.get(actor_user_id), actor_session_version)
    if user.id in {CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID, REPORT_ACTOR_ID}:
        # Reserved automation identities cannot be activated or repurposed.
        raise AppError(
            "SYSTEM_ACCOUNT_READ_ONLY",
            "Cardvert's automatic account can't be edited",
            status_code=status.HTTP_409_CONFLICT,
        )

    update_values = payload.model_dump(exclude_unset=True, exclude={"current_password"})
    departments_before = list(user.staff_departments or [])
    if update_values.get("staff_departments") is not None:
        update_values["staff_departments"] = sorted_departments(update_values["staff_departments"])
    elif "staff_departments" in update_values:
        del update_values["staff_departments"]
    changed_fields = list(update_values)
    status_changed = "status" in update_values and update_values["status"] != user.status
    role_changed = "role" in update_values and update_values["role"] != user.role
    departments_changed = (
        "staff_departments" in update_values
        and update_values["staff_departments"] != departments_before
    )
    if actor_user_id == user.id and (status_changed or role_changed or departments_changed):
        raise AppError(
            "SELF_LOGIN_CHANGE_FORBIDDEN",
            "You can't change the status, role or departments of your own login",
            status_code=status.HTTP_409_CONFLICT,
        )
    if role_changed and update_values["role"] == UserRole.DRIVER:
        # REQ-346: a driver login comes only from applying or from staff
        # starting the application (POST /admin/drivers).
        raise AppError(
            "DRIVER_LOGIN_REQUIRES_APPLICATION",
            "A driver login is created only by applying or by staff adding the driver.",
            status_code=status.HTTP_409_CONFLICT,
        )
    final_role = update_values.get("role", user.role)
    if actor is not None:
        _require_actor_capabilities(
            actor, *_update_capabilities(user, update_values, final_role=final_role)
        )
    if final_role == UserRole.ADMIN:
        if "staff_departments" in update_values and not update_values["staff_departments"]:
            raise _departments_required()
        if role_changed and "staff_departments" not in update_values:
            raise _departments_required()
    elif "staff_departments" in update_values and update_values["staff_departments"]:
        raise AppError(
            "STAFF_DEPARTMENTS_NOT_ALLOWED",
            "Only staff logins have departments",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    elif role_changed and user.role == UserRole.ADMIN:
        # Leaving staff clears every department.
        update_values["staff_departments"] = []
        departments_changed = bool(departments_before)
    enters_admin_role = role_changed and update_values["role"] == UserRole.ADMIN
    activates_admin = (
        status_changed
        and update_values["status"] == UserStatus.ACTIVE
        and update_values.get("role", user.role) == UserRole.ADMIN
    )
    if enters_admin_role and user.status != UserStatus.ACTIVE:
        raise AppError(
            "USER_NOT_ACTIVE",
            "Only an active user can be elevated to administrator",
            status_code=status.HTTP_409_CONFLICT,
        )
    # D28: a publicly applied driver becomes active only through reviewed account
    # setup. Keyed to the application, not the role or prior status. Role changes
    # are refused too: another role could use password recovery while invited.
    activates = status_changed and update_values["status"] == UserStatus.ACTIVE
    if (activates or role_changed) and await _driver_setup_outstanding(session, user.id):
        raise AppError(
            "DRIVER_ACTIVATION_REQUIRES_SETUP",
            "This applicant's account is activated through driver account setup after "
            "their application is approved; its status and role can't be changed here",
            status_code=status.HTTP_409_CONFLICT,
        )
    await _guard_advertiser_invite_transition(session, user, update_values)
    if enters_admin_role and await _owns_company_or_driver_record(session, user.id):
        # D199: staff logins are created as staff; refused before any password check.
        raise AppError(
            "ROLE_CHANGE_NOT_ALLOWED",
            "A company or driver login can't become a staff login. "
            "Create a new staff login instead.",
            status_code=status.HTTP_409_CONFLICT,
        )
    if enters_admin_role or activates_admin or departments_changed:
        actor = _require_admin_actor(actor, actor_session_version)
        await _reauthenticate_admin(
            actor, payload.current_password, rate_limiter=rate_limiter, client_ip=client_ip
        )
    was_active_super_admin = _is_active_super_admin(user)
    for field, value in update_values.items():
        setattr(user, field, value)
    # Leaving staff clears departments, so it also ends the login's sessions.
    sessions_revoked = status_changed or enters_admin_role or departments_changed
    if sessions_revoked:
        user.session_version += 1
    await session.flush()
    if was_active_super_admin and not _is_active_super_admin(user):
        # Guard for any path: the actor is always a Super Admin who cannot change
        # themselves, and actor and target rows are locked in id order above.
        if await active_super_admin_count(session) < 1:
            raise AppError(
                "LAST_SUPER_ADMIN",
                "The last active Super Admin can't be removed or suspended",
                status_code=status.HTTP_409_CONFLICT,
            )
    return UserUpdateResult(
        user=user,
        changed_fields=changed_fields,
        sessions_revoked=sessions_revoked,
        departments_before=departments_before,
        departments_after=list(user.staff_departments or []),
    )


def _departments_required() -> AppError:
    return AppError(
        "STAFF_DEPARTMENTS_REQUIRED",
        "Choose at least one department for a staff login",
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
    )


def _update_capabilities(user: User, changes: dict, *, final_role: str) -> list[Capability]:
    """REQ-346 M2: every capability a user patch implicates; all are required."""
    if user.role == UserRole.ADMIN or "role" in changes or "staff_departments" in changes:
        return [Capability.STAFF_MANAGE]
    needed: list[Capability] = []
    profile_fields = {"full_name", "phone"} & set(changes)
    if user.role == UserRole.DRIVER:
        if profile_fields:
            needed.append(Capability.DRIVERS_MANAGE)
        if "status" in changes:
            needed.append(Capability.DRIVERS_STATUS)
    else:
        if profile_fields:
            needed.append(Capability.ADVERTISERS_MANAGE)
        if "status" in changes:
            needed.append(Capability.STAFF_MANAGE)
    return needed or [Capability.STAFF_MANAGE]
