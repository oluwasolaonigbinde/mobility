"""The wraps to put on cars, when, and what holds them back (D233, D236)."""

from dataclasses import dataclass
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

FittingBlock = Literal["cancellation_window", "not_started", "photos_rejected"]


@dataclass(frozen=True)
class Fitting:
    # A new design on a car that already carries one has no promised time.
    fit_by: datetime | None
    late: bool
    block: FittingBlock | None
    new_design: bool
    # Whether production may start, or has.
    campaign_ready: bool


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
        production = blocks[campaign_id]
        block = "photos_rejected" if rejected and production is None else production
        fittings[assignment_id] = Fitting(
            fit_by=due,
            late=late,
            # What the payment or its approval holds up is `held_up_by`'s to say.
            block=block if block != "payment" else None,
            new_design=changing,
            campaign_ready=production in (None, "not_started"),
        )
    return fittings
