"""Audited staff pay corrections: preview, approve and apply, or stale."""

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from fastapi import status
from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    PayoutCalculation,
    PayoutCorrectionOrder,
    PayoutCorrectionOrderStatus,
)
from app.models.trip import TripSession, TripSessionStatus
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.disbursements import _reason
from app.services.impressions import quantize_2
from app.services.payouts.common import (
    correction_release_at_required,
    lagos_day_for,
    lagos_day_utc_range,
    utc_now,
)
from app.services.payouts.corrections import (
    DayComputation,
    RecomputeDayOutcome,
    compute_payout_day_targets,
    write_day_differentials,
)
from app.services.payouts.rules import get_campaign
from app.services.provenance import stable_source_fingerprint


def correction_order_not_found() -> AppError:
    return AppError(
        "CORRECTION_ORDER_NOT_FOUND",
        "Payout correction order was not found",
        status_code=status.HTTP_404_NOT_FOUND,
    )


def correction_order_invalid_state(current: str, action: str) -> AppError:
    return AppError(
        "CORRECTION_ORDER_INVALID_STATE",
        f"Cannot {action} a correction order in status '{current}'",
        status_code=status.HTTP_409_CONFLICT,
        details={"status": current, "action": action},
    )


def correction_order_stale() -> AppError:
    return AppError(
        "CORRECTION_ORDER_STALE",
        "The projection inputs changed since this order was projected; the"
        " order is now stale — project a new correction order",
        status_code=status.HTTP_409_CONFLICT,
    )


def correction_day_in_future() -> AppError:
    return AppError(
        "CORRECTION_DAY_IN_FUTURE",
        "That Lagos day has not come yet; a correction needs today or an earlier day",
        status_code=status.HTTP_409_CONFLICT,
    )


def correction_day_has_no_trips() -> AppError:
    return AppError(
        "CORRECTION_DAY_HAS_NO_TRIPS",
        "The campaign has no calculated trip on that Lagos day, so there is no pay to correct",
        status_code=status.HTTP_409_CONFLICT,
    )


def correctable_trip_exists(
    campaign_id: InstrumentedAttribute[UUID] | UUID, *, lagos_day: date | None = None
):
    """A calculated trip a correction could reprice (REQ-358, D187): an ended or
    sealed trip of the campaign with a pay calculation, overlapping the Lagos day
    when one is given. The same trips `compute_payout_day_targets` prices, so the
    correction picker and the refusal below can never disagree with a projection.
    Follows the pay history, not the campaign's present dates or status."""
    conditions = [
        TripSession.campaign_id == campaign_id,
        TripSession.status.in_([TripSessionStatus.ENDED.value, TripSessionStatus.SEALED.value]),
        TripSession.ended_at.is_not(None),
        exists().where(PayoutCalculation.trip_session_id == TripSession.id),
    ]
    if lagos_day is not None:
        day_start, day_end = lagos_day_utc_range(lagos_day)
        conditions += [TripSession.started_at < day_end, TripSession.ended_at >= day_start]
    return exists().where(*conditions)


async def ensure_correction_day_applicable(
    session: AsyncSession, *, campaign_id: UUID, lagos_day: date
) -> None:
    """Preview and draft creation only: refuse a future Lagos day and a day with
    no calculated trip. A valid day whose projection comes to no change stays
    allowed, and approval keeps its own fingerprint check."""
    await get_campaign(session, campaign_id)
    if lagos_day > lagos_day_for(utc_now()):
        raise correction_day_in_future()
    if not await session.scalar(select(correctable_trip_exists(campaign_id, lagos_day=lagos_day))):
        raise correction_day_has_no_trips()


@dataclass(frozen=True)
class CampaignDayProjection:
    computations: list[DayComputation]
    projected_delta: dict
    fingerprint: str


async def _affected_driver_ids(
    session: AsyncSession, campaign_id: UUID, lagos_day: date
) -> list[UUID]:
    """Drivers whose ended/sealed trips overlap the campaign's Lagos day.

    Sorted ascending so every projection/execution acquires the per-day
    advisory locks in one deterministic order (no cross-order deadlocks)."""
    day_start, day_end = lagos_day_utc_range(lagos_day)
    rows = await session.execute(
        select(TripSession.driver_profile_id)
        .distinct()
        .where(
            TripSession.campaign_id == campaign_id,
            TripSession.status.in_([TripSessionStatus.ENDED.value, TripSessionStatus.SEALED.value]),
            TripSession.ended_at.is_not(None),
            TripSession.started_at < day_end,
            TripSession.ended_at >= day_start,
        )
        .order_by(TripSession.driver_profile_id)
    )
    return [row[0] for row in rows.all()]


def _projection_payload(computations: list[DayComputation]) -> dict:
    """Owner-facing projected delta: per-trip old vs new amounts plus day
    totals. Decimal amounts are serialized as strings (§6.4.4)."""
    trips = []
    previous_total = Decimal("0.00")
    target_total = Decimal("0.00")
    delta_total = Decimal("0.00")
    adjustment_count = 0
    reversal_count = 0
    currencies: set[str] = set()
    for computation in computations:
        for target in computation.trips:
            trips.append(
                {
                    "trip_session_id": str(target.trip_session_id),
                    "driver_profile_id": str(computation.driver_profile_id),
                    "formula_version": target.formula_version,
                    "currency": target.currency,
                    "previous_posted_amount": str(target.previous_posted_amount),
                    "target_amount": str(target.target_amount),
                    "delta_amount": str(target.delta_amount),
                    "eligible_seconds": target.eligible_seconds,
                    "voided": target.voided,
                    **(
                        {"distance_m_by_day": target.distance_m_by_day}
                        if target.distance_m_by_day is not None
                        else {}
                    ),
                }
            )
            previous_total += target.previous_posted_amount
            target_total += target.target_amount
            delta_total += target.delta_amount
            if target.delta_amount > 0:
                adjustment_count += 1
            elif target.delta_amount < 0:
                reversal_count += 1
            currencies.add(target.currency)
    return {
        "currencies": sorted(currencies),
        "trips": trips,
        "day_totals": {
            "previous_posted_amount": str(quantize_2(previous_total)),
            "target_amount": str(quantize_2(target_total)),
            "delta_amount": str(quantize_2(delta_total)),
            "projected_adjustment_count": adjustment_count,
            "projected_reversal_count": reversal_count,
            "trip_count": len(trips),
        },
    }


async def _projection_fingerprint(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    lagos_day: date,
    computations: list[DayComputation],
) -> str:
    """PR12 inputs hash: per affected trip its stored calculation
    inputs_fingerprint, its CURRENT ping-set fingerprint, and its governing
    rule-row or frozen-binding values (with resolved eligibility params); the
    campaign window and zone-state fingerprint the classifier would use; cap
    parameters and formula versions; and the day's posted non-voided ledger
    entries (id, type, amount, currency). Any drift in these at approve or
    execute time marks the order stale."""
    trip_inputs = []
    trip_ids: list[UUID] = []
    for computation in computations:
        for target in computation.trips:
            trip_ids.append(target.trip_session_id)
            trip_inputs.append(
                {
                    "trip_session_id": target.trip_session_id,
                    "driver_profile_id": computation.driver_profile_id,
                    "formula_version": target.formula_version,
                    "stored_inputs_fingerprint": target.stored_inputs_fingerprint,
                    "current_ping_fingerprint": target.current_ping_fingerprint,
                    "governing_values": target.governing_values,
                    "voided": target.voided,
                }
            )
    ledger_rows: list[dict] = []
    if trip_ids:
        entries = await session.execute(
            select(EarningsLedgerEntry)
            .where(
                EarningsLedgerEntry.trip_session_id.in_(trip_ids),
                EarningsLedgerEntry.status != EarningsLedgerEntryStatus.VOIDED.value,
            )
            .order_by(EarningsLedgerEntry.id)
        )
        ledger_rows = [
            {
                "id": entry.id,
                "entry_type": entry.entry_type,
                "amount": entry.amount,
                "currency": entry.currency,
            }
            for entry in entries.scalars().all()
        ]
    return stable_source_fingerprint(
        {
            "campaign_id": campaign_id,
            "lagos_day": lagos_day.isoformat(),
            "trips": trip_inputs,
            "ledger_entries": ledger_rows,
        }
    )


async def project_campaign_day(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    lagos_day: date,
    settings: Settings,
) -> CampaignDayProjection:
    """The PR6 core in dry-run across every affected driver of the day.

    Acquires the same per-driver/day advisory locks as the pipeline (sorted
    driver order) so the projection is a consistent snapshot; writes nothing.
    """
    await get_campaign(session, campaign_id)
    driver_ids = await _affected_driver_ids(session, campaign_id, lagos_day)
    computations = [
        await compute_payout_day_targets(
            session,
            campaign_id=campaign_id,
            driver_profile_id=driver_id,
            lagos_date=lagos_day,
            settings=settings,
        )
        for driver_id in driver_ids
    ]
    fingerprint = await _projection_fingerprint(
        session,
        campaign_id=campaign_id,
        lagos_day=lagos_day,
        computations=computations,
    )
    return CampaignDayProjection(
        computations=computations,
        projected_delta=_projection_payload(computations),
        fingerprint=fingerprint,
    )


async def create_correction_order(
    session: AsyncSession,
    *,
    campaign_id: UUID,
    lagos_day: date,
    reason: str,
    created_by_user_id: UUID,
    settings: Settings,
) -> PayoutCorrectionOrder:
    """Project the campaign day and persist it as a draft order (C1: the
    named adjuster's proposal, value-complete before anyone approves)."""
    await require_active_admin(
        session, created_by_user_id, capability=Capability.PAY_CORRECTIONS_MANAGE
    )
    reason = _reason(reason)
    await ensure_correction_day_applicable(session, campaign_id=campaign_id, lagos_day=lagos_day)
    projection = await project_campaign_day(
        session, campaign_id=campaign_id, lagos_day=lagos_day, settings=settings
    )
    order = PayoutCorrectionOrder(
        campaign_id=campaign_id,
        lagos_day=lagos_day,
        status=PayoutCorrectionOrderStatus.DRAFT.value,
        created_by_user_id=created_by_user_id,
        reason=reason,
        projected_delta=projection.projected_delta,
        projection_fingerprint=projection.fingerprint,
        projected_at=utc_now(),
    )
    session.add(order)
    await session.flush()
    await session.refresh(order)
    return order


async def get_correction_order(
    session: AsyncSession,
    order_id: UUID,
    *,
    for_update: bool = False,
) -> PayoutCorrectionOrder:
    query = select(PayoutCorrectionOrder).where(PayoutCorrectionOrder.id == order_id)
    if for_update:
        query = query.with_for_update()
    order = await session.scalar(query)
    if order is None:
        raise correction_order_not_found()
    return order


async def list_correction_orders(
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
    campaign_id: UUID | None = None,
    order_status: PayoutCorrectionOrderStatus | None = None,
    oldest_first: bool = False,
) -> tuple[list[PayoutCorrectionOrder], int]:
    conditions = []
    if campaign_id is not None:
        conditions.append(PayoutCorrectionOrder.campaign_id == campaign_id)
    if order_status is not None:
        conditions.append(PayoutCorrectionOrder.status == order_status.value)
    total = await session.scalar(
        select(func.count()).select_from(PayoutCorrectionOrder).where(*conditions)
    )
    result = await session.execute(
        select(PayoutCorrectionOrder)
        .where(*conditions)
        .order_by(
            PayoutCorrectionOrder.created_at.asc()
            if oldest_first
            else PayoutCorrectionOrder.created_at.desc(),
            PayoutCorrectionOrder.id.desc(),
        )
        .limit(limit)
        .offset(offset)
    )
    return list(result.scalars().all()), int(total or 0)


async def _mark_stale_and_raise(
    session: AsyncSession,
    order: PayoutCorrectionOrder,
    *,
    actor_user_id: UUID,
    action: str,
    current_fingerprint: str,
) -> None:
    """Persist the stale transition (with its own audit event) even though the
    caller's request fails with 409: the API error handler rolls the request
    transaction back, so the stale status must be committed here first."""
    previous_status = order.status
    order.status = PayoutCorrectionOrderStatus.STALE.value
    order.decided_at = utc_now()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_correction_order.stale",
        entity_type="payout_correction_order",
        entity_id=str(order.id),
        metadata={
            "campaign_id": str(order.campaign_id),
            "lagos_day": order.lagos_day.isoformat(),
            "reason": order.reason,
            "created_by_user_id": str(order.created_by_user_id),
            "detected_during": action,
            "status_before": previous_status,
            "status_after": order.status,
            "projection_fingerprint": order.projection_fingerprint,
            "current_fingerprint": current_fingerprint,
        },
    )
    await session.commit()
    raise correction_order_stale()


def _execution_result_payload(
    outcomes: list[RecomputeDayOutcome],
    *,
    executed_at: datetime,
    executed_by_user_id: UUID,
    release_at: datetime | None,
) -> dict:
    drivers = []
    adjustment_count = 0
    reversal_count = 0
    for outcome in outcomes:
        adjustment_count += outcome.adjustment_count
        reversal_count += outcome.reversal_count
        drivers.append(
            {
                "driver_profile_id": str(outcome.driver_profile_id),
                "adjustment_count": outcome.adjustment_count,
                "reversal_count": outcome.reversal_count,
                "trips": [
                    {
                        "trip_session_id": str(trip.trip_session_id),
                        "payout_calculation_id": (
                            str(trip.payout_calculation_id)
                            if trip.payout_calculation_id is not None
                            else None
                        ),
                        "previous_posted_amount": str(trip.previous_posted_amount),
                        "target_amount": str(trip.target_amount),
                        "delta_amount": str(trip.delta_amount),
                        "entry_id": (str(trip.entry.id) if trip.entry is not None else None),
                        "entry_type": (trip.entry.entry_type if trip.entry is not None else None),
                        "entry_status": (trip.entry.status if trip.entry is not None else None),
                        "voided": trip.voided,
                        **(
                            {
                                "distance_m_by_day": trip.distance_m_by_day,
                                "amount_by_day": trip.amount_by_day,
                            }
                            if trip.distance_m_by_day is not None
                            else {}
                        ),
                    }
                    for trip in outcome.trips
                ],
            }
        )
    return {
        "executed_at": executed_at.isoformat(),
        "executed_by_user_id": str(executed_by_user_id),
        "release_at": release_at.isoformat() if release_at is not None else None,
        "adjustment_count": adjustment_count,
        "reversal_count": reversal_count,
        "drivers": drivers,
    }


async def approve_correction_order(
    session: AsyncSession,
    *,
    order_id: UUID,
    actor_user_id: UUID,
    release_at: datetime | None,
    request_metadata: dict,
    settings: Settings,
    reason: str,
) -> tuple[PayoutCorrectionOrder, bool]:
    """Approve and apply the saved preview exactly once.

    Returns (order, executed_now). A concurrent or repeated execute
    serializes on the row lock, observes status 'executed', and returns the
    recorded execution_result without recomputing anything. The status flip,
    execution_result, and every ledger write share one transaction — a crash
    before commit leaves the order draft and no money written."""
    await require_active_admin(session, actor_user_id, capability=Capability.PAY_CORRECTIONS_MANAGE)
    reason = _reason(reason)
    order = await get_correction_order(session, order_id, for_update=True)
    if order.status == PayoutCorrectionOrderStatus.EXECUTED.value:
        return order, False
    if order.status != PayoutCorrectionOrderStatus.DRAFT.value:
        raise correction_order_invalid_state(order.status, "approve")
    projection = await project_campaign_day(
        session,
        campaign_id=order.campaign_id,
        lagos_day=order.lagos_day,
        settings=settings,
    )
    if projection.fingerprint != order.projection_fingerprint:
        await _mark_stale_and_raise(
            session,
            order,
            actor_user_id=actor_user_id,
            action="approve",
            current_fingerprint=projection.fingerprint,
        )
    has_positive_delta = any(
        target.delta_amount > 0
        for computation in projection.computations
        for target in computation.trips
    )
    if has_positive_delta and release_at is None:
        raise correction_release_at_required()

    from app.services.disbursements import lock_payout_chains
    from app.services.payout_balances import lock_driver_money_scope

    chains = await lock_payout_chains(
        session,
        trip_ids=tuple(
            target.trip_session_id
            for computation in projection.computations
            for target in computation.trips
        ),
    )
    for computation in sorted(
        projection.computations, key=lambda item: str(item.driver_profile_id)
    ):
        await lock_driver_money_scope(
            session,
            driver_profile_id=computation.driver_profile_id,
            currency=computation.currency or "",
        )
    executed_at = utc_now()
    outcomes = [
        await write_day_differentials(
            session,
            computation=computation,
            request_metadata=request_metadata,
            recompute_at=executed_at,
            correction_order_id=order.id,
            release_at=release_at,
            chain_authority=chains,
        )
        for computation in projection.computations
    ]
    order.execution_result = _execution_result_payload(
        outcomes,
        executed_at=executed_at,
        executed_by_user_id=actor_user_id,
        release_at=release_at,
    )
    order.status = PayoutCorrectionOrderStatus.EXECUTED.value
    order.approved_by_user_id = actor_user_id
    order.decided_at = executed_at
    order.executed_by_user_id = actor_user_id
    order.executed_at = executed_at
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.payout_correction_order.approved",
        entity_type="payout_correction_order",
        entity_id=str(order.id),
        metadata={
            "reason": reason,
            "projection_reason": order.reason,
            "projection_fingerprint": order.projection_fingerprint,
            "release_at": release_at.isoformat() if release_at else None,
        },
    )
    return order, True
