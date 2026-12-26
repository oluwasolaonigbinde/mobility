"""A driver's week is priced in trip order, on every campaign (D230)."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from conftest import fetch_payout_calculations
from database_guards import lift_guards
from payout_fixtures import (
    TRIP_START,
    add_trip,
    area_points,
    build_job,
    build_payout_graph,
    calculations_by_trip,
    ledger_total,
    moving_points,
    second_campaign,
    set_trip,
    sweep,
    work,
)
from sqlalchemy import delete
from test_trip_processing import add_pings, run_pipeline

from app.core.errors import AppError
from app.models.payout import AssignmentRuleBinding
from app.models.trip import TripSession
from app.services import trip_processing
from app.services.impressions import estimate_trip_impressions
from app.services.payouts import common as payouts_common
from app.services.payouts import engine as payouts_engine
from app.services.trip_analytics import recompute_trip_analytics
from app.services.trip_evidence import sign_adjudication_receipt
from app.services.trip_processing import process_ended_trip

UNPRICED = "payout_week_predecessor_unpriced"


def build_pair(db, settings, tag, *, trip2_started_at=None):
    graph = build_payout_graph(db, settings, tag)
    graph.trip2 = add_trip(
        db, settings, graph, started_at=trip2_started_at or TRIP_START + timedelta(hours=1)
    )
    for trip in (graph.trip, graph.trip2):
        add_pings(
            db, trip_id=trip.id, points=moving_points(trip.started_at), idempotency_key=str(trip.id)
        )
    return graph


def driven_trip(db, settings, graph, started_at, seconds=1800):
    """A sealed trip with its GPS, not yet processed."""
    trip = add_trip(db, settings, graph, started_at=started_at, minutes=seconds / 60)
    add_pings(
        db,
        trip_id=trip.id,
        points=area_points(started_at, seconds),
        idempotency_key=f"driven-{trip.id}",
    )
    return trip


def test_of_two_trips_with_one_start_the_lower_id_is_priced_first(
    postgis_db_sessionmaker, settings
) -> None:
    graph = build_pair(postgis_db_sessionmaker, settings, "order-id", trip2_started_at=TRIP_START)
    predecessor_id, current_id = sorted((graph.trip.id, graph.trip2.id))

    async def calculate_current_first() -> None:
        async with postgis_db_sessionmaker() as session:
            for step in (recompute_trip_analytics, estimate_trip_impressions):
                await step(session, trip_id=current_id, metadata={}, settings=settings)
            with pytest.raises(AppError) as error:
                await payouts_engine.calculate_trip_payout(
                    session,
                    trip_id=current_id,
                    payout_rule_id=None,
                    metadata={"source": "test"},
                    settings=settings,
                )
            assert error.value.code == "PAYOUT_WEEK_PREDECESSOR_UNPRICED"
            assert error.value.status_code == 409
            assert error.value.details == {"predecessor_trip_id": str(predecessor_id)}

    asyncio.run(calculate_current_first())


def test_a_trip_waits_for_one_on_another_campaign_that_seals_late(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "order-late-seal")
    other = second_campaign(db, settings, graph)
    monday = driven_trip(db, settings, graph, TRIP_START, 30 * 3600)
    set_trip(db, monday.id, status="ended", sealed_at=None, seal_reason=None)

    friday = work(db, settings, other, TRIP_START + timedelta(days=4), 20 * 3600, overall="partial")
    stage = friday.result.stages[-1]
    assert (stage.stage, stage.outcome, stage.reason) == ("payout", "blocked", UNPRICED)
    assert stage.row_ids == {"predecessor_trip_id": str(monday.id)}
    # The earlier trip is not processed inside the blocked one's work.
    assert fetch_payout_calculations(db) == []
    # The next week does not wait.
    work(db, settings, other, TRIP_START + timedelta(days=7), 1800)

    set_trip(
        db, monday.id, status="sealed", sealed_at=monday.ended_at, seal_reason="late_data_complete"
    )
    sweep(db, settings)
    calcs = calculations_by_trip(db)
    assert calcs[monday.id].final_payout == Decimal("54000.00")
    assert calcs[friday.id].final_payout == Decimal("18000.00")
    assert ledger_total(db) == Decimal("72900.00")


@pytest.mark.parametrize("why", ["judged_incomplete", "no_binding"])
def test_a_trip_that_can_never_earn_holds_nobody(postgis_db_sessionmaker, settings, why) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, f"order-{why}")
    other = second_campaign(db, settings, graph)
    earlier = driven_trip(db, settings, graph, TRIP_START)
    if why == "judged_incomplete":

        async def judge() -> None:
            async with db() as session:
                await lift_guards(session, TripSession)
                trip = await session.get(TripSession, earlier.id)
                trip.status, trip.sealed_at, trip.seal_reason = "ended", None, None
                trip.evidence_manifest_complete = False
                trip.evidence_manifest_verified_at = None
                trip.evidence_manifest_receipt_format_version = None
                trip.evidence_manifest_receipt_key_version = None
                trip.evidence_manifest_receipt_signature = None
                trip.evidence_adjudicated_at = trip.ended_at
                trip.evidence_adjudication_outcome = "incomplete_grace_expired"
                sign_adjudication_receipt(trip, settings)
                await session.commit()

        asyncio.run(judge())
    else:

        async def drop_binding() -> None:
            async with db() as session:
                await lift_guards(session, AssignmentRuleBinding)
                await session.execute(
                    delete(AssignmentRuleBinding).where(
                        AssignmentRuleBinding.assignment_id == graph.assignment.id
                    )
                )
                await session.commit()

        asyncio.run(drop_binding())
    later = work(db, settings, other, TRIP_START + timedelta(hours=2), 1800)
    calc = calculations_by_trip(db)[later.id]
    assert calc.final_payout == Decimal("900.00")
    assert calc.payout_metadata["seconds_before_by_week"] == {"2026-07-20": 0}


@pytest.mark.parametrize("predecessor_status", ["ended", "sealed"])
def test_a_trip_ending_on_monday_midnight_does_not_hold_the_new_week(
    postgis_db_sessionmaker, settings, predecessor_status
) -> None:
    db = postgis_db_sessionmaker
    midnight = datetime(2026, 7, 26, 23, tzinfo=UTC)
    graph = build_job(db, settings, "order-midnight")
    sunday = driven_trip(db, settings, graph, midnight - timedelta(minutes=30))
    if predecessor_status == "ended":
        set_trip(db, sunday.id, status="ended", sealed_at=None, seal_reason=None)
    monday = work(db, settings, graph, midnight, 1800)
    assert calculations_by_trip(db)[monday.id].amount_by_day == {"2026-07-27": "900.00"}


def test_a_later_trip_stays_retryable_when_the_earlier_cannot_progress(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    graph = build_pair(db, settings, "order-blocked")
    verify = trip_processing.verify_manifest_receipt
    with monkeypatch.context() as broken:
        broken.setattr(
            trip_processing,
            "verify_manifest_receipt",
            lambda trip, active: trip.id != graph.trip.id and verify(trip, active),
        )
        result = run_pipeline(db, graph.trip2.id, settings)
        assert result.overall == "partial"
        assert result.stages[-1].reason == UNPRICED
        assert fetch_payout_calculations(db) == []
    sweep(db, settings)
    assert [c.final_payout for c in fetch_payout_calculations(db)] == [Decimal("900.00")] * 2


def test_two_campaigns_processed_at_the_same_moment_share_one_week(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "order-race")
    other = second_campaign(db, settings, graph)
    first = driven_trip(db, settings, graph, TRIP_START, 25 * 3600)
    second = driven_trip(db, settings, other, TRIP_START + timedelta(days=2), 25 * 3600)

    async def attempt(trip_id):
        async with db() as session:
            result = await process_ended_trip(session, trip_id=trip_id, settings=settings)
            await session.commit()
            return result.overall

    async def race():
        return await asyncio.wait_for(
            asyncio.gather(attempt(second.id), attempt(first.id)), timeout=60
        )

    later, earlier = asyncio.run(race())
    assert earlier == "completed" and later in {"completed", "partial"}
    sweep(db, settings)
    calcs = calculations_by_trip(db)
    assert calcs[first.id].final_payout == Decimal("45000.00")
    assert calcs[second.id].final_payout == Decimal("27000.00")
    assert ledger_total(db) == Decimal("72000.00")


def test_a_second_pricing_of_the_week_waits_for_the_first(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    """The week's lock covers reading the paid time and writing more."""
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "order-lock")
    week = payouts_common.lagos_day_for(TRIP_START)

    async def run():
        async with db() as first, db() as second:
            await payouts_common.acquire_driver_week_locks(first, graph.profile.id, [week])
            waiting = asyncio.create_task(
                payouts_common.acquire_driver_week_locks(second, graph.profile.id, [week])
            )
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(waiting), 0.3)
            # Another week of the driver is free.
            async with db() as third:
                await payouts_common.acquire_driver_week_locks(
                    third, graph.profile.id, [week + timedelta(days=7)]
                )
            await first.commit()
            await asyncio.wait_for(waiting, 5)

    asyncio.run(run())

    taken = []
    actual = payouts_engine.acquire_driver_week_locks

    async def recorded(session, driver_profile_id, weeks):
        taken.append((driver_profile_id, weeks))
        await actual(session, driver_profile_id, weeks)

    monkeypatch.setattr(payouts_engine, "acquire_driver_week_locks", recorded)
    work(db, settings, graph, datetime(2026, 7, 26, 22, 30, tzinfo=UTC), 3600)
    assert taken == [(graph.profile.id, [week, week + timedelta(days=7)])]
