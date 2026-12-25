"""The wraps to put on cars, when, and what holds them back (D233, D236)."""

from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.campaign_assignment import CampaignAssignment
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.services.billing.authority import ProductionBlock, production_block
from app.services.design_changes import new_design
from app.services.work_sources import FITTING_HOURS, first_fitting_clause, jobs_to_fit_clause

FittingBlock = ProductionBlock | Literal["photos_rejected"]


@dataclass(frozen=True)
class Fitting:
    # A new design on a car that already carries one has no promised time.
    fit_by: datetime | None
    late: bool
    block: FittingBlock | None
    new_design: bool

    @property
    def campaign_ready(self) -> bool:
        """Whether production may start, or has."""
        return self.block in (None, "not_started", "photos_rejected")


async def jobs_fitting(session: AsyncSession, assignment_ids: list[UUID]) -> dict[UUID, Fitting]:
    """The fitting of each of these jobs that still waits for one."""
    latest_photos = (
        select(InstallationEvidenceSubmission.status)
        .where(
            InstallationEvidenceSubmission.assignment_id == CampaignAssignment.id,
            InstallationEvidenceSubmission.creative_id
            == func.coalesce(new_design(), InstallationEvidenceSubmission.creative_id),
        )
        .order_by(InstallationEvidenceSubmission.revision.desc())
        .limit(1)
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )
    fit_by = case(
        (first_fitting_clause(), CampaignAssignment.accepted_at + timedelta(hours=FITTING_HOURS))
    )
    rows = (
        await session.execute(
            select(
                CampaignAssignment.id,
                CampaignAssignment.campaign_id,
                fit_by,
                func.coalesce(fit_by < func.now(), False),
                func.coalesce(latest_photos == "rejected", False),
                new_design().is_not(None),
            ).where(CampaignAssignment.id.in_(assignment_ids), jobs_to_fit_clause())
        )
    ).all()
    blocks: dict[UUID, ProductionBlock | None] = {
        campaign_id: await production_block(session, campaign_id=campaign_id)
        for campaign_id in {row.campaign_id for row in rows}
    }
    fittings = {}
    for assignment_id, campaign_id, due, late, rejected, changing in rows:
        fitting = Fitting(due, late, blocks[campaign_id], changing)
        if rejected and fitting.block is None:
            fitting = replace(fitting, block="photos_rejected")
        fittings[assignment_id] = fitting
    return fittings
