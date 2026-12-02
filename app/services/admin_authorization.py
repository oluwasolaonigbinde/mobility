"""Transactional service-boundary authorization for administrative writes."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.core.staff_access import Capability, capabilities_of, department_refusal
from app.models.user import User, UserRole, UserStatus


async def require_active_admin(
    session: AsyncSession,
    actor_user_id: UUID,
    *,
    capability: Capability,
    share_lock: bool = False,
    expected_session_version: int | None = None,
) -> frozenset[Capability]:
    """Require and lock an active staff login holding `capability`.

    The row lock keeps the authorization decision in the caller's transaction;
    a concurrent disable or department change cannot slip between this check
    and the protected operation on PostgreSQL. Returns every capability the
    actor holds, read from the locked row.
    """
    row = (
        await session.execute(
            select(User.id, User.staff_departments)
            .where(
                User.id == actor_user_id,
                User.role == UserRole.ADMIN,
                User.status == UserStatus.ACTIVE,
                *(
                    [User.session_version == expected_session_version]
                    if expected_session_version is not None
                    else []
                ),
            )
            .with_for_update(read=share_lock)
        )
    ).one_or_none()
    if row is None:
        raise AppError(
            "FORBIDDEN_ROLE",
            "Admin role is required",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    held = capabilities_of(row.staff_departments)
    if capability not in held:
        raise department_refusal((capability,))
    return held
