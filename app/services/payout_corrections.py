"""Audited staff pay corrections: preview, approve and apply, or stale."""

from dataclasses import dataclass
from datetime import date, datetime
from uuid import UUID

from fastapi import status
from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.campaign import Campaign
from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    PayoutCalculation,
    PayoutCorrectionOrder,
    PayoutCorrectionOrderStatus,
)
from app.models.trip import TripSession
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.disbursements import _reason
from app.services.payout_eligibility import lagos_week_start
from app.services.payouts.common import (
    correction_release_at_required,
    lagos_day_for,
    trip_touches_week,
    utc_now,
)
from app.services.payouts.corrections import (
    WeekComputation,
    compute_week_targets,
    write_week_corrections,
)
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


def correctable_trip_exists(
    driver_profile_id: InstrumentedAttribute[UUID] | UUID, *, week: date | None = None
):
    """A priced trip a correction could reprice (REQ-358, D187), touching the pay
    week when one is given: the trips `compute_week_targets` prices, so the driver
    picker and the refusal below can never disagree with a projection."""
    conditions = [
        TripSession.driver_profile_id == driver_profile_id,
        exists().where(PayoutCalculation.trip_session_id == TripSession.id),
    ]
    if week is not None:
        conditions.append(trip_touches_week(week))
    return exists().where(*conditions)


async def ensure_correction_week_applicable(
    session: AsyncSession, *, driver_profile_id: UUID, week: date
) -> None:
    """Preview and draft creation only: refuse a day that starts no pay week, a
    future week and a week with no priced trip. A valid week whose projection comes
    to no change stays allowed, and approval keeps its own fingerprint check."""
    if week != lagos_week_start(week):
        raise AppError(
            "CORRECTION_WEEK_START_INVALID",
            "A pay week starts on a Monday",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    if week > lagos_day_for(utc_now()):
        raise AppError(
            "CORRECTION_WEEK_IN_FUTURE",
            "That week has not started yet; choose this week or an earlier one",
            status_code=status.HTTP_409_CONFLICT,
        )
    if not await session.scalar(select(correctable_trip_exists(driver_profile_id, week=week))):
        raise AppError(
            "CORRECTION_WEEK_HAS_NO_TRIPS",
            "The driver has no calculated trip in that week, so there is no pay to correct",
            status_code=status.HTTP_409_CONFLICT,
        )


@dataclass(frozen=True)
class WeekProjection:
    computation: WeekComputation
    projected_delta: dict
    fingerprint: str


async def _projection_payload(session: AsyncSession, computation: WeekComputation) -> dict:
    """Owner-facing projected delta: per-trip old vs new time and amounts, with the
    trip's start and campaign, plus week totals. Decimal amounts are serialized as
    strings (§6.4.4)."""
    targets = computation.targets
    campaign_names = {
        campaign_id: name
        for campaign_id, name in await session.execute(
            select(Campaign.id, Campaign.name).where(
                Campaign.id.in_({target.trip.campaign_id for target in targets})
            )
        )
    }
    return {
        "currencies": sorted({target.calculation.currency for target in targets}),
        "trips": [
            {
                **target.as_record(),
                "started_at": target.trip.started_at.isoformat(),
                "campaign_name": campaign_names[target.trip.campaign_id],
            }
            for target in targets
        ],
        "week_totals": {
            "previous_posted_amount": str(sum(t.previous_posted_amount for t in targets)),
            "target_amount": str(sum(t.target_amount for t in targets)),
            "delta_amount": str(sum(t.delta_amount for t in targets)),
            "projected_adjustment_count": sum(t.delta_amount > 0 for t in targets),
            "projected_reversal_count": sum(t.delta_amount < 0 for t in targets),
            "trip_count": len(targets),
        },
    }


async def _projection_fingerprint(session: AsyncSession, computation: WeekComputation) -> str:
    """PR12 inputs hash: every trip of the driver touching the week and its evidence,
    also one never priced; per priced trip its stored inputs, CURRENT ping set, status gate, frozen
    terms and resulting position; and the trips' posted ledger entries. Any drift at
    approval marks the order stale."""
    ledger_entries = await session.scalars(
        select(EarningsLedgerEntry)
        .where(
            EarningsLedgerEntry.trip_session_id.in_([trip.id for trip in computation.trips]),
            EarningsLedgerEntry.status != EarningsLedgerEntryStatus.VOIDED.value,
        )
        .order_by(EarningsLedgerEntry.id)
    )
    return stable_source_fingerprint(
        {
            "driver_profile_id": computation.driver_profile_id,
            "lagos_week_start": computation.week.isoformat(),
            "trips": [
                {
                    "id": trip.id,
                    "assignment_id": trip.assignment_id,
                    "status": trip.status,
                    "started_at": trip.started_at,
                    "ended_at": trip.ended_at,
                    "evidence_root_sha256": trip.evidence_manifest_root_sha256,
                    "evidence_adjudicated_at": trip.evidence_adjudicated_at,
                }
                for trip in computation.trips
            ],
            "targets": [
                {
                    **target.as_record(),
                    "stored_inputs_fingerprint": target.calculation.inputs_fingerprint,
                    "current_ping_fingerprint": target.ping_fingerprint,
                    "governing_values": target.governing_values,
                }
                for target in computation.targets
            ],
            "ledger_entries": [
                {
                    "id": entry.id,
                    "entry_type": entry.entry_type,
                    "amount": entry.amount,
                    "currency": entry.currency,
                }
                for entry in ledger_entries
            ],
        }
    )


async def project_driver_week(
    session: AsyncSession, *, driver_profile_id: UUID, week: date, settings: Settings
) -> WeekProjection:
    """The week recomputed without writing, under the locks pricing takes."""
    computation = await compute_week_targets(
        session, driver_profile_id=driver_profile_id, week=week, settings=settings
    )
    return WeekProjection(
        computation=computation,
        projected_delta=await _projection_payload(session, computation),
        fingerprint=await _projection_fingerprint(session, computation),
    )


async def create_correction_order(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    week: date,
    reason: str,
    created_by_user_id: UUID,
    settings: Settings,
) -> PayoutCorrectionOrder:
    """Project the driver's week and persist it as a draft order (C1: the
    named adjuster's proposal, value-complete before anyone approves)."""
    await require_active_admin(
        session, created_by_user_id, capability=Capability.PAY_CORRECTIONS_MANAGE
    )
    reason = _reason(reason)
    await ensure_correction_week_applicable(session, driver_profile_id=driver_profile_id, week=week)
    projection = await project_driver_week(
        session, driver_profile_id=driver_profile_id, week=week, settings=settings
    )
    order = PayoutCorrectionOrder(
        driver_profile_id=driver_profile_id,
        lagos_week_start=week,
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
    driver_profile_id: UUID | None = None,
    order_status: PayoutCorrectionOrderStatus | None = None,
    oldest_first: bool = False,
) -> tuple[list[PayoutCorrectionOrder], int]:
    conditions = []
    if driver_profile_id is not None:
        conditions.append(PayoutCorrectionOrder.driver_profile_id == driver_profile_id)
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
            "driver_profile_id": str(order.driver_profile_id),
            "lagos_week_start": order.lagos_week_start.isoformat(),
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
    projection = await project_driver_week(
        session,
        driver_profile_id=order.driver_profile_id,
        week=order.lagos_week_start,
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
    targets = projection.computation.targets
    if release_at is None and any(target.delta_amount > 0 for target in targets):
        raise correction_release_at_required()

    executed_at = utc_now()
    order.execution_result = {
        "executed_at": executed_at.isoformat(),
        "executed_by_user_id": str(actor_user_id),
        "release_at": release_at.isoformat() if release_at is not None else None,
        "adjustment_count": sum(target.delta_amount > 0 for target in targets),
        "reversal_count": sum(target.delta_amount < 0 for target in targets),
        "trips": await write_week_corrections(
            session,
            computation=projection.computation,
            correction_order_id=order.id,
            request_metadata=request_metadata,
            executed_at=executed_at,
            release_at=release_at,
        ),
    }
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
