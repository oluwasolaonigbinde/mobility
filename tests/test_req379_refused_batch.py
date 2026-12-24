"""REQ-379 / D196: an upload refused in full still gets a signed receipt.

An upload that counts towards the trip's End record (scope ``manifest``) is
stored with nothing accepted, so a cancelled job or campaign, or a wrong phone
clock, never leaves the End record waiting for ever.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from conftest import auth_headers, create_test_trip_session
from payout_fixtures import build_payout_graph, calculations_by_trip, moving_points
from sqlalchemy import func, select
from test_req264_auto_end import load, run_sweep
from test_trip_deactivation_drain_r37 import deactivate_assignment, manifest_body
from test_trip_processing import PASSWORD, run_pipeline
from test_trip_seal import batch_descriptor
from test_trips import create_trip_ready_graph, driver_headers, start_trip

from app.models.campaign_assignment import (
    CampaignActivationEvent,
    CampaignActivationEventType,
    CampaignAssignment,
    CampaignAssignmentStatus,
)
from app.models.payout import EarningsLedgerEntry, PayoutCalculation
from app.models.trip import LocationPing, LocationPingBatch, TripSealReason, TripSessionStatus
from app.schemas.campaign_cancellations import CampaignCancellationCreate
from app.services import campaign_cancellations
from app.services import trips as trips_service
from app.services.trip_evidence import verify_batch_receipt
from app.services.trip_processing import seal_due_trips

# One fixed timeline for every run, so a baseline and its comparison trip see
# the same points. It sits in the past, so the future-time check never fires.
TRIP_START = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(minutes=45)
POINTS = moving_points(TRIP_START, minutes=30)
STOP_AT = TRIP_START + timedelta(minutes=20, seconds=15)
BEFORE_STOP = [point for point in POINTS if point[0] < STOP_AT]
AFTER_STOP = [point for point in POINTS if point[0] >= STOP_AT]


def at_ms(moment: datetime) -> str:
    return moment.replace(microsecond=moment.microsecond // 1000 * 1000).isoformat()


def batch(key: str, batch_sequence: int, points, *, first_number: int = 0) -> dict:
    return {
        "idempotency_key": key,
        "batch_sequence": batch_sequence,
        "pings": [
            {
                "recorded_at": at_ms(recorded_at),
                "lat": lat,
                "lon": lon,
                "accuracy_m": accuracy,
                "sequence_number": first_number + index,
            }
            for index, (recorded_at, lat, lon, accuracy) in enumerate(points)
        ],
        "metadata": {},
    }


def post(client, headers, trip_id, payload):
    return client.post(f"/api/v1/driver/trips/{trip_id}/pings", headers=headers, json=payload)


def end(client, headers, trip_id, payloads, *, complete=False):
    descriptors = [batch_descriptor(payload) for payload in payloads]
    return client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers=headers,
        json={
            "end_reason": "driver_ended",
            "evidence_manifest": manifest_body(trip_id, descriptors, complete=complete),
            "metadata": {},
        },
    )


def reconcile(client, headers, trip_id):
    return client.post(f"/api/v1/driver/trips/{trip_id}/evidence/reconcile", headers=headers)


def stored_batches(db, trip_id) -> list[LocationPingBatch]:
    async def fetch():
        async with db() as session:
            return list(
                await session.scalars(
                    select(LocationPingBatch)
                    .where(LocationPingBatch.trip_session_id == UUID(str(trip_id)))
                    .order_by(LocationPingBatch.batch_sequence)
                )
            )

    return asyncio.run(fetch())


def pings_in(db, batch_id) -> int:
    async def count():
        async with db() as session:
            return await session.scalar(
                select(func.count(LocationPing.id)).where(LocationPing.batch_id == batch_id)
            )

    return asyncio.run(count())


def assert_receipted_with_nothing_accepted(db, settings, response, payload, code) -> dict:
    """Criteria 1 and 2: a 200 receipt, every point refused, nothing kept."""
    assert response.status_code == 200, response.text
    body = response.json()
    submitted = len(payload["pings"])
    assert (body["accepted_count"], body["rejected_count"], body["submitted_count"]) == (
        0,
        submitted,
        submitted,
    )
    assert body["evidence_scope"] == "manifest"
    assert body["outcome"] == "accepted"
    assert body["duplicate"] is False
    assert [entry["status"] for entry in body["sample_results"]] == ["rejected"] * submitted
    assert {entry["rejection_code"] for entry in body["sample_results"]} == {code}
    row = next(
        stored
        for stored in stored_batches(db, body["trip_id"])
        if stored.idempotency_key == payload["idempotency_key"]
    )
    assert row.pings_accepted == 0 and row.pings_rejected == submitted
    assert verify_batch_receipt(row, settings)
    assert pings_in(db, row.id) == 0
    return body


def cancel_job(db, assignment_id, *, at: datetime) -> None:
    """Cancel the way the staff service does, at a chosen moment."""

    async def cancel() -> None:
        async with db() as session:
            row = await session.get(CampaignAssignment, assignment_id)
            previous_status = row.status
            row.status = CampaignAssignmentStatus.CANCELLED.value
            row.cancelled_at = at
            session.add(
                CampaignActivationEvent(
                    assignment_id=row.id,
                    actor_user_id=None,
                    event_type=CampaignActivationEventType.CANCELLED.value,
                    previous_status=previous_status,
                    new_status=CampaignAssignmentStatus.CANCELLED.value,
                    occurred_at=at,
                )
            )
            await session.commit()

    asyncio.run(cancel())


def cancel_campaign(db, campaign_id, monkeypatch, *, at: datetime) -> None:
    from test_campaign_cancellations import _staff_cancel

    async def fixed_cutoff(_session):
        return at

    async def cancel() -> None:
        async with db() as session:
            await _staff_cancel(
                session,
                campaign_id=campaign_id,
                payload=CampaignCancellationCreate(
                    client_request_id=uuid4(), reason="Stopped during a trip"
                ),
            )
            await session.commit()

    with monkeypatch.context() as patched:
        patched.setattr(campaign_cancellations, "database_clock", fixed_cutoff)
        asyncio.run(cancel())


def stop(db, graph, monkeypatch, how: str, *, at: datetime) -> None:
    if how == "cancel":
        cancel_job(db, graph.assignment.id, at=at)
    elif how == "deactivate":
        deactivate_assignment(db, graph.assignment.id, at=at)
    else:
        cancel_campaign(db, graph.campaign.id, monkeypatch, at=at)


def paid_trip(db, client, settings, monkeypatch, *, how: str, with_refused: bool):
    """One trip: miles before the stop, then (optionally) a batch wholly after it."""
    graph = build_payout_graph(db, settings, f"{uuid4().hex[:10]}-req379-{how}")
    trip = create_test_trip_session(
        db,
        assignment_id=graph.assignment.id,
        campaign_id=graph.campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=graph.vehicle.id,
        started_by_user_id=graph.driver.id,
        started_at=TRIP_START,
    )
    headers = auth_headers(client, graph.driver.email, PASSWORD)
    before = batch("before-stop", 0, BEFORE_STOP)
    delivered = post(client, headers, trip.id, before)
    assert delivered.status_code == 200, delivered.text
    assert delivered.json()["accepted_count"] == len(BEFORE_STOP)

    stop(db, graph, monkeypatch, how, at=STOP_AT)
    listed = [before]
    after = batch("after-stop", 1, AFTER_STOP, first_number=len(BEFORE_STOP))
    if with_refused:
        listed.append(after)
        on_active_trip = post(client, headers, trip.id, after)
        if how == "campaign":
            # S4: with a campaign cutoff the job gate is skipped, so the batch is
            # judged on the active trip and receipted at once.
            assert_receipted_with_nothing_accepted(
                db, settings, on_active_trip, after, "INVALID_ASSIGNMENT_AUTHORITY"
            )
        else:
            # Criterion 6: the job gate on an active trip is unchanged.
            assert on_active_trip.status_code == 400, on_active_trip.text
            assert on_active_trip.json()["error"]["code"] == "CAMPAIGN_ASSIGNMENT_NOT_ACTIVE"
            assert len(stored_batches(db, trip.id)) == 1

    ended = end(client, headers, trip.id, listed)
    assert ended.status_code == 200, ended.text
    if with_refused and how != "campaign":
        # Criterion 2: the listed batch, delivered after End, is receipted.
        assert_receipted_with_nothing_accepted(
            db,
            settings,
            post(client, headers, trip.id, after),
            after,
            "INVALID_ASSIGNMENT_AUTHORITY",
        )

    reconciled = reconcile(client, headers, trip.id)
    assert reconciled.status_code == 200, reconciled.text
    assert reconciled.json()["status"] == "sealed"
    assert reconciled.json()["manifest_complete"] is True
    assert run_pipeline(db, trip.id, settings).overall == "completed"
    return calculations_by_trip(db).get(trip.id)


@pytest.mark.parametrize("how", ["cancel", "deactivate", "campaign"])
def test_refused_batch_after_a_stop_seals_and_pays_exactly_the_earlier_miles(
    db_client, db_sessionmaker, settings, monkeypatch, how
) -> None:
    """Criterion 3 (plan 7.2): the refused batch changes nothing that is paid."""
    baseline = paid_trip(
        db_sessionmaker, db_client, settings, monkeypatch, how=how, with_refused=False
    )
    with_refused = paid_trip(
        db_sessionmaker, db_client, settings, monkeypatch, how=how, with_refused=True
    )

    assert baseline is not None and with_refused is not None
    assert baseline.final_payout > 0
    assert sum(baseline.distance_m_by_day.values()) > 0
    assert with_refused.final_payout == baseline.final_payout
    assert with_refused.distance_m_by_day == baseline.distance_m_by_day
    assert with_refused.amount_by_day == baseline.amount_by_day


def test_trip_whose_every_batch_is_refused_seals_with_exactly_zero_pay(
    db_client, db_sessionmaker, settings
) -> None:
    db = db_sessionmaker
    graph = build_payout_graph(db, settings, f"{uuid4().hex[:10]}-req379-none")
    trip = create_test_trip_session(
        db,
        assignment_id=graph.assignment.id,
        campaign_id=graph.campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=graph.vehicle.id,
        started_by_user_id=graph.driver.id,
        started_at=TRIP_START,
    )
    headers = auth_headers(db_client, graph.driver.email, PASSWORD)
    cancel_job(db, graph.assignment.id, at=TRIP_START)
    only = batch("all-refused", 0, POINTS)

    blocked = post(db_client, headers, trip.id, only)
    assert blocked.json()["error"]["code"] == "CAMPAIGN_ASSIGNMENT_NOT_ACTIVE"
    assert end(db_client, headers, trip.id, [only]).status_code == 200
    assert_receipted_with_nothing_accepted(
        db,
        settings,
        post(db_client, headers, trip.id, only),
        only,
        "INVALID_ASSIGNMENT_AUTHORITY",
    )
    reconciled = reconcile(db_client, headers, trip.id)
    assert reconciled.json()["status"] == "sealed", reconciled.text
    assert run_pipeline(db, trip.id, settings).overall == "completed"

    calculation = calculations_by_trip(db).get(trip.id)
    assert calculation is not None
    assert calculation.final_payout == 0
    assert sum(calculation.distance_m_by_day.values()) == 0


def test_clock_ahead_batch_is_receipted_and_its_first_answer_is_final(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """Criteria 1 and 4 (plan 7.3): a resend after the clock moves changes nothing."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    headers = driver_headers(db_client)
    frozen = trips_service.utc_now()
    ahead = frozen + timedelta(seconds=settings.location_ping_future_skew_seconds + 20)
    payload = batch(
        "clock-ahead",
        0,
        [(ahead, 6.45, 3.40, 10.0), (ahead + timedelta(seconds=5), 6.4508, 3.40, 10.0)],
    )

    monkeypatch.setattr(trips_service, "utc_now", lambda: frozen)
    first = assert_receipted_with_nothing_accepted(
        db_sessionmaker,
        settings,
        post(db_client, headers, trip_id, payload),
        payload,
        "INVALID_RECORDED_AT",
    )

    # The points would now be accepted; the stored answer still stands.
    monkeypatch.setattr(trips_service, "utc_now", lambda: frozen + timedelta(minutes=2))
    replay = post(db_client, headers, trip_id, payload)
    assert replay.status_code == 200, replay.text
    assert replay.json() == {**first, "duplicate": True}

    changed = {**payload, "metadata": {"changed": True}}
    conflict = post(db_client, headers, trip_id, changed)
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "IDEMPOTENCY_KEY_CONFLICT"
    taken = post(db_client, headers, trip_id, {**payload, "idempotency_key": "other-key"})
    assert taken.status_code == 409
    assert taken.json()["error"]["code"] == "TRIP_EVIDENCE_BATCH_SEQUENCE_TAKEN"
    assert len(stored_batches(db_sessionmaker, trip_id)) == 1
    assert pings_in(db_sessionmaker, UUID(first["batch_id"])) == 0

    assert end(db_client, headers, trip_id, [payload]).status_code == 200
    reconciled = reconcile(db_client, headers, trip_id)
    assert reconciled.json()["status"] == "sealed", reconciled.text


def test_end_that_leaves_out_a_zero_accepted_batch_is_still_refused(
    db_client, db_sessionmaker
) -> None:
    """Plan 7.4: omission never seals (D25), even for a batch with nothing accepted."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    headers = driver_headers(db_client)
    now = datetime.now(UTC)
    kept = batch("kept", 0, [(now, 6.45, 3.40, 10.0)])
    refused = batch("refused", 1, [(now, 6.45, 3.40, 10001.0)], first_number=1)
    assert post(db_client, headers, trip_id, kept).json()["accepted_count"] == 1
    assert post(db_client, headers, trip_id, refused).json()["accepted_count"] == 0

    omitted = end(db_client, headers, trip_id, [kept], complete=True)

    assert omitted.status_code == 409, omitted.text
    assert omitted.json()["error"]["code"] == "TRIP_EVIDENCE_MANIFEST_INVALID"
    assert end(db_client, headers, trip_id, [kept, refused]).status_code == 200


def test_late_batch_refused_in_full_for_a_sealed_trip_is_still_refused(
    db_client, db_sessionmaker
) -> None:
    """Criterion 5: only a batch that counts towards the End record is receipted."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    headers = driver_headers(db_client)
    sealed = end(db_client, headers, trip_id, [], complete=True)
    assert sealed.json()["status"] == "sealed", sealed.text
    late = batch("late", 0, [(datetime.now(UTC), 6.45, 3.40, 10001.0)])

    response = post(db_client, headers, trip_id, late)

    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "INVALID_ACCURACY"
    assert stored_batches(db_sessionmaker, trip_id) == []


def refused_batch_received_later(db_client, trip_id, monkeypatch, *, at: datetime) -> None:
    started = datetime.now(UTC) - timedelta(hours=1)
    # Recorded long before the trip start: refused whatever the clock says.
    payload = batch("refused-later", 1, [(started, 6.45, 3.40, 10.0)])
    with monkeypatch.context() as patched:
        patched.setattr(trips_service, "utc_now", lambda: at)
        response = post(db_client, driver_headers(db_client), trip_id, payload)
    assert response.status_code == 200, response.text
    assert response.json()["accepted_count"] == 0


def test_auto_end_counts_from_the_last_batch_with_an_accepted_point(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """Criterion 7 (plan 7.4a): refused-only receipts never keep a trip open."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    kept = batch("kept", 0, [(datetime.now(UTC), 6.45, 3.40, 10.0)])
    assert post(db_client, driver_headers(db_client), trip_id, kept).status_code == 200
    accepted_at = stored_batches(db_sessionmaker, trip_id)[0].received_at
    refused_batch_received_later(
        db_client, trip_id, monkeypatch, at=accepted_at + timedelta(hours=1)
    )

    result, _ = run_sweep(db_sessionmaker, settings, monkeypatch)

    assert result["sealed"] == 1
    trip, entries, batches, _ = load(db_sessionmaker, trip_id)
    assert trip.status == TripSessionStatus.SEALED.value
    assert trip.seal_reason == TripSealReason.AUTO_ENDED.value
    assert trip.ended_at == accepted_at
    assert [entry.batch_sequence for entry in entries] == [0, 1]
    assert [batch.pings_accepted for batch in batches] == [1, 0]


def test_auto_end_with_no_accepted_batch_counts_from_the_trip_start(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """Criterion 7 (plan 7.4b)."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    kept = batch("refused-first", 0, [(datetime.now(UTC), 6.45, 3.40, 10001.0)])
    assert post(db_client, driver_headers(db_client), trip_id, kept).status_code == 200
    started_at = load(db_sessionmaker, trip_id)[0].started_at
    refused_batch_received_later(
        db_client, trip_id, monkeypatch, at=started_at + timedelta(hours=1)
    )

    result, _ = run_sweep(db_sessionmaker, settings, monkeypatch)

    assert result["sealed"] == 1
    trip, _, batches, _ = load(db_sessionmaker, trip_id)
    assert trip.seal_reason == TripSealReason.AUTO_ENDED.value
    assert trip.ended_at == started_at
    assert [batch.pings_accepted for batch in batches] == [0, 0]


def ended_trip_with_late_upload(db, client, settings, tag: str):
    """A trip whose End lists two uploads, the second delivered after End."""
    graph = build_payout_graph(db, settings, f"{uuid4().hex[:10]}-req387-{tag}")
    trip = create_test_trip_session(
        db,
        assignment_id=graph.assignment.id,
        campaign_id=graph.campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=graph.vehicle.id,
        started_by_user_id=graph.driver.id,
        started_at=TRIP_START,
    )
    headers = auth_headers(client, graph.driver.email, PASSWORD)
    first = batch("first", 0, BEFORE_STOP)
    second = batch("second", 1, AFTER_STOP, first_number=len(BEFORE_STOP))
    assert post(client, headers, trip.id, first).status_code == 200
    ended = end(client, headers, trip.id, [first, second])
    assert ended.json()["status"] == "ended", ended.text
    assert post(client, headers, trip.id, second).status_code == 200
    return trip, headers


def test_a_trip_closed_by_the_sweep_pays_exactly_what_reconcile_pays(
    db_client, db_sessionmaker, settings
) -> None:
    """REQ-387 / D202: the server-closed trip is paid once, the same amount."""
    db = db_sessionmaker
    by_app, headers = ended_trip_with_late_upload(db, db_client, settings, "app")
    reconciled = reconcile(db_client, headers, by_app.id)
    assert reconciled.json()["status"] == "sealed", reconciled.text

    by_server, _ = ended_trip_with_late_upload(db, db_client, settings, "server")
    ended_at = load(db, str(by_server.id))[0].ended_at.replace(tzinfo=UTC)

    async def sweep() -> list[UUID]:
        sealed_ids: list[UUID] = []
        async with db() as session:
            await seal_due_trips(
                session,
                settings=settings,
                now=ended_at + timedelta(seconds=settings.trip_seal_grace_seconds + 1),
                sealed_ids=sealed_ids,
            )
            await session.commit()
        return sealed_ids

    assert by_server.id in asyncio.run(sweep())
    trip = load(db, str(by_server.id))[0]
    assert trip.status == TripSessionStatus.SEALED.value
    assert trip.seal_reason == TripSealReason.LATE_DATA_COMPLETE.value

    for trip_id in (by_app.id, by_server.id):
        assert run_pipeline(db, trip_id, settings).overall == "completed"
        assert run_pipeline(db, trip_id, settings).overall == "completed"
    calculations = calculations_by_trip(db)
    app_paid, server_paid = calculations[by_app.id], calculations[by_server.id]
    assert app_paid.final_payout > 0
    assert server_paid.final_payout == app_paid.final_payout
    assert server_paid.distance_m_by_day == app_paid.distance_m_by_day
    assert server_paid.amount_by_day == app_paid.amount_by_day

    async def trip_payout_rows(trip_id) -> tuple[int, int]:
        async with db() as session:
            calcs = await session.scalar(
                select(func.count(PayoutCalculation.id)).where(
                    PayoutCalculation.trip_session_id == trip_id
                )
            )
            ledger = await session.scalar(
                select(func.count(EarningsLedgerEntry.id)).where(
                    EarningsLedgerEntry.trip_session_id == trip_id,
                    EarningsLedgerEntry.entry_type == "trip_payout",
                )
            )
            return int(calcs or 0), int(ledger or 0)

    for trip_id in (by_app.id, by_server.id):
        assert asyncio.run(trip_payout_rows(trip_id)) == (1, 1)
