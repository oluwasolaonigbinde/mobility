"""REQ-383: a second trip on the same day keeps the uploads its End record lists.

"Late data cannot change calculated pay" (D114) is for data that turns up after
its own trip is closed. An upload that an open End record is still waiting for
is that trip's own evidence, whatever was already worked out for an earlier
trip on the same day.
"""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from conftest import auth_headers, create_test_trip_session
from payout_fixtures import build_v4_graph, calculations_by_trip, moving_points
from test_req379_refused_batch import batch, end, post, reconcile, stored_batches
from test_trip_processing import PASSWORD, run_pipeline

SECOND_START = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(minutes=45)
FIRST_START = SECOND_START - timedelta(minutes=40)
FIRST_POINTS = moving_points(FIRST_START, minutes=20)
SECOND_POINTS = moving_points(SECOND_START, minutes=30)
HALF = len(SECOND_POINTS) // 2


def second_trip_of_the_day(db, client, settings, *, delivered_after_end: bool):
    """A paid first trip, then a second one whose last upload may arrive after End."""
    graph = build_v4_graph(db, settings, f"{uuid4().hex[:10]}-req383")
    headers = auth_headers(client, graph.driver.email, PASSWORD)

    def start(started_at):
        return create_test_trip_session(
            db,
            assignment_id=graph.assignment.id,
            campaign_id=graph.campaign.id,
            driver_profile_id=graph.profile.id,
            vehicle_id=graph.vehicle.id,
            started_by_user_id=graph.driver.id,
            started_at=started_at,
        )

    def close_and_pay(trip, listed):
        assert end(client, headers, trip.id, listed).status_code == 200
        if delivered_after_end and len(listed) > 1:
            delivered = post(client, headers, trip.id, listed[-1])
            assert delivered.status_code == 200, delivered.text
            body = delivered.json()
            assert (body["evidence_scope"], body["outcome"]) == ("manifest", "accepted")
            assert body["accepted_count"] == len(listed[-1]["pings"])
        reconciled = reconcile(client, headers, trip.id)
        assert reconciled.status_code == 200, reconciled.text
        assert reconciled.json()["status"] == "sealed"
        assert reconciled.json()["manifest_complete"] is True
        assert run_pipeline(db, trip.id, settings).overall == "completed"
        return calculations_by_trip(db)[trip.id]

    first = start(FIRST_START)
    only = batch("first-trip", 0, FIRST_POINTS)
    assert post(client, headers, first.id, only).status_code == 200
    close_and_pay(first, [only])

    second = start(SECOND_START)
    early = batch("second-early", 0, SECOND_POINTS[:HALF])
    last = batch("second-last", 1, SECOND_POINTS[HALF:], first_number=HALF)
    assert post(client, headers, second.id, early).status_code == 200
    if not delivered_after_end:
        assert post(client, headers, second.id, last).status_code == 200
    calculation = close_and_pay(second, [early, last])
    assert [row.evidence_scope for row in stored_batches(db, second.id)] == ["manifest"] * 2
    return calculation


def test_upload_delivered_after_end_counts_on_a_second_trip_of_the_day(
    db_client, db_sessionmaker, settings
) -> None:
    before_end = second_trip_of_the_day(
        db_sessionmaker, db_client, settings, delivered_after_end=False
    )
    after_end = second_trip_of_the_day(
        db_sessionmaker, db_client, settings, delivered_after_end=True
    )

    assert sum(before_end.distance_m_by_day.values()) > 0
    assert after_end.distance_m_by_day == before_end.distance_m_by_day
    assert after_end.amount_by_day == before_end.amount_by_day
    assert after_end.final_payout == before_end.final_payout
