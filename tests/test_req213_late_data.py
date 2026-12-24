"""Late GPS never changes a trip already priced (D114), and still counts for one
that is not (D230)."""

import asyncio
from datetime import datetime, timedelta
from decimal import Decimal

import pytest
from conftest import auth_headers
from payout_fixtures import (
    PASSWORD,
    TRIP_START,
    add_trip,
    area_points,
    build_job,
    build_payout_graph,
    calculations_by_trip,
    drive,
    work,
)
from sqlalchemy import func, select
from test_trip_processing import add_pings, run_pipeline

from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.payout import EarningsLedgerEntry, PayoutCalculation
from app.models.trip import LocationPing, LocationPingBatch, TripSession
from app.schemas.trips import LocationPingBatchCreate
from app.services import trip_processing
from app.services.payouts import engine
from app.services.trip_evidence import verify_batch_receipt
from app.services.trips import ingest_location_ping_batch


def late_payload(points: list[tuple[datetime, float, float, float]]) -> dict:
    return {
        "idempotency_key": "late-upload",
        "batch_sequence": 99,
        "pings": [
            {
                "recorded_at": recorded_at.isoformat(),
                "lat": lat,
                "lon": lon,
                "accuracy_m": accuracy,
                "sequence_number": 900 + index,
            }
            for index, (recorded_at, lat, lon, accuracy) in enumerate(points)
        ],
    }


def test_late_gps_for_a_priced_trip_is_dropped_with_a_stable_signed_receipt(
    db_client, db_sessionmaker, settings
):
    graph = build_payout_graph(db_sessionmaker, settings, "late-priced")
    drive(db_sessionmaker, settings, graph.trip)
    target = graph.trip
    headers = auth_headers(db_client, graph.driver.email, PASSWORD)
    captured = graph.trip.started_at.replace(microsecond=0)
    payload = {
        "idempotency_key": "after-calculation",
        "batch_sequence": 99,
        "pings": [
            {
                "recorded_at": captured.isoformat(),
                "lat": 6.45,
                "lon": 3.40,
                "accuracy_m": 5.0,
                "sequence_number": 999,
            }
        ],
        "metadata": {"arbitrary_gps_must_not_be_stored": {"lat": 51.5, "lon": 0.1}},
    }

    async def facts():
        async with db_sessionmaker() as session:
            trip = await session.get(TripSession, target.id)
            calcs = list(await session.scalars(select(PayoutCalculation)))
            return (
                trip.updated_at,
                [(r.id, r.final_payout, r.inputs_fingerprint, r.amount_by_day) for r in calcs],
                await session.scalar(select(func.count(LocationPing.id))),
                await session.scalar(select(func.count(EarningsLedgerEntry.id))),
            )

    before = asyncio.run(facts())
    assert before[1][0][1] == Decimal("900.00")
    path = f"/api/v1/driver/trips/{target.id}/pings"
    response = db_client.post(path, headers=headers, json=payload)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["outcome"] == "dropped" and body["evidence_scope"] == "late_dropped"
    assert (body["accepted_count"], body["rejected_count"], body["submitted_count"]) == (0, 1, 1)
    assert body["sample_results"][0]["rejection_code"] == "PAY_ALREADY_CALCULATED"
    retry = db_client.post(path, headers=headers, json=payload)
    assert retry.json() == {**body, "duplicate": True}
    conflict = db_client.post(
        path, headers=headers, json={**payload, "metadata": {"changed": True}}
    )
    assert conflict.status_code == 409
    assert asyncio.run(facts()) == before

    async def verify():
        async with db_sessionmaker() as session:
            batch = await session.scalar(
                select(LocationPingBatch).where(
                    LocationPingBatch.idempotency_key == "after-calculation"
                )
            )
            assert batch.batch_metadata == {}
            assert verify_batch_receipt(batch, settings)
            assert (
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "trip.late_data.dropped"
                    )
                )
                == 1
            )

    asyncio.run(verify())


def test_late_gps_for_an_unpriced_friday_counts_after_monday_was_priced(
    db_client, db_sessionmaker, settings
):
    db = db_sessionmaker
    graph = build_job(db, settings, "late-friday")
    work(db, settings, graph, TRIP_START, 1800)
    started = TRIP_START + timedelta(days=4)
    friday = add_trip(db, settings, graph, started_at=started, minutes=60)
    points = area_points(started, 3600)
    add_pings(db, trip_id=friday.id, points=points[:16], idempotency_key="friday-first-half")

    headers = auth_headers(db_client, graph.driver.email, PASSWORD)
    path = f"/api/v1/driver/trips/{friday.id}/pings"
    response = db_client.post(path, headers=headers, json=late_payload(points[16:]))
    assert response.status_code == 200, response.text
    assert (response.json()["evidence_scope"], response.json()["outcome"]) == ("late", "accepted")

    assert run_pipeline(db, friday.id, settings).overall == "completed"
    calc = calculations_by_trip(db)[friday.id]
    assert calc.payout_metadata["seconds_by_day"] == {"2026-07-24": 3600}
    assert calc.payout_metadata["seconds_before_by_week"] == {"2026-07-20": 1800}
    assert calc.final_payout == Decimal("1800.00")


@pytest.mark.parametrize("upload_first", [False, True])
def test_a_late_upload_and_the_trips_pricing_wait_for_each_other(
    postgis_db_sessionmaker, settings, monkeypatch, upload_first
):
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, f"late-race-{upload_first}")
    trip = add_trip(db, settings, graph, started_at=TRIP_START, minutes=60)
    points = area_points(TRIP_START, 3600)
    add_pings(db, trip_id=trip.id, points=points[:16], idempotency_key="first-half")

    async def stop_before_money(*args, **kwargs):
        raise AppError("PAYOUT_BINDING_NOT_FOUND", "Stop before money", status_code=409)

    with monkeypatch.context() as prepare:
        prepare.setattr(trip_processing, "calculate_trip_payout", stop_before_money)
        assert run_pipeline(db, trip.id, settings).overall == "partial"

    async def upload(session):
        outcome = await ingest_location_ping_batch(
            session,
            user_id=graph.driver.id,
            trip_id=trip.id,
            payload=LocationPingBatchCreate.model_validate(late_payload(points[16:])),
            settings=settings,
        )
        return outcome.batch.evidence_scope

    async def price(session):
        calculation, _, _ = await engine.calculate_trip_payout(
            session, trip_id=trip.id, payout_rule_id=None, metadata={}, settings=settings
        )
        return calculation.final_payout

    async def race():
        async with db() as first, db() as second:
            leader, follower = (upload, price) if upload_first else (price, upload)
            led = await leader(first)
            waiting = asyncio.create_task(follower(second))
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(waiting), 0.5)
            await first.commit()
            followed = await asyncio.wait_for(waiting, 15)
            await second.commit()
            return (led, followed) if upload_first else (followed, led)

    scope, paid = asyncio.run(race())
    assert (scope, paid) == (
        ("late", Decimal("1800.00")) if upload_first else ("late_dropped", Decimal("900.00"))
    )
