"""Finished is a read projection of the campaign's end and the job's own, never stored
state (D118, D237)."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.models.assignment_extension import AssignmentExtension
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment
from app.models.payout import AssignmentRuleBinding

OPEN_CAMPAIGN_STATUSES = ("approved", "active", "paused")


def campaign_display_status(status, end_at, *, now=None):
    now = now or datetime.now(UTC)
    end = end_at.replace(tzinfo=UTC) if end_at and end_at.tzinfo is None else end_at
    return "finished" if status in OPEN_CAMPAIGN_STATUSES and end and end <= now else status


def campaign_running(campaign: Campaign) -> bool:
    return campaign_display_status(campaign.status, campaign.end_at) == "active"


def campaign_status_expression():
    return case(
        (
            Campaign.status.in_(OPEN_CAMPAIGN_STATUSES) & (Campaign.end_at <= func.now()),
            "finished",
        ),
        else_=Campaign.status,
    )


def ensure_campaign_not_finished(campaign, *, now, action):
    if campaign_display_status(campaign.status, campaign.end_at, now=now) == "finished":
        raise AppError(
            "CAMPAIGN_FINISHED",
            f"This campaign has finished and cannot be {action}",
            status_code=409,
        )


def ensure_campaign_open_for_quotation(campaign, *, now):
    """D220: a quotation is requested, recorded and accepted only once staff have
    approved the campaign, and only while it is approved, active or paused and
    not finished."""
    shown = campaign_display_status(campaign.status, campaign.end_at, now=now)
    if shown not in OPEN_CAMPAIGN_STATUSES:
        raise AppError(
            "CAMPAIGN_NOT_OPEN_FOR_QUOTATION",
            "A quotation is available only once the campaign is approved and while it is running",
            status_code=409,
        )


def job_end_expression() -> Any:
    """A job's own end (CampaignAssignment rows): the latest it was carried on to, or was
    stopped at, else the end in its accepted offer. Null for an offer."""
    carried_to = (
        select(func.max(func.coalesce(AssignmentExtension.stops_at, AssignmentExtension.ends_at)))
        .where(AssignmentExtension.assignment_id == CampaignAssignment.id)
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )
    accepted = (
        select(AssignmentRuleBinding.campaign_window_end_at)
        .where(AssignmentRuleBinding.assignment_id == CampaignAssignment.id)
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )
    return func.coalesce(carried_to, accepted)


async def job_end_at(
    session: AsyncSession, binding: AssignmentRuleBinding, *, as_of: datetime | None = None
) -> datetime | None:
    """`job_end_expression` for one job; `as_of`: the end that stood at that moment."""
    rows = await session.scalars(
        select(AssignmentExtension).where(
            AssignmentExtension.assignment_id == binding.assignment_id
        )
    )
    ends = [
        row.stops_at
        if row.stopped_at and row.stops_at and (as_of is None or row.stopped_at <= as_of)
        else row.ends_at
        for row in rows
        if as_of is None or row.created_at <= as_of
    ]
    return max(ends, default=binding.campaign_window_end_at)


async def job_has_ended(session: AsyncSession, assignment_id: UUID, *, now: datetime) -> bool:
    """Whether the job's own end has passed, whatever its campaign does; an offer has none."""
    own_end = await session.scalar(
        select(job_end_expression()).where(CampaignAssignment.id == assignment_id)
    )
    return own_end is not None and own_end <= now


def assignment_status_expression():
    ended = (
        select(Campaign.id)
        .where(Campaign.id == CampaignAssignment.campaign_id, Campaign.end_at <= func.now())
        .correlate(CampaignAssignment)
        .exists()
    )
    return case(
        (
            CampaignAssignment.status.in_(("offered", "accepted", "active"))
            & or_(ended, job_end_expression() <= func.now()),
            "finished",
        ),
        else_=CampaignAssignment.status,
    )


def assignment_window_open() -> ColumnElement[bool]:
    """The job's campaign has neither ended nor been cancelled, and its own end has not
    passed (CampaignAssignment rows)."""
    campaign_open = (
        select(Campaign.id)
        .where(
            Campaign.id == CampaignAssignment.campaign_id,
            (Campaign.end_at.is_(None)) | (Campaign.end_at > func.now()),
            Campaign.status != "cancelled",
        )
        .correlate(CampaignAssignment)
        .exists()
    )
    return campaign_open & func.coalesce(job_end_expression() > func.now(), True)
