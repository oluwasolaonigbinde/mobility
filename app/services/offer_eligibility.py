"""Where a job offer can be made: one rule for the offer write and its pickers.

REQ-358 A6 (D187). The campaign-level conditions the offer write checks, and the
artwork an offer can carry, are written once here as SQL. The write evaluates
them for the chosen campaign and artwork; the staff campaign list
(`assignable=true`) and the campaign artwork list (`offerable=true`) filter on
the same expressions before paging, so a picker never offers what the write
refuses. Driver, car and offer-expiry checks stay at submission.
"""

from collections.abc import Callable
from datetime import datetime
from uuid import UUID

from sqlalchemy import ColumnElement, and_, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from starlette import status

from app.core.errors import AppError
from app.models.campaign import Campaign, CampaignCreative, CampaignStatus, CreativeStatus
from app.models.campaign_design_change import CampaignDesignChange
from app.models.campaign_zone import CampaignZone, CampaignZoneType
from app.models.payout import CampaignPayoutRuleRevision
from app.models.stored_file import FilePurpose, FileScanStatus, StoredFile


def unprinted_design_clause() -> ColumnElement[bool]:
    """A new design whose printing hasn't started (CampaignCreative rows)."""
    return exists().where(
        CampaignDesignChange.creative_id == CampaignCreative.id,
        CampaignDesignChange.printing_started_at.is_(None),
    )


def current_design_clause() -> ColumnElement[bool]:
    """Approved artwork cars are to wear now (CampaignCreative rows): a new design once
    its printing has started, and the one it replaces only until then."""
    replaced = exists().where(
        CampaignDesignChange.replaces_creative_id == CampaignCreative.id,
        CampaignDesignChange.printing_started_at.is_not(None),
    )
    return and_(
        CampaignCreative.status == CreativeStatus.APPROVED.value,
        ~unprinted_design_clause(),
        ~replaced,
    )


def clean_creative_clause() -> ColumnElement[bool]:
    """Approved artwork still bound to its clean managed file (CampaignCreative rows)."""
    owner = aliased(Campaign)
    return and_(
        CampaignCreative.status == CreativeStatus.APPROVED.value,
        exists().where(
            StoredFile.id == CampaignCreative.stored_file_id,
            StoredFile.organization_id
            == select(owner.organization_id)
            .where(owner.id == CampaignCreative.campaign_id)
            .correlate(CampaignCreative)
            .scalar_subquery(),
            StoredFile.purpose == FilePurpose.CREATIVE.value,
            StoredFile.scan_status == FileScanStatus.CLEAN.value,
            StoredFile.checksum_sha256.is_not_distinct_from(CampaignCreative.checksum),
            StoredFile.content_type.is_not_distinct_from(CampaignCreative.mime_type),
            StoredFile.actual_content_type.is_not_distinct_from(CampaignCreative.mime_type),
        ),
    )


def usable_creative_clause() -> ColumnElement[bool]:
    """The artwork a job offer can carry (`build_offer_terms`)."""
    return and_(current_design_clause(), clean_creative_clause())


def _current_pay_terms_complete(now) -> ColumnElement[bool]:
    """A weekly amount is in effect now, in the campaign's currency."""
    latest = aliased(CampaignPayoutRuleRevision)
    revision = CampaignPayoutRuleRevision
    in_effect = (
        select(latest.id)
        .where(latest.campaign_id == Campaign.id, latest.effective_from <= now)
        .order_by(latest.effective_from.desc())
        .limit(1)
        .correlate(Campaign)
        .scalar_subquery()
    )
    return exists().where(
        revision.id == in_effect,
        revision.currency == Campaign.currency,
        revision.currency.op("~")("^[A-Z]{3}$"),
    )


def _error(code: str, message: str, http_status: int = status.HTTP_409_CONFLICT):
    return lambda: AppError(code, message, status_code=http_status)


def offerable_campaign_checks(now=None) -> list[tuple[ColumnElement[bool], Callable[[], AppError]]]:
    """Each campaign-level condition of an offer, in the order the write reports them.
    The artwork condition is the chosen artwork's own (`usable_creative_clause`)."""
    from app.services.work_sources import budget_paused_clause

    now = func.now() if now is None else now
    return [
        (
            Campaign.status.in_(
                (
                    CampaignStatus.APPROVED.value,
                    CampaignStatus.ACTIVE.value,
                    CampaignStatus.PAUSED.value,
                )
            ),
            _error("CAMPAIGN_NOT_ASSIGNABLE", "Campaign is not assignable", 400),
        ),
        (
            Campaign.end_at.is_(None) | (Campaign.end_at > now),
            _error("CAMPAIGN_EXPIRED", "This campaign has already ended", 400),
        ),
        (
            Campaign.start_at.is_not(None) & Campaign.end_at.is_not(None),
            _error(
                "COMPLETE_CAMPAIGN_WINDOW_REQUIRED",
                "A campaign start and end are required before offering an assignment",
            ),
        ),
        (
            ~budget_paused_clause(),
            _error(
                "CAMPAIGN_PAUSED_BY_BUDGET",
                "This campaign is paused by its budget; restart it before offering jobs",
            ),
        ),
        (
            _current_pay_terms_complete(now),
            _error(
                "FROZEN_PAYOUT_TERMS_REQUIRED",
                "A weekly pay amount is required before offering",
            ),
        ),
        (
            exists().where(
                CampaignZone.campaign_id == Campaign.id,
                CampaignZone.zone_type == CampaignZoneType.TARGET.value,
            ),
            _error("TARGET_AREA_REQUIRED", "A target service area is required before offering"),
        ),
    ]


def offerable_campaign_clause() -> ColumnElement[bool]:
    """The `assignable` campaign list: every campaign-level condition, and artwork an
    offer can carry. The write checks the chosen artwork itself by the same clause
    (`creative_offerable` in `build_offer_terms`), which keeps its precise refusals."""
    return and_(
        *(clause for clause, _ in offerable_campaign_checks()),
        exists().where(CampaignCreative.campaign_id == Campaign.id, usable_creative_clause()),
    )


async def ensure_campaign_offerable(
    session: AsyncSession, *, campaign_id: UUID, now: datetime
) -> None:
    """The offer write's campaign check: refuse with the first condition not met."""
    checks = offerable_campaign_checks(now)
    row = (
        await session.execute(
            select(*(clause for clause, _ in checks)).where(Campaign.id == campaign_id)
        )
    ).one()
    for met, (_, refusal) in zip(row, checks, strict=True):
        if not met:
            raise refusal()


async def creative_offerable(session: AsyncSession, creative_id: UUID) -> bool:
    """The chosen artwork meets the same rule as the artwork list."""
    return bool(
        await session.scalar(
            select(exists().where(CampaignCreative.id == creative_id, usable_creative_clause()))
        )
    )
