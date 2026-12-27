"""Read-only operational predicates; Finance owns every resulting resolution."""

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.adapters.messaging.email import email_is_available
from app.core.config import Settings
from app.core.gps_health import gps_window, minute_key
from app.models.billing import PaymentGatewayEvent, PaymentGatewayProcessingAttempt
from app.models.campaign import Campaign
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutAutomaticAlertKind,
    PayoutAutomaticControl,
    PayoutBatchLine,
    PayoutProviderEvent,
    PayoutProviderEventProcessingAttempt,
    PayoutSubmissionIntent,
)
from app.models.driver import DriverProfile
from app.models.notification import Notification
from app.models.trip import LocationPingBatch, TripSession
from app.models.user import User
from app.models.vehicle import Vehicle
from app.services.automatic_payouts import _key, raise_alert
from app.services.billing.gateway import payment_event_is_stopped
from app.services.data_lifecycle import check_partition_coverage
from app.services.unexpected_errors import report_unexpected

CHECKS = frozenset(
    {
        "stuck_payouts",
        "unprocessed_webhooks",
        "stopped_payment_events",
        "paused_payouts",
        "gps_rejections",
        "gps_telemetry_unavailable",
        "stale_trips",
        "partition_coverage",
        "email_failures",
        "email_unavailable",
    }
)
COUNT_LIMIT = 1000


async def _count(session: AsyncSession, query: Any) -> int:
    # Only a bounded count is needed to route investigation; never load payloads.
    return int(
        await session.scalar(select(func.count()).select_from(query.limit(COUNT_LIMIT).subquery()))
        or 0
    )


async def stuck_payouts(session: AsyncSession, now: datetime) -> int:
    latest_intent = (
        select(func.max(PayoutSubmissionIntent.updated_at))
        .where(PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id)
        .scalar_subquery()
    )
    lines = select(PayoutBatchLine.id).where(
        PayoutBatchLine.status == "submitted",
        func.greatest(
            PayoutBatchLine.created_at, PayoutBatchLine.last_provider_evidence_at, latest_intent
        )
        < now - timedelta(hours=1),
    )
    # Pending/claimed/query-only intents are the durable submitting state.
    intents = select(PayoutSubmissionIntent.id).where(
        PayoutSubmissionIntent.state.in_(("pending", "claimed", "query_only")),
        PayoutSubmissionIntent.updated_at < now - timedelta(hours=1),
    )
    return min(COUNT_LIMIT, await _count(session, lines) + await _count(session, intents))


async def unprocessed_webhooks(session: AsyncSession, now: datetime) -> int:
    cutoff = now - timedelta(minutes=15)
    payment_done = exists().where(
        PaymentGatewayProcessingAttempt.gateway_event_id == PaymentGatewayEvent.id,
        PaymentGatewayProcessingAttempt.outcome.in_(
            ("confirmed", "confirmed_unallocated", "ignored_failed")
        ),
    )
    payout_done = exists().where(
        PayoutProviderEventProcessingAttempt.provider_event_id == PayoutProviderEvent.id,
        PayoutProviderEventProcessingAttempt.outcome == "processed",
    )
    payments = await _count(
        session,
        select(PaymentGatewayEvent.id).where(
            PaymentGatewayEvent.received_at < cutoff, ~payment_done
        ),
    )
    payouts = await _count(
        session,
        select(PayoutProviderEvent.id).where(
            PayoutProviderEvent.received_at < cutoff, ~payout_done
        ),
    )
    return min(COUNT_LIMIT, payments + payouts)


def last_location_at() -> Any:
    """The trip's last accepted location ping (correlated to TripSession)."""

    return (
        select(func.max(LocationPingBatch.received_at))
        .where(
            LocationPingBatch.trip_session_id == TripSession.id,
            LocationPingBatch.pings_accepted > 0,
        )
        .correlate(TripSession)
        .scalar_subquery()
    )


def stale_trip_clause(now: datetime, settings: Settings) -> ColumnElement[bool]:
    """Trips not reporting: the one predicate for the alert and its list."""

    return or_(
        and_(
            TripSession.status == "active",
            func.greatest(TripSession.started_at, last_location_at()) < now - timedelta(minutes=30),
        ),
        and_(
            TripSession.status == "ended",
            TripSession.sealed_at.is_(None),
            TripSession.evidence_adjudicated_at.is_(None),
            TripSession.ended_at < now - timedelta(seconds=settings.trip_seal_grace_seconds),
        ),
    )


async def stale_trips(session: AsyncSession, now: datetime, settings: Settings) -> int:
    return await _count(session, select(TripSession.id).where(stale_trip_clause(now, settings)))


async def stale_trip_total(session: AsyncSession, now: datetime, settings: Settings) -> int:
    """Uncapped count of trips not reporting; equals the list total."""

    return int(
        await session.scalar(
            select(func.count()).select_from(TripSession).where(stale_trip_clause(now, settings))
        )
        or 0
    )


def _gps_failure_key(now: datetime) -> str:
    return _key(
        "cardvert-automatic-payout-alert-v1",
        PayoutAutomaticAlertKind.BUSINESS_HEALTH.value,
        "gps_telemetry_unavailable",
        now.astimezone(UTC).date().isoformat(),
    )


async def record_gps_counter_failure(session: AsyncSession, *, now: datetime) -> None:
    await publish_health_alerts(session, now=now, counts={"gps_telemetry_unavailable": 1})
    alert = await session.scalar(
        select(PayoutAutomaticAlert)
        .where(PayoutAutomaticAlert.dedupe_key == _gps_failure_key(now))
        .with_for_update()
    )
    assert alert is not None
    # The failed minute must leave the 15-complete-minute window before any
    # readable counters can prove health. Resolution never clears this signal.
    until = now.astimezone(UTC).replace(second=0, microsecond=0) + timedelta(minutes=16)
    previous = alert.detail.get("counter_incomplete_until")
    if previous is None or datetime.fromisoformat(previous) < until:
        alert.detail = {**alert.detail, "counter_incomplete_until": until.isoformat()}
    await session.flush()


async def _gps_counter_incomplete(session: AsyncSession, now: datetime) -> bool:
    details = await session.scalars(
        select(PayoutAutomaticAlert.detail).where(
            PayoutAutomaticAlert.dedupe_key.in_(
                (_gps_failure_key(now), _gps_failure_key(now - timedelta(days=1)))
            )
        )
    )
    return any(
        datetime.fromisoformat(detail["counter_incomplete_until"]) > now
        for detail in details
        if "counter_incomplete_until" in detail
    )


async def health_counts(
    session: AsyncSession, *, now: datetime, settings: Settings, redis: Any
) -> dict[str, int]:
    covered, _ = await check_partition_coverage(session, now=now)
    gps = None
    if redis is not None and not await _gps_counter_incomplete(session, now):
        end = now.astimezone(UTC).replace(second=0, microsecond=0)
        try:
            async with asyncio.timeout(1):
                async with redis.pipeline(transaction=False) as pipe:
                    for minute in range(1, 16):
                        pipe.hmget(
                            minute_key(end - timedelta(minutes=minute)), "attempts", "rejected"
                        )
                    counters = await pipe.execute()
            complete = len(counters) == 15 and all(
                (attempts is None) == (rejected is None) for attempts, rejected in counters
            )
            if complete and all(
                int(attempts or 0) == 0 and int(rejected or 0) == 0
                for attempts, rejected in counters
            ):
                tracked = await session.scalar(
                    select(
                        exists().where(
                            TripSession.started_at <= end - timedelta(minutes=5),
                            or_(
                                TripSession.ended_at.is_(None),
                                TripSession.ended_at >= end - timedelta(minutes=15),
                            ),
                        )
                    )
                )
                gps = None if tracked else (0, 0)
            elif complete:
                gps = await gps_window(redis, now=now)
        except Exception as exc:
            # Unknown GPS health shows as unknown, and the cause is reported.
            report_unexpected(exc)
            gps = None
    email_connected = email_is_available(settings)
    counts = {
        "stuck_payouts": await stuck_payouts(session, now),
        "unprocessed_webhooks": await unprocessed_webhooks(session, now),
        # D209: payment events that stopped after 20 failed tries.
        "stopped_payment_events": await _count(
            session, select(PaymentGatewayEvent.id).where(payment_event_is_stopped())
        ),
        "paused_payouts": await _count(
            session,
            select(PayoutAutomaticControl.id).where(
                PayoutAutomaticControl.paused.is_(True),
                PayoutAutomaticControl.changed_at < now - timedelta(days=1),
            ),
        ),
        "stale_trips": await stale_trips(session, now, settings),
        "partition_coverage": int(not covered),
        "email_unavailable": int(not email_connected),
        "email_failures": await _count(
            session,
            select(Notification.id).where(
                Notification.channel == "transactional_email",
                or_(
                    Notification.last_error_code.is_(None),
                    Notification.last_error_code.not_in(
                        (
                            "email_recipient_inactive",
                            "email_preference_disabled",
                            "email_organization_context_missing",
                            "email_recipient_or_review_inactive",
                            "email_assignment_missing",
                            "email_offer_inactive",
                            "registration_inactive",
                            "email_recipient_undeliverable",
                            "seed_email_suppressed",
                        )
                    ),
                ),
                or_(
                    and_(
                        Notification.status == "failed",
                        Notification.failed_at >= now - timedelta(days=1),
                        Notification.failed_at <= now,
                    ),
                    and_(
                        Notification.status == "pending",
                        Notification.created_at < now - timedelta(minutes=15),
                    ),
                ),
            ),
        )
        if email_connected
        else 0,
    }
    if gps is None:
        counts["gps_telemetry_unavailable"] = 1
    else:
        attempts, rejected = gps
        counts["gps_rejections"] = rejected if attempts >= 20 and rejected * 4 >= attempts else 0
    return counts


async def publish_health_alerts(
    session: AsyncSession, *, now: datetime, counts: dict[str, int]
) -> int:
    created = 0
    for check, count in counts.items():
        if check not in CHECKS or type(count) is not int or count < 0:
            raise ValueError("Invalid business-health result")
        if check == "stopped_payment_events" and count:
            # D209: one alert, and so one Finance notice, per stopped payment.
            for event_id in await session.scalars(
                select(PaymentGatewayEvent.id)
                .where(payment_event_is_stopped())
                .order_by(PaymentGatewayEvent.received_at, PaymentGatewayEvent.id)
                .limit(COUNT_LIMIT)
            ):
                alert = await raise_alert(
                    session,
                    kind=PayoutAutomaticAlertKind.BUSINESS_HEALTH,
                    dedupe=(check, str(event_id)),
                    detail={"check": check, "count": 1, "payment_event_id": str(event_id)},
                )
                created += int(alert is not None)
        elif count:
            alert = await raise_alert(
                session,
                kind=PayoutAutomaticAlertKind.BUSINESS_HEALTH,
                dedupe=(check, now.astimezone(UTC).date().isoformat()),
                detail={"check": check, "count": count},
            )
            created += int(alert is not None)
    return created


async def list_trips_not_reporting(
    session: AsyncSession, *, now: datetime, settings: Settings, limit: int, offset: int
) -> tuple[list[dict[str, Any]], int]:
    """The list the Operations tracking alert opens (REQ-346 round 2, B11)."""

    clause = stale_trip_clause(now, settings)
    total = await stale_trip_total(session, now, settings)
    last = last_location_at().label("last_location_at")
    rows = (
        await session.execute(
            select(TripSession, User.full_name, Campaign.name, Vehicle.plate_number, last)
            .join(DriverProfile, TripSession.driver_profile_id == DriverProfile.id)
            .join(User, DriverProfile.user_id == User.id)
            .join(Campaign, TripSession.campaign_id == Campaign.id)
            .join(Vehicle, TripSession.vehicle_id == Vehicle.id)
            .where(clause)
            .order_by(
                func.coalesce(TripSession.ended_at, TripSession.started_at).asc(),
                TripSession.id.asc(),
            )
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = [
        {
            "id": trip.id,
            "status": trip.status,
            "driver_profile_id": trip.driver_profile_id,
            "driver_name": driver_name,
            "campaign_id": trip.campaign_id,
            "campaign_name": campaign_name,
            "vehicle_id": trip.vehicle_id,
            "vehicle_plate": plate,
            "started_at": trip.started_at,
            "ended_at": trip.ended_at,
            "last_location_at": last_at,
        }
        for trip, driver_name, campaign_name, plate, last_at in rows
    ]
    return items, total
