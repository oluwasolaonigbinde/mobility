"""Super Admin overview summary (REQ-346 stage 1).

Every figure is read from stored data with the exact definitions in the stage 1
contract. Day and month are Africa/Lagos calendar periods (half-open). Money is
NGN. A figure that cannot be read is null ("Unavailable"), never 0.
"""

from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from itertools import groupby
from typing import Any
from uuid import UUID

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.billing import (
    Invoice,
    InvoiceStatus,
    PaymentReceipt,
    ReceiptLifecycleEvent,
)
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutBatchLine,
)
from app.models.driver import DriverProfile
from app.models.payout import EarningsLedgerEntry
from app.models.trip import LocationPing, TripSession
from app.models.trip_analytics import FraudFlag
from app.models.user import User
from app.services.fraud_holds import fraud_hold_active_clause
from app.services.payouts.common import LAGOS_TZ, lagos_day_for, lagos_day_utc_range
from app.services.work_sources import (
    car_approval_expired_clause,
    car_approval_valid_until,
    driver_stage_expression,
    inactive_car_clause,
    inactive_car_since,
    open_offer_clause,
    running_job_clause,
    trip_review_late_clause,
    work_sources,
)

CURRENCY = "NGN"
MONEY_QUANTUM = Decimal("0.01")
# Ledger entries per canonical balance read: keeps each read's bind parameters
# (about two per entry) well under asyncpg's 32,767 limit.
OWED_TO_DRIVERS_GROUP_ENTRIES = 5000


def lagos_month_utc_range(day: date) -> tuple[datetime, datetime]:
    start = datetime.combine(day.replace(day=1), time.min, tzinfo=LAGOS_TZ)
    following = (start.replace(day=28) + timedelta(days=4)).replace(day=1)
    return start.astimezone(UTC), following.astimezone(UTC)


def _money(value: Decimal | None) -> str:
    return str((value or Decimal("0")).quantize(MONEY_QUANTUM))


async def _readable[T](session: AsyncSession, read: Callable[[], Awaitable[T]]) -> T | None:
    """Run one figure in a savepoint; a read failure gives null, not 0."""
    try:
        async with session.begin_nested():
            return await read()
    except (SQLAlchemyError, ArithmeticError, RuntimeError, ValueError):
        return None


async def _active_campaigns(session: AsyncSession, now: datetime) -> int:
    return int(
        await session.scalar(
            select(func.count())
            .select_from(Campaign)
            .where(
                Campaign.status == "active",
                or_(Campaign.end_at.is_(None), Campaign.end_at > now),
            )
        )
        or 0
    )


async def _cars_drove_today(session: AsyncSession, now: datetime) -> int:
    """Different cars with a location point today on a trip of a running job, so
    never more than the cars on running jobs (REQ-359 K3)."""
    start, end = lagos_day_utc_range(lagos_day_for(now))
    return int(
        await session.scalar(
            select(func.count(func.distinct(TripSession.vehicle_id)))
            .select_from(LocationPing)
            .join(TripSession, TripSession.id == LocationPing.trip_session_id)
            .join(CampaignAssignment, CampaignAssignment.id == TripSession.assignment_id)
            .where(
                LocationPing.recorded_at >= start,
                LocationPing.recorded_at < end,
                running_job_clause(),
            )
        )
        or 0
    )


async def _cars_on_jobs(session: AsyncSession) -> int:
    """Different cars on running jobs (REQ-359 K3)."""
    return int(
        await session.scalar(
            select(func.count(func.distinct(CampaignAssignment.vehicle_id))).where(
                running_job_clause()
            )
        )
        or 0
    )


def received_in_month_clause(start: datetime, end: datetime) -> Any:
    """Naira receipts (PaymentReceipt rows) confirmed in [start, end) and not
    since reversed: the Overview's "received" figure and the Received list."""
    reversed_ = (
        select(ReceiptLifecycleEvent.id)
        .where(
            ReceiptLifecycleEvent.receipt_id == PaymentReceipt.id,
            ReceiptLifecycleEvent.status == "reversed",
        )
        .correlate(PaymentReceipt)
        .exists()
    )
    confirmed_in_month = (
        select(ReceiptLifecycleEvent.id)
        .where(
            ReceiptLifecycleEvent.receipt_id == PaymentReceipt.id,
            ReceiptLifecycleEvent.status == "confirmed",
            ReceiptLifecycleEvent.occurred_at >= start,
            ReceiptLifecycleEvent.occurred_at < end,
        )
        .correlate(PaymentReceipt)
        .exists()
    )
    return and_(PaymentReceipt.currency == CURRENCY, confirmed_in_month, ~reversed_)


async def _received_this_month(session: AsyncSession, now: datetime) -> str:
    """Receipts confirmed in the month, excluding those since reversed."""
    start, end = lagos_month_utc_range(lagos_day_for(now))
    total = await session.scalar(
        select(func.sum(PaymentReceipt.amount)).where(received_in_month_clause(start, end))
    )
    return _money(total)


async def _paid_to_drivers_this_month(session: AsyncSession, now: datetime) -> str:
    """Lines still succeeded whose success was applied in the month: the line's
    recorded application time, backed by applied provider success evidence.
    Duplicate evidence counts the line once."""
    from app.services.payout_operations import paid_line_clause

    start, end = lagos_month_utc_range(lagos_day_for(now))
    total = await session.scalar(
        select(func.sum(PayoutBatchLine.amount)).where(
            paid_line_clause(),
            PayoutBatchLine.currency == CURRENCY,
            PayoutBatchLine.reconciled_at >= start,
            PayoutBatchLine.reconciled_at < end,
        )
    )
    return _money(total)


async def _owed_by_advertisers(session: AsyncSession) -> str:
    from app.services.billing.invoices import outstanding_invoice_totals

    organization_ids = list(
        await session.scalars(
            select(Invoice.organization_id)
            .where(Invoice.status == InvoiceStatus.ISSUED)
            .distinct()
            .order_by(Invoice.organization_id)
        )
    )
    totals = await outstanding_invoice_totals(session, organization_ids)
    amount = sum(
        (
            Decimal(row["amount"])
            for rows in totals.values()
            for row in rows
            if row["currency"] == CURRENCY
        ),
        Decimal("0"),
    )
    return _money(amount)


async def _owed_to_drivers(session: AsyncSession) -> tuple[str, str]:
    """Canonical trip balances: not yet released + released and unpaid; the
    on-hold part counts each trip with an open or confirmed flag once.

    The canonical helper binds every entry id it is given, so entries go to it
    in bounded groups of complete trips. A trip's position depends only on its
    own entries, lines and the recovery offsets it funds or receives, so a
    recovery offset across trips counts the same in any grouping."""
    from app.services.payout_balances import trip_money_positions

    entries = (
        await session.scalars(
            select(EarningsLedgerEntry)
            .where(EarningsLedgerEntry.currency == CURRENCY)
            .order_by(EarningsLedgerEntry.trip_session_id, EarningsLedgerEntry.id)
        )
    ).all()
    positions = {}
    group: list[EarningsLedgerEntry] = []
    for _trip_id, trip_entries in groupby(entries, key=lambda entry: entry.trip_session_id):
        trip_entries = list(trip_entries)
        if group and len(group) + len(trip_entries) > OWED_TO_DRIVERS_GROUP_ENTRIES:
            positions.update(await trip_money_positions(session, group))
            group = []
        group.extend(trip_entries)
    positions.update(await trip_money_positions(session, group))
    held_trips = set(
        await session.scalars(
            select(FraudFlag.trip_session_id).where(fraud_hold_active_clause()).distinct()
        )
    )
    owed = Decimal("0")
    held = Decimal("0")
    for (trip_id, _currency), position in positions.items():
        amount = position.not_released + position.unpaid_authority
        owed += amount
        if trip_id in held_trips:
            held += amount
    return _money(owed), _money(held)


async def _attention(
    session: AsyncSession, now: datetime, failed: list[UUID]
) -> list[dict[str, Any]]:
    from app.services.automatic_payouts import alert_department_expression

    queries = {
        # The same rule as Reviews > Trips' Late filter (REQ-359 K1).
        "suspicious_trips_past_review": select(
            func.count(func.distinct(FraudFlag.trip_session_id)), func.min(FraudFlag.detected_at)
        ).where(trip_review_late_clause(now)),
        "failed_driver_payments": select(
            func.count(), func.min(PayoutBatchLine.last_provider_evidence_at)
        ).where(PayoutBatchLine.id.in_(failed)),
        # The same predicates as the Operations job lists (round 2 B7).
        "expired_car_approvals": select(func.count(), func.min(car_approval_valid_until())).where(
            car_approval_expired_clause()
        ),
        "inactive_cars": select(func.count(), func.min(inactive_car_since())).where(
            inactive_car_clause()
        ),
        "system_health_alerts": select(
            func.count(), func.min(PayoutAutomaticAlert.created_at)
        ).where(
            PayoutAutomaticAlert.resolved_at.is_(None),
            alert_department_expression() == "super_admin",
        ),
    }
    items = []
    for kind, query in queries.items():
        count, since = (await session.execute(query)).one()
        if count:
            items.append({"kind": kind, "count": int(count), "since": since})
    return items


async def _campaign_pipeline(session: AsyncSession, now: datetime) -> dict[str, int]:
    ended = and_(
        Campaign.status.in_(("approved", "active", "paused")),
        Campaign.end_at.is_not(None),
        Campaign.end_at <= now,
    )
    stage = case(
        (ended, "ended"),
        (Campaign.status == "pending_review", "in_review"),
        else_=Campaign.status,
    )
    rows = (await session.execute(select(stage, func.count()).group_by(stage))).all()
    counts = {key: int(value) for key, value in rows}
    return {
        key: counts.get(key, 0) for key in ("in_review", "approved", "active", "paused", "ended")
    }


async def _driver_pipeline(session: AsyncSession) -> dict[str, int]:
    """One stage per driver from the expression the driver list filters by, so
    each stage equals its list total and the stages never overlap."""
    stage = driver_stage_expression()
    rows = (
        await session.execute(
            select(stage, func.count())
            .select_from(DriverProfile)
            .join(User, User.id == DriverProfile.user_id)
            .group_by(stage)
        )
    ).all()
    counts = {key: int(value) for key, value in rows}
    return {key: counts.get(key, 0) for key in ("applied", "approved", "available", "on_a_job")}


async def _offers_waiting(session: AsyncSession) -> int:
    """Offers waiting for the driver: the Jobs > Offer sent list's rule (REQ-359 K4)."""
    return int(await session.scalar(select(func.count()).where(open_offer_clause())) or 0)


async def operations_summary(session: AsyncSession, *, now: datetime) -> dict[str, Any]:
    """Operations' Today figures, each from the Overview's own function."""

    async def drivers_available() -> int:
        return (await _driver_pipeline(session))["available"]

    return {
        "figures": {
            "active_campaigns": await _readable(session, lambda: _active_campaigns(session, now)),
            "cars_drove_today": await _readable(session, lambda: _cars_drove_today(session, now)),
            "cars_on_jobs": await _readable(session, lambda: _cars_on_jobs(session)),
            "drivers_available": await _readable(session, drivers_available),
            "offers_waiting": await _readable(session, lambda: _offers_waiting(session)),
        }
    }


async def finance_summary(session: AsyncSession, *, now: datetime) -> dict[str, Any]:
    """Finance's Dashboard figures, each from the Overview's own function."""
    owed = await _readable(session, lambda: _owed_to_drivers(session))
    return {
        "figures": {
            "received_this_month": await _readable(
                session, lambda: _received_this_month(session, now)
            ),
            "owed_by_advertisers": await _readable(session, lambda: _owed_by_advertisers(session)),
            "paid_to_drivers_this_month": await _readable(
                session, lambda: _paid_to_drivers_this_month(session, now)
            ),
            "owed_to_drivers": owed[0] if owed else None,
            "owed_to_drivers_on_hold": owed[1] if owed else None,
        }
    }


async def overview_summary(session: AsyncSession, *, now: datetime) -> dict[str, Any]:
    owed = await _readable(session, lambda: _owed_to_drivers(session))
    figures = {
        "active_campaigns": await _readable(session, lambda: _active_campaigns(session, now)),
        "cars_drove_today": await _readable(session, lambda: _cars_drove_today(session, now)),
        "cars_on_jobs": await _readable(session, lambda: _cars_on_jobs(session)),
        "received_this_month": await _readable(session, lambda: _received_this_month(session, now)),
        "paid_to_drivers_this_month": await _readable(
            session, lambda: _paid_to_drivers_this_month(session, now)
        ),
        "owed_by_advertisers": await _readable(session, lambda: _owed_by_advertisers(session)),
        "owed_to_drivers": owed[0] if owed else None,
        "owed_to_drivers_on_hold": owed[1] if owed else None,
    }
    # Work and attention have no "Unavailable" form: a failed read fails the
    # request, so the page shows its error state rather than "0 waiting".
    from app.services.disbursements import failed_payment_retry_amounts

    # One read of the failed payments for both the work count and attention.
    failed = list(await failed_payment_retry_amounts(session))
    sources = await work_sources(session, failed_payments=failed)
    return {
        "currency": CURRENCY,
        "figures": figures,
        "sources": [
            {
                "id": source.id,
                "department": source.department.value,
                "count": source.count,
                "oldest_at": source.oldest_at,
            }
            for source in sources
        ],
        "attention": await _attention(session, now, failed),
        "pipelines": {
            "campaigns": await _readable(session, lambda: _campaign_pipeline(session, now)),
            "drivers": await _readable(session, lambda: _driver_pipeline(session)),
        },
    }
