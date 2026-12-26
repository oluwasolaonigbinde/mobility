import hashlib
import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, time
from decimal import Decimal
from typing import cast
from uuid import UUID

from sqlalchemy import cast as sql_cast
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.billing import CampaignFinancialAuthorization
from app.models.campaign import Campaign, CampaignStatus
from app.models.campaign_change import (
    CampaignChangeRequest,
    CampaignChangeRevision,
    CampaignChangeStatus,
)
from app.models.organization import AdvertiserOrganization
from app.schemas.billing import QuotationGuarantee
from app.schemas.campaign_changes import (
    AdvertiserCampaignChangeRead,
    CampaignChangeCreate,
    CampaignChangePreviewCreate,
    CampaignChangePreviewRead,
    CampaignChangeRead,
    DriverPayNeed,
    FreeExtensionCreate,
    PriceOwing,
)
from app.services.admin_authorization import require_active_admin
from app.services.assignment_extensions import (
    CarriedJob,
    carry_jobs_on,
    jobs_to_carry_on,
    lock_campaign_jobs,
    tell_moved_jobs,
    tell_operations_of_clashes,
)
from app.services.audit import create_audit_event
from app.services.billing.authority import (
    available_driver_pay,
    price_owing,
    reserved_campaign_liability_total,
)
from app.services.campaign_guarantees import current_promise, guarantee_count
from app.services.campaign_lifecycle import (
    OPEN_CAMPAIGN_STATUSES,
    campaign_display_status,
    ensure_campaign_not_finished,
)
from app.services.campaigns import get_required_advertiser_context
from app.services.payout_eligibility import LAGOS_TZ
from app.services.payout_rule_serialization import acquire_campaign_terms_lock, database_clock

MONEY = Decimal("0.01")
UNDECIDED = (CampaignChangeStatus.PENDING_ADMIN.value, CampaignChangeStatus.PENDING_FUNDING.value)
# How a change that gives free extra time is classified (D238).
FREE_EXTENSION = "free_extension"


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _json_value(value):
    if isinstance(value, datetime):
        return _aware(value).isoformat()
    if isinstance(value, Decimal):
        return str(value)
    return value


def campaign_change_snapshot(campaign: Campaign) -> dict[str, object]:
    return {
        "campaign_id": str(campaign.id),
        "campaign_name": campaign.name,
        "currency": campaign.currency,
        "budget_amount": _json_value(campaign.budget_amount),
        "daily_budget_amount": _json_value(campaign.daily_budget_amount),
        "start_at": _json_value(campaign.start_at),
        "end_at": _json_value(campaign.end_at),
    }


def _digest(value: object) -> str:
    canonical = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _is_open(campaign: Campaign, now: datetime) -> bool:
    status = campaign_display_status(campaign.status, campaign.end_at, now=now)
    return status in OPEN_CAMPAIGN_STATUSES


def _out_of_date(request: CampaignChangeRequest, campaign: Campaign) -> bool:
    """The campaign changed after the request, so it can never apply. Free extra time
    depends on the campaign's dates alone."""
    before, now = request.impact_preview["before"], campaign_change_snapshot(campaign)
    facts = ("start_at", "end_at") if FREE_EXTENSION in request.classifications else tuple(now)
    return any(before[fact] != now[fact] for fact in facts)


def _error(code: str, message: str, status_code: int = 409) -> AppError:
    return AppError(code, message, status_code=status_code)


def _classify(before: dict[str, object], changes: dict[str, object]) -> list[str]:
    classifications: set[str] = set()
    for field, proposed in changes.items():
        current = before[field]
        if field in {"start_at", "end_at"}:
            classifications.add("date_change")
            is_expansion = (
                field == "end_at"
                and current is not None
                and cast(str, proposed) > cast(str, current)
            ) or (
                field == "start_at"
                and current is not None
                and cast(str, proposed) < cast(str, current)
            )
            if is_expansion:
                classifications.add("expansion")
            else:
                classifications.add("reduction")
        elif current is None or Decimal(str(proposed)) > Decimal(str(current)):
            classifications.add("expansion")
        elif Decimal(str(proposed)) < Decimal(str(current)):
            classifications.add("reduction")
    return sorted(classifications)


async def _locked_campaign(
    session: AsyncSession, campaign_id: UUID, *, organization_id: UUID | None = None
) -> Campaign:
    scope = [Campaign.id == campaign_id]
    if organization_id is not None:
        scope.append(Campaign.organization_id == organization_id)
    campaign = await session.scalar(
        select(Campaign).where(*scope).with_for_update().execution_options(populate_existing=True)
    )
    if campaign is None:
        raise _error("CAMPAIGN_NOT_FOUND", "Campaign was not found", 404)
    if campaign.status == CampaignStatus.CANCELLED.value:
        # REQ-346 round 2: changes left on a cancelled campaign are refused.
        raise _error("CAMPAIGN_CANCELLED", "This campaign was cancelled")
    if campaign.status not in {
        CampaignStatus.APPROVED.value,
        CampaignStatus.ACTIVE.value,
        CampaignStatus.PAUSED.value,
    }:
        raise _error(
            "CAMPAIGN_CHANGE_NOT_AVAILABLE",
            "Campaign changes require an approved, active or paused campaign",
        )
    return campaign


async def _campaign_for_preview(
    session: AsyncSession, campaign_id: UUID, *, organization_id: UUID
) -> Campaign:
    campaign = await session.scalar(
        select(Campaign).where(
            Campaign.id == campaign_id, Campaign.organization_id == organization_id
        )
    )
    if campaign is None:
        raise _error("CAMPAIGN_NOT_FOUND", "Campaign was not found", 404)
    ensure_campaign_not_finished(campaign, now=await database_clock(session), action="changed")
    if campaign.status not in {
        CampaignStatus.APPROVED.value,
        CampaignStatus.ACTIVE.value,
        CampaignStatus.PAUSED.value,
    }:
        raise _error(
            "CAMPAIGN_CHANGE_NOT_AVAILABLE",
            "Campaign changes require an approved, active or paused campaign",
        )
    return campaign


def _proposal_values(
    payload: CampaignChangePreviewCreate | CampaignChangeCreate,
) -> tuple[dict, str]:
    raw = payload.model_dump(
        exclude={"client_request_id", "source_sha256", "preview_sha256"},
        exclude_unset=True,
    )
    reason = raw.pop("reason")
    return raw, reason


@dataclass(frozen=True)
class CarryingOn:
    """The jobs a later end carries on, the pay to hold for them, and how much of it the
    approved driver pay lacks after what the campaign's jobs already hold."""

    jobs: list[CarriedJob]
    clashes: int
    held_amount: Decimal
    authorization: CampaignFinancialAuthorization | None
    available: Decimal

    @property
    def short(self) -> Decimal:
        return max(self.held_amount - self.available, Decimal("0.00"))


async def _carrying_on(
    session: AsyncSession, *, campaign_id: UUID, ends_at: datetime | None, now: datetime
) -> CarryingOn:
    zero = Decimal("0.00")
    if ends_at is None:
        return CarryingOn([], 0, zero, None, zero)
    jobs, clashes = await jobs_to_carry_on(
        session, campaign_id=campaign_id, ends_at=ends_at, now=now
    )
    held_amount = sum((job.held_amount for job in jobs), zero)
    if not held_amount:
        return CarryingOn(jobs, clashes, zero, None, zero)
    authorization, available = await available_driver_pay(
        session, campaign_id=campaign_id, effective_at=now
    )
    return CarryingOn(jobs, clashes, held_amount, authorization, available)


async def _build_change_preview(
    session: AsyncSession,
    *,
    campaign: Campaign,
    payload: CampaignChangePreviewCreate | CampaignChangeCreate,
    free_extension: bool = False,
) -> CampaignChangePreviewRead:
    raw, reason = _proposal_values(payload)
    requested_changes = {field: _json_value(value) for field, value in raw.items()}
    before = campaign_change_snapshot(campaign)
    proposed = {
        field: value for field, value in requested_changes.items() if value != before[field]
    }
    if not proposed:
        raise _error("CAMPAIGN_CHANGE_NOOP", "The request does not change campaign facts", 400)
    now = await database_clock(session)
    _refuse_past_dates(start_at=raw.get("start_at"), end_at=raw.get("end_at"), now=now)
    after = before | proposed
    start_at = datetime.fromisoformat(str(after["start_at"])) if after["start_at"] else None
    end_at = datetime.fromisoformat(str(after["end_at"])) if after["end_at"] else None
    if start_at is None or end_at is None or _aware(start_at) >= _aware(end_at):
        raise _error("INVALID_CAMPAIGN_WINDOW", "Campaign start must remain before its end", 400)
    budget = Decimal(str(after["budget_amount"])) if after["budget_amount"] is not None else None
    daily_budget = (
        Decimal(str(after["daily_budget_amount"]))
        if after["daily_budget_amount"] is not None
        else None
    )
    if budget is not None and daily_budget is not None and daily_budget > budget:
        raise _error("INVALID_CAMPAIGN_BUDGET", "Daily budget cannot exceed the total budget", 400)
    classifications = _classify(before, proposed)
    if free_extension:
        classifications = [FREE_EXTENSION]
    carrying_on = await _carrying_on(
        session, campaign_id=campaign.id, ends_at=end_at if "end_at" in proposed else None, now=now
    )
    needs_admin = bool({"reduction", "date_change"}.intersection(classifications))
    outcome = (
        "await_review" if needs_admin else "await_funding" if carrying_on.short else "apply_now"
    )
    source_sha256 = _digest(before)
    guarantee = await _guarantee_after(
        session, campaign_id=campaign.id, change={"before": before, "after": after}
    )
    preview_facts = {
        "before": before,
        "after": after,
        "source_sha256": source_sha256,
        "classifications": classifications,
        "currency": campaign.currency,
        "outcome": outcome,
        "request_reason": reason,
        "guarantee_after": guarantee.model_dump() if guarantee else None,
    }
    return CampaignChangePreviewRead(
        **preview_facts,
        requested_liability_amount=carrying_on.held_amount,
        available_liability_amount=max(Decimal("0.00"), carrying_on.available).quantize(MONEY),
        preview_sha256=_digest(preview_facts),
    )


async def _guarantee_after(
    session: AsyncSession, *, campaign_id: UUID, change: dict
) -> QuotationGuarantee | None:
    """What the accepted guarantee becomes if the change applies; null when it stays."""
    promise = await current_promise(session, campaign_id)
    if promise is None or (after := promise.after(change)) == promise:
        return None
    return QuotationGuarantee(cars=after.cars, days=after.days)


async def preview_campaign_change(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    campaign_id: UUID,
    payload: CampaignChangePreviewCreate,
) -> CampaignChangePreviewRead:
    organization, _ = await get_required_advertiser_context(session, actor_user_id)
    campaign = await _campaign_for_preview(session, campaign_id, organization_id=organization.id)
    if campaign.organization_id != organization.id:
        raise _error("CAMPAIGN_NOT_FOUND", "Campaign was not found", 404)
    return await _build_change_preview(
        session,
        campaign=campaign,
        payload=payload,
    )


def _refuse_past_dates(
    *, start_at: datetime | None, end_at: datetime | None, now: datetime
) -> None:
    """A change can't move the start or end into the past, when asked or when applied."""
    if start_at is not None and _aware(start_at) < now:
        raise _error(
            "CAMPAIGN_CHANGE_RETROACTIVE_DATE",
            "A campaign change cannot move its start into the past",
            400,
        )
    if end_at is not None and _aware(end_at) <= now:
        raise _error(
            "CAMPAIGN_CHANGE_RETROACTIVE_DATE",
            "A campaign change cannot move its end into the past",
            400,
        )


async def _apply_if_funded(  # noqa: C901
    session: AsyncSession,
    *,
    request: CampaignChangeRequest,
    campaign: Campaign,
    actor_user_id: UUID,
    review_reason: str | None,
    applied_by: str | None = None,
) -> CampaignChangeRequest:
    """Apply the change if the funding covers it, else leave it waiting for
    funding. Before the affordability test the change is re-checked (REQ-346
    round 3 A5): the campaign is neither finished nor cancelled, its facts
    still match the request, and the jobs a later end carries on, with their
    pay, are worked out again as they are now. Callers hold those jobs' locks."""
    now = await database_clock(session)
    ensure_campaign_not_finished(campaign, now=now, action="changed")
    if campaign.status == CampaignStatus.CANCELLED.value:
        raise _error("CAMPAIGN_CANCELLED", "This campaign was cancelled")
    if _out_of_date(request, campaign):
        raise _error(
            "CAMPAIGN_CHANGE_STALE",
            "Campaign facts changed after this request was previewed",
        )
    proposed_start = request.proposed_changes.get("start_at")
    proposed_end = request.proposed_changes.get("end_at")
    proposed_start_at = datetime.fromisoformat(str(proposed_start)) if proposed_start else None
    proposed_end_at = datetime.fromisoformat(str(proposed_end)) if proposed_end else None
    _refuse_past_dates(start_at=proposed_start_at, end_at=proposed_end_at, now=now)
    previous_end_at = campaign.end_at
    carrying_on = await _carrying_on(
        session, campaign_id=campaign.id, ends_at=proposed_end_at, now=now
    )
    request.requested_liability_amount = carrying_on.held_amount
    new_review = review_reason is not None and request.review_reason is None
    # A change waiting for funding keeps its first review; any Operations login
    # may apply it once funded (REQ-346 round 2, F7).
    if (
        review_reason is not None
        and request.review_reason is not None
        and request.status != CampaignChangeStatus.PENDING_FUNDING.value
        and (request.review_reason != review_reason or request.reviewed_by_user_id != actor_user_id)
    ):
        raise _error(
            "CAMPAIGN_CHANGE_DECISION_CONFLICT",
            "This campaign change already has a different admin decision",
        )
    authorization = carrying_on.authorization
    if carrying_on.short:
        request.status = CampaignChangeStatus.PENDING_FUNDING.value
        if new_review:
            request.reviewed_by_user_id = actor_user_id
            request.reviewed_at = now
            request.review_reason = review_reason
        await session.flush()
        if new_review:
            await create_audit_event(
                session,
                actor_user_id=actor_user_id,
                action="admin.campaign_change.pending_funding",
                entity_type="campaign_change_request",
                entity_id=str(request.id),
                metadata={
                    "campaign_id": str(campaign.id),
                    "requested_liability_amount": str(carrying_on.held_amount),
                    "reason": review_reason,
                },
            )
        return request

    for field, value in request.proposed_changes.items():
        if field in {"start_at", "end_at"}:
            value = datetime.fromisoformat(str(value))
        elif value is not None:
            value = Decimal(str(value))
        setattr(campaign, field, value)
    if (
        campaign.start_at is None
        or campaign.end_at is None
        or _aware(campaign.start_at) >= _aware(campaign.end_at)
    ):
        raise _error("INVALID_CAMPAIGN_WINDOW", "Campaign start must remain before its end", 400)
    if (
        campaign.budget_amount is not None
        and campaign.daily_budget_amount is not None
        and Decimal(campaign.daily_budget_amount) > Decimal(campaign.budget_amount)
    ):
        raise _error(
            "INVALID_CAMPAIGN_BUDGET",
            "Daily budget cannot exceed the total budget",
            400,
        )
    latest_number = await session.scalar(
        select(CampaignChangeRevision.revision_number)
        .where(CampaignChangeRevision.campaign_id == campaign.id)
        .order_by(CampaignChangeRevision.revision_number.desc())
        .limit(1)
    )
    snapshot = campaign_change_snapshot(campaign)
    revision = CampaignChangeRevision(
        campaign_id=campaign.id,
        request_id=request.id,
        revision_number=(latest_number or 0) + 1,
        effective_from=now,
        snapshot=snapshot,
        snapshot_sha256=_digest(snapshot),
        applied_by_user_id=actor_user_id,
    )
    session.add(revision)
    request.status = CampaignChangeStatus.APPLIED.value
    request.authorization_id = authorization.id if authorization is not None else None
    request.applied_at = now
    if new_review:
        request.reviewed_by_user_id = actor_user_id
        request.reviewed_at = now
        request.review_reason = review_reason
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="campaign.change.applied",
        entity_type="campaign_change_request",
        entity_id=str(request.id),
        metadata={
            "campaign_id": str(campaign.id),
            "classifications": request.classifications,
            "revision_id": str(revision.id),
            **({"applied_by": applied_by} if applied_by else {}),
        },
    )
    if proposed_end_at is not None and previous_end_at is not None:
        await carry_jobs_on(
            session,
            jobs=carrying_on.jobs,
            change=request,
            ends_at=proposed_end_at,
            authorization=authorization,
            actor_user_id=actor_user_id,
            now=now,
        )
        await tell_moved_jobs(
            session,
            change=request,
            carried=carrying_on.jobs,
            previous_end_at=previous_end_at,
            ends_at=proposed_end_at,
            now=now,
        )
    if carrying_on.clashes:
        await tell_operations_of_clashes(session, change=request)
    return request


FUNDING_STALE_REASON = "The campaign changed after this request. Please send a new request."


def waiting_order():
    """The one order in which a campaign's waiting changes are shown and tried: the
    advertiser's own first, then free extra time, each as requested."""
    return (
        sql_cast(CampaignChangeRequest.classifications, JSONB).contains([FREE_EXTENSION]),
        CampaignChangeRequest.created_at,
        CampaignChangeRequest.id,
    )


async def _own_date_change_open(session: AsyncSession, campaign: Campaign) -> bool:
    """The advertiser's change of dates is still to be decided or waits for driver pay.
    Free extra time stays behind it: moving the dates first would close it."""
    undecided = await session.scalars(
        select(CampaignChangeRequest).where(
            CampaignChangeRequest.campaign_id == campaign.id,
            CampaignChangeRequest.status.in_(UNDECIDED),
        )
    )
    return any(
        FREE_EXTENSION not in change.classifications
        and {"start_at", "end_at"}.intersection(change.proposed_changes)
        and not _out_of_date(change, campaign)
        for change in undecided
    )


async def _refuse_before_own_change(session: AsyncSession, campaign: Campaign) -> None:
    if await _own_date_change_open(session, campaign):
        raise _error(
            "ADVERTISER_DATE_CHANGE_OPEN",
            "The advertiser asked to change the dates. Finish that change before free extra time",
        )


async def apply_waiting_changes(
    session: AsyncSession, *, campaign: Campaign, actor_user_id: UUID
) -> tuple[list[UUID], list[UUID]]:
    """Recording funding tries the campaign's changes waiting for funding, in
    `waiting_order` (REQ-346 round 3 A5, D183). A change that is no longer right
    is rejected with the fixed reason through its savepoint and the next is
    tried; the first that is still right and does not fit stops the loop, and so
    does free extra time while the advertiser's own change of dates is open. The
    funding itself always saves. Changes a campaign's end left waiting stay as
    they are. Callers hold the terms, job and campaign locks and have rechecked
    funding.approve; the original reviewer stays recorded."""
    if not _is_open(campaign, await database_clock(session)):
        return [], []
    waiting = list(
        await session.scalars(
            select(CampaignChangeRequest)
            .where(
                CampaignChangeRequest.campaign_id == campaign.id,
                CampaignChangeRequest.status == CampaignChangeStatus.PENDING_FUNDING.value,
            )
            .order_by(*waiting_order())
            .with_for_update()
        )
    )
    applied: list[UUID] = []
    rejected: list[UUID] = []
    for request in waiting:
        if FREE_EXTENSION in request.classifications and await _own_date_change_open(
            session, campaign
        ):
            break
        try:
            async with session.begin_nested():
                result = await _apply_if_funded(
                    session,
                    request=request,
                    campaign=campaign,
                    actor_user_id=actor_user_id,
                    review_reason=None,
                    applied_by="funding",
                )
        except AppError:
            await session.refresh(campaign)
            await session.refresh(request)
            request.status = CampaignChangeStatus.REJECTED.value
            request.reviewed_at = await database_clock(session)
            request.review_reason = FUNDING_STALE_REASON
            await session.flush()
            await create_audit_event(
                session,
                actor_user_id=actor_user_id,
                action="system.campaign_change.rejected_stale",
                entity_type="campaign_change_request",
                entity_id=str(request.id),
                metadata={"campaign_id": str(campaign.id), "reason": FUNDING_STALE_REASON},
            )
            rejected.append(request.id)
            continue
        if result.status != CampaignChangeStatus.APPLIED.value:
            break
        applied.append(request.id)
    return applied, rejected


async def _hold_campaign(
    session: AsyncSession, campaign_id: UUID, *, organization_id: UUID | None = None
) -> Campaign:
    """The campaign's row, after its organization's, matching disclosure snapshots."""
    owner = select(Campaign.organization_id).where(Campaign.id == campaign_id).scalar_subquery()
    await session.execute(
        select(AdvertiserOrganization.id)
        .where(AdvertiserOrganization.id == (organization_id or owner))
        .with_for_update(read=True, key_share=True)
    )
    return await _locked_campaign(session, campaign_id, organization_id=organization_id)


async def _already_requested(
    session: AsyncSession,
    *,
    campaign: Campaign,
    actor_user_id: UUID,
    client_request_id: UUID,
    fingerprint: str,
) -> CampaignChangeRequest | None:
    """The change this person already asked for with this client request ID."""
    existing = await session.scalar(
        select(CampaignChangeRequest).where(
            CampaignChangeRequest.campaign_id == campaign.id,
            CampaignChangeRequest.requested_by_user_id == actor_user_id,
            CampaignChangeRequest.client_request_id == client_request_id,
        )
    )
    if existing is not None and existing.request_fingerprint != fingerprint:
        raise _error(
            "CAMPAIGN_CHANGE_RETRY_CONFLICT",
            "The client request ID was already used for different changes",
        )
    return existing


async def _save_request(
    session: AsyncSession,
    *,
    campaign: Campaign,
    actor_user_id: UUID,
    client_request_id: UUID,
    fingerprint: str,
    preview: CampaignChangePreviewRead,
    reason: str,
    action: str,
) -> CampaignChangeRequest:
    request = CampaignChangeRequest(
        campaign_id=campaign.id,
        organization_id=campaign.organization_id,
        requested_by_user_id=actor_user_id,
        client_request_id=client_request_id,
        request_fingerprint=fingerprint,
        proposed_changes={
            field: value for field, value in preview.after.items() if value != preview.before[field]
        },
        classifications=preview.classifications,
        impact_preview={
            "before": preview.before,
            "after": preview.after,
            "preview_sha256": preview.preview_sha256,
            "request_reason": reason,
            "requested_liability_amount": str(preview.requested_liability_amount),
            "available_liability_amount": str(preview.available_liability_amount),
            "outcome": preview.outcome,
        },
        status=CampaignChangeStatus.PENDING_ADMIN.value,
        requested_liability_amount=preview.requested_liability_amount,
    )
    session.add(request)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=action,
        entity_type="campaign_change_request",
        entity_id=str(request.id),
        metadata={
            "campaign_id": str(campaign.id),
            "classifications": preview.classifications,
            "preview_sha256": preview.preview_sha256,
        },
    )
    return request


async def request_campaign_change(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    campaign_id: UUID,
    payload: CampaignChangeCreate,
) -> CampaignChangeRequest:
    organization, _ = await get_required_advertiser_context(
        session, actor_user_id, require_write=True
    )
    await acquire_campaign_terms_lock(session, campaign_id)
    campaign = await _hold_campaign(session, campaign_id, organization_id=organization.id)
    raw, reason = _proposal_values(payload)
    fingerprint = _digest(
        {
            "requested_changes": {field: _json_value(value) for field, value in raw.items()},
            "reason": reason,
            "client_request_id": str(payload.client_request_id),
            "source_sha256": payload.source_sha256,
            "preview_sha256": payload.preview_sha256,
        }
    )
    existing = await _already_requested(
        session,
        campaign=campaign,
        actor_user_id=actor_user_id,
        client_request_id=payload.client_request_id,
        fingerprint=fingerprint,
    )
    if existing is not None:
        return existing
    ensure_campaign_not_finished(campaign, now=await database_clock(session), action="changed")
    preview = await _build_change_preview(
        session,
        campaign=campaign,
        payload=payload,
    )
    if preview.source_sha256 != payload.source_sha256:
        raise _error(
            "CAMPAIGN_CHANGE_STALE",
            "Campaign facts changed after this change was previewed",
        )
    if preview.preview_sha256 != payload.preview_sha256:
        raise _error(
            "CAMPAIGN_CHANGE_PREVIEW_STALE",
            "Funding or classification facts changed after this change was previewed",
        )
    request = await _save_request(
        session,
        campaign=campaign,
        actor_user_id=actor_user_id,
        client_request_id=payload.client_request_id,
        fingerprint=fingerprint,
        preview=preview,
        reason=reason,
        action="advertiser.campaign_change.requested",
    )
    if preview.outcome != "await_review":
        return await _apply_if_funded(
            session,
            request=request,
            campaign=campaign,
            actor_user_id=actor_user_id,
            review_reason=None,
        )
    return request


async def give_free_extension(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    campaign_id: UUID,
    payload: FreeExtensionCreate,
    settings: Settings,
) -> CampaignChangeRequest:
    """Make up a guarantee's shortfall with a later end, at no charge (D238). It is already
    reviewed by the person giving it, so it applies now or once driver pay covers it."""
    await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.CAMPAIGNS_OPERATE)
    await lock_campaign_jobs(session, campaign_id)
    campaign = await _hold_campaign(session, campaign_id)
    fingerprint = _digest(payload.model_dump(mode="json"))
    existing = await _already_requested(
        session,
        campaign=campaign,
        actor_user_id=actor_user_id,
        client_request_id=payload.client_request_id,
        fingerprint=fingerprint,
    )
    if existing is not None:
        return existing
    now = await database_clock(session)
    ensure_campaign_not_finished(campaign, now=now, action="changed")
    waiting = await session.scalars(
        select(CampaignChangeRequest).where(
            CampaignChangeRequest.campaign_id == campaign.id,
            CampaignChangeRequest.status == CampaignChangeStatus.PENDING_FUNDING.value,
        )
    )
    if any(
        FREE_EXTENSION in change.classifications and not _out_of_date(change, campaign)
        for change in waiting
    ):
        raise _error(
            "FREE_EXTENSION_WAITING",
            "Free extra time is already waiting for this campaign. To give different extra "
            "time, reject that one first",
        )
    await _refuse_before_own_change(session, campaign)
    count = await guarantee_count(session, campaign_id=campaign.id, settings=settings, now=now)
    if count.delivered >= count.promise.car_days:
        raise _error("GUARANTEE_NOT_SHORT", "This campaign has delivered its guaranteed car-days")
    end_at = datetime.combine(payload.end_date, time(23, 59), LAGOS_TZ)
    if campaign.end_at is None or end_at <= _aware(campaign.end_at):
        raise _error(
            "FREE_EXTENSION_NOT_LATER", "Free extra time must end after the campaign does now", 400
        )
    preview = await _build_change_preview(
        session,
        campaign=campaign,
        payload=CampaignChangePreviewCreate(end_at=end_at, reason=payload.reason),
        free_extension=True,
    )
    request = await _save_request(
        session,
        campaign=campaign,
        actor_user_id=actor_user_id,
        client_request_id=payload.client_request_id,
        fingerprint=fingerprint,
        preview=preview,
        reason=payload.reason,
        action="admin.campaign.free_extension",
    )
    return await _apply_if_funded(
        session,
        request=request,
        campaign=campaign,
        actor_user_id=actor_user_id,
        review_reason=payload.reason,
    )


async def decide_campaign_change(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    request_id: UUID,
    approve: bool,
    reason: str,
) -> CampaignChangeRequest:
    campaign_id = await session.scalar(
        select(CampaignChangeRequest.campaign_id).where(CampaignChangeRequest.id == request_id)
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.CAMPAIGNS_OPERATE)
    if campaign_id is None:
        raise _error("CAMPAIGN_CHANGE_NOT_FOUND", "Campaign change was not found", 404)
    await lock_campaign_jobs(session, campaign_id)
    campaign = await _locked_campaign(session, campaign_id)
    request = await session.scalar(
        select(CampaignChangeRequest)
        .where(CampaignChangeRequest.id == request_id)
        .with_for_update()
    )
    assert request is not None
    if request.status == CampaignChangeStatus.APPLIED.value:
        return request
    if request.status == CampaignChangeStatus.REJECTED.value:
        if not approve and request.review_reason == reason:
            return request
        raise _error("CAMPAIGN_CHANGE_DECISION_CONFLICT", "This change is already rejected")
    if not approve:
        # Operations may reject a change waiting for funding (REQ-346 round 3).
        if (
            request.review_reason is not None
            and request.status != CampaignChangeStatus.PENDING_FUNDING.value
        ):
            raise _error(
                "CAMPAIGN_CHANGE_DECISION_CONFLICT",
                "This change was already reviewed",
            )
        now = await database_clock(session)
        request.status = CampaignChangeStatus.REJECTED.value
        request.reviewed_by_user_id = actor_user_id
        request.reviewed_at = now
        request.review_reason = reason
        await session.flush()
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action="admin.campaign_change.rejected",
            entity_type="campaign_change_request",
            entity_id=str(request.id),
            metadata={"campaign_id": str(campaign.id), "reason": reason},
        )
        return request
    if FREE_EXTENSION in request.classifications:
        await _refuse_before_own_change(session, campaign)
    return await _apply_if_funded(
        session,
        request=request,
        campaign=campaign,
        actor_user_id=actor_user_id,
        review_reason=reason,
    )


async def list_advertiser_campaign_changes(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    campaign_id: UUID,
) -> list[AdvertiserCampaignChangeRead]:
    """The advertiser's changes, newest first. Free extra time appears only once it is
    applied, dated that moment, so nothing tells that it waited, and without the reason
    staff wrote for themselves."""
    organization, _ = await get_required_advertiser_context(session, actor_user_id)
    campaign_organization_id = await session.scalar(
        select(Campaign.organization_id).where(Campaign.id == campaign_id)
    )
    if campaign_organization_id != organization.id:
        raise _error("CAMPAIGN_NOT_FOUND", "Campaign was not found", 404)
    changes = await session.scalars(
        select(CampaignChangeRequest).where(
            CampaignChangeRequest.campaign_id == campaign_id,
            CampaignChangeRequest.organization_id == organization.id,
        )
    )
    shown = [
        change
        for change in changes
        if FREE_EXTENSION not in change.classifications
        or change.status == CampaignChangeStatus.APPLIED.value
    ]
    # Rebuilt field by field, so nothing only staff may see can come along.
    reads = [
        AdvertiserCampaignChangeRead.model_validate(read.model_dump())
        for read in await read_campaign_changes(session, shown)
    ]
    for read in reads:
        if FREE_EXTENSION in read.classifications:
            assert read.applied_at is not None
            read.created_at = read.reviewed_at = read.applied_at
            read.authorization_id = read.review_reason = None
    return sorted(reads, key=lambda read: (read.created_at, read.id), reverse=True)


async def resolve_campaign_change_snapshot(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    effective_at: datetime,
) -> dict[str, object]:
    """Resolve the immutable campaign revision in force for an interval instant."""
    effective_at = _aware(effective_at)
    revision = await session.scalar(
        select(CampaignChangeRevision)
        .where(
            CampaignChangeRevision.campaign_id == campaign_id,
            CampaignChangeRevision.effective_from <= effective_at,
        )
        .order_by(
            CampaignChangeRevision.effective_from.desc(),
            CampaignChangeRevision.revision_number.desc(),
        )
        .limit(1)
    )
    if revision is not None:
        return dict(revision.snapshot)
    earliest_request = await session.scalar(
        select(CampaignChangeRequest)
        .join(
            CampaignChangeRevision,
            CampaignChangeRevision.request_id == CampaignChangeRequest.id,
        )
        .where(CampaignChangeRevision.campaign_id == campaign_id)
        .order_by(CampaignChangeRevision.revision_number)
        .limit(1)
    )
    if earliest_request is not None:
        return dict(earliest_request.impact_preview["before"])
    campaign = await session.get(Campaign, campaign_id)
    if campaign is None:
        raise _error("CAMPAIGN_NOT_FOUND", "Campaign was not found", 404)
    return campaign_change_snapshot(campaign)


async def read_campaign_changes(
    session: AsyncSession, requests: Sequence[CampaignChangeRequest], *, effects: bool = False
) -> list[CampaignChangeRead]:
    """Each change with its campaign's name and dates, and whether that campaign ended or
    changed while it still waited. With `effects`, for staff, also what applying it now would
    do: the driver pay it lacks and the guarantee it leaves."""
    now = await database_clock(session)
    campaigns = {
        row.id: row
        for row in await session.scalars(
            select(Campaign).where(Campaign.id.in_({item.campaign_id for item in requests}))
        )
    }
    reads = []
    for request in requests:
        campaign = campaigns[request.campaign_id]
        undecided = request.status in UNDECIDED
        is_open = _is_open(campaign, now)
        waiting = undecided and is_open
        out_of_date = waiting and _out_of_date(request, campaign)
        need = guarantee = None
        if effects and waiting and not out_of_date:
            need = await _driver_pay_need(session, request=request, now=now)
            guarantee = await _guarantee_after(
                session, campaign_id=campaign.id, change=request.impact_preview
            )
        reads.append(
            CampaignChangeRead.model_validate(request).model_copy(
                update={
                    "campaign_name": campaign.name,
                    "campaign_start_at": campaign.start_at,
                    "campaign_end_at": campaign.end_at,
                    "campaign_ended_first": undecided and not is_open,
                    "out_of_date": out_of_date,
                    "driver_pay": need,
                    "guarantee_after": guarantee,
                }
            )
        )
    return reads


async def _driver_pay_need(
    session: AsyncSession, *, request: CampaignChangeRequest, now: datetime
) -> DriverPayNeed | None:
    """What approving the change would find now; null when it holds no more driver pay."""
    ends_at = request.proposed_changes.get("end_at")
    carrying_on = await _carrying_on(
        session,
        campaign_id=request.campaign_id,
        ends_at=datetime.fromisoformat(str(ends_at)) if ends_at else None,
        now=now,
    )
    if not carrying_on.held_amount:
        return None
    held = await reserved_campaign_liability_total(session, campaign_id=request.campaign_id)
    authorization = carrying_on.authorization
    limit = Decimal(authorization.max_driver_liability) if authorization else Decimal("0.00")
    owing = await price_owing(session, campaign_id=request.campaign_id)
    return DriverPayNeed(
        short_amount=carrying_on.short,
        limit_amount=limit,
        limit_needed_amount=max(limit, held + carrying_on.held_amount),
        owing=PriceOwing(paid_amount=owing[0], price_amount=owing[1]) if owing else None,
    )
