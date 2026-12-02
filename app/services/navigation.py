from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.staff_access import parse_departments
from app.models.user import User
from app.services.work_sources import work_sources


async def admin_badge_summary(session: AsyncSession, *, actor_user_id: UUID) -> dict:
    """Menu counts for the caller's departments' work sources only (REQ-346 R4).

    Counts are tasks, not unique people or campaigns: one record can need
    several actions. Super Admin sees every source.
    """
    departments = parse_departments(
        await session.scalar(select(User.staff_departments).where(User.id == actor_user_id))
    )
    counts = {
        source.id: source.count for source in await work_sources(session, departments=departments)
    }
    return {"total": sum(counts.values()), "source_counts": counts}
