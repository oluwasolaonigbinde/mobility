"""Billing: authority domain operations."""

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
    FinancialAuthorizationAllocation,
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
from app.schemas.campaign_assignments import TripStop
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
    _commercial_terms_for_campaign,
    approval_in_force_clause,
    effective_invoice_obligation,
    paid_amount,
)
from app.services.campaign_lifecycle import assignment_window_open
from app.services.campaigns import get_required_advertiser_context, production_started
from app.services.payout_eligibility import lagos_week_utc_range, lagos_weeks, weeks_added
from app.services.payout_rule_serialization import acquire_campaign_terms_lock, database_clock


async def effective_financial_authorization(
    session: AsyncSession, *, campaign_id: UUID
) -> CampaignFinancialAuthorization | None:
    """The approval in force; none once one of its payments is reversed (D239)."""
    return await session.scalar(
        select(CampaignFinancialAuthorization).where(
            CampaignFinancialAuthorization.campaign_id == campaign_id,
            approval_in_force_clause(),
        )
    )


async def _latest_financial_authorization(
    session: AsyncSession, campaign_id: UUID, *, lock: bool = False
) -> CampaignFinancialAuthorization | None:
    """The last approval recorded, in force or not."""
    statement = (
        select(CampaignFinancialAuthorization)
        .where(CampaignFinancialAuthorization.campaign_id == campaign_id)
        .order_by(CampaignFinancialAuthorization.revision_number.desc())
        .limit(1)
    )
    return await session.scalar(statement.with_for_update() if lock else statement)


async def record_prepaid_cash_authorization(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    actor_user_id: UUID,
    max_driver_liability: Decimal | str,
    reason: str,
) -> CampaignFinancialAuthorization:
    """Approve the campaign's funding: its whole price, paid, and the most its drivers may earn."""
    await acquire_campaign_terms_lock(session, campaign_id)
    await require_active_admin(session, actor_user_id, capability=Capability.FUNDING_APPROVE)
    from app.services.assignment_extensions import lock_campaign_jobs

    # The funding may apply an extension, which carries these jobs on.
    await lock_campaign_jobs(session, campaign_id)
    campaign = await _campaign(session, campaign_id, lock=True)
    terms = await _commercial_terms_for_campaign(session, campaign_id, lock=True)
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
    await _require_full_payment(session, terms)
    allocations = await _active_cash_allocations(session, terms.id)
    authorized_amount = sum((Decimal(row.amount) for row in allocations), Decimal("0.00"))
    max_driver_liability = _money(max_driver_liability, "max_driver_liability")
    normalized_reason = reason.strip()
    if not normalized_reason:
        raise AppError(
            "FINANCIAL_AUTHORITY_REASON_REQUIRED",
            "A financial authorization reason is required",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if max_driver_liability <= 0:
        raise AppError(
            "INVALID_FINANCIAL_AUTHORITY_AMOUNT",
            "Maximum driver liability must be positive",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    latest = await _latest_financial_authorization(session, campaign_id, lock=True)
    if (
        latest is not None
        and max_driver_liability == Decimal(latest.max_driver_liability)
        and await _covers_exactly(session, latest, allocations)
    ):
        await _apply_waiting_changes(session, latest, campaign, actor_user_id)
        return latest
    await _require_allowed_limit(
        session, campaign_id=campaign_id, limit=max_driver_liability, paid=authorized_amount
    )
    now = await database_clock(session)
    authorization = CampaignFinancialAuthorization(
        campaign_id=campaign_id,
        commercial_terms_id=terms.id,
        revision_number=1 if latest is None else latest.revision_number + 1,
        currency=terms.currency,
        authorized_amount=authorized_amount,
        funded_cash_amount=authorized_amount,
        max_driver_liability=max_driver_liability,
        effective_from=now,
        created_by_user_id=actor_user_id,
        reason=normalized_reason,
        created_at=now,
    )
    session.add(authorization)
    await session.flush()
    for allocation in allocations:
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
            "authorized_amount": f"{authorized_amount:.2f}",
            "max_driver_liability": f"{max_driver_liability:.2f}",
            "currency": terms.currency,
        },
    )
    await _apply_waiting_changes(session, authorization, campaign, actor_user_id)
    return authorization


async def _require_allowed_limit(
    session: AsyncSession, *, campaign_id: UUID, limit: Decimal, paid: Decimal
) -> None:
    """A driver pay limit lies between what the campaign's jobs hold and the money paid, and
    is never lowered while the approval that set it is in force (D239)."""
    held = await reserved_campaign_liability_total(session, campaign_id=campaign_id)
    if held > paid:
        raise AppError(
            "JOBS_HOLD_MORE_THAN_PAID",
            "The campaign's jobs hold more driver pay than the money paid",
            status_code=status.HTTP_409_CONFLICT,
            details={"held_amount": f"{held:.2f}", "paid_amount": f"{paid:.2f}"},
        )
    if limit > paid:
        raise AppError(
            "DRIVER_LIABILITY_EXCEEDS_AUTHORITY",
            "Maximum driver liability cannot exceed financial authority",
            status_code=status.HTTP_409_CONFLICT,
        )
    if limit < held:
        raise AppError(
            "DRIVER_PAY_LIMIT_BELOW_HELD",
            "The driver pay limit cannot be lower than what the campaign's jobs hold",
            status_code=status.HTTP_409_CONFLICT,
            details={"held_amount": f"{held:.2f}"},
        )
    in_force = await effective_financial_authorization(session, campaign_id=campaign_id)
    if in_force is not None and limit < Decimal(in_force.max_driver_liability):
        raise AppError(
            "DRIVER_PAY_LIMIT_LOWERED",
            "The driver pay limit cannot be lowered while its approval is in force",
            status_code=status.HTTP_409_CONFLICT,
        )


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


async def _covers_exactly(
    session: AsyncSession,
    authorization: CampaignFinancialAuthorization,
    allocations: list[ReceiptAllocation],
) -> bool:
    """Whether the approval stands on exactly these payments: cash that replaced a
    reversed payment needs a new approval even when the amount is the same (REQ-346
    round 3 A13(8))."""
    covered = await session.scalars(
        select(FinancialAuthorizationAllocation.receipt_allocation_id).where(
            FinancialAuthorizationAllocation.authorization_id == authorization.id
        )
    )
    return set(covered) == {allocation.id for allocation in allocations}


async def _authorization_usable_liability(
    session: AsyncSession, authorization: CampaignFinancialAuthorization
) -> Decimal:
    """The driver pay the approval in force covers now: none while any of the price is unpaid."""
    if await price_owing(session, campaign_id=authorization.campaign_id) is not None:
        return Decimal("0.00")
    return Decimal(authorization.max_driver_liability)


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
    session: AsyncSession, *, campaign_id: UUID
) -> tuple[CampaignFinancialAuthorization | None, Decimal]:
    """The approval in force and the driver pay it still leaves after what the jobs hold;
    below zero when they hold more than it covers."""
    authorization = await effective_financial_authorization(session, campaign_id=campaign_id)
    usable = (
        await _authorization_usable_liability(session, authorization)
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


def _weeks_from_start(starts_at: datetime, ends_at: datetime, now: datetime) -> int:
    """The whole week the job starts in, even when its accepted end fell earlier in it, and
    on to that end: the weeks after that are held by its extensions."""
    starts = max(_aware_utc(starts_at), now)
    first_week, _ = lagos_week_utc_range(lagos_weeks(starts, starts)[0])
    return weeks_added(first_week, ends_at)


async def driver_pay_needed(session: AsyncSession, *, campaign_id: UUID) -> Decimal:
    """What a driver pay limit must cover: the pay the campaign's jobs hold now, and what its
    accepted jobs will hold once they start."""
    now = await database_clock(session)
    waiting = await session.execute(
        select(AssignmentRuleBinding, CampaignLiabilityReservation.requested_amount)
        .join(CampaignAssignment, CampaignAssignment.id == AssignmentRuleBinding.assignment_id)
        .outerjoin(
            CampaignLiabilityReservation,
            CampaignLiabilityReservation.assignment_id == CampaignAssignment.id,
        )
        .where(
            CampaignAssignment.campaign_id == campaign_id,
            CampaignAssignment.status == CampaignAssignmentStatus.ACCEPTED.value,
            func.coalesce(CampaignLiabilityReservation.status, "pending_funding")
            == "pending_funding",
            assignment_window_open(),
        )
    )
    needed = await reserved_campaign_liability_total(session, campaign_id=campaign_id)
    for binding, requested in waiting.tuples():
        starts_at, ends_at = binding.campaign_window_start_at, binding.campaign_window_end_at
        if requested is not None:
            needed += requested
        elif starts_at is not None and ends_at is not None:
            needed += binding.weekly_amount_naira * _weeks_from_start(starts_at, ends_at, now)
    return needed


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
        covered_weeks = _weeks_from_start(
            binding.campaign_window_start_at, binding.campaign_window_end_at, now
        )
        requested = binding.weekly_amount_naira * covered_weeks
    authorization, available = await available_driver_pay(
        session, campaign_id=assignment.campaign_id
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
        await assert_campaign_production_authorized(session, campaign_id=assignment.campaign_id)
        if await trips_stopped_by(session, campaign_id=assignment.campaign_id) is not None:
            return AssignmentLiabilityReadiness(
                False,
                existing.id if existing else None,
                "Current funding no longer covers the campaign's jobs",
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
    if (refusal := await _early_start_refusal(session, terms)) is not None:
        raise refusal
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
    """When confirmed payments covered the whole invoice after its notes; none while they
    don't, or when the notes leave a price of zero: nothing was paid for it. The SQL twin
    is `work_sources._paid_in_full`."""
    obligation = await effective_invoice_obligation(session, commercial_terms_id=terms.id)
    cumulative = Decimal("0.00")
    for allocation in await _active_cash_allocations(session, terms.id):
        cumulative += Decimal(allocation.amount)
        if cumulative >= obligation > 0:
            return allocation.allocated_at
    return None


def _wait_ends(terms: CommercialTerms, fully_funded_at: datetime) -> datetime:
    return fully_funded_at + timedelta(hours=terms.standard_production_wait_hours)


async def printing_from(session: AsyncSession, terms: CommercialTerms) -> datetime | None:
    """When the wait after full payment ends and printing may start without the advertiser's
    agreement; none while the price is unpaid."""
    fully_funded_at = await _fully_funded_at(session, terms)
    return _wait_ends(terms, fully_funded_at) if fully_funded_at is not None else None


async def _early_start_refusal(session: AsyncSession, terms: CommercialTerms) -> AppError | None:
    """Why the advertiser can't agree to printing before that wait ends."""
    try:
        await _refuse_cancelled_production(session, terms.campaign_id)
    except AppError as error:
        return error
    wait_ends = await printing_from(session, terms)
    if await production_started(session, terms.campaign_id) or (
        wait_ends is not None and wait_ends <= await database_clock(session)
    ):
        return AppError(
            "EARLY_START_NOT_NEEDED",
            "Printing has started, or can start already",
            status_code=status.HTTP_409_CONFLICT,
        )
    return None


async def early_start_available(session: AsyncSession, terms: CommercialTerms) -> bool:
    """Whether the advertiser can agree to an earlier start now."""
    agreed = await session.scalar(
        select(ExpeditedProductionWaiver.id).where(
            ExpeditedProductionWaiver.campaign_id == terms.campaign_id
        )
    )
    return agreed is None and await _early_start_refusal(session, terms) is None


async def price_owing(
    session: AsyncSession, *, campaign_id: UUID
) -> tuple[Decimal, Decimal] | None:
    """What is paid of the campaign's accepted price, and that price; none once it is paid."""
    terms = await _commercial_terms_for_campaign(session, campaign_id)
    if terms is None or await _fully_funded_at(session, terms) is not None:
        return None
    paid = await paid_amount(session, terms.id)
    return paid, await effective_invoice_obligation(session, commercial_terms_id=terms.id)


async def _require_full_payment(session: AsyncSession, terms: CommercialTerms) -> datetime:
    """The one rule before anything starts: the whole price is paid (D239)."""
    fully_funded_at = await _fully_funded_at(session, terms)
    if fully_funded_at is not None:
        return fully_funded_at
    if await effective_invoice_obligation(session, commercial_terms_id=terms.id) == 0:
        raise AppError(
            "CAMPAIGN_PRICE_ZERO",
            "The price is zero: a debit note must set one, and the advertiser must pay it",
            status_code=status.HTTP_409_CONFLICT,
        )
    raise AppError(
        "FULL_FUNDING_REQUIRED",
        "The advertiser must pay the full price first",
        status_code=status.HTTP_409_CONFLICT,
    )


async def _require_approval(
    session: AsyncSession, campaign_id: UUID
) -> CampaignFinancialAuthorization:
    authorization = await effective_financial_authorization(session, campaign_id=campaign_id)
    if authorization is None:
        raise AppError(
            "FUNDING_APPROVAL_REQUIRED",
            "Finance must approve the campaign's funding first",
            status_code=status.HTTP_409_CONFLICT,
        )
    return authorization


ProductionBlock = Literal["payment", "cancellation_window", "not_started"]


@dataclass(frozen=True)
class ProductionAuthority:
    checked_at: datetime
    authorization: CampaignFinancialAuthorization
    basis: ProductionAuthorityBasis
    fully_funded_at: datetime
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
            "A cancelled campaign takes no new work",
            status_code=status.HTTP_409_CONFLICT,
        )


async def _production_authority(
    session: AsyncSession, *, campaign_id: UUID, waiver_id: UUID | None, lock: bool
) -> ProductionAuthority:
    """The one rule for starting production now; raises the refusal."""
    terms = await _commercial_terms_for_campaign(session, campaign_id, lock=lock)
    if terms is None:
        raise AppError(
            "PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED",
            "Production requires accepted commercial terms",
            status_code=status.HTTP_409_CONFLICT,
        )
    # Before the approval, so an unpaid campaign says it waits for the payment.
    fully_funded_at = await _require_full_payment(session, terms)
    authorization = await _require_approval(session, campaign_id)
    now = await database_clock(session)
    if waiver_id is None:
        if now < _wait_ends(terms, fully_funded_at):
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
    """What the start-production command would refuse with now, given the recorded waiver."""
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
    return "cancellation_window" if refusal.code == "PRODUCTION_WAIT_ACTIVE" else "payment"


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


async def trips_stopped_by(session: AsyncSession, *, campaign_id: UUID) -> TripStop | None:
    """The one answer to why the campaign's cars can't start new trips: part of the price is
    unpaid, its price is zero, no approval is in force, or the jobs hold more driver pay than
    it covers."""
    if (owing := await price_owing(session, campaign_id=campaign_id)) is not None:
        return "payment" if owing[1] else "no_price"
    authorization, left = await available_driver_pay(session, campaign_id=campaign_id)
    if authorization is None:
        return "approval"
    return "driver_pay" if left < 0 else None


async def assert_new_work_authorized(
    session: AsyncSession, *, campaign_id: UUID, assignment_id: UUID
) -> None:
    await _refuse_cancelled_production(session, campaign_id)
    await acquire_campaign_terms_lock(session, campaign_id)
    reserved = await session.scalar(
        select(CampaignLiabilityReservation.id).where(
            CampaignLiabilityReservation.campaign_id == campaign_id,
            CampaignLiabilityReservation.assignment_id == assignment_id,
            CampaignLiabilityReservation.status == "reserved",
        )
    )
    if (
        reserved is None
        or not await production_started(session, campaign_id)
        or await trips_stopped_by(session, campaign_id=campaign_id) is not None
    ):
        raise AppError(
            "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED",
            "Current campaign funding does not authorize new work",
            status_code=status.HTTP_409_CONFLICT,
        )


async def assert_campaign_production_authorized(
    session: AsyncSession, *, campaign_id: UUID
) -> CampaignFinancialAuthorization:
    await acquire_campaign_terms_lock(session, campaign_id)
    terms = await _commercial_terms_for_campaign(session, campaign_id)
    if terms is not None:
        await _require_full_payment(session, terms)
    production_start = await session.scalar(
        select(ProductionStart).where(ProductionStart.campaign_id == campaign_id)
    )
    if terms is None or production_start is None:
        raise AppError(
            "PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED",
            "Campaign activation requires accepted terms and a recorded production start",
            status_code=status.HTTP_409_CONFLICT,
        )
    return await _require_approval(session, campaign_id)
