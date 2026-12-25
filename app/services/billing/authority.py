"""Billing: authority domain operations."""

from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID

from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.assignment_extension import AssignmentExtension
from app.models.billing import (
    CampaignFinancialAuthorization,
    CampaignLiabilityReservation,
    CommercialTerms,
    ExpeditedProductionWaiver,
    FinancialAuthorityType,
    FinancialAuthorizationAllocation,
    PaymentClass,
    PaymentReceipt,
    ProductionAuthorityBasis,
    ProductionStart,
    ReceiptAllocation,
)
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.campaign_cancellation import (
    CampaignCancellation,
)
from app.models.payout import AssignmentRuleBinding
from app.models.user import User, UserStatus
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.billing.common import (
    EXPEDITED_WAIVER_WORDING,
    EXPEDITED_WAIVER_WORDING_HASH,
    EXPEDITED_WAIVER_WORDING_VERSION,
    LIABILITY_FORMULA_VERSION,
    _aware_utc,
    _campaign,
    _money,
    _stored_aware_utc,
)
from app.services.billing.queries import (
    _active_cash_allocations,
    _active_receipt_predicate,
    _commercial_terms_for_campaign,
    effective_invoice_obligation,
)
from app.services.campaigns import get_required_advertiser_context, production_started
from app.services.payout_eligibility import lagos_week_utc_range, lagos_weeks, weeks_added
from app.services.payout_rule_serialization import acquire_campaign_terms_lock, database_clock


async def effective_financial_authorization(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    effective_at: datetime | None = None,
) -> CampaignFinancialAuthorization | None:
    at = effective_at or await database_clock(session)
    return await session.scalar(
        select(CampaignFinancialAuthorization)
        .where(
            CampaignFinancialAuthorization.campaign_id == campaign_id,
            CampaignFinancialAuthorization.effective_from <= at,
        )
        .order_by(
            CampaignFinancialAuthorization.effective_from.desc(),
            CampaignFinancialAuthorization.revision_number.desc(),
        )
        .limit(1)
    )


async def _latest_financial_authorization(
    session: AsyncSession, campaign_id: UUID
) -> CampaignFinancialAuthorization | None:
    return await session.scalar(
        select(CampaignFinancialAuthorization)
        .where(CampaignFinancialAuthorization.campaign_id == campaign_id)
        .order_by(CampaignFinancialAuthorization.revision_number.desc())
        .limit(1)
        .with_for_update()
    )


async def _append_financial_authorization(  # noqa: C901
    session: AsyncSession,
    *,
    campaign_id: UUID,
    actor_user_id: UUID,
    authority_type: FinancialAuthorityType,
    authorized_amount: Decimal,
    max_driver_liability: Decimal,
    reason: str,
    cash_allocations: list[ReceiptAllocation] | None = None,
    credit_due_at: datetime | None = None,
    credit_approved_by_user_id: UUID | None = None,
    credit_terms: dict | None = None,
) -> CampaignFinancialAuthorization:
    await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.FUNDING_APPROVE)
    from app.services.assignment_extensions import lock_campaign_jobs

    # The funding may apply an extension, which carries these jobs on.
    await lock_campaign_jobs(session, campaign_id)
    campaign = await _campaign(session, campaign_id, lock=True)
    terms = await _commercial_terms_for_campaign(session, campaign_id)
    if terms is None:
        raise AppError(
            "COMMERCIAL_TERMS_REQUIRED",
            "Accepted commercial terms are required before financial authorization",
            status_code=status.HTTP_409_CONFLICT,
        )
    if terms.currency != campaign.currency:
        raise AppError(
            "FINANCIAL_AUTHORITY_CURRENCY_MISMATCH",
            "Campaign and accepted commercial terms currency must match",
            status_code=status.HTTP_409_CONFLICT,
        )
    terms = await _commercial_terms_for_campaign(session, campaign_id, lock=True)
    if terms is None:
        raise AppError(
            "COMMERCIAL_TERMS_REQUIRED",
            "Accepted commercial terms are required before financial authorization",
            status_code=status.HTTP_409_CONFLICT,
        )
    if authority_type == FinancialAuthorityType.PREPAID_CASH:
        current_allocations = await _active_cash_allocations(session, terms.id)
        authorized_amount = sum(
            (Decimal(row.amount) for row in current_allocations), Decimal("0.00")
        )
        cash_allocations = current_allocations
    normalized_reason = reason.strip()
    if not normalized_reason:
        raise AppError(
            "FINANCIAL_AUTHORITY_REASON_REQUIRED",
            "A financial authorization reason is required",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if authorized_amount <= 0 or max_driver_liability <= 0:
        raise AppError(
            "INVALID_FINANCIAL_AUTHORITY_AMOUNT",
            "Authorized amount and maximum driver liability must be positive",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if max_driver_liability > authorized_amount:
        raise AppError(
            "DRIVER_LIABILITY_EXCEEDS_AUTHORITY",
            "Maximum driver liability cannot exceed financial authority",
            status_code=status.HTTP_409_CONFLICT,
        )
    latest = await _latest_financial_authorization(session, campaign_id)
    if latest is not None and (
        authorized_amount < await _previous_authority_amount(session, latest, cash_allocations)
        or max_driver_liability < Decimal(latest.max_driver_liability)
    ):
        raise AppError(
            "FINANCIAL_AUTHORITY_REDUCTION_REQUIRES_GOVERNANCE",
            "Package 3 permits funded expansions only; reductions require governed revision",
            status_code=status.HTTP_409_CONFLICT,
        )
    normalized_credit_terms = deepcopy(credit_terms) if credit_terms is not None else None
    if latest is not None and all(
        (
            latest.authority_type == authority_type,
            Decimal(latest.authorized_amount) == authorized_amount,
            Decimal(latest.max_driver_liability) == max_driver_liability,
            latest.credit_due_at == credit_due_at,
            latest.credit_approved_by_user_id == credit_approved_by_user_id,
            latest.credit_terms == normalized_credit_terms,
            await _same_cash_sources(session, latest, cash_allocations),
        )
    ):
        await _apply_waiting_changes(session, latest, campaign, actor_user_id)
        return latest
    if latest is not None and max_driver_liability < await reserved_campaign_liability_total(
        session, campaign_id=campaign_id
    ):
        # A replacement never covers less driver pay than the campaign holds
        # now (its jobs and trips as they stand, under the terms lock), even
        # when that has grown past the earlier approved limit.
        raise AppError(
            "FINANCIAL_AUTHORITY_REDUCTION_REQUIRES_GOVERNANCE",
            "Package 3 permits funded expansions only; reductions require governed revision",
            status_code=status.HTTP_409_CONFLICT,
        )
    now = await database_clock(session)
    authorization = CampaignFinancialAuthorization(
        campaign_id=campaign_id,
        commercial_terms_id=terms.id,
        revision_number=1 if latest is None else latest.revision_number + 1,
        authority_type=authority_type,
        currency=terms.currency,
        authorized_amount=authorized_amount,
        funded_cash_amount=(
            authorized_amount
            if authority_type == FinancialAuthorityType.PREPAID_CASH
            else Decimal("0.00")
        ),
        max_driver_liability=max_driver_liability,
        credit_limit=(
            authorized_amount if authority_type == FinancialAuthorityType.APPROVED_CREDIT else None
        ),
        credit_due_at=credit_due_at,
        credit_approved_by_user_id=credit_approved_by_user_id,
        credit_terms=normalized_credit_terms,
        effective_from=now,
        created_by_user_id=actor_user_id,
        reason=normalized_reason,
        created_at=now,
    )
    session.add(authorization)
    await session.flush()
    for allocation in cash_allocations or []:
        session.add(
            FinancialAuthorizationAllocation(
                authorization_id=authorization.id,
                receipt_allocation_id=allocation.id,
                amount=allocation.amount,
            )
        )
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="billing.financial_authority.recorded",
        entity_type="campaign_financial_authorization",
        entity_id=str(authorization.id),
        metadata={
            "campaign_id": str(campaign_id),
            "revision_number": authorization.revision_number,
            "authority_type": authority_type.value,
            "authorized_amount": f"{authorized_amount:.2f}",
            "max_driver_liability": f"{max_driver_liability:.2f}",
            "currency": terms.currency,
        },
    )
    await _apply_waiting_changes(session, authorization, campaign, actor_user_id)
    return authorization


FUNDING_CHANGES_KEY = "funding_change_outcomes"


async def _apply_waiting_changes(
    session: AsyncSession,
    authorization: CampaignFinancialAuthorization,
    campaign: Campaign,
    actor_user_id: UUID,
) -> None:
    """Apply the changes the funding now covers; the outcome (applied and
    rejected change ids) is kept for the response in `session.info`."""
    from app.services.campaign_changes import apply_waiting_changes

    applied, rejected = await apply_waiting_changes(
        session, campaign=campaign, actor_user_id=actor_user_id
    )
    session.info.setdefault(FUNDING_CHANGES_KEY, {})[authorization.id] = (applied, rejected)


def funding_change_outcome(
    session: AsyncSession, authorization: CampaignFinancialAuthorization
) -> tuple[list[UUID], list[UUID]]:
    return session.info.get(FUNDING_CHANGES_KEY, {}).get(authorization.id, ([], []))


async def _previous_authority_amount(
    session: AsyncSession,
    latest: CampaignFinancialAuthorization,
    cash_allocations: list[ReceiptAllocation] | None,
) -> Decimal:
    """What a new authority may not drop below. A prepaid authority stands on
    its payment allocations: one whose payment was reversed no longer
    supports it, so replacement cash is compared with the allocations still
    active behind it, not its old face amount (REQ-346 round 3 A13(8)). The
    driver-liability guards still keep funding above the earlier approved limit
    and above the driver pay the campaign holds now."""
    if (
        cash_allocations is None
        or latest.authority_type != FinancialAuthorityType.PREPAID_CASH.value
    ):
        return Decimal(latest.authorized_amount)
    covered = set(
        await session.scalars(
            select(FinancialAuthorizationAllocation.receipt_allocation_id).where(
                FinancialAuthorizationAllocation.authorization_id == latest.id
            )
        )
    )
    return sum(
        (Decimal(row.amount) for row in cash_allocations if row.id in covered), Decimal("0.00")
    )


async def _same_cash_sources(
    session: AsyncSession,
    authorization: CampaignFinancialAuthorization,
    cash_allocations: list[ReceiptAllocation] | None,
) -> bool:
    """A prepaid authority covers exactly these payment allocations: cash that
    replaced a reversed payment needs a new approval even when the amount is
    the same (REQ-346 round 3 A13(8))."""
    if cash_allocations is None:
        return True
    covered = set(
        await session.scalars(
            select(FinancialAuthorizationAllocation.receipt_allocation_id).where(
                FinancialAuthorizationAllocation.authorization_id == authorization.id
            )
        )
    )
    return covered == {allocation.id for allocation in cash_allocations}


async def record_prepaid_cash_authorization(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    actor_user_id: UUID,
    max_driver_liability: Decimal | str,
    reason: str,
) -> CampaignFinancialAuthorization:
    if await session.scalar(select(Campaign.id).where(Campaign.id == campaign_id)) is None:
        raise AppError("CAMPAIGN_NOT_FOUND", "Campaign was not found", status_code=404)
    terms = await _commercial_terms_for_campaign(session, campaign_id)
    if terms is None:
        raise AppError(
            "COMMERCIAL_TERMS_REQUIRED", "Accepted commercial terms are required", status_code=409
        )
    if terms.payment_class != PaymentClass.STANDARD_PREPAID:
        raise AppError(
            "PREPAID_AUTHORITY_NOT_PERMITTED",
            "The accepted terms do not permit prepaid-cash authority",
            status_code=status.HTTP_409_CONFLICT,
        )
    allocations = await _active_cash_allocations(session, terms.id)
    funded = sum((Decimal(row.amount) for row in allocations), Decimal("0.00"))
    if funded <= 0:
        raise AppError(
            "CONFIRMED_FUNDING_REQUIRED",
            "Confirmed active allocations are required for prepaid authority",
            status_code=status.HTTP_409_CONFLICT,
        )
    liability = _money(max_driver_liability, "max_driver_liability")
    return await _append_financial_authorization(
        session,
        campaign_id=campaign_id,
        actor_user_id=actor_user_id,
        authority_type=FinancialAuthorityType.PREPAID_CASH,
        authorized_amount=funded,
        max_driver_liability=liability,
        reason=reason,
        cash_allocations=allocations,
    )


async def record_approved_credit_authorization(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    actor_user_id: UUID,
    credit_limit: Decimal | str,
    max_driver_liability: Decimal | str,
    due_at: datetime,
    credit_terms: dict,
    reason: str,
) -> CampaignFinancialAuthorization:
    await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.FUNDING_APPROVE)
    terms = await _commercial_terms_for_campaign(session, campaign_id)
    if terms is None or terms.payment_class != PaymentClass.APPROVED_CORPORATE_CREDIT:
        raise AppError(
            "APPROVED_CREDIT_TERMS_REQUIRED",
            "Accepted approved-corporate-credit terms are required",
            status_code=status.HTTP_409_CONFLICT,
        )
    normalized_due_at = _aware_utc(due_at)
    now = await database_clock(session)
    if normalized_due_at <= now or not isinstance(credit_terms, dict) or not credit_terms:
        raise AppError(
            "INVALID_CREDIT_APPROVAL",
            "Credit approval requires a future due date and a non-empty terms snapshot",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return await _append_financial_authorization(
        session,
        campaign_id=campaign_id,
        actor_user_id=actor_user_id,
        authority_type=FinancialAuthorityType.APPROVED_CREDIT,
        authorized_amount=_money(credit_limit, "credit_limit"),
        max_driver_liability=_money(max_driver_liability, "max_driver_liability"),
        reason=reason,
        credit_due_at=normalized_due_at,
        credit_approved_by_user_id=actor_user_id,
        credit_terms=credit_terms,
    )


async def _credit_in_force(
    session: AsyncSession,
    authorization: CampaignFinancialAuthorization,
    *,
    at: datetime,
    terms: CommercialTerms | None = None,
) -> bool:
    """D207: approved credit covers new work until its due date, and after it while
    the invoice is paid in full (the SQL twin is `work_sources._paid_in_full`)."""
    due_at = authorization.credit_due_at
    if due_at is not None and _stored_aware_utc(due_at) > at:
        return True
    if terms is None:
        terms = await _commercial_terms_for_campaign(session, authorization.campaign_id)
    return terms is not None and await _fully_funded_at(session, terms) is not None


async def _authorization_usable_liability(
    session: AsyncSession,
    authorization: CampaignFinancialAuthorization,
    *,
    effective_at: datetime | None = None,
) -> Decimal:
    if authorization.authority_type == FinancialAuthorityType.APPROVED_CREDIT:
        at = effective_at or await database_clock(session)
        if not await _credit_in_force(session, authorization, at=at):
            return Decimal("0.00")
    if authorization.authority_type != FinancialAuthorityType.PREPAID_CASH:
        return Decimal(authorization.max_driver_liability)
    receipt = PaymentReceipt.__table__.alias("active_authority_receipt")
    confirmed, not_reversed = _active_receipt_predicate(receipt)
    active_sources = await session.scalar(
        select(func.coalesce(func.sum(FinancialAuthorizationAllocation.amount), 0))
        .join(
            ReceiptAllocation,
            ReceiptAllocation.id == FinancialAuthorizationAllocation.receipt_allocation_id,
        )
        .join(receipt, receipt.c.id == ReceiptAllocation.receipt_id)
        .where(
            FinancialAuthorizationAllocation.authorization_id == authorization.id,
            confirmed,
            not_reversed,
        )
    )
    return min(Decimal(authorization.max_driver_liability), Decimal(active_sources or 0))


async def reserved_campaign_liability_total(
    session: AsyncSession,
    *,
    campaign_id: UUID,
) -> Decimal:
    cancelled = await session.scalar(
        select(CampaignCancellation.id).where(CampaignCancellation.campaign_id == campaign_id)
    )
    if cancelled is not None:
        return Decimal("0.00")

    return await _job_reservations_total(session, campaign_id=campaign_id)


async def available_driver_pay(
    session: AsyncSession, *, campaign_id: UUID, effective_at: datetime
) -> tuple[CampaignFinancialAuthorization | None, Decimal]:
    """The approval in force and the driver pay it still leaves after what the jobs hold;
    below zero when they hold more than it covers."""
    authorization = await effective_financial_authorization(
        session, campaign_id=campaign_id, effective_at=effective_at
    )
    usable = (
        await _authorization_usable_liability(session, authorization, effective_at=effective_at)
        if authorization is not None
        else Decimal("0.00")
    )
    held = await reserved_campaign_liability_total(session, campaign_id=campaign_id)
    return authorization, usable - held


async def _job_reservations_total(session: AsyncSession, *, campaign_id: UUID) -> Decimal:
    """Each job's hold: its reservation and the weeks each extension added (an accepted
    job may have only the second). A live job counts in full. A cancelled job
    counts in full while any of its trips is open or not yet settled; after
    that, as the sum over its trips of each trip's net earnings floored at
    zero (voided entries excluded, corrections included), capped at its
    hold (REQ-346 round 3 A6, A13(6)). A trip is settled once its
    pay is posted to the ledger, or once it has a definitive zero-pay
    calculation; a positive calculation not yet posted, or an
    insufficient-data or blocked one, keeps the job in full. No row changes:
    a later correction moves the figure."""
    from app.models.payout import (
        EarningsLedgerEntry,
        EarningsLedgerEntryStatus,
        EarningsLedgerEntryType,
        PayoutCalculation,
        PayoutCalculationStatus,
    )
    from app.models.trip import TripSession, TripSessionStatus
    from app.services.payouts.common import signed_ledger_amount_expression

    started = (
        select(func.coalesce(func.sum(CampaignLiabilityReservation.reserved_amount), 0))
        .where(
            CampaignLiabilityReservation.assignment_id == CampaignAssignment.id,
            CampaignLiabilityReservation.status == "reserved",
        )
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )
    carried_on = (
        select(func.coalesce(func.sum(AssignmentExtension.held_amount), 0))
        .where(AssignmentExtension.assignment_id == CampaignAssignment.id)
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )
    held = started + carried_on
    reserved = (
        await session.execute(
            select(CampaignAssignment.id, CampaignAssignment.status, held).where(
                CampaignAssignment.campaign_id == campaign_id, held > 0
            )
        )
    ).all()
    total = Decimal("0.00")
    cancelled: dict[UUID, Decimal] = {}
    for assignment_id, assignment_status, amount in reserved:
        if assignment_status == CampaignAssignmentStatus.CANCELLED.value:
            cancelled[assignment_id] = Decimal(amount)
        else:
            total += Decimal(amount)
    if not cancelled:
        return total
    posted = exists().where(
        EarningsLedgerEntry.trip_session_id == TripSession.id,
        EarningsLedgerEntry.entry_type == EarningsLedgerEntryType.TRIP_PAYOUT.value,
    )
    zero_pay = exists().where(
        PayoutCalculation.trip_session_id == TripSession.id,
        PayoutCalculation.status == PayoutCalculationStatus.CALCULATED.value,
        PayoutCalculation.final_payout <= 0,
    )
    priced = or_(posted, zero_pay)
    unsettled = set(
        await session.scalars(
            select(TripSession.assignment_id).where(
                TripSession.assignment_id.in_(cancelled),
                or_(TripSession.status != TripSessionStatus.SEALED.value, ~priced),
            )
        )
    )
    per_trip = (
        select(
            TripSession.assignment_id.label("assignment_id"),
            func.greatest(func.coalesce(func.sum(signed_ledger_amount_expression()), 0), 0).label(
                "earned"
            ),
        )
        .join(EarningsLedgerEntry, EarningsLedgerEntry.trip_session_id == TripSession.id)
        .where(
            TripSession.assignment_id.in_(set(cancelled) - unsettled),
            EarningsLedgerEntry.status != EarningsLedgerEntryStatus.VOIDED.value,
        )
        .group_by(TripSession.assignment_id, TripSession.id)
        .subquery()
    )
    earned = dict(
        (
            await session.execute(
                select(per_trip.c.assignment_id, func.sum(per_trip.c.earned)).group_by(
                    per_trip.c.assignment_id
                )
            )
        )
        .tuples()
        .all()
    )
    for assignment_id, amount in cancelled.items():
        if assignment_id in unsettled:
            total += amount
        else:
            total += min(amount, Decimal(earned.get(assignment_id) or 0))
    return total


@dataclass(frozen=True)
class AssignmentLiabilityCalculation:
    binding: AssignmentRuleBinding
    authorization: CampaignFinancialAuthorization | None
    covered_weeks: int
    requested: Decimal
    now: datetime
    can_reserve: bool


async def _assignment_liability_calculation(
    session: AsyncSession,
    assignment: CampaignAssignment,
    existing: CampaignLiabilityReservation | None,
) -> AssignmentLiabilityCalculation:
    """What starting the job holds; a request already made keeps its own amount."""
    if (
        await session.scalar(
            select(CampaignCancellation.id).where(
                CampaignCancellation.campaign_id == assignment.campaign_id
            )
        )
        is not None
    ):
        raise AppError(
            "CAMPAIGN_FINANCIAL_CUTOFF",
            "Cancelled campaign liability cannot be reserved",
            status_code=status.HTTP_409_CONFLICT,
        )
    binding = await session.scalar(
        select(AssignmentRuleBinding).where(AssignmentRuleBinding.assignment_id == assignment.id)
    )
    if (
        binding is None
        or binding.campaign_window_start_at is None
        or binding.campaign_window_end_at is None
    ):
        raise AppError(
            "FROZEN_PAYOUT_BINDING_REQUIRED",
            "A frozen weekly amount is required before reserving liability",
            status_code=status.HTTP_409_CONFLICT,
        )
    now = await database_clock(session)
    if existing is not None:
        covered_weeks, requested = existing.covered_weeks, Decimal(existing.requested_amount)
    else:
        # The whole week the job starts in, even when its accepted end fell earlier in
        # it, and on to that end: the weeks after that are held by its extensions.
        starts = max(_aware_utc(binding.campaign_window_start_at), now)
        first_week, _ = lagos_week_utc_range(lagos_weeks(starts, starts)[0])
        covered_weeks = weeks_added(first_week, binding.campaign_window_end_at)
        requested = binding.weekly_amount_naira * covered_weeks
    authorization, available = await available_driver_pay(
        session, campaign_id=assignment.campaign_id, effective_at=now
    )
    can_reserve = authorization is not None and available >= requested
    return AssignmentLiabilityCalculation(
        binding, authorization, covered_weeks, requested, now, can_reserve
    )


@dataclass(frozen=True)
class AssignmentLiabilityReadiness:
    eligible: bool
    existing_reservation_id: UUID | None
    reason: str | None


async def assignment_liability_readiness(
    session: AsyncSession, *, assignment_id: UUID
) -> AssignmentLiabilityReadiness:
    assignment = await session.get(CampaignAssignment, assignment_id)
    if assignment is None:
        raise AppError("ASSIGNMENT_NOT_FOUND", "Assignment was not found", status_code=404)
    existing = await session.scalar(
        select(CampaignLiabilityReservation).where(
            CampaignLiabilityReservation.assignment_id == assignment_id
        )
    )
    try:
        calculation = await _assignment_liability_calculation(session, assignment, existing)
        if existing is not None and existing.status == "released":
            return AssignmentLiabilityReadiness(False, existing.id, "Liability was released")
        already_reserved = existing is not None and existing.status == "reserved"
        if not already_reserved and not calculation.can_reserve:
            return AssignmentLiabilityReadiness(
                False,
                existing.id if existing else None,
                "Current funding cannot cover the assignment",
            )
        authorization = await assert_campaign_production_authorized(
            session, campaign_id=assignment.campaign_id
        )
        await _assert_authorization_covers_liability(
            session,
            authorization,
            campaign_id=assignment.campaign_id,
            additional=Decimal("0.00") if already_reserved else calculation.requested,
        )
    except AppError as error:
        return AssignmentLiabilityReadiness(False, existing.id if existing else None, error.message)
    return AssignmentLiabilityReadiness(True, existing.id if existing else None, None)


async def _check_reservation_actor(
    session: AsyncSession,
    actor_user_id: UUID | None,
    *,
    require_admin: bool,
    system_start: bool,
) -> bool:
    """Validate who reserves; returns whether a staff capability recheck follows."""
    if system_start:
        if actor_user_id is not None:
            raise ValueError("The automatic start has no actor")
        return False
    if actor_user_id is None:
        raise ValueError("A reservation needs an actor")
    if not require_admin:
        actor = await session.get(User, actor_user_id)
        if actor is None or actor.status != UserStatus.ACTIVE:
            raise AppError(
                "ACTIVE_ACTOR_REQUIRED",
                "An active user is required to reserve assignment liability",
                status_code=status.HTTP_403_FORBIDDEN,
            )
    return require_admin


async def reserve_assignment_liability(
    session: AsyncSession,
    *,
    assignment_id: UUID,
    actor_user_id: UUID | None,
    capability: Capability = Capability.ASSIGNMENTS_MANAGE,
    require_admin: bool = True,
    system_start: bool = False,
) -> CampaignLiabilityReservation:
    """Reserve a job's liability. `system_start` is the automatic job start
    (no actor): the same reservation, recorded with no staff actor."""
    require_admin = await _check_reservation_actor(
        session, actor_user_id, require_admin=require_admin, system_start=system_start
    )
    campaign_id = await session.scalar(
        select(CampaignAssignment.campaign_id).where(CampaignAssignment.id == assignment_id)
    )
    if campaign_id is not None:
        await acquire_campaign_terms_lock(session, campaign_id)
    if require_admin:
        assert actor_user_id is not None
        await require_active_admin(session, actor_user_id, capability=capability)
    assignment = await session.get(CampaignAssignment, assignment_id)
    if assignment is None:
        raise AppError("ASSIGNMENT_NOT_FOUND", "Assignment was not found", status_code=404)
    assert campaign_id == assignment.campaign_id
    await _campaign(session, assignment.campaign_id, lock=True)
    assignment = await session.scalar(
        select(CampaignAssignment).where(CampaignAssignment.id == assignment_id).with_for_update()
    )
    if assignment is None:
        raise AppError("ASSIGNMENT_NOT_FOUND", "Assignment was not found", status_code=404)
    existing = await session.scalar(
        select(CampaignLiabilityReservation)
        .where(CampaignLiabilityReservation.assignment_id == assignment.id)
        .with_for_update()
    )
    calculation = await _assignment_liability_calculation(session, assignment, existing)
    binding, authorization = calculation.binding, calculation.authorization
    authorization_id = authorization.id if authorization is not None else None
    requested, now, can_reserve = calculation.requested, calculation.now, calculation.can_reserve
    if existing is None:
        existing = CampaignLiabilityReservation(
            campaign_id=assignment.campaign_id,
            assignment_id=assignment.id,
            assignment_rule_binding_id=binding.id,
            authorization_id=authorization_id if can_reserve else None,
            status="reserved" if can_reserve else "pending_funding",
            covered_weeks=calculation.covered_weeks,
            weekly_amount=binding.weekly_amount_naira,
            requested_amount=requested,
            reserved_amount=requested if can_reserve else None,
            requested_at=now,
            reserved_at=now if can_reserve else None,
            formula_version=LIABILITY_FORMULA_VERSION,
        )
        session.add(existing)
    elif existing.status == "pending_funding" and can_reserve:
        existing.authorization_id = authorization_id
        existing.status = "reserved"
        existing.reserved_amount = requested
        existing.reserved_at = now
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="billing.liability_reservation.recorded",
        entity_type="campaign_liability_reservation",
        entity_id=str(existing.id),
        metadata={
            "campaign_id": str(assignment.campaign_id),
            "assignment_id": str(assignment.id),
            "status": existing.status,
            "requested_amount": f"{requested:.2f}",
            "formula_version": existing.formula_version,
        },
    )
    return existing


async def record_expedited_production_waiver(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    actor_user_id: UUID,
    wording_version: str,
    accepted_wording: str,
    accepted_wording_hash: str,
) -> ExpeditedProductionWaiver:
    organization, _ = await get_required_advertiser_context(
        session, actor_user_id, require_write=True
    )
    await acquire_campaign_terms_lock(session, campaign_id)
    campaign = await _campaign(session, campaign_id, lock=True)
    if campaign.organization_id != organization.id:
        raise AppError("CAMPAIGN_NOT_FOUND", "Campaign was not found", status_code=404)
    terms = await _commercial_terms_for_campaign(session, campaign_id, lock=True)
    if terms is None or not wording_version or not accepted_wording or not accepted_wording_hash:
        raise AppError(
            "EXPEDITED_WAIVER_EVIDENCE_REQUIRED",
            "Accepted terms, wording version, wording and wording hash are required",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if (
        wording_version != EXPEDITED_WAIVER_WORDING_VERSION
        or accepted_wording != EXPEDITED_WAIVER_WORDING
        or accepted_wording_hash != EXPEDITED_WAIVER_WORDING_HASH
    ):
        raise AppError(
            "EXPEDITED_WAIVER_COPY_MISMATCH",
            "The expedited-production waiver copy is not the approved canonical version",
            status_code=status.HTTP_409_CONFLICT,
        )
    existing = await session.scalar(
        select(ExpeditedProductionWaiver).where(
            ExpeditedProductionWaiver.campaign_id == campaign_id
        )
    )
    if existing is not None:
        if (
            existing.accepted_by_user_id == actor_user_id
            and existing.commercial_terms_id == terms.id
            and existing.wording_version == EXPEDITED_WAIVER_WORDING_VERSION
            and existing.accepted_wording_hash == EXPEDITED_WAIVER_WORDING_HASH
        ):
            return existing
        raise AppError(
            "EXPEDITED_WAIVER_IMMUTABLE",
            "An immutable expedited-production waiver already exists",
            status_code=status.HTTP_409_CONFLICT,
        )
    now = await database_clock(session)
    waiver = ExpeditedProductionWaiver(
        campaign_id=campaign_id,
        commercial_terms_id=terms.id,
        requested_by_user_id=actor_user_id,
        requested_at=now,
        accepted_by_user_id=actor_user_id,
        accepted_at=now,
        wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
        accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
    )
    session.add(waiver)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="billing.expedited_waiver.accepted",
        entity_type="expedited_production_waiver",
        entity_id=str(waiver.id),
        metadata={
            "campaign_id": str(campaign_id),
            "wording_version": EXPEDITED_WAIVER_WORDING_VERSION,
            "accepted_wording_hash": EXPEDITED_WAIVER_WORDING_HASH,
        },
    )
    return waiver


async def _fully_funded_at(session: AsyncSession, terms: CommercialTerms) -> datetime | None:
    obligation = await effective_invoice_obligation(session, commercial_terms_id=terms.id)
    if obligation == 0:
        return await database_clock(session)
    cumulative = Decimal("0.00")
    for allocation in await _active_cash_allocations(session, terms.id):
        cumulative += Decimal(allocation.amount)
        if cumulative >= obligation:
            return allocation.allocated_at
    return None


ProductionBlock = Literal["payment", "credit", "cancellation_window", "not_started"]


@dataclass(frozen=True)
class ProductionAuthority:
    checked_at: datetime
    authorization: CampaignFinancialAuthorization
    basis: ProductionAuthorityBasis
    fully_funded_at: datetime | None = None
    waiver: ExpeditedProductionWaiver | None = None


async def _refuse_cancelled_production(session: AsyncSession, campaign_id: UUID) -> None:
    if (
        await session.scalar(
            select(CampaignCancellation.id).where(CampaignCancellation.campaign_id == campaign_id)
        )
        is not None
    ):
        raise AppError(
            "CAMPAIGN_FINANCIAL_CUTOFF",
            "Cancelled campaign production cannot start",
            status_code=status.HTTP_409_CONFLICT,
        )


async def _production_authority(
    session: AsyncSession, *, campaign_id: UUID, waiver_id: UUID | None, lock: bool
) -> ProductionAuthority:
    """The one rule for starting production now; raises the refusal."""
    terms = await _commercial_terms_for_campaign(session, campaign_id, lock=lock)
    now = await database_clock(session)
    authorization = await effective_financial_authorization(
        session, campaign_id=campaign_id, effective_at=now
    )
    if terms is None or authorization is None:
        raise AppError(
            "PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED",
            "Production requires accepted terms and effective financial authority",
            status_code=status.HTTP_409_CONFLICT,
        )
    if authorization.authority_type == FinancialAuthorityType.APPROVED_CREDIT:
        if not await _credit_in_force(session, authorization, at=now, terms=terms):
            raise AppError(
                "CREDIT_AUTHORITY_EXPIRED",
                "Approved credit is no longer valid for production start",
                status_code=status.HTTP_409_CONFLICT,
            )
        if waiver_id is not None:
            raise AppError(
                "WAIVER_NOT_APPLICABLE",
                "Expedited waiver is not applicable to approved-credit production",
                status_code=status.HTTP_409_CONFLICT,
            )
        return ProductionAuthority(now, authorization, ProductionAuthorityBasis.APPROVED_CREDIT)
    if authorization.authority_type != FinancialAuthorityType.PREPAID_CASH:
        raise AppError(
            "FINANCIAL_AUTHORITY_NOT_PRODUCTION_AUTHORITY",
            "Confirmed cash or approved credit is required before production can start",
            status_code=status.HTTP_409_CONFLICT,
        )
    fully_funded_at = await _fully_funded_at(session, terms)
    if fully_funded_at is None:
        raise AppError(
            "FULL_FUNDING_REQUIRED",
            "Standard production requires confirmed allocations covering the full amount",
            status_code=status.HTTP_409_CONFLICT,
        )
    if waiver_id is None:
        boundary = fully_funded_at + timedelta(hours=terms.standard_production_wait_hours)
        if now < boundary:
            raise AppError(
                "PRODUCTION_WAIT_ACTIVE",
                "The exact 24-hour standard production wait has not elapsed",
                status_code=status.HTTP_409_CONFLICT,
            )
        return ProductionAuthority(
            now, authorization, ProductionAuthorityBasis.STANDARD_WINDOW_ELAPSED, fully_funded_at
        )
    waiver = await session.get(ExpeditedProductionWaiver, waiver_id)
    if (
        waiver is None
        or waiver.campaign_id != campaign_id
        or _stored_aware_utc(waiver.accepted_at) > now
    ):
        raise AppError(
            "VALID_EXPEDITED_WAIVER_REQUIRED",
            "A valid immutable advertiser waiver is required",
            status_code=status.HTTP_409_CONFLICT,
        )
    return ProductionAuthority(
        now,
        authorization,
        ProductionAuthorityBasis.ADVERTISER_EXPEDITED_WAIVER,
        fully_funded_at,
        waiver,
    )


async def _production_refusal(session: AsyncSession, campaign_id: UUID) -> AppError | None:
    """What the start-production command would refuse with now. The recorded
    waiver counts for prepaid campaigns only, as in the command."""
    waiver_id = await session.scalar(
        select(ExpeditedProductionWaiver.id).where(
            ExpeditedProductionWaiver.campaign_id == campaign_id
        )
    )
    refusal = None
    # Without the waiver last: its refusal is the one that says what is missing.
    for candidate in dict.fromkeys((waiver_id, None)):
        try:
            await _refuse_cancelled_production(session, campaign_id)
            await _production_authority(
                session, campaign_id=campaign_id, waiver_id=candidate, lock=False
            )
        except AppError as error:
            refusal = error
            continue
        return None
    return refusal


async def production_can_start(session: AsyncSession, *, campaign_id: UUID) -> bool:
    """Whether the start-production command would succeed and start it now."""
    return (
        not await production_started(session, campaign_id)
        and await _production_refusal(session, campaign_id) is None
    )


async def production_block(session: AsyncSession, *, campaign_id: UUID) -> ProductionBlock | None:
    """What production waits for: `not_started` when only for staff to
    start it; none once it has started."""
    if await production_started(session, campaign_id):
        return None
    refusal = await _production_refusal(session, campaign_id)
    if refusal is None:
        return "not_started"
    if refusal.code == "PRODUCTION_WAIT_ACTIVE":
        return "cancellation_window"
    terms = await _commercial_terms_for_campaign(session, campaign_id, lock=False)
    on_credit = terms is not None and terms.payment_class == PaymentClass.APPROVED_CORPORATE_CREDIT
    return "credit" if on_credit else "payment"


async def record_production_start(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    actor_user_id: UUID,
    waiver_id: UUID | None = None,
) -> ProductionStart:
    await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.CAMPAIGNS_OPERATE)
    await _campaign(session, campaign_id, lock=True)
    await _refuse_cancelled_production(session, campaign_id)
    existing = await session.scalar(
        select(ProductionStart).where(ProductionStart.campaign_id == campaign_id)
    )
    if existing is not None:
        return existing
    authority = await _production_authority(
        session, campaign_id=campaign_id, waiver_id=waiver_id, lock=True
    )
    production_start = ProductionStart(
        campaign_id=campaign_id,
        authorization_id=authority.authorization.id,
        authority_basis=authority.basis,
        waiver_id=authority.waiver.id if authority.waiver is not None else None,
        fully_funded_at=authority.fully_funded_at,
        started_by_user_id=actor_user_id,
        started_at=authority.checked_at,
    )
    session.add(production_start)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="billing.production.started",
        entity_type="production_start",
        entity_id=str(production_start.id),
        metadata={"campaign_id": str(campaign_id), "authority_basis": authority.basis.value},
    )
    return production_start


async def assert_new_work_authorized(
    session: AsyncSession, *, campaign_id: UUID, assignment_id: UUID
) -> None:
    from app.models.campaign_cancellation import CampaignCancellation

    if (
        await session.scalar(
            select(CampaignCancellation.id).where(CampaignCancellation.campaign_id == campaign_id)
        )
        is not None
    ):
        raise AppError(
            "CAMPAIGN_FINANCIAL_CUTOFF",
            "The campaign cancellation cutoff blocks new work",
            status_code=status.HTTP_409_CONFLICT,
        )
    try:
        authorization = await assert_campaign_production_authorized(
            session, campaign_id=campaign_id
        )
    except AppError as exc:
        if exc.code == "CREDIT_AUTHORITY_EXPIRED":
            raise
        raise AppError(
            "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED",
            "Current campaign funding does not authorize new work",
            status_code=status.HTTP_409_CONFLICT,
        ) from exc
    reservation = await session.scalar(
        select(CampaignLiabilityReservation).where(
            CampaignLiabilityReservation.campaign_id == campaign_id,
            CampaignLiabilityReservation.assignment_id == assignment_id,
            CampaignLiabilityReservation.status == "reserved",
        )
    )
    if reservation is None:
        raise AppError(
            "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED",
            "Production start and a funded assignment liability reserve are required",
            status_code=status.HTTP_409_CONFLICT,
        )
    await _assert_authorization_covers_liability(session, authorization, campaign_id=campaign_id)


async def _assert_authorization_covers_liability(
    session: AsyncSession,
    authorization: CampaignFinancialAuthorization,
    *,
    campaign_id: UUID,
    additional: Decimal = Decimal("0.00"),
) -> None:
    usable = await _authorization_usable_liability(session, authorization)
    reserved_total = await reserved_campaign_liability_total(
        session,
        campaign_id=campaign_id,
    )
    if usable < reserved_total + additional:
        raise AppError(
            "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED",
            "Current financial authority no longer covers reserved driver liability",
            status_code=status.HTTP_409_CONFLICT,
        )


async def assert_campaign_production_authorized(
    session: AsyncSession, *, campaign_id: UUID
) -> CampaignFinancialAuthorization:
    await acquire_campaign_terms_lock(session, campaign_id)
    terms = await _commercial_terms_for_campaign(session, campaign_id)
    production_start = await session.scalar(
        select(ProductionStart).where(ProductionStart.campaign_id == campaign_id)
    )
    now = await database_clock(session)
    authorization = await effective_financial_authorization(
        session, campaign_id=campaign_id, effective_at=now
    )
    if terms is None or production_start is None or authorization is None:
        raise AppError(
            "PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED",
            "Campaign activation requires accepted terms and current production authority",
            status_code=status.HTTP_409_CONFLICT,
        )
    usable = await _authorization_usable_liability(session, authorization, effective_at=now)
    if authorization.authority_type == FinancialAuthorityType.APPROVED_CREDIT:
        if usable <= 0:
            raise AppError(
                "CREDIT_AUTHORITY_EXPIRED",
                "Approved credit is no longer valid for new work",
                status_code=status.HTTP_409_CONFLICT,
            )
    elif authorization.authority_type == FinancialAuthorityType.PREPAID_CASH:
        if await _fully_funded_at(session, terms) is None or usable <= 0:
            raise AppError(
                "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED",
                "Confirmed cash authority no longer covers new work",
                status_code=status.HTTP_409_CONFLICT,
            )
    else:
        raise AppError(
            "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED",
            "Subsidy authority does not authorize advertiser production",
            status_code=status.HTTP_409_CONFLICT,
        )
    return authorization
