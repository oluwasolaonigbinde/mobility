"""A new design on a running campaign (D236).

The advertiser asks, Compliance reviews the artwork, Finance prices printing and
fitting, the advertiser accepts and pays in full, Operations starts printing, each car
changes over alone, and Operations finishes the change. One change at a time.

The price is a second quotation with its own terms and invoice, marked with the change,
so it never touches the campaign's funding, budget, driver pay or trips. The design on a
car is the one its latest approved fitting photos show.
"""

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Uuid, and_, case, cast, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.billing import (
    CommercialQuotationRevision,
    CommercialQuoteRequest,
    CommercialTerms,
    Invoice,
    InvoiceStatus,
    QuoteRequestSource,
)
from app.models.campaign import Campaign, CampaignCreative, CreativeStatus
from app.models.campaign_assignment import CampaignAssignment
from app.models.campaign_design_change import CampaignDesignChange
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.models.notification import NotificationType
from app.models.user import User, UserRole
from app.schemas.campaigns import CreativeCreate
from app.schemas.design_changes import DesignChangeCreate, DesignCloseBlock, DesignClosedAs
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.billing.authority import _fully_funded_at
from app.services.billing.common import _campaign
from app.services.billing.queries import (
    _commercial_terms_for_campaign,
    effective_invoice_obligation,
    terms_money_held_clause,
)
from app.services.campaign_lifecycle import OPEN_CAMPAIGN_STATUSES, campaign_display_status
from app.services.campaigns import (
    add_creative,
    clean_creative_file,
    creative_type_for_content_type,
    get_advertiser_campaign,
    get_required_advertiser_context,
    lock_advertiser_campaign_terms,
    production_started,
    send_creative_to_review,
)
from app.services.notifications import (
    create_advertiser_business_notifications,
    create_driver_business_notification,
)
from app.services.offer_eligibility import clean_creative_clause, current_design_clause
from app.services.payout_rule_serialization import acquire_campaign_terms_lock, database_clock


def _refusal(code: str, message: str) -> AppError:
    return AppError(code, message, status_code=status.HTTP_409_CONFLICT)


def _not_found() -> AppError:
    return AppError(
        "DESIGN_CHANGE_NOT_FOUND",
        "This request for a new design was not found",
        status_code=status.HTTP_404_NOT_FOUND,
    )


def car_design() -> ColumnElement[UUID]:
    """The design on the job's car (CampaignAssignment rows): the one its latest approved
    photos show, expired or not, else the one in its offer."""
    photographed = (
        select(InstallationEvidenceSubmission.creative_id)
        .where(
            InstallationEvidenceSubmission.assignment_id == CampaignAssignment.id,
            InstallationEvidenceSubmission.status.in_(("approved", "expired")),
        )
        .order_by(InstallationEvidenceSubmission.revision.desc())
        .limit(1)
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )
    offered = cast(CampaignAssignment.offer_terms["creative"]["id"].as_string(), Uuid)
    return func.coalesce(photographed, offered)


def new_design(column: Any = CampaignDesignChange.creative_id) -> Any:
    """The design replacing the one on the job's car, once its printing has started
    (CampaignAssignment rows)."""
    return (
        select(column)
        .where(
            CampaignDesignChange.replaces_creative_id == car_design(),
            CampaignDesignChange.printing_started_at.is_not(None),
        )
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )


@dataclass(frozen=True)
class JobDesigns:
    """The one replacement rule: fitting photos of a job may show either design."""

    on_car: UUID | None
    new: UUID | None

    def allow(self, creative_id: UUID | None) -> bool:
        return creative_id is not None and creative_id in (self.on_car, self.new)


async def job_designs(session: AsyncSession, assignment_id: UUID) -> JobDesigns:
    """An offer or job that has ended gets no new design."""
    from app.services.work_sources import current_job_or_offer_clause

    replacing = case((current_job_or_offer_clause(), new_design()))
    on_car, new = (
        await session.execute(
            select(car_design(), replacing).where(CampaignAssignment.id == assignment_id)
        )
    ).one()
    return JobDesigns(on_car, new)


async def tell_driver_of_new_design(session: AsyncSession, assignment: CampaignAssignment) -> None:
    """Once per change, if a new design is replacing the one on this job's car."""
    change_id = await session.scalar(
        select(new_design(CampaignDesignChange.id)).where(CampaignAssignment.id == assignment.id)
    )
    if change_id is None:
        return
    await create_driver_business_notification(
        session,
        driver_profile_id=assignment.driver_profile_id,
        type_key=NotificationType.DESIGN_CHANGING,
        event_key=f"design_change:printing:v1:{change_id}:{assignment.id}",
        payload={
            "assignment_id": str(assignment.id),
            "campaign_id": str(assignment.campaign_id),
        },
    )


def _still_on(creative_id: UUID) -> ColumnElement[bool]:
    """Open offers and current jobs whose car wears this design (CampaignAssignment rows)."""
    from app.services.work_sources import current_job_or_offer_clause

    return and_(current_job_or_offer_clause(), car_design() == creative_id)


async def _request_refusal(session: AsyncSession, campaign: Campaign) -> AppError | None:
    """Why the advertiser can't ask for a new design now, if anything."""
    if not await production_started(session, campaign.id):
        return _refusal(
            "DESIGN_CHANGE_BEFORE_PRODUCTION",
            "Production hasn't started, so change the campaign's artwork instead",
        )
    if not await _campaign_running(session, campaign):
        return _refusal("CAMPAIGN_NOT_RUNNING", "This campaign is no longer running")
    if await session.scalar(
        select(CampaignDesignChange.id).where(
            CampaignDesignChange.campaign_id == campaign.id,
            CampaignDesignChange.closed_at.is_(None),
            CampaignDesignChange.finished_at.is_(None),
        )
    ):
        return _refusal(
            "DESIGN_CHANGE_NOT_FINISHED", "Your current design change isn't finished yet."
        )
    return None


async def _campaign_running(session: AsyncSession, campaign: Campaign) -> bool:
    shown = campaign_display_status(
        campaign.status, campaign.end_at, now=await database_clock(session)
    )
    return shown in OPEN_CAMPAIGN_STATUSES


async def design_wont_print(session: AsyncSession, change_id: UUID | None) -> bool:
    """Whether the campaign ended before this new design's printing started."""
    if change_id is None:
        return False
    change = await session.get_one(CampaignDesignChange, change_id)
    if change.printing_started_at is not None:
        return False
    return not await _campaign_running(session, await _campaign(session, change.campaign_id))


async def request_design_change(
    session: AsyncSession, *, user_id: UUID, campaign_id: UUID, payload: DesignChangeCreate
) -> CampaignDesignChange:
    campaign = await lock_advertiser_campaign_terms(
        session, user_id=user_id, campaign_id=campaign_id
    )
    repeated = await session.scalar(
        select(CampaignDesignChange).where(
            CampaignDesignChange.campaign_id == campaign.id,
            CampaignDesignChange.requested_by_user_id == user_id,
            CampaignDesignChange.client_request_id == payload.client_request_id,
        )
    )
    if repeated is not None:
        return repeated
    refusal = await _request_refusal(session, campaign)
    if refusal is not None:
        raise refusal
    replaced = await session.scalar(
        select(CampaignCreative).where(
            CampaignCreative.id == payload.replaces_creative_id,
            CampaignCreative.campaign_id == campaign.id,
            current_design_clause(),
        )
    )
    if replaced is None:
        raise _refusal("DESIGN_NOT_IN_USE", "Choose a design this campaign is using now")
    stored_file = await clean_creative_file(
        session, campaign=campaign, stored_file_id=payload.stored_file_id
    )
    creative = await add_creative(
        session,
        campaign=campaign,
        stored_file=stored_file,
        payload=CreativeCreate.model_validate(
            {
                "name": payload.name,
                "creative_type": creative_type_for_content_type(stored_file.content_type),
                "placement": replaced.placement,
                "stored_file_id": stored_file.id,
            }
        ),
    )
    change = CampaignDesignChange(
        campaign_id=campaign.id,
        requested_by_user_id=user_id,
        client_request_id=payload.client_request_id,
        replaces_creative_id=replaced.id,
        creative_id=creative.id,
    )
    session.add(change)
    await session.flush()
    await _audit(session, change, user_id, "advertiser.campaign_design_change.requested")
    await send_creative_to_review(
        session, user_id=user_id, campaign=campaign, creative=creative, stored_file=stored_file
    )
    return change


async def _audit(
    session: AsyncSession, change: CampaignDesignChange, actor_user_id: UUID, action: str
) -> None:
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=action,
        entity_type="campaign_design_change",
        entity_id=str(change.id),
        metadata={
            "campaign_id": str(change.campaign_id),
            "replaces_creative_id": str(change.replaces_creative_id),
            "creative_id": str(change.creative_id),
        },
    )


async def record_design_review(
    session: AsyncSession,
    *,
    change: CampaignDesignChange,
    campaign: Campaign,
    reviewer_id: UUID,
    rejection_reason: str | None,
) -> None:
    """In the review's own transaction: a design sent back closes its request, and an
    approved one waits for Finance's price."""
    if rejection_reason is not None:
        await _close(
            session,
            change,
            user_id=reviewer_id,
            reason=rejection_reason,
            action="admin.campaign_design_change.closed",
        )
        return
    quote_request = CommercialQuoteRequest(
        campaign_id=campaign.id,
        design_change_id=change.id,
        organization_id=campaign.organization_id,
        source=QuoteRequestSource.IN_PLATFORM,
        requested_by_user_id=change.requested_by_user_id,
    )
    session.add(quote_request)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=reviewer_id,
        action="commercial.quote_request.created",
        entity_type="commercial_quote_request",
        entity_id=str(quote_request.id),
        metadata={"campaign_id": str(campaign.id), "source": quote_request.source},
    )


async def _close(
    session: AsyncSession, change: CampaignDesignChange, *, user_id: UUID, reason: str, action: str
) -> None:
    change.closed_at = await database_clock(session)
    change.closed_by_user_id = user_id
    change.close_reason = reason
    creative = await session.get_one(CampaignCreative, change.creative_id)
    if creative.status != CreativeStatus.REJECTED.value:
        # It will never be printed: out of the review queue, the reports and the pictures.
        creative.status = CreativeStatus.ARCHIVED.value
    await session.flush()
    await _audit(session, change, user_id, action)


async def _locked_change(session: AsyncSession, change_id: UUID) -> CampaignDesignChange:
    """Read again under the campaign's terms lock, which every writer holds."""
    return await session.get_one(
        CampaignDesignChange, change_id, with_for_update=True, populate_existing=True
    )


async def withdraw_design_change(
    session: AsyncSession, *, user_id: UUID, change_id: UUID
) -> CampaignDesignChange:
    organization, _ = await get_required_advertiser_context(session, user_id, require_write=True)
    campaign_id = await session.scalar(
        select(CampaignDesignChange.campaign_id)
        .join(Campaign, Campaign.id == CampaignDesignChange.campaign_id)
        .where(CampaignDesignChange.id == change_id, Campaign.organization_id == organization.id)
    )
    if campaign_id is None:
        raise _not_found()
    await lock_advertiser_campaign_terms(session, user_id=user_id, campaign_id=campaign_id)
    change = await _locked_change(session, change_id)
    if change.closed_at is not None:
        return change
    if await _change_terms(session, change) is not None:
        raise _refusal(
            "DESIGN_CHANGE_ACCEPTED", "You accepted this price, so the request can't be withdrawn"
        )
    await _close(
        session,
        change,
        user_id=user_id,
        reason="Withdrawn by the advertiser",
        action="advertiser.campaign_design_change.withdrawn",
    )
    return change


async def _change_terms(
    session: AsyncSession, change: CampaignDesignChange
) -> CommercialTerms | None:
    return await _commercial_terms_for_campaign(
        session, change.campaign_id, design_change_id=change.id, lock=True
    )


async def _operations_change(
    session: AsyncSession, *, actor_user_id: UUID, change_id: UUID
) -> tuple[Campaign, CampaignDesignChange]:
    campaign_id = await session.scalar(
        select(CampaignDesignChange.campaign_id).where(CampaignDesignChange.id == change_id)
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.CAMPAIGNS_OPERATE)
    if campaign_id is None:
        raise _not_found()
    campaign = await _campaign(session, campaign_id, lock=True)
    return campaign, await _locked_change(session, change_id)


async def close_design_change(
    session: AsyncSession, *, actor_user_id: UUID, change_id: UUID, reason: str
) -> CampaignDesignChange:
    """Before the price is accepted, any time. After it, only while printing hasn't
    started, no money is held and nothing is owed (Finance's credit note)."""
    campaign, change = await _operations_change(
        session, actor_user_id=actor_user_id, change_id=change_id
    )
    if change.closed_at is not None:
        return change
    if change.printing_started_at is not None:
        raise _refusal(
            "DESIGN_CHANGE_PRINTING_STARTED", "Printing has started, so this can't be closed"
        )
    block = await _close_block(session, await _change_terms(session, change))
    if block == "money_held":
        raise _refusal(
            "DESIGN_CHANGE_MONEY_HELD",
            "Money received for this design is still held, so this can't be closed",
        )
    if block == "not_credited":
        raise _refusal(
            "DESIGN_CHANGE_STILL_OWED",
            "The advertiser still owes this price. Finance must credit it to zero first",
        )
    await _close(
        session,
        change,
        user_id=actor_user_id,
        reason=reason,
        action="admin.campaign_design_change.closed",
    )
    await _tell_advertiser(session, campaign, change, NotificationType.DESIGN_REQUEST_CLOSED)
    return change


async def _tell_advertiser(
    session: AsyncSession,
    campaign: Campaign,
    change: CampaignDesignChange,
    type_key: NotificationType,
) -> None:
    await create_advertiser_business_notifications(
        session,
        advertiser_organization_id=campaign.organization_id,
        type_key=type_key,
        event_key=f"design_change:{type_key}:v1:{change.id}",
        payload={"campaign_id": str(campaign.id)},
    )


async def _close_block(
    session: AsyncSession, terms: CommercialTerms | None
) -> DesignCloseBlock | None:
    from app.services.work_sources import to_invoice_clause

    if terms is None:
        return None
    held = select(CommercialTerms.id).where(
        CommercialTerms.id == terms.id, terms_money_held_clause()
    )
    if await session.scalar(held):
        return "money_held"
    # Without an issued invoice there is nothing to credit once none can be issued.
    charged = select(CommercialTerms.id).where(
        CommercialTerms.id == terms.id,
        or_(
            to_invoice_clause(),
            exists().where(
                Invoice.commercial_terms_id == CommercialTerms.id,
                Invoice.status == InvoiceStatus.ISSUED,
            ),
        ),
    )
    if not await session.scalar(charged):
        return None
    owed = await effective_invoice_obligation(session, commercial_terms_id=terms.id)
    return "not_credited" if owed else None


async def _closed_as(session: AsyncSession, change: CampaignDesignChange) -> DesignClosedAs | None:
    if change.closed_at is None:
        return None
    creative = await session.get_one(CampaignCreative, change.creative_id)
    if creative.status == CreativeStatus.REJECTED.value:
        return "sent_back"
    closed_by = await session.get_one(User, change.closed_by_user_id)
    return "withdrawn" if closed_by.role == UserRole.ADVERTISER else "closed_by_terrax"


async def start_design_printing(
    session: AsyncSession, *, actor_user_id: UUID, change_id: UUID
) -> CampaignDesignChange:
    campaign, change = await _operations_change(
        session, actor_user_id=actor_user_id, change_id=change_id
    )
    if change.printing_started_at is not None:
        return change
    if change.closed_at is not None:
        raise _refusal(
            "DESIGN_CHANGE_CLOSED",
            "This request for a new design was closed. A new design needs a new request",
        )
    if not await _campaign_running(session, campaign):
        raise _refusal("CAMPAIGN_NOT_RUNNING", "This campaign is no longer running")
    if not await session.scalar(
        select(exists().where(CampaignCreative.id == change.creative_id, clean_creative_clause()))
    ):
        raise _refusal(
            "DESIGN_NOT_APPROVED",
            "Compliance must approve the new design first, and its file must still be clean",
        )
    terms = await _change_terms(session, change)
    if terms is None or not await _paid(session, terms):
        raise _refusal(
            "DESIGN_CHANGE_NOT_PAID",
            "The full payment for this design isn't in yet. Printing can start once it is",
        )
    change.printing_started_at = await database_clock(session)
    change.printing_started_by_user_id = actor_user_id
    await session.flush()
    await _audit(session, change, actor_user_id, "admin.campaign_design_change.printing_started")
    jobs = await session.scalars(
        select(CampaignAssignment)
        .where(
            CampaignAssignment.campaign_id == campaign.id,
            CampaignAssignment.status != "offered",
            _still_on(change.replaces_creative_id),
        )
        .order_by(CampaignAssignment.id)
    )
    for assignment in jobs.all():
        await tell_driver_of_new_design(session, assignment)
    await _tell_advertiser(session, campaign, change, NotificationType.DESIGN_PRINTING)
    return change


async def _paid(session: AsyncSession, terms: CommercialTerms) -> bool:
    """Something is owed and cleared money covers all of it now."""
    return (
        await effective_invoice_obligation(session, commercial_terms_id=terms.id) > 0
        and await _fully_funded_at(session, terms) is not None
    )


async def finish_design_change(
    session: AsyncSession, *, actor_user_id: UUID, change_id: UUID
) -> CampaignDesignChange:
    _, change = await _operations_change(session, actor_user_id=actor_user_id, change_id=change_id)
    if change.finished_at is not None:
        return change
    if change.printing_started_at is None:
        raise _refusal("DESIGN_CHANGE_NOT_PRINTED", "Printing hasn't started for this design")
    if await _jobs_left(session, change):
        raise _refusal(
            "DESIGN_CHANGE_CARS_LEFT",
            "Some offers or cars are still on the replaced design. Finish once none is left",
        )
    change.finished_at = await database_clock(session)
    change.finished_by_user_id = actor_user_id
    await session.flush()
    await _audit(session, change, actor_user_id, "admin.campaign_design_change.finished")
    return change


async def _jobs_left(session: AsyncSession, change: CampaignDesignChange) -> int:
    return int(
        await session.scalar(
            select(func.count(CampaignAssignment.id)).where(
                CampaignAssignment.campaign_id == change.campaign_id,
                _still_on(change.replaces_creative_id),
            )
        )
        or 0
    )


async def advertiser_design_changes(
    session: AsyncSession, *, user_id: UUID, campaign_id: UUID
) -> tuple[list[dict[str, Any]], list[UUID]]:
    """The campaign's design changes, newest first, and the designs it can ask to
    replace now."""
    campaign = await get_advertiser_campaign(session, user_id=user_id, campaign_id=campaign_id)
    replaceable = (
        list(
            await session.scalars(
                select(CampaignCreative.id)
                .where(CampaignCreative.campaign_id == campaign.id, current_design_clause())
                .order_by(CampaignCreative.created_at, CampaignCreative.id)
            )
        )
        if await _request_refusal(session, campaign) is None
        else []
    )
    return await _campaign_changes(session, campaign.id), replaceable


async def admin_design_changes(session: AsyncSession, campaign_id: UUID) -> list[dict[str, Any]]:
    return await _campaign_changes(session, (await _campaign(session, campaign_id)).id)


async def _campaign_changes(session: AsyncSession, campaign_id: UUID) -> list[dict[str, Any]]:
    changes = await session.scalars(
        select(CampaignDesignChange)
        .where(CampaignDesignChange.campaign_id == campaign_id)
        .order_by(CampaignDesignChange.created_at.desc(), CampaignDesignChange.id)
    )
    return [await design_change_facts(session, change) for change in changes]


async def design_change_facts(
    session: AsyncSession, change: CampaignDesignChange
) -> dict[str, Any]:
    """One change with its price and the step it is at, worked out now."""
    quote_request_id = await session.scalar(
        select(CommercialQuoteRequest.id).where(
            CommercialQuoteRequest.design_change_id == change.id
        )
    )
    quotation = await session.scalar(
        select(CommercialQuotationRevision)
        .where(CommercialQuotationRevision.quote_request_id == quote_request_id)
        .order_by(CommercialQuotationRevision.revision_number.desc())
        .limit(1)
    )
    terms = await _commercial_terms_for_campaign(
        session, change.campaign_id, design_change_id=change.id
    )
    if change.closed_at is not None:
        step = "closed"
    elif change.finished_at is not None:
        step = "finished"
    elif change.printing_started_at is not None:
        step = "changing_cars"
    elif quote_request_id is None:
        step = "in_review"
    elif quotation is None:
        step = "to_price"
    elif terms is None:
        step = "priced"
    else:
        step = "paid" if await _paid(session, terms) else "awaiting_payment"
    return {
        **{column.key: getattr(change, column.key) for column in change.__table__.columns},
        "step": step,
        "quote_request_id": quote_request_id,
        "quotation": quotation,
        "commercial_terms_id": terms.id if terms is not None else None,
        "closed_as": await _closed_as(session, change),
        "close_block": await _close_block(session, terms),
        "jobs_left": await _jobs_left(session, change),
    }
