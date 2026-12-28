import hashlib
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from starlette import status

from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.billing import ProductionStart
from app.models.campaign import (
    Campaign,
    CampaignCreative,
    CampaignReviewEvent,
    CampaignStatus,
    CreativeReviewEvent,
    CreativeStatus,
    CreativeType,
)
from app.models.campaign_design_change import CampaignDesignChange
from app.models.campaign_zone import CampaignZone, CampaignZoneType
from app.models.organization import (
    AdvertiserOrganization,
    MembershipRole,
    MembershipStatus,
    OrganizationMembership,
)
from app.models.stored_file import FilePurpose, FileScanStatus, StoredFile
from app.schemas.campaigns import (
    CampaignCreate,
    CampaignUpdate,
    CreativeCreate,
    CreativeUpdate,
    guarantee_needs_more_cars,
)
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.campaign_lifecycle import campaign_status_expression
from app.services.organizations import get_advertiser_organization_for_user
from app.services.payout_rule_serialization import acquire_campaign_terms_lock


def comparable_campaign_datetime(value: datetime) -> datetime:
    if value.tzinfo is None or value.tzinfo.utcoffset(value) is None:
        return value.replace(tzinfo=UTC)
    return value


async def get_required_advertiser_context(
    session: AsyncSession,
    user_id: UUID,
    *,
    require_write: bool = False,
) -> tuple[AdvertiserOrganization, OrganizationMembership]:
    context = await get_advertiser_organization_for_user(session, user_id)
    if context is None:
        raise AppError(
            "ADVERTISER_ORGANIZATION_NOT_FOUND",
            "Advertiser organization was not found for the current user",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    organization, membership = context
    if require_write and (
        membership.status != MembershipStatus.ACTIVE or membership.role != MembershipRole.ADVERTISER
    ):
        raise AppError(
            "ADVERTISER_MEMBERSHIP_WRITE_FORBIDDEN",
            "Advertiser organization membership does not allow this write",
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return organization, membership


def ensure_campaign_rules(
    *,
    start_at: datetime | None,
    end_at: datetime | None,
    budget_amount: Decimal | None,
    daily_budget_amount: Decimal | None,
    cars_wanted: int | None,
    guarantee_wanted: bool,
) -> None:
    if guarantee_needs_more_cars(cars_wanted, guarantee_wanted):
        raise AppError(
            "INVALID_CAMPAIGN_GUARANTEE",
            "A guarantee needs at least 3 cars",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if (
        budget_amount is not None
        and daily_budget_amount is not None
        and daily_budget_amount > budget_amount
    ):
        raise AppError(
            "INVALID_CAMPAIGN_BUDGET",
            "Daily budget must not exceed total budget",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if (
        start_at is not None
        and end_at is not None
        and comparable_campaign_datetime(start_at) >= comparable_campaign_datetime(end_at)
    ):
        raise AppError(
            "INVALID_CAMPAIGN_DATES",
            "The start date must be before the end date",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


async def create_campaign(
    session: AsyncSession,
    *,
    user_id: UUID,
    payload: CampaignCreate,
) -> tuple[Campaign, bool]:
    if payload.status != CampaignStatus.DRAFT:
        raise AppError(
            "CAMPAIGN_REVIEW_STATE_CONFLICT",
            "Campaigns must be created as drafts and submitted through review",
            status_code=status.HTTP_409_CONFLICT,
            details={"current_status": None, "target_status": payload.status.value},
        )
    organization, _ = await get_required_advertiser_context(
        session,
        user_id,
        require_write=True,
    )
    organization = await session.scalar(
        select(AdvertiserOrganization)
        .where(AdvertiserOrganization.id == organization.id)
        .with_for_update()
    )
    assert organization is not None
    currency = (payload.currency or organization.currency).upper()
    if payload.client_request_id is not None:
        existing = await session.scalar(
            select(Campaign).where(Campaign.id == payload.client_request_id).with_for_update()
        )
        if existing is not None:
            exact_match = (
                existing.organization_id == organization.id
                and existing.created_by_user_id == user_id
                and existing.name == payload.name
                and existing.description == payload.description
                and existing.status == payload.status.value
                and (
                    (existing.start_at is None and payload.start_at is None)
                    or (
                        existing.start_at is not None
                        and payload.start_at is not None
                        and comparable_campaign_datetime(existing.start_at)
                        == comparable_campaign_datetime(payload.start_at)
                    )
                )
                and (
                    (existing.end_at is None and payload.end_at is None)
                    or (
                        existing.end_at is not None
                        and payload.end_at is not None
                        and comparable_campaign_datetime(existing.end_at)
                        == comparable_campaign_datetime(payload.end_at)
                    )
                )
                and existing.budget_amount == payload.budget_amount
                and existing.daily_budget_amount == payload.daily_budget_amount
                and existing.cars_wanted == payload.cars_wanted
                and existing.guarantee_wanted == payload.guarantee_wanted
                and existing.currency == currency
                and existing.campaign_metadata == payload.metadata
            )
            if not exact_match:
                raise AppError(
                    "CAMPAIGN_CREATE_IDEMPOTENCY_CONFLICT",
                    "The campaign creation request no longer matches its original inputs",
                    status_code=status.HTTP_409_CONFLICT,
                )
            return existing, False
    campaign = Campaign(
        id=payload.client_request_id,
        organization_id=organization.id,
        created_by_user_id=user_id,
        name=payload.name,
        description=payload.description,
        status=payload.status,
        start_at=payload.start_at,
        end_at=payload.end_at,
        budget_amount=payload.budget_amount,
        daily_budget_amount=payload.daily_budget_amount,
        cars_wanted=payload.cars_wanted,
        guarantee_wanted=payload.guarantee_wanted,
        currency=currency,
        campaign_metadata=payload.metadata,
    )
    session.add(campaign)
    await session.flush()
    await session.refresh(campaign)
    return campaign, True


async def list_advertiser_campaigns(
    session: AsyncSession,
    *,
    user_id: UUID,
    limit: int,
    offset: int,
    campaign_status: str | None,
    start_at_from: datetime | None,
    start_at_to: datetime | None,
) -> tuple[list[Campaign], int]:
    organization, _ = await get_required_advertiser_context(session, user_id)
    filters = [Campaign.organization_id == organization.id]
    if campaign_status is not None:
        filters.append(campaign_status_expression() == campaign_status)
    if start_at_from is not None:
        filters.append(Campaign.start_at >= start_at_from)
    if start_at_to is not None:
        filters.append(Campaign.start_at <= start_at_to)

    statement = select(Campaign)
    count_statement = select(func.count()).select_from(Campaign)
    for filter_expression in filters:
        statement = statement.where(filter_expression)
        count_statement = count_statement.where(filter_expression)

    total = await session.scalar(count_statement)
    result = await session.execute(
        statement.order_by(Campaign.created_at.desc(), Campaign.id).limit(limit).offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)


async def get_advertiser_campaign(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    lock_campaign: bool = False,
) -> Campaign:
    organization, _ = await get_required_advertiser_context(session, user_id)
    statement = select(Campaign).where(
        Campaign.id == campaign_id,
        Campaign.organization_id == organization.id,
    )
    if lock_campaign:
        statement = statement.with_for_update()
    result = await session.execute(statement)
    campaign = result.scalar_one_or_none()
    if campaign is None:
        raise AppError(
            "CAMPAIGN_NOT_FOUND",
            "Campaign was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return campaign


async def update_advertiser_campaign(  # noqa: C901
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    payload: CampaignUpdate,
) -> tuple[Campaign, list[str]]:
    organization, _ = await get_required_advertiser_context(session, user_id, require_write=True)
    await get_advertiser_campaign(session, user_id=user_id, campaign_id=campaign_id)
    update_values = payload.model_dump(exclude_unset=True)
    changed_fields = list(update_values)

    campaign = await session.scalar(
        select(Campaign)
        .where(
            Campaign.id == campaign_id,
            Campaign.organization_id == organization.id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if campaign is None:
        raise AppError(
            "CAMPAIGN_NOT_FOUND",
            "Campaign was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )

    if campaign.status not in {CampaignStatus.DRAFT.value, CampaignStatus.REJECTED.value}:
        raise review_state_conflict(campaign.status, None)

    for required_field in ["name", "status", "currency", "guarantee_wanted"]:
        if required_field in update_values and update_values[required_field] is None:
            raise AppError(
                "INVALID_CAMPAIGN_UPDATE",
                f"{required_field} cannot be null",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

    if "metadata" in update_values:
        metadata = update_values.pop("metadata")
        if metadata is None:
            raise AppError(
                "INVALID_METADATA",
                "Metadata must be an object",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        campaign.campaign_metadata = metadata

    prospective = {
        "start_at": update_values.get("start_at", campaign.start_at),
        "end_at": update_values.get("end_at", campaign.end_at),
        "budget_amount": update_values.get("budget_amount", campaign.budget_amount),
        "daily_budget_amount": update_values.get(
            "daily_budget_amount",
            campaign.daily_budget_amount,
        ),
        "cars_wanted": update_values.get("cars_wanted", campaign.cars_wanted),
        "guarantee_wanted": update_values.get("guarantee_wanted", campaign.guarantee_wanted),
    }
    ensure_campaign_rules(**prospective)

    if "status" in update_values:
        target_status = update_values["status"]
        if target_status.value != campaign.status:
            raise review_state_conflict(campaign.status, target_status.value)
        update_values.pop("status")
        changed_fields.remove("status")

    for field, value in update_values.items():
        setattr(campaign, field, value)

    await session.flush()
    await session.refresh(campaign)
    return campaign, changed_fields


def review_state_conflict(current_status: str, target_status: str | None) -> AppError:
    return AppError(
        "CAMPAIGN_REVIEW_STATE_CONFLICT",
        "Campaign review state does not allow this operation",
        status_code=status.HTTP_409_CONFLICT,
        details={"current_status": current_status, "target_status": target_status},
    )


def _snapshot_datetime(value: datetime | None) -> str | None:
    if value is None:
        return None
    return comparable_campaign_datetime(value).astimezone(UTC).isoformat().replace("+00:00", "Z")


def campaign_review_snapshot(campaign: Campaign) -> dict[str, object]:
    return {
        "campaign_id": str(campaign.id),
        "organization_id": str(campaign.organization_id),
        "name": campaign.name,
        "description": campaign.description,
        "start_at": _snapshot_datetime(campaign.start_at),
        "end_at": _snapshot_datetime(campaign.end_at),
        "budget_amount": (
            str(campaign.budget_amount) if campaign.budget_amount is not None else None
        ),
        "daily_budget_amount": (
            str(campaign.daily_budget_amount) if campaign.daily_budget_amount is not None else None
        ),
        "cars_wanted": campaign.cars_wanted,
        "guarantee_wanted": campaign.guarantee_wanted,
        "currency": campaign.currency,
        "metadata": campaign.campaign_metadata,
    }


def campaign_review_snapshot_digest(snapshot: dict[str, object]) -> str:
    canonical = json.dumps(snapshot, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def _locked_advertiser_campaign(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
) -> Campaign:
    organization, _ = await get_required_advertiser_context(session, user_id, require_write=True)
    campaign = await session.scalar(
        select(Campaign)
        .where(Campaign.id == campaign_id, Campaign.organization_id == organization.id)
        .with_for_update()
    )
    if campaign is None:
        raise AppError(
            "CAMPAIGN_NOT_FOUND",
            "Campaign was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return campaign


async def _locked_campaign(session: AsyncSession, campaign_id: UUID) -> Campaign:
    campaign = await session.scalar(
        select(Campaign).where(Campaign.id == campaign_id).with_for_update()
    )
    if campaign is None:
        raise AppError(
            "CAMPAIGN_NOT_FOUND",
            "Campaign was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return campaign


async def submit_campaign_for_review(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
) -> Campaign:
    """Send the campaign and its draft artwork for review together (D241). Staff still
    decide each on its own; artwork sent back is replaced or sent again by itself."""
    # The terms lock comes before the campaign's row, as in every artwork command.
    campaign = await lock_advertiser_campaign_terms(
        session, user_id=user_id, campaign_id=campaign_id
    )
    prior_status = campaign.status
    if prior_status not in {CampaignStatus.DRAFT.value, CampaignStatus.REJECTED.value}:
        raise review_state_conflict(prior_status, CampaignStatus.PENDING_REVIEW.value)
    # D38(d), D241: review needs dates, a total budget, a number of cars and at least one
    # target area.
    missing = []
    if campaign.start_at is None or campaign.end_at is None:
        missing.append("dates")
    if campaign.budget_amount is None or campaign.budget_amount <= 0:
        missing.append("total_budget")
    if campaign.cars_wanted is None:
        missing.append("cars_wanted")
    target_zone = await session.scalar(
        select(CampaignZone.id)
        .where(
            CampaignZone.campaign_id == campaign.id,
            CampaignZone.zone_type == CampaignZoneType.TARGET.value,
        )
        .limit(1)
    )
    if target_zone is None:
        missing.append("target_area")
    if missing:
        raise AppError(
            "CAMPAIGN_INCOMPLETE_FOR_REVIEW",
            "Add start and end dates, a total budget, the number of cars and at least one "
            "target area before submitting for review",
            status_code=status.HTTP_409_CONFLICT,
            details={"missing": missing},
        )

    snapshot = campaign_review_snapshot(campaign)
    snapshot_digest = campaign_review_snapshot_digest(snapshot)
    reviewed_at = datetime.now(UTC)
    campaign.status = CampaignStatus.PENDING_REVIEW.value
    event = CampaignReviewEvent(
        campaign_id=campaign.id,
        actor_user_id=user_id,
        prior_status=prior_status,
        new_status=CampaignStatus.PENDING_REVIEW.value,
        reviewed_snapshot=snapshot,
        reviewed_snapshot_sha256=snapshot_digest,
        created_at=reviewed_at,
    )
    session.add(event)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=user_id,
        action="advertiser.campaign.submitted_for_review",
        entity_type="campaign",
        entity_id=str(campaign.id),
        metadata={
            "organization_id": str(campaign.organization_id),
            "status_before": prior_status,
            "status_after": campaign.status,
            "review_event_id": str(event.id),
            "reviewed_snapshot_sha256": snapshot_digest,
        },
    )
    drafts = await session.scalars(
        select(CampaignCreative.id)
        .where(
            CampaignCreative.campaign_id == campaign.id,
            CampaignCreative.status == CreativeStatus.DRAFT.value,
            CampaignCreative.stored_file_id.is_not(None),
        )
        .order_by(CampaignCreative.id)
    )
    for creative_id in drafts.all():
        await submit_creative_for_review(
            session, user_id=user_id, campaign_id=campaign.id, creative_id=creative_id
        )
    await session.refresh(campaign)
    return campaign


async def _current_submission_event(
    session: AsyncSession,
    campaign_id: UUID,
) -> CampaignReviewEvent | None:
    return await session.scalar(
        select(CampaignReviewEvent)
        .where(
            CampaignReviewEvent.campaign_id == campaign_id,
            CampaignReviewEvent.new_status == CampaignStatus.PENDING_REVIEW.value,
        )
        .order_by(CampaignReviewEvent.created_at.desc(), CampaignReviewEvent.id.desc())
        .limit(1)
        .with_for_update()
    )


async def decide_campaign_review(
    session: AsyncSession,
    *,
    admin_user_id: UUID,
    campaign_id: UUID,
    target_status: CampaignStatus,
    rejection_reason: str | None = None,
) -> Campaign:
    """Approve or send back a campaign in review. Approving asks Finance for the
    advertiser's quotation in the same step (D241)."""
    # The order of every quotation command: the terms lock, the staff row, the campaign.
    await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, admin_user_id, capability=Capability.CAMPAIGNS_REVIEW)
    campaign = await _locked_campaign(session, campaign_id)
    if target_status not in {CampaignStatus.APPROVED, CampaignStatus.REJECTED}:
        raise review_state_conflict(campaign.status, target_status.value)
    if campaign.status != CampaignStatus.PENDING_REVIEW.value:
        raise review_state_conflict(campaign.status, target_status.value)

    normalized_reason = rejection_reason.strip() if rejection_reason is not None else None
    if target_status is CampaignStatus.REJECTED and not normalized_reason:
        raise AppError(
            "CAMPAIGN_REJECTION_REASON_REQUIRED",
            "A nonblank rejection reason is required",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if target_status is CampaignStatus.APPROVED and normalized_reason is not None:
        raise AppError(
            "INVALID_CAMPAIGN_REVIEW_DECISION",
            "Approval does not accept a rejection reason",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    submission_event = await _current_submission_event(session, campaign.id)
    if submission_event is None or submission_event.reviewed_snapshot_sha256 is None:
        raise review_state_conflict(campaign.status, target_status.value)

    prior_status = campaign.status
    reviewed_at = datetime.now(UTC)
    campaign.status = target_status.value
    event = CampaignReviewEvent(
        campaign_id=campaign.id,
        actor_user_id=admin_user_id,
        prior_status=prior_status,
        new_status=target_status.value,
        rejection_reason=normalized_reason,
        submission_event_id=submission_event.id,
        created_at=reviewed_at,
    )
    session.add(event)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=admin_user_id,
        action=(
            "admin.campaign.approved"
            if target_status is CampaignStatus.APPROVED
            else "admin.campaign.rejected"
        ),
        entity_type="campaign",
        entity_id=str(campaign.id),
        metadata={
            "organization_id": str(campaign.organization_id),
            "status_before": prior_status,
            "status_after": campaign.status,
            "review_event_id": str(event.id),
            "submission_event_id": str(submission_event.id),
            "reviewed_snapshot_sha256": submission_event.reviewed_snapshot_sha256,
            "rejection_reason": normalized_reason,
        },
    )
    from app.models.notification import NotificationType
    from app.services.notifications import create_advertiser_business_notifications

    # The reason stays on the review event; notifications carry identifiers only.
    approved = target_status is CampaignStatus.APPROVED
    payload: dict[str, Any] = {
        "campaign_id": str(campaign.id),
        "campaign_review_event_id": str(event.id),
    }
    if approved:
        from app.services.billing.quotes import request_quotation_on_approval

        payload["quotation_requested"] = await request_quotation_on_approval(
            session,
            campaign=campaign,
            submitted_by_user_id=submission_event.actor_user_id,
            approved_by_user_id=admin_user_id,
        )
    await create_advertiser_business_notifications(
        session,
        advertiser_organization_id=campaign.organization_id,
        type_key=(
            NotificationType.CAMPAIGN_APPROVED if approved else NotificationType.CAMPAIGN_REJECTED
        ),
        event_key=f"campaign:{'approved' if approved else 'rejected'}:v1:{event.id}",
        payload=payload,
    )
    await session.refresh(campaign)
    return campaign


async def list_advertiser_campaign_review_events(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    limit: int,
    offset: int,
) -> tuple[list[CampaignReviewEvent], int]:
    campaign = await get_advertiser_campaign(session, user_id=user_id, campaign_id=campaign_id)
    return await list_campaign_review_events(
        session, campaign_id=campaign.id, limit=limit, offset=offset
    )


async def list_campaign_review_events(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    limit: int,
    offset: int,
) -> tuple[list[CampaignReviewEvent], int]:
    filters = [CampaignReviewEvent.campaign_id == campaign_id]
    total = await session.scalar(
        select(func.count()).select_from(CampaignReviewEvent).where(*filters)
    )
    result = await session.execute(
        select(CampaignReviewEvent)
        .where(*filters)
        .order_by(CampaignReviewEvent.created_at.desc(), CampaignReviewEvent.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)


async def list_admin_campaigns(
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
    organization_id: UUID | None,
    campaign_status: str | None,
    lock_campaigns: bool = False,
    q: str | None = None,
    oldest_first: bool = False,
    pause: str | None = None,
    assignable: bool = False,
    design_to_print: bool = False,
    starts_or_ends_within_days: int | None = None,
) -> tuple[list[tuple[Campaign, AdvertiserOrganization]], int]:
    filters = []
    if pause is not None:
        # Every pause is a budget pause (REQ-346 round 2): Finance's restart.
        from app.services.work_sources import budget_paused_clause

        filters.append(budget_paused_clause())
    if assignable:
        # The campaigns a job can be offered on: the offer write's own rule (REQ-358 A6).
        from app.services.offer_eligibility import offerable_campaign_clause

        filters.append(offerable_campaign_clause())
    if design_to_print:
        from app.services.work_sources import designs_to_print_clause

        filters.append(
            Campaign.id.in_(
                select(CampaignDesignChange.campaign_id).where(designs_to_print_clause())
            )
        )
    if starts_or_ends_within_days is not None:
        window_end = func.now() + timedelta(days=starts_or_ends_within_days)
        filters.append(campaign_status_expression().in_(("approved", "active", "paused")))
        filters.append(
            or_(
                and_(Campaign.start_at >= func.now(), Campaign.start_at < window_end),
                and_(Campaign.end_at >= func.now(), Campaign.end_at < window_end),
            )
        )
    if q and q.strip():
        from app.services.operator_search import operator_search

        filters.append(operator_search(q, Campaign.name))
    if organization_id is not None:
        filters.append(Campaign.organization_id == organization_id)
    if campaign_status is not None:
        filters.append(campaign_status_expression() == campaign_status)

    statement = select(Campaign, AdvertiserOrganization).join(
        AdvertiserOrganization,
        Campaign.organization_id == AdvertiserOrganization.id,
    )
    if lock_campaigns:
        statement = statement.with_for_update(of=Campaign)
    count_statement = select(func.count()).select_from(Campaign)
    for filter_expression in filters:
        statement = statement.where(filter_expression)
        count_statement = count_statement.where(filter_expression)

    total = await session.scalar(count_statement)
    from app.services.work_sources import campaign_submitted_at

    waiting_since = {
        "paused": Campaign.updated_at,
        CampaignStatus.PENDING_REVIEW.value: campaign_submitted_at(),
    }.get(campaign_status or "", Campaign.created_at)
    result = await session.execute(
        statement.order_by(
            waiting_since.asc() if oldest_first else Campaign.created_at.desc(),
            Campaign.id,
        )
        .limit(limit)
        .offset(offset)
    )
    return [(row[0], row[1]) for row in result.all()], int(total or 0)


async def get_admin_campaign(
    session: AsyncSession,
    campaign_id: UUID,
) -> tuple[Campaign, AdvertiserOrganization] | None:
    result = await session.execute(
        select(Campaign, AdvertiserOrganization)
        .join(AdvertiserOrganization, Campaign.organization_id == AdvertiserOrganization.id)
        .where(Campaign.id == campaign_id)
    )
    row = result.first()
    if row is None:
        return None
    return row[0], row[1]


async def production_started(session: AsyncSession, campaign_id: UUID) -> bool:
    return (
        await session.scalar(
            select(ProductionStart.id).where(ProductionStart.campaign_id == campaign_id)
        )
        is not None
    )


async def lock_advertiser_campaign_terms(
    session: AsyncSession, *, user_id: UUID, campaign_id: UUID
) -> Campaign:
    """The advertiser's campaign, under its terms lock: what production start and
    every design change take first."""
    organization, _ = await get_required_advertiser_context(session, user_id, require_write=True)
    await acquire_campaign_terms_lock(session, campaign_id)
    campaign = await session.scalar(
        select(Campaign)
        .where(Campaign.id == campaign_id, Campaign.organization_id == organization.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if campaign is None:
        raise AppError(
            "CAMPAIGN_NOT_FOUND", "Campaign was not found", status_code=status.HTTP_404_NOT_FOUND
        )
    return campaign


async def _lock_campaign_artwork(
    session: AsyncSession, *, user_id: UUID, campaign_id: UUID
) -> Campaign:
    """Serialize advertiser artwork changes with the production-start record."""
    campaign = await lock_advertiser_campaign_terms(
        session, user_id=user_id, campaign_id=campaign_id
    )
    if await production_started(session, campaign.id) or campaign.status in {
        CampaignStatus.ACTIVE.value,
        CampaignStatus.CANCELLED.value,
    }:
        raise AppError(
            "CAMPAIGN_ARTWORK_LOCKED",
            "This campaign's artwork is locked. Once production has started, "
            "ask for a new design instead",
            status_code=status.HTTP_409_CONFLICT,
        )
    return campaign


async def clean_creative_file(
    session: AsyncSession, *, campaign: Campaign, stored_file_id: UUID
) -> StoredFile:
    """The company's own artwork file, checked and clean."""
    stored_file = await session.scalar(
        select(StoredFile)
        .where(
            StoredFile.id == stored_file_id,
            StoredFile.organization_id == campaign.organization_id,
            StoredFile.purpose == FilePurpose.CREATIVE.value,
        )
        .with_for_update()
    )
    if stored_file is None:
        raise AppError(
            "STORED_FILE_NOT_FOUND",
            "Stored file was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    if stored_file.scan_status != FileScanStatus.CLEAN.value:
        raise AppError(
            "CREATIVE_FILE_NOT_CLEARED",
            "The stored file must pass malware and content validation before binding",
            status_code=status.HTTP_409_CONFLICT,
        )
    return stored_file


async def add_creative(
    session: AsyncSession, *, campaign: Campaign, stored_file: StoredFile, payload: CreativeCreate
) -> CampaignCreative:
    if await session.scalar(
        select(CampaignCreative.id).where(CampaignCreative.stored_file_id == stored_file.id)
    ):
        raise AppError(
            "CREATIVE_FILE_ALREADY_BOUND",
            "The stored file is already bound to a different creative definition",
            status_code=status.HTTP_409_CONFLICT,
        )
    creative = CampaignCreative(
        campaign_id=campaign.id,
        name=payload.name,
        creative_type=payload.creative_type,
        placement=payload.placement,
        stored_file_id=stored_file.id,
        asset_url=None,
        mime_type=stored_file.content_type,
        width_px=payload.width_px,
        height_px=payload.height_px,
        duration_seconds=payload.duration_seconds,
        checksum=stored_file.checksum_sha256,
        status=payload.status,
        creative_metadata=payload.metadata,
    )
    creative.stored_file = stored_file
    session.add(creative)
    await session.flush()
    await session.refresh(creative)
    return creative


async def create_campaign_creative(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    payload: CreativeCreate,
) -> tuple[CampaignCreative, bool]:
    campaign = await _lock_campaign_artwork(session, user_id=user_id, campaign_id=campaign_id)
    if payload.status != CreativeStatus.DRAFT:
        raise AppError(
            "CREATIVE_CREATE_STATUS_INVALID",
            "New campaign creatives must start in draft",
            status_code=status.HTTP_409_CONFLICT,
        )
    stored_file = await clean_creative_file(
        session, campaign=campaign, stored_file_id=payload.stored_file_id
    )
    expected_type = creative_type_for_content_type(stored_file.content_type)
    if payload.creative_type.value != expected_type:
        raise AppError(
            "CREATIVE_TYPE_MISMATCH",
            "Creative type does not match the validated stored-file content type",
            status_code=status.HTTP_409_CONFLICT,
        )
    existing = await session.scalar(
        select(CampaignCreative).where(CampaignCreative.stored_file_id == stored_file.id)
    )
    if existing is not None and _creative_create_matches(
        existing, campaign.id, payload, stored_file
    ):
        return existing, False
    creative = await add_creative(
        session, campaign=campaign, stored_file=stored_file, payload=payload
    )
    return creative, True


def creative_type_for_content_type(content_type: str) -> str:
    artwork_types = {
        "image/png": CreativeType.IMAGE.value,
        "image/jpeg": CreativeType.IMAGE.value,
        "image/webp": CreativeType.IMAGE.value,
        "application/pdf": CreativeType.PDF.value,
    }
    creative_type = artwork_types.get(content_type.lower())
    if creative_type is None:
        raise AppError(
            "CREATIVE_CONTENT_TYPE_UNSUPPORTED",
            "Artwork must be a PNG, JPEG, WebP image or PDF.",
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        )
    return creative_type


def _creative_create_matches(
    creative: CampaignCreative,
    campaign_id: UUID,
    payload: CreativeCreate,
    stored_file: StoredFile,
) -> bool:
    return (
        creative.campaign_id == campaign_id
        and creative.name == payload.name
        and creative.creative_type == payload.creative_type.value
        and creative.placement == payload.placement.value
        and creative.stored_file_id == stored_file.id
        and creative.mime_type == stored_file.content_type
        and creative.checksum == stored_file.checksum_sha256
        and creative.width_px == payload.width_px
        and creative.height_px == payload.height_px
        and creative.duration_seconds == payload.duration_seconds
        and creative.status == payload.status.value
        and creative.creative_metadata == payload.metadata
    )


async def list_campaign_creatives(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    limit: int,
    offset: int,
    creative_status: str | None,
    creative_type: str | None,
) -> tuple[list[CampaignCreative], int]:
    campaign = await get_advertiser_campaign(session, user_id=user_id, campaign_id=campaign_id)
    filters = [CampaignCreative.campaign_id == campaign.id]
    if creative_status is not None:
        filters.append(CampaignCreative.status == creative_status)
    if creative_type is not None:
        filters.append(CampaignCreative.creative_type == creative_type)

    statement = select(CampaignCreative)
    count_statement = select(func.count()).select_from(CampaignCreative)
    for filter_expression in filters:
        statement = statement.where(filter_expression)
        count_statement = count_statement.where(filter_expression)

    total = await session.scalar(count_statement)
    result = await session.execute(
        statement.order_by(CampaignCreative.created_at.desc(), CampaignCreative.id)
        .limit(limit)
        .offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)


async def get_campaign_creative(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    creative_id: UUID,
    lock_creative: bool = False,
) -> CampaignCreative:
    campaign = await get_advertiser_campaign(
        session,
        user_id=user_id,
        campaign_id=campaign_id,
        lock_campaign=lock_creative,
    )
    statement = select(CampaignCreative).where(
        CampaignCreative.id == creative_id,
        CampaignCreative.campaign_id == campaign.id,
    )
    if lock_creative:
        statement = statement.with_for_update()
    result = await session.execute(statement)
    creative = result.scalar_one_or_none()
    if creative is None:
        raise AppError(
            "CAMPAIGN_CREATIVE_NOT_FOUND",
            "Campaign creative was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return creative


async def update_campaign_creative(  # noqa: C901
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    creative_id: UUID,
    payload: CreativeUpdate,
) -> tuple[CampaignCreative, list[str]]:
    campaign = await _lock_campaign_artwork(session, user_id=user_id, campaign_id=campaign_id)
    creative = await get_campaign_creative(
        session,
        user_id=user_id,
        campaign_id=campaign_id,
        creative_id=creative_id,
        lock_creative=True,
    )
    update_values = payload.model_dump(exclude_unset=True)
    changed_fields = list(update_values)

    if creative.status in {
        CreativeStatus.PENDING_REVIEW.value,
        CreativeStatus.APPROVED.value,
    }:
        raise creative_review_state_conflict(creative.status, None)

    if update_values.get("status") in {
        CreativeStatus.PENDING_REVIEW,
        CreativeStatus.APPROVED,
        CreativeStatus.REJECTED,
    }:
        raise AppError(
            "CREATIVE_READY_REQUIRES_REVIEW",
            "Artwork must go through creative review before approval",
            status_code=status.HTTP_409_CONFLICT,
        )

    for required_field in ["name", "creative_type", "placement", "status"]:
        if required_field in update_values and update_values[required_field] is None:
            raise AppError(
                "INVALID_CAMPAIGN_CREATIVE_UPDATE",
                f"{required_field} cannot be null",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

    if "metadata" in update_values:
        metadata = update_values.pop("metadata")
        if metadata is None:
            raise AppError(
                "INVALID_METADATA",
                "Metadata must be an object",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        if creative.creative_metadata == metadata:
            changed_fields.remove("metadata")
        else:
            creative.creative_metadata = metadata

    if (
        "creative_type" in update_values
        and "stored_file_id" not in update_values
        and creative.stored_file is not None
        and update_values["creative_type"].value
        != creative_type_for_content_type(creative.stored_file.content_type)
    ):
        raise AppError(
            "CREATIVE_TYPE_MISMATCH",
            "Creative type does not match the validated stored-file content type",
            status_code=status.HTTP_409_CONFLICT,
        )

    if "stored_file_id" in update_values:
        stored_file_id = update_values.pop("stored_file_id")
        if stored_file_id is None:
            raise AppError(
                "INVALID_CAMPAIGN_CREATIVE_UPDATE",
                "stored_file_id cannot be null",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        stored_file = await clean_creative_file(
            session, campaign=campaign, stored_file_id=stored_file_id
        )
        existing = await session.scalar(
            select(CampaignCreative).where(
                CampaignCreative.stored_file_id == stored_file.id,
                CampaignCreative.id != creative.id,
            )
        )
        if existing is not None:
            raise AppError(
                "CREATIVE_FILE_ALREADY_BOUND",
                "The stored file is already bound to another creative",
                status_code=status.HTTP_409_CONFLICT,
            )
        requested_type = update_values.get("creative_type", creative.creative_type)
        requested_type_value = getattr(requested_type, "value", requested_type)
        if requested_type_value != creative_type_for_content_type(stored_file.content_type):
            raise AppError(
                "CREATIVE_TYPE_MISMATCH",
                "Creative type does not match the validated stored-file content type",
                status_code=status.HTTP_409_CONFLICT,
            )
        if creative.stored_file_id == stored_file.id:
            changed_fields.remove("stored_file_id")
        else:
            creative.stored_file_id = stored_file.id
            creative.stored_file = stored_file
            creative.asset_url = None
            creative.mime_type = stored_file.content_type
            creative.checksum = stored_file.checksum_sha256
            creative.status = CreativeStatus.DRAFT.value

    for field, value in update_values.items():
        comparable = getattr(value, "value", value)
        if getattr(creative, field) == comparable:
            changed_fields.remove(field)
        else:
            setattr(creative, field, value)

    if creative.status == CreativeStatus.REJECTED.value and changed_fields:
        creative.status = CreativeStatus.DRAFT.value

    await session.flush()
    await session.refresh(creative)
    return creative, changed_fields


def creative_review_state_conflict(current_status: str, target_status: str | None) -> AppError:
    return AppError(
        "CREATIVE_REVIEW_STATE_CONFLICT",
        "Creative review state does not allow this operation",
        status_code=status.HTTP_409_CONFLICT,
        details={"current_status": current_status, "target_status": target_status},
    )


def creative_review_snapshot(
    creative: CampaignCreative, campaign: Campaign, stored_file: StoredFile
) -> dict[str, object]:
    return {
        "creative_id": str(creative.id),
        "campaign_id": str(campaign.id),
        "organization_id": str(campaign.organization_id),
        "name": creative.name,
        "creative_type": creative.creative_type,
        "placement": creative.placement,
        "stored_file_id": str(stored_file.id),
        "mime_type": creative.mime_type,
        "checksum": creative.checksum,
        "width_px": creative.width_px,
        "height_px": creative.height_px,
        "duration_seconds": creative.duration_seconds,
        "metadata": creative.creative_metadata,
    }


def creative_review_snapshot_digest(snapshot: dict[str, object]) -> str:
    canonical = json.dumps(snapshot, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def _locked_advertiser_creative(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    creative_id: UUID,
) -> tuple[Campaign, CampaignCreative, StoredFile]:
    campaign = await _lock_campaign_artwork(session, user_id=user_id, campaign_id=campaign_id)
    creative = await session.scalar(
        select(CampaignCreative)
        .where(
            CampaignCreative.id == creative_id,
            CampaignCreative.campaign_id == campaign.id,
        )
        .with_for_update()
    )
    if creative is None or creative.stored_file_id is None:
        raise AppError(
            "CAMPAIGN_CREATIVE_NOT_FOUND",
            "Campaign creative was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    stored_file = await session.scalar(
        select(StoredFile).where(StoredFile.id == creative.stored_file_id).with_for_update()
    )
    if stored_file is None:
        raise AppError(
            "CREATIVE_FILE_NOT_CLEARED",
            "The managed creative file is unavailable",
            status_code=status.HTTP_409_CONFLICT,
        )
    return campaign, creative, stored_file


def _assert_reviewable_file(
    campaign: Campaign, creative: CampaignCreative, stored_file: StoredFile
) -> None:
    if (
        stored_file.organization_id != campaign.organization_id
        or stored_file.purpose != FilePurpose.CREATIVE.value
        or stored_file.scan_status != FileScanStatus.CLEAN.value
        or stored_file.checksum_sha256 != creative.checksum
        or stored_file.content_type != creative.mime_type
        or stored_file.actual_content_type != creative.mime_type
    ):
        raise AppError(
            "CREATIVE_FILE_NOT_CLEARED",
            "The managed creative file must remain scan-cleared and unchanged",
            status_code=status.HTTP_409_CONFLICT,
        )


async def submit_creative_for_review(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    creative_id: UUID,
) -> CampaignCreative:
    campaign, creative, stored_file = await _locked_advertiser_creative(
        session,
        user_id=user_id,
        campaign_id=campaign_id,
        creative_id=creative_id,
    )
    return await send_creative_to_review(
        session, user_id=user_id, campaign=campaign, creative=creative, stored_file=stored_file
    )


async def send_creative_to_review(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign: Campaign,
    creative: CampaignCreative,
    stored_file: StoredFile,
) -> CampaignCreative:
    _assert_reviewable_file(campaign, creative, stored_file)
    snapshot = creative_review_snapshot(creative, campaign, stored_file)
    digest = creative_review_snapshot_digest(snapshot)
    prior_status = creative.status
    if prior_status == CreativeStatus.PENDING_REVIEW.value:
        current_submission = await _current_creative_submission(session, creative.id)
        if (
            current_submission is not None
            and current_submission.actor_user_id == user_id
            and current_submission.reviewed_snapshot_sha256 == digest
        ):
            return creative
        raise creative_review_state_conflict(prior_status, CreativeStatus.PENDING_REVIEW.value)
    if prior_status not in {CreativeStatus.DRAFT.value, CreativeStatus.REJECTED.value}:
        raise creative_review_state_conflict(prior_status, CreativeStatus.PENDING_REVIEW.value)
    creative.status = CreativeStatus.PENDING_REVIEW.value
    event = CreativeReviewEvent(
        creative_id=creative.id,
        actor_user_id=user_id,
        prior_status=prior_status,
        new_status=CreativeStatus.PENDING_REVIEW.value,
        reviewed_snapshot=snapshot,
        reviewed_snapshot_sha256=digest,
    )
    session.add(event)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=user_id,
        action="advertiser.campaign_creative.submitted_for_review",
        entity_type="campaign_creative",
        entity_id=str(creative.id),
        metadata={
            "campaign_id": str(campaign.id),
            "status_before": prior_status,
            "status_after": creative.status,
            "review_event_id": str(event.id),
            "reviewed_snapshot_sha256": digest,
        },
    )
    await session.refresh(creative)
    return creative


async def _current_creative_submission(
    session: AsyncSession, creative_id: UUID
) -> CreativeReviewEvent | None:
    decision = aliased(CreativeReviewEvent)
    return await session.scalar(
        select(CreativeReviewEvent)
        .where(
            CreativeReviewEvent.creative_id == creative_id,
            CreativeReviewEvent.new_status == CreativeStatus.PENDING_REVIEW.value,
            ~select(decision.id)
            .where(decision.submission_event_id == CreativeReviewEvent.id)
            .exists(),
        )
        .order_by(CreativeReviewEvent.created_at.desc(), CreativeReviewEvent.id.desc())
        .limit(1)
        .with_for_update()
    )


def ensure_campaign_open_for_review(campaign: Campaign, *, now: datetime) -> None:
    """Artwork of a cancelled or ended campaign is in no queue and takes no decision."""
    if campaign.status == CampaignStatus.CANCELLED.value:
        raise AppError(
            "CAMPAIGN_CANCELLED",
            "This campaign was cancelled",
            status_code=status.HTTP_409_CONFLICT,
        )
    from app.services.campaign_lifecycle import ensure_campaign_not_finished

    ensure_campaign_not_finished(campaign, now=now, action="reviewed")


async def decide_creative_review(  # noqa: C901
    session: AsyncSession,
    *,
    admin_user_id: UUID,
    creative_id: UUID,
    target_status: CreativeStatus,
    rejection_reason: str | None = None,
    reviewed_at: datetime | None = None,
) -> CampaignCreative:
    """`reviewed_at` is for the demo seed's historical reviews only; a live
    decision is judged at the current time.

    A new design on a running campaign goes on to Finance for its price when it is
    approved, and its request closes when it is sent back."""
    campaign_id = await session.scalar(
        select(CampaignCreative.campaign_id).where(CampaignCreative.id == creative_id)
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, admin_user_id, capability=Capability.ARTWORK_REVIEW)
    if campaign_id is None:
        raise AppError(
            "CAMPAIGN_CREATIVE_NOT_FOUND",
            "Campaign creative was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    campaign = await _locked_campaign(session, campaign_id)
    creative = await session.scalar(
        select(CampaignCreative)
        .where(CampaignCreative.id == creative_id, CampaignCreative.campaign_id == campaign.id)
        .with_for_update()
    )
    if creative is None or creative.stored_file_id is None:
        raise AppError(
            "CAMPAIGN_CREATIVE_NOT_FOUND",
            "Campaign creative was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    if target_status not in {CreativeStatus.APPROVED, CreativeStatus.REJECTED}:
        raise creative_review_state_conflict(creative.status, target_status.value)
    if creative.status != CreativeStatus.PENDING_REVIEW.value:
        raise creative_review_state_conflict(creative.status, target_status.value)
    ensure_campaign_open_for_review(campaign, now=reviewed_at or datetime.now(UTC))
    from app.services.design_changes import record_design_review

    design_change = await session.scalar(
        select(CampaignDesignChange).where(CampaignDesignChange.creative_id == creative.id)
    )
    if (
        target_status is CreativeStatus.APPROVED
        and design_change is None
        and await production_started(session, campaign.id)
    ):
        raise AppError(
            "CAMPAIGN_ARTWORK_LOCKED",
            "Production has started, so this artwork can't be approved. Send it back.",
            status_code=status.HTTP_409_CONFLICT,
        )
    normalized_reason = rejection_reason.strip() if rejection_reason is not None else None
    if target_status is CreativeStatus.REJECTED and not normalized_reason:
        raise AppError(
            "CREATIVE_REJECTION_REASON_REQUIRED",
            "A nonblank rejection reason is required",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if target_status is CreativeStatus.APPROVED and normalized_reason is not None:
        raise AppError(
            "INVALID_CREATIVE_REVIEW_DECISION",
            "Approval does not accept a rejection reason",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    stored_file = await session.scalar(
        select(StoredFile).where(StoredFile.id == creative.stored_file_id).with_for_update()
    )
    if stored_file is None:
        raise AppError(
            "CREATIVE_FILE_NOT_CLEARED",
            "The managed creative file is unavailable",
            status_code=status.HTTP_409_CONFLICT,
        )
    if target_status is CreativeStatus.APPROVED:
        _assert_reviewable_file(campaign, creative, stored_file)
    submission = await _current_creative_submission(session, creative.id)
    if submission is None or submission.reviewed_snapshot_sha256 is None:
        raise creative_review_state_conflict(creative.status, target_status.value)
    creative.status = target_status.value
    event = CreativeReviewEvent(
        creative_id=creative.id,
        actor_user_id=admin_user_id,
        prior_status=CreativeStatus.PENDING_REVIEW.value,
        new_status=target_status.value,
        rejection_reason=normalized_reason,
        submission_event_id=submission.id,
    )
    session.add(event)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=admin_user_id,
        action=(
            "admin.campaign_creative.approved"
            if target_status is CreativeStatus.APPROVED
            else "admin.campaign_creative.rejected"
        ),
        entity_type="campaign_creative",
        entity_id=str(creative.id),
        metadata={
            "campaign_id": str(campaign.id),
            "status_before": CreativeStatus.PENDING_REVIEW.value,
            "status_after": creative.status,
            "review_event_id": str(event.id),
            "submission_event_id": str(submission.id),
            "reviewed_snapshot_sha256": submission.reviewed_snapshot_sha256,
            "rejection_reason": normalized_reason,
        },
    )
    from app.models.notification import NotificationType
    from app.services.notifications import create_advertiser_business_notifications

    approved = target_status is CreativeStatus.APPROVED
    if design_change is not None:
        await record_design_review(
            session,
            change=design_change,
            campaign=campaign,
            reviewer_id=admin_user_id,
            rejection_reason=normalized_reason,
        )
    await create_advertiser_business_notifications(
        session,
        advertiser_organization_id=campaign.organization_id,
        type_key=(
            NotificationType.CREATIVE_APPROVED if approved else NotificationType.CREATIVE_REJECTED
        ),
        event_key=f"creative:{'approved' if approved else 'rejected'}:v1:{event.id}",
        payload={
            "campaign_id": str(campaign.id),
            "creative_id": str(creative.id),
            "creative_review_event_id": str(event.id),
        },
    )
    await session.refresh(creative)
    return creative


async def list_creative_review_events(
    session: AsyncSession,
    *,
    creative_id: UUID,
    limit: int,
    offset: int,
) -> tuple[list[CreativeReviewEvent], int]:
    total = await session.scalar(
        select(func.count())
        .select_from(CreativeReviewEvent)
        .where(CreativeReviewEvent.creative_id == creative_id)
    )
    events = list(
        (
            await session.scalars(
                select(CreativeReviewEvent)
                .where(CreativeReviewEvent.creative_id == creative_id)
                .order_by(CreativeReviewEvent.created_at.desc(), CreativeReviewEvent.id.desc())
                .limit(limit)
                .offset(offset)
            )
        ).all()
    )
    return events, int(total or 0)


async def list_advertiser_creative_review_events(
    session: AsyncSession,
    *,
    user_id: UUID,
    campaign_id: UUID,
    creative_id: UUID,
    limit: int,
    offset: int,
) -> tuple[list[CreativeReviewEvent], int]:
    await get_campaign_creative(
        session, user_id=user_id, campaign_id=campaign_id, creative_id=creative_id
    )
    return await list_creative_review_events(
        session, creative_id=creative_id, limit=limit, offset=offset
    )


async def list_pending_creative_reviews(
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
) -> tuple[list[tuple[CampaignCreative, Campaign, AdvertiserOrganization]], int]:
    # The `artwork` work predicate: pending artwork of open campaigns.
    from app.services.work_sources import artwork_waiting_clause

    filters = [artwork_waiting_clause()]
    total = await session.scalar(select(func.count()).select_from(CampaignCreative).where(*filters))
    rows = (
        await session.execute(
            select(CampaignCreative, Campaign, AdvertiserOrganization)
            .join(Campaign, Campaign.id == CampaignCreative.campaign_id)
            .join(
                AdvertiserOrganization,
                AdvertiserOrganization.id == Campaign.organization_id,
            )
            .where(*filters)
            .order_by(CampaignCreative.updated_at, CampaignCreative.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return [(row[0], row[1], row[2]) for row in rows], int(total or 0)
