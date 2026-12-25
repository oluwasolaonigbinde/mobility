"""Record activity: the typed, allowlisted history of one driver, campaign or company.

REQ-346 round 2 (contract R1, B10). Every department reads it; the full audit
log (``GET /admin/audit-events``) stays Super Admin only. Two rules keep it
safe:

* Only actions in ``ACTIVITY_ACTIONS`` appear, and each returns only the named
  typed fields listed there. Staff-written text (reasons, notes), raw metadata,
  NIN, bank and file detail never leave this module. Reveal and read actions
  (``admin.kyc.nin_read``, ``admin.bank_account.read``, ``stored_file.read``,
  ``admin.fraud_review.route_read`` and the like) are not in the allowlist.
* An event is bound to the record through a verified relationship: a driver's
  events have a resolved target subject row for the driver's login; a
  campaign's or company's events are joined through the audited entity's own
  row (``campaign_id`` or membership), never through a metadata id.
"""

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from fastapi import status
from sqlalchemy import ColumnElement, String, cast, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.models.audit import AuditEvent, AuditEventSubjectResolution
from app.models.billing import (
    BudgetCampaignTransition,
    CampaignFinancialAuthorization,
    CommercialTerms,
    Invoice,
    PaymentReceipt,
    ProductionStart,
    ReceiptAllocation,
    RefundSettlement,
)
from app.models.campaign import Campaign, CampaignCreative, CampaignStatus, CreativeStatus
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.campaign_cancellation import CampaignCancellation
from app.models.campaign_change import CampaignChangeRequest
from app.models.campaign_design_change import CampaignDesignChange
from app.models.campaign_enquiry import CampaignEnquiry
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.driver_application import DriverApplicationStatus
from app.models.kyc import KycReviewReason, VehicleReviewReason
from app.models.organization import AdvertiserOrganization, OrganizationMembership
from app.models.payout import CampaignPayoutRule, CampaignPayoutRuleRevision
from app.models.trip_analytics import FraudFlagStatus
from app.models.user import User, UserRole

RecordType = Literal["driver", "campaign", "company"]
ActorKind = Literal["staff", "driver", "advertiser", "fleet", "system"]

STATUS = "status"  # status_before / status_after
REASON_CODE = "reason_code"
DECISION = "decision"
DOCUMENT_COUNT = "document_count"
VALID_UNTIL = "valid_until"


def _values(enum: type[StrEnum]) -> frozenset[str]:
    return frozenset(member.value for member in enum)


_ANY: frozenset[str] = frozenset()  # a field derived or parsed, not copied as text
_APPLICATION_STATUSES = _values(DriverApplicationStatus)
_PROFILE_STATUSES = _values(DriverOnboardingStatus)
_CAMPAIGN_STATUSES = _values(CampaignStatus)
_CREATIVE_STATUSES = _values(CreativeStatus)
_FRAUD_FLAG_STATUSES = _values(FraudFlagStatus)
_ASSIGNMENT_STATUSES = _values(CampaignAssignmentStatus)
_IDENTITY_REASONS = _values(KycReviewReason)
_CAR_REASONS = _values(VehicleReviewReason)

# The one allowlist: action -> the typed detail fields it may return, each
# status or reason field with the only values it may carry (anything else is
# dropped).
ACTIVITY_ACTIONS: dict[str, dict[str, frozenset[str]]] = {
    # Driver application, identity and car.
    "auth.driver_application.created": {},
    "admin.driver_application.created": {},
    "admin.driver_application.approved": {STATUS: _APPLICATION_STATUSES},
    "admin.driver_application.rejected": {STATUS: _APPLICATION_STATUSES},
    "driver.kyc.submitted": {},
    "driver.kyc.renewal_reuse": {},
    "admin.driver_person_payee.approved": {DECISION: _ANY, REASON_CODE: _IDENTITY_REASONS},
    "admin.driver_person_payee.rejected": {DECISION: _ANY, REASON_CODE: _IDENTITY_REASONS},
    "admin.driver_person_payee.expired": {DECISION: _ANY, REASON_CODE: _IDENTITY_REASONS},
    "driver_application.bank_account.captured": {},
    "admin.bank_account.verified": {},
    "admin.bank_account.payout_verified": {},
    "driver.vehicle_profile.submitted": {},
    "driver.vehicle_evidence.submitted": {},
    "admin.driver_vehicle.approved": {DECISION: _ANY, REASON_CODE: _CAR_REASONS, VALID_UNTIL: _ANY},
    "admin.driver_vehicle.rejected": {DECISION: _ANY, REASON_CODE: _CAR_REASONS},
    "admin.driver_vehicle.expired": {DECISION: _ANY, REASON_CODE: _CAR_REASONS},
    "system.driver_vehicle.expired": {},
    # Driver login and profile.
    "driver_account_setup.sent_on_approval": {},
    "admin.driver_account_setup.initiated": {},
    "auth.driver_account_setup.completed": {},
    "admin.driver_profile.updated": {STATUS: _PROFILE_STATUSES},
    "driver.profile.updated": {},
    "admin.phone_verification.recorded": {},
    "admin.driver_painting.recorded": {},
    "admin.driver.fleet_changed": {},
    "driver.fleet_left": {},
    # Jobs, photos and trips.
    "admin.campaign_assignment.created": {},
    "admin.campaign_assignment.withdrawn": {STATUS: _ASSIGNMENT_STATUSES},
    "admin.campaign_assignment.cancelled": {STATUS: _ASSIGNMENT_STATUSES},
    "driver.campaign_assignment.accepted": {},
    "driver.campaign_assignment.declined": {},
    "driver.campaign_assignment.deactivated": {},
    "driver.campaign_assignment.stopped": {},
    "admin.campaign_assignment.activated": {},
    "system.campaign_assignment.activated": {},
    "installation_evidence.submitted": {DOCUMENT_COUNT: _ANY},
    "installation_evidence.approved": {DECISION: _ANY},
    "installation_evidence.rejected": {DECISION: _ANY},
    "driver.trip.started": {},
    "driver.trip.ended": {},
    "trip.auto_ended": {},
    "admin.fraud_flag.resolved": {STATUS: _FRAUD_FLAG_STATUSES},
    # Campaign.
    "advertiser.campaign.created": {},
    "advertiser.campaign.submitted_for_review": {STATUS: _CAMPAIGN_STATUSES},
    "admin.campaign.approved": {STATUS: _CAMPAIGN_STATUSES},
    "admin.campaign.rejected": {STATUS: _CAMPAIGN_STATUSES},
    "admin.campaign.activated": {STATUS: _CAMPAIGN_STATUSES},
    "system.campaign.activated": {STATUS: _CAMPAIGN_STATUSES},
    "admin.campaign.cancelled": {},
    "advertiser.campaign_creative.created": {},
    "advertiser.campaign_creative.submitted_for_review": {STATUS: _CREATIVE_STATUSES},
    "admin.campaign_creative.approved": {STATUS: _CREATIVE_STATUSES},
    "admin.campaign_creative.rejected": {STATUS: _CREATIVE_STATUSES},
    "advertiser.campaign_change.requested": {},
    "admin.campaign_change.pending_funding": {},
    "admin.campaign_change.rejected": {},
    "campaign.change.applied": {},
    "admin.campaign.free_extension": {},
    "advertiser.campaign_design_change.requested": {},
    "advertiser.campaign_design_change.withdrawn": {},
    "admin.campaign_design_change.closed": {},
    "admin.campaign_design_change.printing_started": {},
    "admin.campaign_design_change.finished": {},
    "admin.campaign_payout_rule.created": {},
    "admin.payout_rule_revision.created": {},
    "billing.financial_authority.recorded": {},
    "billing.production.started": {},
    "billing.budget.paused": {},
    "billing.budget.resumed": {},
    # Advertiser money (REQ-346 round 3): on the company and its campaign.
    "billing.invoice.issued": {},
    "billing.receipt.observed": {},
    "billing.receipt.reversed": {},
    "billing.receipt.not_received": {},
    "billing.refund.recorded": {},
    "billing.credit_settlement.recorded": {},
    # Company.
    "admin.advertiser_organization.created": {},
    "advertiser_organization.created": {},
    "advertiser_company_profile.updated": {},
    "advertiser.login_invite.sent": {},
    "advertiser.login_invite.replaced": {},
    "advertiser.login_invite.completed": {},
    "campaign_enquiry.converted": {},
}

# Audited entity -> (model, its campaign column): how a campaign's events bind.
_CAMPAIGN_ENTITIES: dict[str, tuple[Any, Any]] = {
    "campaign_creative": (CampaignCreative, CampaignCreative.campaign_id),
    "campaign_change_request": (CampaignChangeRequest, CampaignChangeRequest.campaign_id),
    "campaign_design_change": (CampaignDesignChange, CampaignDesignChange.campaign_id),
    "campaign_assignment": (CampaignAssignment, CampaignAssignment.campaign_id),
    "campaign_cancellation": (CampaignCancellation, CampaignCancellation.campaign_id),
    "production_start": (ProductionStart, ProductionStart.campaign_id),
    "budget_campaign_transition": (
        BudgetCampaignTransition,
        BudgetCampaignTransition.campaign_id,
    ),
    "campaign_financial_authorization": (
        CampaignFinancialAuthorization,
        CampaignFinancialAuthorization.campaign_id,
    ),
    "campaign_payout_rule": (CampaignPayoutRule, CampaignPayoutRule.campaign_id),
    "campaign_payout_rule_revision": (
        CampaignPayoutRuleRevision,
        CampaignPayoutRuleRevision.campaign_id,
    ),
    "invoice": (Invoice, Invoice.campaign_id),
    "refund_settlement": (RefundSettlement, RefundSettlement.campaign_id),
}


@dataclass(frozen=True)
class ActivityRow:
    id: UUID
    occurred_at: datetime
    action: str
    actor_kind: ActorKind
    actor_name: str | None
    details: dict[str, Any]
    campaign: dict[str, Any] | None = None


def _not_found() -> AppError:
    return AppError(
        "RECORD_NOT_FOUND",
        "That record was not found",
        status_code=status.HTTP_404_NOT_FOUND,
    )


def _entity_in(entity_type: str, ids) -> ColumnElement[bool]:
    return (AuditEvent.entity_type == entity_type) & AuditEvent.entity_id.in_(ids)


def _receipt_campaigns():
    """(receipt id, campaign id, campaign name): the campaigns a payment was
    allocated to, through its allocations' accepted terms (walk W2)."""
    return (
        select(ReceiptAllocation.receipt_id, Campaign.id, Campaign.name)
        .join(CommercialTerms, CommercialTerms.id == ReceiptAllocation.commercial_terms_id)
        .join(Campaign, Campaign.id == CommercialTerms.campaign_id)
        .distinct()
    )


def _campaign_binding(campaign_ids) -> ColumnElement[bool]:
    """Events on the campaign row, on an entity whose own row names it, or on
    a payment allocated to it."""

    clauses = [
        _entity_in("campaign", select(cast(Campaign.id, String)).where(campaign_ids)),
        _entity_in(
            "payment_receipt",
            select(cast(ReceiptAllocation.receipt_id, String))
            .join(CommercialTerms, CommercialTerms.id == ReceiptAllocation.commercial_terms_id)
            .join(Campaign, Campaign.id == CommercialTerms.campaign_id)
            .where(campaign_ids),
        ),
    ]
    for entity_type, (model, column) in _CAMPAIGN_ENTITIES.items():
        clauses.append(
            _entity_in(
                entity_type,
                select(cast(model.id, String))
                .join(Campaign, Campaign.id == column)
                .where(campaign_ids),
            )
        )
    return or_(*clauses)


async def _binding(
    session: AsyncSession, record_type: RecordType, record_id: UUID
) -> ColumnElement[bool]:
    if record_type == "driver":
        user_id = await session.scalar(
            select(DriverProfile.user_id).where(DriverProfile.id == record_id)
        )
        if user_id is None:
            raise _not_found()
        return exists().where(
            AuditEventSubjectResolution.audit_event_id == AuditEvent.id,
            AuditEventSubjectResolution.role == "target",
            AuditEventSubjectResolution.outcome == "resolved",
            AuditEventSubjectResolution.subject_user_id == user_id,
        )
    if record_type == "campaign":
        if await session.get(Campaign, record_id) is None:
            raise _not_found()
        return _campaign_binding(Campaign.id == record_id)
    if await session.get(AdvertiserOrganization, record_id) is None:
        raise _not_found()
    members = select(cast(OrganizationMembership.user_id, String)).where(
        OrganizationMembership.organization_id == record_id
    )
    return or_(
        (AuditEvent.entity_type == "advertiser_organization")
        & (AuditEvent.entity_id == str(record_id)),
        # A login invite is the company's only when it was sent for this
        # company: a login that later moved keeps its old invites out.
        _entity_in("user", members)
        & (AuditEvent.event_metadata["organization_id"].as_string() == str(record_id)),
        # Its campaigns' events, each bound through the audited row's campaign.
        _campaign_binding(Campaign.organization_id == record_id),
        _entity_in(
            "payment_receipt",
            select(cast(PaymentReceipt.id, String)).where(
                PaymentReceipt.organization_id == record_id
            ),
        ),
        _entity_in(
            "campaign_enquiry",
            select(cast(CampaignEnquiry.id, String)).where(
                CampaignEnquiry.organization_id == record_id
            ),
        ),
    )


def _member(value: object, allowed: frozenset[str]) -> str | None:
    return value if isinstance(value, str) and value in allowed else None


def _datetime(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def activity_details(action: str, metadata: dict[str, Any] | None) -> dict[str, Any]:
    """Only the typed fields the allowlist names for this action; never text."""

    fields = ACTIVITY_ACTIONS.get(action, {})
    data = metadata if isinstance(metadata, dict) else {}
    details: dict[str, Any] = {}
    if (statuses := fields.get(STATUS)) is not None:
        before = _member(data.get("status_before", data.get("from_status")), statuses)
        after = _member(data.get("status_after", data.get("to_status")), statuses)
        if before is not None:
            details["status_before"] = before
        if after is not None:
            details["status_after"] = after
    if (reasons := fields.get(REASON_CODE)) is not None and (
        code := _member(data.get("reason_code"), reasons)
    ) is not None:
        details["reason_code"] = code
    if DECISION in fields:
        # The decision is the allowlisted action's own last word.
        details["decision"] = action.rsplit(".", 1)[-1]
    if DOCUMENT_COUNT in fields and isinstance(views := data.get("views"), list):
        details["document_count"] = len(views)
    if VALID_UNTIL in fields and (valid_until := _datetime(data.get("valid_until"))) is not None:
        details["valid_until"] = valid_until
    return details


def _actor_kind(role: str | None) -> ActorKind:
    if role == UserRole.ADMIN.value:
        return "staff"
    if role == UserRole.DRIVER.value:
        return "driver"
    if role == UserRole.ADVERTISER.value:
        return "advertiser"
    if role == UserRole.FLEET_OWNER.value:
        return "fleet"
    return "system"


async def list_record_activity(
    session: AsyncSession,
    *,
    record_type: RecordType,
    record_id: UUID,
    limit: int,
    offset: int,
) -> tuple[list[ActivityRow], int]:
    binding = await _binding(session, record_type, record_id)
    filters = [AuditEvent.action.in_(sorted(ACTIVITY_ACTIONS)), binding]
    total = await session.scalar(select(func.count()).select_from(AuditEvent).where(*filters))
    result = await session.execute(
        select(
            AuditEvent.id,
            AuditEvent.created_at,
            AuditEvent.action,
            AuditEvent.event_metadata,
            User.role,
            User.full_name,
            AuditEvent.entity_type,
            AuditEvent.entity_id,
        )
        .outerjoin(User, User.id == AuditEvent.actor_user_id)
        .where(*filters)
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
        .limit(limit)
        .offset(offset)
    )
    events = result.all()
    campaigns = await _event_campaigns(
        session, [(row.entity_type, row.entity_id) for row in events]
    )
    if record_type == "campaign":
        # On a campaign's own tab a payment row is about that campaign, also
        # when the payment was split over several of the company's campaigns.
        this = await session.get(Campaign, record_id)
        assert this is not None
        for row in events:
            if row.entity_type == "payment_receipt":
                campaigns[(row.entity_type, row.entity_id)] = {"id": this.id, "name": this.name}
    rows = [
        ActivityRow(
            id=event_id,
            occurred_at=created_at,
            action=action,
            actor_kind=_actor_kind(role),
            # D38: automatic system actions read as Cardvert.
            actor_name=full_name if role is not None else "Cardvert",
            details=activity_details(action, metadata),
            campaign=campaigns.get((entity_type, entity_id)),
        )
        for event_id, created_at, action, metadata, role, full_name, entity_type, entity_id in (
            events
        )
    ]
    return rows, int(total or 0)


async def _payment_campaigns(
    session: AsyncSession, ids: set[UUID]
) -> dict[tuple[str, str], dict[str, Any]]:
    """A payment names its campaign only when all of it went to one campaign."""
    named: dict[str, set[tuple[UUID, str]]] = {}
    query = _receipt_campaigns().where(ReceiptAllocation.receipt_id.in_(ids))
    for receipt_id, campaign_id, name in (await session.execute(query)).tuples():
        named.setdefault(str(receipt_id), set()).add((campaign_id, name))
    found: dict[tuple[str, str], dict[str, Any]] = {}
    for receipt_id, options in named.items():
        if len(options) == 1:
            [(campaign_id, name)] = options
            found[("payment_receipt", receipt_id)] = {"id": campaign_id, "name": name}
    return found


async def _event_campaigns(
    session: AsyncSession, entities: list[tuple[str, str]]
) -> dict[tuple[str, str], dict[str, Any]]:
    """The campaign each event is about, read from the audited row itself
    (an invoice's campaign comes from the invoice), never from metadata."""
    wanted: dict[str, set[UUID]] = {}
    for entity_type, entity_id in entities:
        if entity_type in {"campaign", "payment_receipt"} or entity_type in _CAMPAIGN_ENTITIES:
            try:
                wanted.setdefault(entity_type, set()).add(UUID(entity_id))
            except ValueError:
                continue
    found: dict[tuple[str, str], dict[str, Any]] = {}
    for entity_type, ids in wanted.items():
        if entity_type == "payment_receipt":
            found.update(await _payment_campaigns(session, ids))
            continue
        if entity_type == "campaign":
            query = select(Campaign.id, Campaign.id, Campaign.name).where(Campaign.id.in_(ids))
        else:
            model, column = _CAMPAIGN_ENTITIES[entity_type]
            query = (
                select(model.id, Campaign.id, Campaign.name)
                .join(Campaign, Campaign.id == column)
                .where(model.id.in_(ids))
            )
        for entity_id, campaign_id, name in (await session.execute(query)).tuples():
            found[(entity_type, str(entity_id))] = {"id": campaign_id, "name": name}
    return found
