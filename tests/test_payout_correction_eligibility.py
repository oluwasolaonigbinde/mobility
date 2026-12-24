"""REQ-358 A1 (D187): a pay correction follows the pay history.

The correction picker (the admin driver list with `correctable=true`) and the
server's refusal at preview and draft creation share one rule: the driver has a
calculated trip, and the chosen pay week starts on a Monday, is not in the
future and has one. The campaign's present status and dates do not decide it.
"""

import asyncio
from datetime import UTC, datetime, timedelta

from conftest import auth_headers
from payout_correction_fixtures import graph_week
from payout_fixtures import build_payout_graph, drive
from sqlalchemy import update
from starlette import status as http_status
from test_trip_processing import FUTURE, PASSWORD

from app.models.campaign import Campaign
from app.services.payout_eligibility import lagos_week_start
from app.services.payouts.common import lagos_day_for, utc_now

LIST = "/api/v1/admin/drivers"
PREVIEW = "/api/v1/admin/payouts/week-projection"
CREATE = "/api/v1/admin/payouts/correction-orders"


def set_campaign(db, campaign_id, **values) -> None:
    async def run() -> None:
        async with db() as session:
            await session.execute(
                update(Campaign).where(Campaign.id == campaign_id).values(**values)
            )
            await session.commit()

    asyncio.run(run())


def listed(client, headers, driver_profile_id) -> bool:
    response = client.get(LIST, headers=headers, params={"correctable": "true", "limit": 100})
    assert response.status_code == http_status.HTTP_200_OK
    return str(driver_profile_id) in {item["id"] for item in response.json()["items"]}


def attempts(client, headers, driver_profile_id, week):
    query = {"driver_profile_id": str(driver_profile_id), "lagos_week_start": str(week)}
    return (
        client.get(PREVIEW, headers=headers, params=query),
        client.post(CREATE, headers=headers, json={**query, "reason": "Pay was wrong"}),
    )


def test_a_driver_with_calculated_trips_can_be_corrected_whatever_the_campaigns_state(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    graph = build_payout_graph(postgis_db_sessionmaker, settings, "a1-ran")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    headers = auth_headers(postgis_db_client, graph.admin.email, PASSWORD)
    week = graph_week(graph)

    states = {
        "running": {"status": "active"},
        "paused": {"status": "paused"},
        "ended": {"status": "active", "end_at": graph.trip.ended_at + timedelta(hours=1)},
        # A live edit of the dates after the trips does not take the pay away.
        "dates edited": {
            "status": "active",
            "start_at": utc_now() + timedelta(days=3),
            "end_at": FUTURE,
        },
        "cancelled after payable work": {"status": "cancelled"},
    }
    for state, values in states.items():
        set_campaign(postgis_db_sessionmaker, graph.campaign.id, **values)
        assert listed(postgis_db_client, headers, graph.profile.id), state
        response, created = attempts(postgis_db_client, headers, graph.profile.id, week)
        # Nothing was misposted: a valid week whose projection is no change stays allowed.
        assert response.status_code == http_status.HTTP_200_OK, state
        assert response.json()["projected_delta"]["week_totals"]["delta_amount"] == "0.00"
        assert created.status_code == http_status.HTTP_201_CREATED, state

    this_week = lagos_week_start(lagos_day_for(datetime.now(UTC)))
    for refused_week, status_code, code in [
        (week + timedelta(days=7), http_status.HTTP_409_CONFLICT, "CORRECTION_WEEK_HAS_NO_TRIPS"),
        (this_week + timedelta(days=7), http_status.HTTP_409_CONFLICT, "CORRECTION_WEEK_IN_FUTURE"),
        (
            week + timedelta(days=1),
            http_status.HTTP_422_UNPROCESSABLE_CONTENT,
            "CORRECTION_WEEK_START_INVALID",
        ),
    ]:
        for response in attempts(postgis_db_client, headers, graph.profile.id, refused_week):
            assert response.status_code == status_code
            assert response.json()["error"]["code"] == code


def test_a_driver_who_never_had_calculated_pay_is_absent_and_refused(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    # The trip exists but was never priced: no payable work to correct.
    graph = build_payout_graph(postgis_db_sessionmaker, settings, "a1-never")
    headers = auth_headers(postgis_db_client, graph.admin.email, PASSWORD)
    assert not listed(postgis_db_client, headers, graph.profile.id)
    for response in attempts(postgis_db_client, headers, graph.profile.id, graph_week(graph)):
        assert response.status_code == http_status.HTTP_409_CONFLICT
        assert response.json()["error"]["code"] == "CORRECTION_WEEK_HAS_NO_TRIPS"
