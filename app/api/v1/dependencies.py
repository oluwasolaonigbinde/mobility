from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import Depends, Request
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.adapters.banks import BankAdapter, build_bank_adapter
from app.adapters.storage import StorageProvider, build_storage_provider
from app.core import clock
from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.payment_enqueue import PaymentEventEnqueuer, build_payment_event_enqueuer
from app.core.payout_event_enqueue import PayoutEventEnqueuer, build_payout_event_enqueuer
from app.core.rate_limit import (
    LoginRateLimiter,
    RegistrationRateLimiter,
    build_login_rate_limiter,
    build_registration_rate_limiter,
)
from app.core.security import decode_token_claims
from app.core.staff_access import Capability, capabilities_of, department_refusal
from app.core.trip_enqueue import TripProcessingEnqueuer, build_trip_enqueuer
from app.db.session import get_session
from app.models.fleet import Fleet
from app.models.user import User, UserRole, UserStatus
from app.services.auth import driver_app_only_error
from app.services.users import get_user_by_id

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)

# D177: the edge removes this header from every incoming request and sets it
# only on the native driver app's route, so its presence means "driver app".
NATIVE_CLIENT_HEADER = "X-Cardvert-Native-Client"


def is_native_client(request: Request) -> bool:
    return NATIVE_CLIENT_HEADER in request.headers


SessionDependency = Annotated[AsyncSession, Depends(get_session)]
SettingsDependency = Annotated[Settings, Depends(get_settings)]


def get_bank_adapter(settings: SettingsDependency) -> BankAdapter:
    return build_bank_adapter(settings)


BankAdapterDependency = Annotated[BankAdapter, Depends(get_bank_adapter)]


def get_storage_provider(settings: SettingsDependency) -> StorageProvider:
    return build_storage_provider(settings)


StorageDependency = Annotated[StorageProvider, Depends(get_storage_provider)]


def get_login_rate_limiter(settings: SettingsDependency) -> LoginRateLimiter:
    return build_login_rate_limiter(settings)


RateLimiterDependency = Annotated[LoginRateLimiter, Depends(get_login_rate_limiter)]


def get_registration_rate_limiter(settings: SettingsDependency) -> RegistrationRateLimiter:
    return build_registration_rate_limiter(settings)


RegistrationRateLimiterDependency = Annotated[
    RegistrationRateLimiter, Depends(get_registration_rate_limiter)
]


def get_company_registration_rate_limiter(
    settings: SettingsDependency,
) -> RegistrationRateLimiter:
    return build_registration_rate_limiter(settings, "company-registration")


CompanyRegistrationRateLimiterDependency = Annotated[
    RegistrationRateLimiter, Depends(get_company_registration_rate_limiter)
]


def get_trip_enqueuer(settings: SettingsDependency) -> TripProcessingEnqueuer:
    return build_trip_enqueuer(settings)


TripEnqueuerDependency = Annotated[TripProcessingEnqueuer, Depends(get_trip_enqueuer)]


def get_payment_event_enqueuer(settings: SettingsDependency) -> PaymentEventEnqueuer:
    return build_payment_event_enqueuer(settings)


PaymentEventEnqueuerDependency = Annotated[
    PaymentEventEnqueuer, Depends(get_payment_event_enqueuer)
]


def get_payout_event_enqueuer(settings: SettingsDependency) -> PayoutEventEnqueuer:
    return build_payout_event_enqueuer(settings)


PayoutEventEnqueuerDependency = Annotated[PayoutEventEnqueuer, Depends(get_payout_event_enqueuer)]


async def get_current_user(
    token: Annotated[str | None, Depends(oauth2_scheme)],
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
) -> User:
    if token is None:
        raise AppError(
            "AUTHENTICATION_REQUIRED",
            "Authentication credentials were not provided",
            status_code=status.HTTP_401_UNAUTHORIZED,
        )

    try:
        claims = decode_token_claims(token, settings)
        user_id = claims.subject
    except ValueError as exc:
        raise AppError(
            "INVALID_TOKEN",
            "Invalid authentication token",
            status_code=status.HTTP_401_UNAUTHORIZED,
        ) from exc

    user = await get_user_by_id(session, user_id)
    if user is None:
        raise AppError(
            "INVALID_TOKEN",
            "Invalid authentication token",
            status_code=status.HTTP_401_UNAUTHORIZED,
        )
    if user.status != UserStatus.ACTIVE:
        raise AppError(
            "USER_NOT_ACTIVE",
            "User account is not active",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    if claims.session_version != user.session_version:
        raise AppError(
            "SESSION_REVOKED",
            "Session is no longer valid",
            status_code=status.HTTP_401_UNAUTHORIZED,
        )
    cap_at = datetime.fromtimestamp(claims.authenticated_at, UTC) + timedelta(
        minutes=settings.session_absolute_lifetime_minutes
    )
    if clock.now() >= cap_at:
        raise AppError(
            "SESSION_EXPIRED",
            "Session has reached its maximum lifetime",
            status_code=status.HTTP_401_UNAUTHORIZED,
        )
    if is_native_client(request) and user.role != UserRole.DRIVER:
        raise driver_app_only_error()
    allowed_while_password_change_required = {
        f"{settings.api_v1_prefix}/me",
        f"{settings.api_v1_prefix}/auth/change-password",
        f"{settings.api_v1_prefix}/auth/logout",
        f"{settings.api_v1_prefix}/auth/refresh",
    }
    if user.must_change_password and request.url.path not in allowed_while_password_change_required:
        raise AppError(
            "PASSWORD_CHANGE_REQUIRED",
            "Password must be changed before continuing",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    request.state.authenticated_session_version = claims.session_version
    return user


CurrentUserDependency = Annotated[User, Depends(get_current_user)]


class StaffGate:
    """Route gate for staff routes (REQ-346).

    Admits an active staff login that holds at least one of the declared
    capabilities. Non-staff callers get FORBIDDEN_ROLE; staff without any of
    the capabilities get FORBIDDEN_DEPARTMENT. A gate with no capability
    cannot be built, so no staff route exists without one.
    """

    __name__ = "require_staff_capability"

    def __init__(self, capabilities: tuple[Capability, ...]) -> None:
        if not capabilities:
            raise ValueError("a staff route must declare at least one capability")
        self.capabilities = frozenset(capabilities)

    def __call__(self, user: CurrentUserDependency) -> User:
        if user.role != UserRole.ADMIN:
            raise AppError(
                "FORBIDDEN_ROLE",
                "Admin role is required",
                status_code=status.HTTP_403_FORBIDDEN,
            )
        if user.status != UserStatus.ACTIVE:
            raise AppError(
                "USER_NOT_ACTIVE",
                "User account is not active",
                status_code=status.HTTP_403_FORBIDDEN,
            )
        if not self.capabilities & capabilities_of(user.staff_departments):
            raise department_refusal(self.capabilities)
        return user


def staff(*capabilities: Capability) -> Any:
    """`Annotated[User, staff(Capability.X)]`: the staff route gate.

    Several capabilities mean "any of them" and are only used by the mixed
    routes, whose service then requires the exact one under its lock.
    """
    return Depends(StaffGate(capabilities))


def require_advertiser_user(user: CurrentUserDependency) -> User:
    if user.role != UserRole.ADVERTISER:
        raise AppError(
            "FORBIDDEN_ROLE",
            "Advertiser role is required",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return user


def require_driver_user(user: CurrentUserDependency) -> User:
    if user.role != UserRole.DRIVER:
        raise AppError(
            "FORBIDDEN_ROLE",
            "Driver role is required",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return user


async def require_fleet_owner(user: CurrentUserDependency, session: SessionDependency) -> Fleet:
    """The login's own fleet: fleet routes never take one from the request."""
    if user.role != UserRole.FLEET_OWNER:
        raise AppError(
            "FORBIDDEN_ROLE",
            "Fleet owner role is required",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return (await session.scalars(select(Fleet).where(Fleet.owner_user_id == user.id))).one()


AdvertiserUserDependency = Annotated[User, Depends(require_advertiser_user)]
DriverUserDependency = Annotated[User, Depends(require_driver_user)]
OwnFleetDependency = Annotated[Fleet, Depends(require_fleet_owner)]
