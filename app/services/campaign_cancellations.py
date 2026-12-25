import hashlib
import json
from datetime import UTC, datetime
from decimal import Decimal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.billing import (
    CampaignLiabilityReservation,
    CommercialTerms,
    PaymentClass,
    ReceiptAllocation,
)
from app.models.campaign import Campaign, CampaignStatus
from app.models.campaign_assignment import (
    CampaignActivationEventType,
    CampaignAssignment,
    CampaignAssignmentStatus,
)
from app.models.campaign_cancellation import (
    CampaignCancellation,
    CampaignCancellationDisposition,
    CampaignCancellationSettlementRevision,
)
from app.schemas.campaign_cancellations import CampaignCancellationCreate
from app.services.assignment_extensions import lock_campaign_drivers
from app.services.audit import create_audit_event
from app.services.billing.authority import reserved_campaign_liability_total
from app.services.billing.queries import _active_cash_allocations, _commercial_terms_for_campaign
from app.services.billing.settlements import _refund_window
from app.services.campaign_assignments import create_activation_event
from app.services.campaign_lifecycle import assignment_window_open, ensure_campaign_not_finished
from app.services.campaigns import production_started
from app.services.payout_rule_serialization import acquire_campaign_terms_lock, database_clock


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _digest(value: object) -> str:
    canonical = json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _error(code: str, message: str, status_code: int = 409) -> AppError:
    return AppError(code, message, status_code=status_code)


async def campaign_financial_cutoff(session: AsyncSession, campaign_id: UUID) -> datetime | None:
    value = await session.scalar(
        select(CampaignCancellation.cutoff_at).where(
            CampaignCancellation.campaign_id == campaign_id
        )
    )
    return _aware(value) if value is not None else None


async def _cash_held_for_terms(
    session: AsyncSession, commercial_terms_id: UUID
) -> tuple[Decimal, list[ReceiptAllocation]]:
    """F1: only confirmed, unreversed receipts count as cash held.

    A refund is recorded only against a reversed receipt, which this basis already
    excludes, so refunds are not subtracted a second time. The allocations are
    returned too, so the snapshot freezes exactly which ones were counted (REQ-325b).
    """
    allocations = await _active_cash_allocations(session, commercial_terms_id)
    return sum((Decimal(item.amount) for item in allocations), Decimal("0.00")), allocations


async def _lock_cancellation_campaign(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    campaign_id: UUID,
    actor_session_version: int,
) -> Campaign:
    from app.services.admin_authorization import require_active_admin

    await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(
        session,
        actor_user_id,
        capability=Capability.CAMPAIGNS_CANCEL,
        share_lock=True,
        expected_session_version=actor_session_version,
    )
    await lock_campaign_drivers(session, campaign_id)
    campaign = await session.scalar(
        select(Campaign)
        .where(Campaign.id == campaign_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if campaign is None:
        raise _error("CAMPAIGN_NOT_FOUND", "Campaign was not found", 404)

    return campaign


def _request_fingerprint(campaign_id, payload):
    return _digest(
        {
            "campaign_id": str(campaign_id),
            "client_request_id": str(payload.client_request_id),
            "reason": payload.reason,
        }
    )


async def _tell_drivers(session: AsyncSession, cancelled: list[CampaignAssignment]) -> None:
    """One notice for each accepted or running job; an open offer just reads as withdrawn."""
    from app.models.notification import NotificationType
    from app.services.notifications import create_driver_business_notification

    for job in cancelled:
        if job.accepted_at is not None:
            await create_driver_business_notification(
                session,
                driver_profile_id=job.driver_profile_id,
                type_key=NotificationType.JOB_CAMPAIGN_CANCELLED,
                event_key=f"assignment:campaign_cancelled:v1:{job.id}",
                payload={"campaign_id": str(job.campaign_id), "assignment_id": str(job.id)},
            )


async def request_campaign_cancellation(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    campaign_id: UUID,
    payload: CampaignCancellationCreate,
    actor_session_version: int,
) -> CampaignCancellation:
    """D7: only Terrax staff cancel a whole campaign, on the advertiser's request."""
    campaign = await _lock_cancellation_campaign(
        session,
        actor_user_id=actor_user_id,
        campaign_id=campaign_id,
        actor_session_version=actor_session_version,
    )
    fingerprint = _request_fingerprint(campaign_id, payload)
    existing = await session.scalar(
        select(CampaignCancellation).where(CampaignCancellation.campaign_id == campaign_id)
    )
    if existing is not None:
        if (
            existing.requested_by_user_id == actor_user_id
            and existing.client_request_id == payload.client_request_id
            and existing.request_fingerprint == fingerprint
        ):
            return existing
        raise _error(
            "CAMPAIGN_CANCELLATION_CONFLICT",
            "This campaign already has a different immutable cancellation",
        )
    if campaign.status not in {
        CampaignStatus.APPROVED.value,
        CampaignStatus.ACTIVE.value,
        CampaignStatus.PAUSED.value,
    }:
        raise _error(
            "CAMPAIGN_CANCELLATION_NOT_AVAILABLE",
            "Only an approved, active or paused campaign can be cancelled",
        )

    now = await database_clock(session)
    ensure_campaign_not_finished(campaign, now=now, action="cancelled")
    terms: CommercialTerms | None = await _commercial_terms_for_campaign(
        session, campaign_id, lock=True
    )
    funding_authorized_at = None
    eligibility_ends_at = None
    production = None
    refundable_amount = Decimal("0.00")
    counted_allocations: list[ReceiptAllocation] = []
    if terms is None:
        disposition = CampaignCancellationDisposition.NO_SETTLEMENT
    elif terms.payment_class == PaymentClass.APPROVED_CORPORATE_CREDIT.value:
        disposition = CampaignCancellationDisposition.CREDIT_SETTLEMENT_DUE
    else:
        funding_authorized_at, eligibility_ends_at, production = await _refund_window(
            session, terms
        )
        remaining_cash, held_allocations = await _cash_held_for_terms(session, terms.id)
        # Q24: the refund window starts at the cash that authorises production
        # (full funding). Before it, no production can have begun and the
        # window has not started, so all cash held is refundable (walk W1).
        window_not_started = funding_authorized_at is None
        if remaining_cash > 0 and (
            window_not_started
            or (eligibility_ends_at is not None and _aware(now) < _aware(eligibility_ends_at))
        ):
            disposition = CampaignCancellationDisposition.CASH_REFUND_DUE
            refundable_amount = remaining_cash
            counted_allocations = held_allocations
        elif remaining_cash == 0 and not await production_started(session, campaign_id):
            # D206: nothing held and no work begun, so nothing is owed; the invoice closes.
            disposition = CampaignCancellationDisposition.NO_SETTLEMENT
        else:
            disposition = CampaignCancellationDisposition.CASH_REFUND_NOT_DUE

    # Read before anything is cancelled: what the campaign's jobs hold now.
    released_liability = await reserved_campaign_liability_total(session, campaign_id=campaign_id)
    reservations = list(
        await session.scalars(
            select(CampaignLiabilityReservation)
            .where(
                CampaignLiabilityReservation.campaign_id == campaign_id,
                CampaignLiabilityReservation.status.in_({"pending_funding", "reserved"}),
            )
            .order_by(CampaignLiabilityReservation.id)
            .with_for_update()
        )
    )
    assignments = list(
        await session.scalars(
            select(CampaignAssignment)
            .where(
                CampaignAssignment.campaign_id == campaign_id,
                CampaignAssignment.status.in_(
                    {
                        CampaignAssignmentStatus.OFFERED.value,
                        CampaignAssignmentStatus.ACCEPTED.value,
                        CampaignAssignmentStatus.ACTIVE.value,
                    }
                ),
                # A job past its own end is finished, not cancelled.
                assignment_window_open(),
            )
            .order_by(CampaignAssignment.id)
            .with_for_update()
        )
    )
    cancellation_id = uuid4()
    prior_status = campaign.status
    cancellation = CampaignCancellation(
        id=cancellation_id,
        campaign_id=campaign.id,
        organization_id=campaign.organization_id,
        requested_by_user_id=actor_user_id,
        client_request_id=payload.client_request_id,
        request_fingerprint=fingerprint,
        reason=payload.reason,
        prior_status=prior_status,
        cutoff_at=now,
        commercial_terms_id=terms.id if terms is not None else None,
        production_start_id=production.id if production is not None else None,
        funding_authorized_at=funding_authorized_at,
        refund_eligibility_ends_at=eligibility_ends_at,
        disposition=disposition.value,
        refundable_amount=refundable_amount,
        currency=campaign.currency,
        released_liability_amount=released_liability,
        cancelled_assignment_count=len(assignments),
    )
    session.add(cancellation)
    await session.flush([cancellation])

    for reservation in reservations:
        reservation.status = "released"
        reservation.released_at = now
        reservation.release_cancellation_id = cancellation.id
    for assignment in assignments:
        previous_status = assignment.status
        assignment.status = CampaignAssignmentStatus.CANCELLED.value
        assignment.cancelled_at = now
        await create_activation_event(
            session,
            assignment=assignment,
            actor_user_id=actor_user_id,
            event_type=CampaignActivationEventType.CANCELLED,
            previous_status=previous_status,
            metadata={
                "reason": payload.reason,
                "campaign_cancellation_id": str(cancellation.id),
                "financial_cutoff_at": _aware(now).isoformat(),
            },
            occurred_at=now,
        )
    campaign.status = CampaignStatus.CANCELLED.value

    snapshot = {
        "campaign_id": str(campaign.id),
        "cancellation_id": str(cancellation.id),
        "cutoff_at": _aware(now).isoformat(),
        "prior_status": prior_status,
        "disposition": disposition.value,
        "refundable_amount": str(refundable_amount),
        # REQ-325b: exactly the allocations summed into refundable_amount.
        "counted_allocations": [
            {
                "allocation_id": str(item.id),
                "receipt_id": str(item.receipt_id),
                "amount": f"{Decimal(item.amount):.2f}",
            }
            for item in counted_allocations
        ],
        "currency": campaign.currency,
        "funding_authorized_at": (
            _aware(funding_authorized_at).isoformat() if funding_authorized_at is not None else None
        ),
        "refund_eligibility_ends_at": (
            _aware(eligibility_ends_at).isoformat() if eligibility_ends_at is not None else None
        ),
        "production_start_id": str(production.id) if production is not None else None,
        "released_liability_amount": str(released_liability),
        "cancelled_assignment_ids": [str(item.id) for item in assignments],
        "reason": payload.reason,
    }
    revision = CampaignCancellationSettlementRevision(
        cancellation_id=cancellation.id,
        campaign_id=campaign.id,
        revision_number=1,
        effective_from=now,
        snapshot=snapshot,
        snapshot_sha256=_digest(snapshot),
    )
    session.add(revision)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.campaign.cancelled",
        entity_type="campaign_cancellation",
        entity_id=str(cancellation.id),
        metadata={
            "campaign_id": str(campaign.id),
            "cutoff_at": _aware(now).isoformat(),
            "disposition": disposition.value,
            "refundable_amount": str(refundable_amount),
            "released_liability_amount": str(released_liability),
            "settlement_revision_id": str(revision.id),
        },
    )
    from app.models.notification import NotificationType
    from app.services.notifications import create_advertiser_business_notifications

    await _tell_drivers(session, assignments)
    await create_advertiser_business_notifications(
        session,
        advertiser_organization_id=campaign.organization_id,
        type_key=NotificationType.CAMPAIGN_CANCELLED,
        event_key=f"campaign:cancelled:v1:{cancellation.id}",
        payload={
            "campaign_id": str(campaign.id),
            "campaign_cancellation_id": str(cancellation.id),
            "disposition": disposition.value,
        },
    )
    await _answer_cancellation_requests(session, cancellation)
    return cancellation


async def _answer_cancellation_requests(session, cancellation):
    """Every open request to cancel this campaign is answered and resolved
    (REQ-346 round 3 A7); a full conversation is resolved without the reply."""
    from app.models.complaint import Complaint, ComplaintStatus
    from app.schemas.complaints import ComplaintCategory
    from app.services.complaints import answer_and_resolve

    requests = await session.scalars(
        select(Complaint.id)
        .where(
            Complaint.campaign_id == cancellation.campaign_id,
            Complaint.category == ComplaintCategory.CAMPAIGN_CANCELLATION.value,
            Complaint.status != ComplaintStatus.RESOLVED.value,
        )
        .order_by(Complaint.id)
    )
    for complaint_id in list(requests):
        await answer_and_resolve(
            session,
            actor_user_id=cancellation.requested_by_user_id,
            complaint_id=complaint_id,
            message="The campaign has been cancelled.",
            client_request_id=uuid5(
                NAMESPACE_URL, f"cardvert:campaign-cancelled:{cancellation.id}"
            ),
        )
