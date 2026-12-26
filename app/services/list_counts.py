"""Grouped projections over an already authorized page, never unbounded row reads."""

from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute
from sqlalchemy.sql.elements import ColumnElement

from app.models.campaign import Campaign, CampaignCreative
from app.models.campaign_assignment import CampaignAssignment
from app.models.campaign_zone import CampaignZone
from app.models.organization import OrganizationMembership
from app.models.stored_file import FileScanStatus, StoredFile
from app.services.billing.queries import approval_in_force_clause
from app.services.campaign_lifecycle import assignment_window_open, campaign_status_expression
from app.services.offer_eligibility import current_design_clause, unprinted_design_clause


async def grouped_counts(
    session: AsyncSession,
    column: InstrumentedAttribute[UUID],
    identities: list[UUID],
    *filters: ColumnElement[bool],
) -> dict[UUID, int]:
    if not identities:
        return {}
    rows = await session.execute(
        select(column, func.count()).where(column.in_(identities), *filters).group_by(column)
    )
    return {identity: count for identity, count in rows.all()}


async def _present(
    session: AsyncSession,
    column: InstrumentedAttribute[UUID],
    identities: list[UUID],
    *filters: ColumnElement[bool],
) -> set[UUID]:
    return set(await grouped_counts(session, column, identities, *filters))


async def campaign_list_counts(session: AsyncSession, identities: list[UUID]) -> dict:
    assignments = await grouped_counts(session, CampaignAssignment.campaign_id, identities)
    zones = await grouped_counts(
        session, CampaignZone.campaign_id, identities, CampaignZone.zone_type == "target"
    )
    return {
        identity: {
            "assignment_count": assignments.get(identity, 0),
            "target_zone_count": zones.get(identity, 0),
        }
        for identity in identities
    }


async def campaign_matching_facts(session: AsyncSession, identities: list[UUID]) -> dict:
    """Matching readiness and job counts for a page of campaigns (staff only).

    Readiness reads existing rows only: approved artwork, a pay rule in effect,
    a funding approval in force (funded) and a recorded production
    start. Offered jobs count only offers not yet expired; `running` counts
    running jobs (REQ-359 K3: Active on an Active campaign not past its end)."""
    from app.models.billing import CampaignFinancialAuthorization, ProductionStart
    from app.models.payout import CampaignPayoutRuleRevision
    from app.services.work_sources import running_job_clause

    now = func.now()
    jobs: dict[str, dict[UUID, int]] = {
        "offered": await grouped_counts(
            session,
            CampaignAssignment.campaign_id,
            identities,
            CampaignAssignment.status == "offered",
            or_(CampaignAssignment.expires_at.is_(None), CampaignAssignment.expires_at > now),
        ),
        **{
            job_status: await grouped_counts(
                session,
                CampaignAssignment.campaign_id,
                identities,
                CampaignAssignment.status == job_status,
                assignment_window_open(),
            )
            for job_status in ("accepted", "active")
        },
        "running": await grouped_counts(
            session, CampaignAssignment.campaign_id, identities, running_job_clause()
        ),
    }
    artwork = await _present(
        session, CampaignCreative.campaign_id, identities, CampaignCreative.status == "approved"
    )
    pay_terms = await _present(
        session,
        CampaignPayoutRuleRevision.campaign_id,
        identities,
        CampaignPayoutRuleRevision.effective_from <= now,
    )
    funded = await _present(
        session,
        CampaignFinancialAuthorization.campaign_id,
        identities,
        approval_in_force_clause(),
    )
    started = await _present(session, ProductionStart.campaign_id, identities)
    return {
        identity: {
            "readiness": {
                "artwork_approved": identity in artwork,
                "pay_terms_published": identity in pay_terms,
                "funded": identity in funded,
                "production_started": identity in started,
            },
            "job_counts": {key: counts.get(identity, 0) for key, counts in jobs.items()},
        }
        for identity in identities
    }


async def organization_list_counts(session: AsyncSession, identities: list[UUID]) -> dict:
    members = await grouped_counts(session, OrganizationMembership.organization_id, identities)
    campaigns = await grouped_counts(
        session,
        Campaign.organization_id,
        identities,
        # Running campaigns only (REQ-359 V): not paused, not past their end.
        campaign_status_expression() == "active",
    )
    return {
        identity: {
            "member_count": members.get(identity, 0),
            "live_campaign_count": campaigns.get(identity, 0),
        }
        for identity in identities
    }


async def campaign_preview_files(session: AsyncSession, identities: list[UUID]) -> dict:
    """Each campaign's card picture: the newest clean image file, approved artwork first.
    A new design is left out until its printing starts, and then comes first."""
    if not identities:
        return {}
    rows = await session.execute(
        select(CampaignCreative.campaign_id, CampaignCreative.stored_file_id)
        .join(StoredFile, StoredFile.id == CampaignCreative.stored_file_id)
        .where(
            CampaignCreative.campaign_id.in_(identities),
            CampaignCreative.creative_type == "image",
            CampaignCreative.status != "archived",
            ~unprinted_design_clause(),
            StoredFile.scan_status == FileScanStatus.CLEAN,
        )
        .order_by(
            CampaignCreative.campaign_id,
            current_design_clause().desc(),
            CampaignCreative.created_at.desc(),
            CampaignCreative.id,
        )
    )
    previews: dict = {}
    for campaign_id, stored_file_id in rows.all():
        previews.setdefault(campaign_id, stored_file_id)
    return previews
