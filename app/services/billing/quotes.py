"""Billing: quotes domain operations."""

from copy import deepcopy
from datetime import datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.billing import (
    AcceptanceMethod,
    CommercialQuotationRevision,
    CommercialQuoteRequest,
    CommercialTerms,
    QuoteRequestSource,
)
from app.models.campaign import Campaign
from app.models.campaign_design_change import CampaignDesignChange
from app.models.organization import AdvertiserOrganization
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.billing.common import (
    _aware_utc,
    _campaign,
    _campaign_period,
    _canonical_line_items,
    _stored_aware_utc,
    _tax_rate,
    campaign_days,
    vat_half_up,
)
from app.services.billing.invoices import issue_invoice_on_acceptance
from app.services.billing.queries import _commercial_terms_for_campaign
from app.services.campaign_lifecycle import (
    OPEN_CAMPAIGN_STATUSES,
    campaign_display_status,
    campaign_status_expression,
    ensure_campaign_open_for_quotation,
)
from app.services.campaigns import get_required_advertiser_context
from app.services.payout_rule_serialization import acquire_campaign_terms_lock, database_clock


def open_quote_request_clause():
    """D167: a request staff haven't answered yet (no quotation revision) on a
    campaign still open for quotations (D220: approved, active or paused and not
    finished), the same rule the quotation form uses. A closed design change
    takes its request with it."""
    answered = (
        select(CommercialQuotationRevision.id)
        .where(CommercialQuotationRevision.quote_request_id == CommercialQuoteRequest.id)
        .correlate(CommercialQuoteRequest)
        .exists()
    )
    open_ = (
        select(Campaign.id)
        .where(
            Campaign.id == CommercialQuoteRequest.campaign_id,
            campaign_status_expression().in_(OPEN_CAMPAIGN_STATUSES),
        )
        .correlate(CommercialQuoteRequest)
        .exists()
    )
    closed = (
        select(CampaignDesignChange.id)
        .where(
            CampaignDesignChange.id == CommercialQuoteRequest.design_change_id,
            CampaignDesignChange.closed_at.is_not(None),
        )
        .correlate(CommercialQuoteRequest)
        .exists()
    )
    return ~answered & open_ & ~closed


# The whole price of a new design: printing it and fitting it (D236).
DESIGN_CHANGE_LINE_CODES = frozenset({"PRINTING", "FITTING"})


async def _refuse_closed_design_change(
    session: AsyncSession, design_change_id: UUID | None
) -> None:
    if design_change_id is None:
        return
    if await session.scalar(
        select(CampaignDesignChange.closed_at).where(CampaignDesignChange.id == design_change_id)
    ):
        raise AppError(
            "DESIGN_CHANGE_CLOSED",
            "This request for a new design was closed. A new design needs a new request",
            status_code=status.HTTP_409_CONFLICT,
        )


async def _ensure_quotable(
    session: AsyncSession, campaign_id: UUID, design_change_id: UUID | None
) -> None:
    if (
        await _commercial_terms_for_campaign(
            session, campaign_id, design_change_id=design_change_id
        )
        is not None
    ):
        raise AppError(
            "QUOTATION_ALREADY_ACCEPTED",
            "This quotation has been accepted, so its price can't change",
            status_code=status.HTTP_409_CONFLICT,
        )
    await _refuse_closed_design_change(session, design_change_id)


def _check_design_change_price(lines: list[dict], gross_amount: Decimal) -> None:
    if gross_amount <= 0 or any(
        line["code"] not in DESIGN_CHANGE_LINE_CODES or line["kind"] != "production"
        for line in lines
    ):
        raise AppError(
            "INVALID_DESIGN_CHANGE_PRICE",
            "A new design is priced for printing and fitting only, above zero",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


# The one line the server adds for a guarantee; nobody else may write it.
GUARANTEE_LINE_CODE = "GUARANTEE"


def _refuse_guarantee(code: str, message: str) -> AppError:
    return AppError(code, message, status_code=status.HTTP_400_BAD_REQUEST)


def guaranteed_days_fit(guarantee: dict | None, campaign: Campaign, *, now: datetime) -> bool:
    """The campaign still has as many days as guaranteed, today included once it has begun."""
    if guarantee is None:
        return True
    if campaign.start_at is None or campaign.end_at is None:
        return False
    first = max(now, _stored_aware_utc(campaign.start_at))
    return guarantee["days"] <= campaign_days(first, campaign.end_at)


def _guarantee_line(
    guarantee: dict | None,
    *,
    campaign: Campaign,
    lines: list[dict],
    production_scope: dict,
    period_days: int | None,
    net_amount: Decimal,
    design_change: bool,
    now: datetime,
) -> list[dict]:
    """A guarantee's own price line, as much as every other line together (D238)."""
    if "guarantee" in production_scope or any(
        line["code"].upper() == GUARANTEE_LINE_CODE for line in lines
    ):
        raise _refuse_guarantee(
            "GUARANTEE_NOT_ALLOWED",
            "A guarantee is given as cars and days only; its price line is added for you",
        )
    if guarantee is None:
        return []
    if design_change:
        raise _refuse_guarantee(
            "GUARANTEE_NOT_ALLOWED", "The price of a new design can't carry a guarantee"
        )
    cars, days = guarantee["cars"], guarantee["days"]
    if (
        period_days is None
        or days > period_days
        or not guaranteed_days_fit(guarantee, campaign, now=now)
    ):
        raise _refuse_guarantee(
            "INVALID_GUARANTEE_DAYS",
            "Guaranteed days can't be more than the days between the quotation's dates, or "
            "the days the campaign has left",
        )
    return [
        {
            "code": GUARANTEE_LINE_CODE,
            "description": f"Guarantee: {cars} cars for {days} {'day' if days == 1 else 'days'}",
            "kind": "other",
            "amount": f"{net_amount:.2f}",
            "metadata": {},
        }
    ]


async def list_open_quote_requests(
    session: AsyncSession, *, limit: int, offset: int, oldest_first: bool = False
) -> tuple[list[dict], int]:
    """Staff Work queue rows for open quote requests, with the campaign and company names."""
    total = int(
        await session.scalar(
            select(func.count())
            .select_from(CommercialQuoteRequest)
            .where(open_quote_request_clause())
        )
        or 0
    )
    order = (
        CommercialQuoteRequest.requested_at.asc()
        if oldest_first
        else CommercialQuoteRequest.requested_at.desc()
    )
    rows = (
        await session.execute(
            select(
                CommercialQuoteRequest.id,
                CommercialQuoteRequest.campaign_id,
                CommercialQuoteRequest.design_change_id,
                CommercialQuoteRequest.requested_at,
                Campaign.cars_wanted,
                Campaign.guarantee_wanted,
                Campaign.name.label("campaign_name"),
                AdvertiserOrganization.name.label("organization_name"),
            )
            .join(Campaign, Campaign.id == CommercialQuoteRequest.campaign_id)
            .join(
                AdvertiserOrganization,
                AdvertiserOrganization.id == CommercialQuoteRequest.organization_id,
            )
            .where(open_quote_request_clause())
            .order_by(order, CommercialQuoteRequest.id)
            .limit(limit)
            .offset(offset)
        )
    ).mappings()
    return [dict(row) for row in rows], total


async def _campaign_quote_request(
    session: AsyncSession, campaign_id: UUID
) -> CommercialQuoteRequest | None:
    return await session.scalar(
        select(CommercialQuoteRequest)
        .where(
            CommercialQuoteRequest.campaign_id == campaign_id,
            CommercialQuoteRequest.design_change_id.is_(None),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _add_quote_request(
    session: AsyncSession,
    *,
    campaign: Campaign,
    source: QuoteRequestSource,
    request_details: dict,
    requested_by_user_id: UUID,
    actor_user_id: UUID,
) -> CommercialQuoteRequest:
    """What the advertiser asked for on the campaign goes with every request."""
    quote_request = CommercialQuoteRequest(
        campaign_id=campaign.id,
        organization_id=campaign.organization_id,
        source=source,
        request_details=deepcopy(request_details) | campaign_wishes(campaign),
        requested_by_user_id=requested_by_user_id,
    )
    session.add(quote_request)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="commercial.quote_request.created",
        entity_type="commercial_quote_request",
        entity_id=str(quote_request.id),
        metadata={"campaign_id": str(campaign.id), "source": source.value},
    )
    return quote_request


def campaign_wishes(campaign: Campaign) -> dict:
    return {"cars": campaign.cars_wanted, "guarantee": campaign.guarantee_wanted}


async def request_quotation_on_approval(
    session: AsyncSession,
    *,
    campaign: Campaign,
    submitted_by_user_id: UUID,
    approved_by_user_id: UUID,
) -> bool:
    """D241: approving a campaign asks Finance for its quotation, for the person who sent
    it. The caller holds the terms lock and the campaign row. False when the campaign's
    dates have already passed, as it can take no quotation (D220)."""
    now = await database_clock(session)
    if campaign_display_status(campaign.status, campaign.end_at, now=now) == "finished":
        return False
    await _add_quote_request(
        session,
        campaign=campaign,
        source=QuoteRequestSource.IN_PLATFORM,
        request_details={},
        requested_by_user_id=submitted_by_user_id,
        actor_user_id=approved_by_user_id,
    )
    return True


async def record_external_quote_request(
    session: AsyncSession, *, campaign_id: UUID, actor_user_id: UUID, request_details: dict
) -> CommercialQuoteRequest:
    """Staff agree this campaign's price outside Cardvert, so they will also record its
    acceptance. Takes over the request approval made, until a quotation answers it."""
    # Same lock order as cancellation, recording and acceptance: the terms key,
    # then the campaign row, held through the write.
    await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.QUOTES_MANAGE)
    campaign = await _campaign(session, campaign_id, lock=True)
    ensure_campaign_open_for_quotation(campaign, now=await database_clock(session))
    quote_request = await _campaign_quote_request(session, campaign_id)
    if quote_request is None:
        return await _add_quote_request(
            session,
            campaign=campaign,
            source=QuoteRequestSource.EXTERNAL_RECORDED,
            request_details=request_details,
            requested_by_user_id=actor_user_id,
            actor_user_id=actor_user_id,
        )
    answered = await session.scalar(
        select(CommercialQuotationRevision.id)
        .where(CommercialQuotationRevision.quote_request_id == quote_request.id)
        .limit(1)
    )
    if answered is not None or quote_request.source != QuoteRequestSource.IN_PLATFORM:
        raise AppError(
            "QUOTE_REQUEST_ALREADY_EXISTS",
            "This campaign already has a custom quotation request",
            status_code=status.HTTP_409_CONFLICT,
        )
    quote_request.source = QuoteRequestSource.EXTERNAL_RECORDED
    quote_request.request_details = deepcopy(request_details) | campaign_wishes(campaign)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="commercial.quote_request.recorded_external",
        entity_type="commercial_quote_request",
        entity_id=str(quote_request.id),
        metadata={"campaign_id": str(campaign.id), "source": quote_request.source},
    )
    return quote_request


async def record_quotation_revision(
    session: AsyncSession,
    *,
    quote_request_id: UUID,
    actor_user_id: UUID,
    quote_reference: str,
    currency: str,
    line_items: list[dict],
    production_scope: dict,
    tax_rate: Decimal | str,
    guarantee: dict | None = None,
) -> CommercialQuotationRevision:
    campaign_id = await session.scalar(
        select(CommercialQuoteRequest.campaign_id).where(
            CommercialQuoteRequest.id == quote_request_id
        )
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.QUOTES_MANAGE)
    quote_request = await session.get(CommercialQuoteRequest, quote_request_id)
    if quote_request is None:
        raise AppError("QUOTE_REQUEST_NOT_FOUND", "Quote request was not found", status_code=404)
    assert campaign_id == quote_request.campaign_id
    campaign = await _campaign(session, quote_request.campaign_id, lock=True)
    now = await database_clock(session)
    ensure_campaign_open_for_quotation(campaign, now=now)
    design_change_id = quote_request.design_change_id
    await _ensure_quotable(session, campaign.id, design_change_id)
    reference = quote_reference.strip()
    normalized_currency = currency.strip().upper()
    if not reference or len(normalized_currency) != 3 or normalized_currency != campaign.currency:
        raise AppError(
            "INVALID_QUOTATION_IDENTITY",
            "Quote reference and campaign currency are required",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if not isinstance(production_scope, dict) or not (production_scope or design_change_id):
        raise AppError(
            "PRODUCTION_SCOPE_REQUIRED",
            "production_scope must be a non-empty structured object",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    period_days = _campaign_period(production_scope)
    canonical_lines, net_amount, production_cost = _canonical_line_items(line_items)
    guarantee_line = _guarantee_line(
        guarantee,
        campaign=campaign,
        lines=canonical_lines,
        production_scope=production_scope,
        period_days=period_days,
        net_amount=net_amount,
        design_change=design_change_id is not None,
        now=now,
    )
    net_amount += sum(Decimal(line["amount"]) for line in guarantee_line)
    rate = _tax_rate(tax_rate)
    tax_amount = vat_half_up(net_amount, rate)
    if design_change_id is not None:
        _check_design_change_price(canonical_lines, net_amount + tax_amount)
    revision_number = (
        int(
            await session.scalar(
                select(
                    func.coalesce(func.max(CommercialQuotationRevision.revision_number), 0)
                ).where(CommercialQuotationRevision.quote_request_id == quote_request.id)
            )
            or 0
        )
        + 1
    )
    revision = CommercialQuotationRevision(
        quote_request_id=quote_request.id,
        campaign_id=campaign.id,
        organization_id=campaign.organization_id,
        revision_number=revision_number,
        quote_reference=reference,
        currency=normalized_currency,
        line_items=canonical_lines + guarantee_line,
        production_scope=deepcopy(production_scope)
        | ({"guarantee": guarantee} if guarantee else {}),
        production_cost_amount=production_cost,
        net_amount=net_amount,
        tax_rate=rate,
        tax_amount=tax_amount,
        gross_amount=net_amount + tax_amount,
        created_by_user_id=actor_user_id,
    )
    try:
        async with session.begin_nested():
            session.add(revision)
            await session.flush()
    except IntegrityError as exc:
        cause = getattr(exc.orig, "__cause__", None)
        if getattr(cause, "constraint_name", None) != "uq_commercial_quote_reference_revision":
            raise
        raise AppError(
            "QUOTE_REFERENCE_CONFLICT",
            "This quote reference is already used. Enter a different reference.",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="commercial.quotation_revision.recorded",
        entity_type="commercial_quotation_revision",
        entity_id=str(revision.id),
        metadata={
            "campaign_id": str(campaign.id),
            "quote_reference": reference,
            "revision_number": revision_number,
            "currency": normalized_currency,
            "net_amount": f"{net_amount:.2f}",
            "tax_rate": str(rate),
            "tax_amount": f"{tax_amount:.2f}",
            "gross_amount": f"{revision.gross_amount:.2f}",
        },
    )
    if quote_request.source == QuoteRequestSource.IN_PLATFORM:
        # Externally recorded quotations are accepted by an administrator, so only
        # an in-platform request leaves the advertiser something to act on.
        from app.models.notification import NotificationType
        from app.services.notifications import create_advertiser_business_notifications

        await create_advertiser_business_notifications(
            session,
            advertiser_organization_id=campaign.organization_id,
            type_key=(
                NotificationType.DESIGN_PRICE_READY
                if quote_request.design_change_id
                else NotificationType.QUOTATION_READY
            ),
            event_key=f"quotation:revision:v1:{revision.id}",
            payload={
                "campaign_id": str(campaign.id),
                "quotation_revision_id": str(revision.id),
            },
        )
    return revision


async def accept_quotation_revision(  # noqa: C901
    session: AsyncSession,
    *,
    quotation_revision_id: UUID,
    actor_user_id: UUID,
    acceptance_method: AcceptanceMethod,
    external_accepted_at: datetime | None = None,
    external_acceptance_reference: str | None = None,
    settings: Settings | None = None,
) -> CommercialTerms:
    """Accept a quotation's latest revision as the campaign's terms, or as the terms
    of the design change it prices, which never touch the campaign's budget. The same
    transaction issues the invoice automatically when it can (owner, 3 Dec
    2026); a replay of the acceptance returns the stored terms and issues
    nothing."""
    campaign_id = await session.scalar(
        select(CommercialQuotationRevision.campaign_id).where(
            CommercialQuotationRevision.id == quotation_revision_id
        )
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    if acceptance_method != AcceptanceMethod.IN_PLATFORM:
        await require_active_admin(session, actor_user_id, capability=Capability.QUOTES_MANAGE)
    revision = await session.get(CommercialQuotationRevision, quotation_revision_id)
    if revision is None:
        raise AppError("QUOTATION_NOT_FOUND", "Quotation revision was not found", status_code=404)
    assert campaign_id == revision.campaign_id
    revision = (
        await session.execute(
            select(CommercialQuotationRevision)
            .where(CommercialQuotationRevision.id == quotation_revision_id)
            .with_for_update()
        )
    ).scalar_one()
    campaign = await _campaign(session, revision.campaign_id, lock=True)
    quote_request = await session.get(CommercialQuoteRequest, revision.quote_request_id)
    expected_source = (
        QuoteRequestSource.IN_PLATFORM
        if acceptance_method == AcceptanceMethod.IN_PLATFORM
        else QuoteRequestSource.EXTERNAL_RECORDED
    )
    if quote_request is None or quote_request.source != expected_source:
        raise AppError(
            "ACCEPTANCE_PROVENANCE_MISMATCH",
            "Acceptance method must match the recorded quotation provenance",
            status_code=status.HTTP_409_CONFLICT,
        )
    now = await database_clock(session)
    if acceptance_method == AcceptanceMethod.IN_PLATFORM:
        organization, _ = await get_required_advertiser_context(
            session, actor_user_id, require_write=True
        )
        if organization.id != revision.organization_id:
            raise AppError(
                "QUOTATION_NOT_FOUND", "Quotation revision was not found", status_code=404
            )
        accepted_by_user_id = actor_user_id
        accepted_at = now
        external_reference = None
    else:
        external_reference = (external_acceptance_reference or "").strip()
        if not external_reference or external_accepted_at is None:
            raise AppError(
                "EXTERNAL_ACCEPTANCE_EVIDENCE_REQUIRED",
                "External acceptance requires its reference and accepted_at",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        accepted_at = _aware_utc(external_accepted_at)
        if accepted_at > now:
            raise AppError(
                "INVALID_ACCEPTED_AT",
                "External acceptance cannot be recorded in the future",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        accepted_by_user_id = None
    design_change_id = quote_request.design_change_id
    existing_terms = await _commercial_terms_for_campaign(
        session, revision.campaign_id, design_change_id=design_change_id, lock=True
    )
    if existing_terms is not None:
        same_acceptance = (
            existing_terms.quotation_revision_id == revision.id
            and existing_terms.acceptance_method == acceptance_method
            and existing_terms.recorded_by_user_id == actor_user_id
            and existing_terms.accepted_by_user_id == accepted_by_user_id
            and existing_terms.external_acceptance_reference == external_reference
            and (
                acceptance_method == AcceptanceMethod.IN_PLATFORM
                or _stored_aware_utc(existing_terms.accepted_at) == accepted_at
            )
        )
        if same_acceptance:
            return existing_terms
        raise AppError(
            "COMMERCIAL_TERMS_ALREADY_ACCEPTED",
            "This campaign already has immutable accepted commercial terms",
            status_code=status.HTTP_409_CONFLICT,
        )
    await _refuse_closed_design_change(session, design_change_id)
    ensure_campaign_open_for_quotation(campaign, now=now)
    latest_revision_number = await session.scalar(
        select(func.max(CommercialQuotationRevision.revision_number)).where(
            CommercialQuotationRevision.quote_request_id == revision.quote_request_id
        )
    )
    if latest_revision_number != revision.revision_number:
        raise AppError(
            "QUOTATION_REVISION_SUPERSEDED",
            "Only the latest quotation revision can be accepted",
            status_code=status.HTTP_409_CONFLICT,
        )
    if not guaranteed_days_fit(revision.production_scope.get("guarantee"), campaign, now=now):
        raise AppError(
            "GUARANTEE_NO_LONGER_FITS",
            "The campaign has fewer days left than the quotation guarantees. Ask Terrax Media "
            "for a new quotation",
            status_code=status.HTTP_409_CONFLICT,
        )
    terms = CommercialTerms(
        campaign_id=revision.campaign_id,
        design_change_id=design_change_id,
        organization_id=revision.organization_id,
        quotation_revision_id=revision.id,
        quote_reference=revision.quote_reference,
        quotation_revision_number=revision.revision_number,
        currency=revision.currency,
        line_items=deepcopy(revision.line_items),
        production_scope=deepcopy(revision.production_scope),
        production_cost_amount=revision.production_cost_amount,
        standard_production_wait_hours=revision.standard_production_wait_hours,
        net_amount=revision.net_amount,
        tax_rate=revision.tax_rate,
        tax_amount=revision.tax_amount,
        gross_amount=revision.gross_amount,
        acceptance_method=acceptance_method,
        accepted_by_user_id=accepted_by_user_id,
        recorded_by_user_id=actor_user_id,
        external_acceptance_reference=external_reference,
        accepted_at=accepted_at,
    )
    try:
        async with session.begin_nested():
            session.add(terms)
            await session.flush()
    except IntegrityError as exc:
        raise AppError(
            "COMMERCIAL_TERMS_ALREADY_ACCEPTED",
            "This campaign already has immutable accepted commercial terms",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    # D104: the budget covers at least the agreed total (net + VAT, fixed lines included);
    # a budget the advertiser set higher is never shrunk.
    prior_budget = campaign.budget_amount
    if design_change_id is None and (prior_budget is None or prior_budget < terms.gross_amount):
        campaign.budget_amount = terms.gross_amount
        await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="commercial.terms.accepted",
        entity_type="commercial_terms",
        entity_id=str(terms.id),
        metadata={
            "campaign_id": str(terms.campaign_id),
            "quotation_revision_id": str(revision.id),
            "quote_reference": terms.quote_reference,
            "revision_number": terms.quotation_revision_number,
            "acceptance_method": acceptance_method.value,
            "accepted_at": accepted_at.isoformat(),
            "currency": terms.currency,
            "net_amount": f"{terms.net_amount:.2f}",
            "tax_amount": f"{terms.tax_amount:.2f}",
            "gross_amount": f"{terms.gross_amount:.2f}",
            "prior_budget_amount": None if prior_budget is None else f"{prior_budget:.2f}",
        },
    )
    await issue_invoice_on_acceptance(session, terms=terms, settings=settings or get_settings())
    return terms
