"""When an accepted job's wrap must be on the car, and what holds it back (D233)."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.campaign_assignment import CampaignAssignment
from app.services.billing.authority import ProductionBlock, production_block
from app.services.work_sources import FITTING_HOURS, jobs_to_fit_clause


@dataclass(frozen=True)
class Fitting:
    fit_by: datetime
    late: bool
    block: ProductionBlock | None


async def jobs_fitting(session: AsyncSession, assignment_ids: list[UUID]) -> dict[UUID, Fitting]:
    """The fitting of each of these jobs that still waits for one."""
    fit_by = CampaignAssignment.accepted_at + timedelta(hours=FITTING_HOURS)
    rows = (
        await session.execute(
            select(
                CampaignAssignment.id, CampaignAssignment.campaign_id, fit_by, fit_by < func.now()
            ).where(CampaignAssignment.id.in_(assignment_ids), jobs_to_fit_clause())
        )
    ).all()
    blocks: dict[UUID, ProductionBlock | None] = {
        campaign_id: await production_block(session, campaign_id=campaign_id)
        for campaign_id in {row.campaign_id for row in rows}
    }
    return {
        assignment_id: Fitting(due, late, blocks[campaign_id])
        for assignment_id, campaign_id, due, late in rows
    }
