from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Body, Query, status

from app.api.v1.dependencies import (
    DriverUserDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core.staff_access import Capability
from app.models.payout import (
    CampaignPayoutRule,
    CampaignPayoutRuleRevision,
    CampaignPayoutRuleStatus,
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
    PayoutCalculation,
    PayoutCalculationStatus,
    PayoutCorrectionOrder,
    PayoutCorrectionOrderStatus,
)
from app.models.user import User
from app.schemas.disbursements import PayoutNegativeAdjustment
from app.schemas.payouts import (
    AdminPayoutCalculationRead,
    CalculatePayoutRequest,
    CampaignPayoutRevisionCreate,
    CampaignPayoutRuleListResponse,
    CampaignPayoutRuleRead,
    CampaignPayoutRuleRevisionListResponse,
    CampaignPayoutRuleRevisionRead,
    DriverEarningsCurrencySummary,
    DriverEarningsDaysRead,
    DriverEarningsLedgerEntryRead,
    DriverEarningsSummary,
    DriverTripDay,
    DriverTripEarningsBreakdown,
    EarningsLedgerEntryListResponse,
    EarningsLedgerEntryRead,
    PayoutCalculationListResponse,
    PayoutCalculationRead,
    PayoutCorrectionOrderApproveRequest,
    PayoutCorrectionOrderCreate,
    PayoutCorrectionOrderListResponse,
    PayoutCorrectionOrderRead,
    PayoutLedgerEntrySummary,
    PayoutWeekProjection,
)
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.payout_adjustments import record_negative_adjustment
from app.services.payout_corrections import (
    approve_correction_order,
    create_correction_order,
    ensure_correction_week_applicable,
    get_correction_order,
    list_correction_orders,
    project_driver_week,
)
from app.services.payouts.breakdown import driver_trip_earnings_breakdown
from app.services.payouts.engine import calculate_trip_payout
from app.services.payouts.ledger import ledger_for_calculation, worked_days
from app.services.payouts.read import (
    driver_earnings_summary,
    list_driver_ledger_entries,
    list_payout_calculations,
)
from app.services.payouts.rules import (
    get_campaign_payout_rule,
    list_campaign_payout_rules,
    list_payout_rule_revisions,
    publish_payout_revision,
)

router = APIRouter(tags=["Payouts"])


def payout_rule_response(rule: CampaignPayoutRule) -> CampaignPayoutRuleRead:
    return CampaignPayoutRuleRead(
        id=rule.id,
        campaign_id=rule.campaign_id,
        created_by_user_id=rule.created_by_user_id,
        updated_by_user_id=rule.updated_by_user_id,
        formula_version=rule.formula_version,
        status=rule.status,
        currency=rule.currency,
        metadata=rule.rule_metadata,
        created_at=rule.created_at,
        updated_at=rule.updated_at,
    )


def payout_rule_revision_response(
    revision: CampaignPayoutRuleRevision,
) -> CampaignPayoutRuleRevisionRead:
    return CampaignPayoutRuleRevisionRead(
        id=revision.id,
        campaign_id=revision.campaign_id,
        payout_rule_id=revision.payout_rule_id,
        revision_number=revision.revision_number,
        effective_from=revision.effective_from,
        weekly_amount_naira=revision.weekly_amount_naira,
        currency=revision.currency,
        # Historical revision rows may represent "no overrides" as NULL.
        # Keep the public response stable and equivalent to newly written {}.
        eligibility_params=revision.eligibility_params or {},
        formula_version=revision.formula_version,
        reason=revision.reason,
        created_by_user_id=revision.created_by_user_id,
        created_at=revision.created_at,
    )


def payout_rule_revision_audit_values(
    revision: CampaignPayoutRuleRevision | None,
) -> dict | None:
    """Value-complete audit payload (A3): full money-bearing values, Decimal
    as string, never field names alone (closes RM6 for this path)."""
    if revision is None:
        return None
    return {
        "revision_number": revision.revision_number,
        "effective_from": revision.effective_from.isoformat(),
        "weekly_amount_naira": str(revision.weekly_amount_naira),
        "currency": revision.currency,
        "eligibility_params": revision.eligibility_params,
        "formula_version": revision.formula_version,
    }


def ledger_summary_response(entry: EarningsLedgerEntry) -> PayoutLedgerEntrySummary:
    return PayoutLedgerEntrySummary(
        id=entry.id,
        status=entry.status,
        amount=entry.amount,
        currency=entry.currency,
    )


def ledger_entry_response(entry: EarningsLedgerEntry) -> EarningsLedgerEntryRead:
    return EarningsLedgerEntryRead(
        id=entry.id,
        payout_calculation_id=entry.payout_calculation_id,
        driver_profile_id=entry.driver_profile_id,
        campaign_id=entry.campaign_id,
        trip_session_id=entry.trip_session_id,
        vehicle_id=entry.vehicle_id,
        entry_type=entry.entry_type,
        status=entry.status,
        amount=entry.amount,
        currency=entry.currency,
        description=entry.description,
        occurred_at=entry.occurred_at,
        metadata=entry.ledger_metadata,
        created_at=entry.created_at,
    )


def driver_ledger_entry_response(entry: EarningsLedgerEntry) -> DriverEarningsLedgerEntryRead:
    """A driver's entry never carries staff metadata (actor, reason, request)."""
    return DriverEarningsLedgerEntryRead(
        id=entry.id,
        payout_calculation_id=entry.payout_calculation_id,
        driver_profile_id=entry.driver_profile_id,
        campaign_id=entry.campaign_id,
        trip_session_id=entry.trip_session_id,
        vehicle_id=entry.vehicle_id,
        entry_type=EarningsLedgerEntryType(entry.entry_type),
        status=EarningsLedgerEntryStatus(entry.status),
        amount=entry.amount,
        currency=entry.currency,
        description=entry.description,
        occurred_at=entry.occurred_at,
        created_at=entry.created_at,
    )


async def payout_calculation_response(
    session: SessionDependency,
    calculation: PayoutCalculation,
    ledger_entry: EarningsLedgerEntry | None = None,
) -> PayoutCalculationRead:
    if ledger_entry is None:
        ledger_entry = await ledger_for_calculation(session, calculation.id)
    return PayoutCalculationRead(
        id=calculation.id,
        trip_session_id=calculation.trip_session_id,
        trip_analytics_id=calculation.trip_analytics_id,
        impression_estimate_id=calculation.impression_estimate_id,
        payout_rule_id=calculation.payout_rule_id,
        assignment_id=calculation.assignment_id,
        campaign_id=calculation.campaign_id,
        driver_profile_id=calculation.driver_profile_id,
        vehicle_id=calculation.vehicle_id,
        formula_version=calculation.formula_version,
        status=calculation.status,
        currency=calculation.currency,
        gross_payout=calculation.gross_payout,
        final_payout=calculation.final_payout,
        eligible_seconds=calculation.eligible_seconds,
        excluded_seconds_by_reason=calculation.excluded_seconds_by_reason,
        inputs_fingerprint=calculation.inputs_fingerprint,
        calculated_at=calculation.calculated_at,
        metadata=calculation.payout_metadata,
        ledger_entry=ledger_summary_response(ledger_entry) if ledger_entry else None,
        created_at=calculation.created_at,
        updated_at=calculation.updated_at,
    )


@router.get(
    "/admin/campaigns/{campaign_id}/payout-rules",
    response_model=CampaignPayoutRuleListResponse,
    summary="List campaign payout rules",
)
async def admin_list_campaign_payout_rules(
    campaign_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    status: CampaignPayoutRuleStatus | None = None,
) -> CampaignPayoutRuleListResponse:
    del current_user
    rules, total = await list_campaign_payout_rules(
        session,
        campaign_id=campaign_id,
        limit=limit,
        offset=offset,
        rule_status=status,
    )
    return CampaignPayoutRuleListResponse(
        items=[payout_rule_response(rule) for rule in rules],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/admin/campaigns/{campaign_id}/payout-rules/{rule_id}",
    response_model=CampaignPayoutRuleRead,
    summary="Read a campaign payout rule",
)
async def admin_get_campaign_payout_rule(
    campaign_id: UUID,
    rule_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> CampaignPayoutRuleRead:
    del current_user
    rule = await get_campaign_payout_rule(session, campaign_id=campaign_id, rule_id=rule_id)
    return payout_rule_response(rule)


@router.post(
    "/admin/campaigns/{campaign_id}/payout-revisions",
    response_model=CampaignPayoutRuleRevisionRead,
    status_code=status.HTTP_201_CREATED,
    summary="Publish a weekly pay amount from a start date",
)
async def admin_publish_payout_revision(
    campaign_id: UUID,
    payload: CampaignPayoutRevisionCreate,
    current_user: Annotated[User, staff(Capability.PAY_TERMS_MANAGE)],
    session: SessionDependency,
) -> CampaignPayoutRuleRevisionRead:
    # REQ-346 U11: recheck the capability under a lock in this transaction.
    await require_active_admin(session, current_user.id, capability=Capability.PAY_TERMS_MANAGE)
    revision, previous, created_rule = await publish_payout_revision(
        session,
        campaign_id=campaign_id,
        payload=payload,
        actor_user_id=current_user.id,
    )
    if created_rule is not None:
        await create_audit_event(
            session,
            actor_user_id=current_user.id,
            action="admin.campaign_payout_rule.created",
            entity_type="campaign_payout_rule",
            entity_id=str(created_rule.id),
            metadata={
                "campaign_id": str(campaign_id),
                "status": created_rule.status,
                "formula_version": created_rule.formula_version,
            },
        )
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.payout_rule_revision.created",
        entity_type="campaign_payout_rule_revision",
        entity_id=str(revision.id),
        metadata={
            "campaign_id": str(campaign_id),
            "payout_rule_id": str(revision.payout_rule_id),
            "reason": revision.reason,
            "before": payout_rule_revision_audit_values(previous),
            "after": payout_rule_revision_audit_values(revision),
        },
    )
    await session.commit()
    return payout_rule_revision_response(revision)


@router.get(
    "/admin/campaigns/{campaign_id}/payout-rules/{rule_id}/revisions",
    response_model=CampaignPayoutRuleRevisionListResponse,
    summary="List a campaign's payout-rule revisions",
)
async def admin_list_payout_rule_revisions(
    campaign_id: UUID,
    rule_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    effective_before: datetime | None = None,
) -> CampaignPayoutRuleRevisionListResponse:
    del current_user
    revisions, total = await list_payout_rule_revisions(
        session,
        effective_before=effective_before,
        campaign_id=campaign_id,
        rule_id=rule_id,
        limit=limit,
        offset=offset,
    )
    return CampaignPayoutRuleRevisionListResponse(
        items=[payout_rule_revision_response(revision) for revision in revisions],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/admin/trips/{trip_id}/calculate-payout",
    response_model=PayoutCalculationRead,
    summary="Calculate payout for one trip",
)
async def admin_calculate_trip_payout(
    trip_id: UUID,
    current_user: Annotated[User, staff(Capability.PAY_CORRECTIONS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
    payload: Annotated[CalculatePayoutRequest | None, Body()] = None,
) -> PayoutCalculationRead:
    # REQ-346 U11: recheck the capability under a lock in this transaction.
    await require_active_admin(
        session, current_user.id, capability=Capability.PAY_CORRECTIONS_MANAGE
    )
    calculation, ledger_entry, created = await calculate_trip_payout(
        session,
        trip_id=trip_id,
        payout_rule_id=payload.payout_rule_id if payload is not None else None,
        metadata=payload.metadata if payload is not None else {},
        settings=settings,
    )
    if created:
        await create_audit_event(
            session,
            actor_user_id=current_user.id,
            action="admin.payout_calculation.created",
            entity_type="payout_calculation",
            entity_id=str(calculation.id),
            metadata={
                "trip_session_id": str(calculation.trip_session_id),
                "campaign_id": str(calculation.campaign_id),
                "status": calculation.status,
            },
        )
    await session.commit()
    return await payout_calculation_response(session, calculation, ledger_entry)


@router.get(
    "/admin/payout-calculations",
    response_model=PayoutCalculationListResponse,
    summary="List payout calculations",
)
async def admin_list_payout_calculations(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    campaign_id: UUID | None = None,
    trip_session_id: UUID | None = None,
    driver_profile_id: UUID | None = None,
    vehicle_id: UUID | None = None,
    status: PayoutCalculationStatus | None = None,
    currency: str | None = None,
) -> PayoutCalculationListResponse:
    del current_user
    calculations, total = await list_payout_calculations(
        session,
        limit=limit,
        offset=offset,
        campaign_id=campaign_id,
        trip_session_id=trip_session_id,
        driver_profile_id=driver_profile_id,
        vehicle_id=vehicle_id,
        calculation_status=status,
        currency=currency,
    )
    items = [
        AdminPayoutCalculationRead(
            **(await payout_calculation_response(session, calculation)).model_dump(),
            trip_started_at=trip_started_at,
            campaign_name=campaign_name,
        )
        for calculation, trip_started_at, campaign_name in calculations
    ]
    return PayoutCalculationListResponse(items=items, total=total, limit=limit, offset=offset)


@router.get(
    "/driver/earnings/summary",
    response_model=DriverEarningsSummary,
    summary="Read current driver earnings summary",
)
async def driver_get_earnings_summary(
    current_user: DriverUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
    currency: str | None = None,
) -> DriverEarningsSummary:
    summary = await driver_earnings_summary(
        session,
        user_id=current_user.id,
        currency=currency,
        settings=settings,
    )
    return DriverEarningsSummary(
        driver_profile_id=summary.driver_profile_id,
        totals_by_currency=[
            DriverEarningsCurrencySummary(
                currency=total.currency,
                pending_amount=total.pending_amount,
                available_amount=total.available_amount,
                paid_amount=total.paid_amount,
                voided_amount=total.voided_amount,
                lifetime_earned_amount=total.lifetime_earned_amount,
                released_available_amount=total.released_available_amount,
                cash_paid_amount=total.cash_paid_amount,
                batch_payable_amount=total.batch_payable_amount,
                ledger_entry_count=total.ledger_entry_count,
            )
            for total in summary.totals_by_currency
        ],
    )


@router.get(
    "/driver/earnings/days",
    response_model=DriverEarningsDaysRead,
    summary="Read current driver daily earnings and totals",
)
async def driver_get_earnings_days(
    current_user: DriverUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> DriverEarningsDaysRead:
    from app.services.driver_earnings_presentation import driver_earnings_days

    return DriverEarningsDaysRead.model_validate(
        await driver_earnings_days(
            session,
            user_id=current_user.id,
            settings=settings,
            respond=driver_ledger_entry_response,
        )
    )


@router.get(
    "/driver/earnings/ledger",
    response_model=EarningsLedgerEntryListResponse,
    summary="List current driver earnings ledger entries",
)
async def driver_list_earnings_ledger(
    current_user: DriverUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    status: EarningsLedgerEntryStatus | None = None,
    entry_type: EarningsLedgerEntryType | None = None,
    currency: str | None = None,
) -> EarningsLedgerEntryListResponse:
    entries, total = await list_driver_ledger_entries(
        session,
        user_id=current_user.id,
        limit=limit,
        offset=offset,
        ledger_status=status,
        entry_type=entry_type,
        currency=currency,
    )
    from app.services.driver_earnings_presentation import enrich_driver_ledger

    return EarningsLedgerEntryListResponse(
        items=await enrich_driver_ledger(
            session, entries, [driver_ledger_entry_response(entry) for entry in entries], settings
        ),
        total=total,
        limit=limit,
        offset=offset,
    )


def correction_order_response(order: PayoutCorrectionOrder) -> PayoutCorrectionOrderRead:
    return PayoutCorrectionOrderRead(
        id=order.id,
        driver_profile_id=order.driver_profile_id,
        lagos_week_start=order.lagos_week_start,
        status=PayoutCorrectionOrderStatus(order.status),
        created_by_user_id=order.created_by_user_id,
        approved_by_user_id=order.approved_by_user_id,
        executed_by_user_id=order.executed_by_user_id,
        reason=order.reason,
        projected_delta=order.projected_delta,
        projection_fingerprint=order.projection_fingerprint,
        projected_at=order.projected_at,
        decided_at=order.decided_at,
        executed_at=order.executed_at,
        execution_result=order.execution_result,
        created_at=order.created_at,
    )


def correction_order_audit_values(order: PayoutCorrectionOrder) -> dict:
    """Value-complete audit payload (C4): the order's full state, money
    amounts as Decimal strings inside projected_delta/execution_result."""
    return {
        "driver_profile_id": str(order.driver_profile_id),
        "lagos_week_start": order.lagos_week_start.isoformat(),
        "status": order.status,
        "reason": order.reason,
        "created_by_user_id": str(order.created_by_user_id),
        "approved_by_user_id": (
            str(order.approved_by_user_id) if order.approved_by_user_id is not None else None
        ),
        "executed_by_user_id": (
            str(order.executed_by_user_id) if order.executed_by_user_id is not None else None
        ),
        "projection_fingerprint": order.projection_fingerprint,
        "projected_delta": order.projected_delta,
        "projected_at": (
            order.projected_at.isoformat() if order.projected_at is not None else None
        ),
        "decided_at": (order.decided_at.isoformat() if order.decided_at is not None else None),
        "executed_at": (order.executed_at.isoformat() if order.executed_at is not None else None),
        "execution_result": order.execution_result,
    }


@router.get(
    "/admin/payouts/week-projection",
    response_model=PayoutWeekProjection,
    summary="Preview the correction of one driver's pay week",
)
async def admin_project_payout_week(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    settings: SettingsDependency,
    driver_profile_id: UUID,
    lagos_week_start: date,
) -> PayoutWeekProjection:
    """The correction computed without writing anything or changing any order."""
    del current_user
    await ensure_correction_week_applicable(
        session, driver_profile_id=driver_profile_id, week=lagos_week_start
    )
    projection = await project_driver_week(
        session, driver_profile_id=driver_profile_id, week=lagos_week_start, settings=settings
    )
    return PayoutWeekProjection(
        driver_profile_id=driver_profile_id,
        lagos_week_start=lagos_week_start,
        projected_delta=projection.projected_delta,
        projection_fingerprint=projection.fingerprint,
    )


@router.post(
    "/admin/payouts/correction-orders",
    response_model=PayoutCorrectionOrderRead,
    status_code=status.HTTP_201_CREATED,
    summary="Save the correction of one driver's pay week as a draft order",
)
async def admin_create_correction_order(
    payload: PayoutCorrectionOrderCreate,
    current_user: Annotated[User, staff(Capability.PAY_CORRECTIONS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> PayoutCorrectionOrderRead:
    order = await create_correction_order(
        session,
        driver_profile_id=payload.driver_profile_id,
        week=payload.lagos_week_start,
        reason=payload.reason,
        created_by_user_id=current_user.id,
        settings=settings,
    )
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.payout_correction_order.created",
        entity_type="payout_correction_order",
        entity_id=str(order.id),
        metadata={
            "status_before": None,
            "status_after": order.status,
            **correction_order_audit_values(order),
        },
    )
    await session.commit()
    return correction_order_response(order)


@router.get(
    "/admin/payouts/correction-orders",
    response_model=PayoutCorrectionOrderListResponse,
    summary="List payout correction orders",
)
async def admin_list_correction_orders(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    driver_profile_id: UUID | None = None,
    status: PayoutCorrectionOrderStatus | None = None,
    oldest_first: bool = False,
) -> PayoutCorrectionOrderListResponse:
    del current_user
    orders, total = await list_correction_orders(
        session,
        oldest_first=oldest_first,
        limit=limit,
        offset=offset,
        driver_profile_id=driver_profile_id,
        order_status=status,
    )
    from app.services.admin_worklist_reads import staff_names

    names, _ = await staff_names(session, {order.driver_profile_id for order in orders}, set())
    return PayoutCorrectionOrderListResponse(
        items=[
            correction_order_response(order).model_copy(
                update={"driver_name": names.get(order.driver_profile_id)}
            )
            for order in orders
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/admin/payouts/correction-orders/{order_id}",
    response_model=PayoutCorrectionOrderRead,
    summary="Read one payout correction order",
)
async def admin_get_correction_order(
    order_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> PayoutCorrectionOrderRead:
    del current_user
    order = await get_correction_order(session, order_id)
    return correction_order_response(order)


@router.post(
    "/admin/earnings-ledger/{entry_id}/negative-adjustments",
    response_model=EarningsLedgerEntryRead,
    status_code=status.HTTP_201_CREATED,
    summary="Record an audited manual negative adjustment on a trip",
)
async def admin_record_negative_adjustment(
    entry_id: UUID,
    payload: PayoutNegativeAdjustment,
    current_user: Annotated[User, staff(Capability.PAY_CORRECTIONS_MANAGE)],
    session: SessionDependency,
) -> EarningsLedgerEntryRead:
    entry = await record_negative_adjustment(
        session,
        source_entry_id=entry_id,
        actor_user_id=current_user.id,
        request_id=payload.request_id,
        amount=payload.amount,
        currency=payload.currency,
        reason=payload.reason,
        lagos_day=payload.lagos_day,
    )
    await session.commit()
    return ledger_entry_response(entry)


@router.post(
    "/admin/payouts/correction-orders/{order_id}/approve",
    response_model=PayoutCorrectionOrderRead,
    summary="Approve and apply a saved pay correction with a reason",
)
async def admin_approve_correction_order(
    order_id: UUID,
    payload: PayoutCorrectionOrderApproveRequest,
    current_user: Annotated[User, staff(Capability.PAY_CORRECTIONS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> PayoutCorrectionOrderRead:
    order, executed_now = await approve_correction_order(
        session,
        order_id=order_id,
        actor_user_id=current_user.id,
        release_at=payload.release_at,
        request_metadata=payload.metadata,
        settings=settings,
        reason=payload.reason,
    )
    if executed_now:
        await session.commit()
    return correction_order_response(order)


@router.get(
    "/driver/trips/{trip_id}/earnings-breakdown",
    response_model=DriverTripEarningsBreakdown,
    summary="Read the current driver's trip earnings breakdown",
)
async def driver_get_trip_earnings_breakdown(
    trip_id: UUID,
    current_user: DriverUserDependency,
    session: SessionDependency,
) -> DriverTripEarningsBreakdown:
    breakdown = await driver_trip_earnings_breakdown(
        session,
        user_id=current_user.id,
        trip_id=trip_id,
    )
    from app.services.driver_earnings_presentation import work_day_reads

    entries = []
    days = await worked_days(session, breakdown.entries)
    for entry in breakdown.entries:
        response = driver_ledger_entry_response(entry)
        # A correction is dated by the work day it corrects, not when it was recorded.
        if entry.entry_type != EarningsLedgerEntryType.TRIP_PAYOUT.value:
            response.work_days = work_day_reads(days[entry.id])
        entries.append(response)
    return DriverTripEarningsBreakdown(
        trip_session_id=breakdown.trip_session_id,
        formula_version=breakdown.formula_version,
        currency=breakdown.currency,
        amount=breakdown.amount,
        eligible_seconds=breakdown.eligible_seconds,
        excluded_seconds_by_reason=breakdown.excluded_seconds_by_reason,
        superseded_by_recompute=breakdown.superseded_by_recompute,
        entries=entries,
        cash_paid=breakdown.cash_paid,
        to_deduct=breakdown.to_deduct,
        days=(
            [
                DriverTripDay(lagos_day=day, seconds=seconds, distance_m=metres, amount=amount)
                for day, seconds, metres, amount in breakdown.days
            ]
            if breakdown.days is not None
            else None
        ),
    )
