"""Why a campaign is paused. Every pause is a budget pause (REQ-346 round 2):
budget enforcement records it and Finance's budget restart lifts it. A paused
campaign without that record fails closed as "unknown"."""

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.billing import BudgetCampaignTransition
from app.models.campaign import Campaign


async def pause_info(session: AsyncSession, campaign: Campaign) -> dict[str, Any]:
    unknown = {
        "kind": "unknown",
        "reason": "The reason for this pause was not recorded.",
        "pause_id": None,
        "resume_allowed": False,
        "resume_explanation": "Staff cannot resume until the pause reason is recorded.",
    }
    if campaign.status != "paused":
        return unknown
    budget = await session.scalar(
        select(BudgetCampaignTransition)
        .where(BudgetCampaignTransition.campaign_id == campaign.id)
        .order_by(BudgetCampaignTransition.created_at.desc(), BudgetCampaignTransition.id.desc())
        .limit(1)
    )
    if budget is None or budget.action != "pause":
        return unknown
    return {
        "kind": "budget",
        "reason": budget.reason,
        "pause_id": budget.id,
        "resume_allowed": False,
        "resume_explanation": "Finance can resume after the budget check permits it.",
    }
