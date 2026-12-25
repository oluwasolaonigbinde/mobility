"""When an accepted job's wrap must be on the car, and what holds it back (D233)."""

from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.campaign_assignment import CampaignAssignment
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.services.billing.authority import ProductionBlock, production_block
from app.services.work_sources import FITTING_HOURS, jobs_to_fit_clause

FittingBlock = ProductionBlock | Literal["photos_rejected"]


@dataclass(frozen=True)
class Fitting:
    fit_by: datetime
    late: bool
    block: FittingBlock | None

    @property
    def campaign_ready(self) -> bool:
        """Whether production may start, or has."""
        return self.block in (None, "not_started", "photos_rejected")


async def jobs_fitting(session: AsyncSession, assignment_ids: list[UUID]) -> dict[UUID, Fitting]:
    """The fitting of each of these jobs that still waits for one."""
    # The jobs to fit have no photos but rejected ones.
    photos_rejected = exists().where(
        InstallationEvidenceSubmission.assignment_id == CampaignAssignment.id
    )
    fit_by = CampaignAssignment.accepted_at + timedelta(hours=FITTING_HOURS)
    rows = (
        await session.execute(
            select(
                CampaignAssignment.id,
                CampaignAssignment.campaign_id,
                fit_by,
                fit_by < func.now(),
                photos_rejected,
            ).where(CampaignAssignment.id.in_(assignment_ids), jobs_to_fit_clause())
        )
    ).all()
    blocks: dict[UUID, ProductionBlock | None] = {
        campaign_id: await production_block(session, campaign_id=campaign_id)
        for campaign_id in {row.campaign_id for row in rows}
    }
    fittings = {}
    for assignment_id, campaign_id, due, late, rejected in rows:
        fitting = Fitting(due, late, blocks[campaign_id])
        if rejected and fitting.campaign_ready:
            fitting = replace(fitting, block="photos_rejected")
        fittings[assignment_id] = fitting
    return fittings
