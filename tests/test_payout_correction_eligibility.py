"""REQ-358 A1 (D187): a pay correction follows the pay history.

The correction picker (the admin campaign list with `correctable=true`) and the
server's refusal at preview and draft creation share one rule: the campaign has
a calculated trip, and the chosen Lagos day is not in the future and has one.
The campaign's present status and dates do not decide it.
"""

import asyncio
from datetime import UTC, datetime, timedelta

from conftest import auth_headers
from payout_fixtures import build_v4_graph, drive, lagos_day_for
from sqlalchemy import update
from starlette import status as http_status
from test_trip_processing import FUTURE, PASSWORD

from app.models.campaign import Campaign
from app.services.payouts.common import utc_now

LIST = "/api/v1/admin/campaigns"
PREVIEW = "/api/v1/admin/payouts/day-projection"
CREATE = "/api/v1/admin/payouts/correction-orders"


def set_campaign(db, campaign_id, **values) -> None:
    async def run() -> None:
        async with db() as session:
            await session.execute(
                update(Campaign).where(Campaign.id == campaign_id).values(**values)
            )
            await session.commit()

    asyncio.run(run())


def listed(client, headers, campaign_id) -> bool:
    response = client.get(LIST, headers=headers, params={"correctable": "true", "limit": 100})
    assert response.status_code == http_status.HTTP_200_OK
    return str(campaign_id) in {item["id"] for item in response.json()["items"]}


def preview(client, headers, campaign_id, day):
    return client.get(
        PREVIEW, headers=headers, params={"campaign_id": str(campaign_id), "lagos_day": str(day)}
    )


def create(client, headers, campaign_id, day):
    return client.post(
        CREATE,
        headers=headers,
        json={"campaign_id": str(campaign_id), "lagos_day": str(day), "reason": "Rate was wrong"},
    )


def test_campaign_with_calculated_trips_can_be_corrected_whatever_its_state_now(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    graph = build_v4_graph(postgis_db_sessionmaker, settings, "a1-ran")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    headers = auth_headers(postgis_db_client, graph.admin.email, PASSWORD)
    day = lagos_day_for(graph.trip.started_at)
    trip_end = graph.trip.ended_at

    states = {
        "running": {"status": "active"},
        "paused": {"status": "paused"},
        "ended": {"status": "active", "end_at": trip_end + timedelta(hours=1)},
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
        assert listed(postgis_db_client, headers, graph.campaign.id), state
        response = preview(postgis_db_client, headers, graph.campaign.id, day)
        # Nothing was misposted: a valid day whose projection is no change stays allowed.
        assert response.status_code == http_status.HTTP_200_OK, state
        assert response.json()["projected_delta"]["day_totals"]["delta_amount"] == "0.00"

    created = create(postgis_db_client, headers, graph.campaign.id, day)
    assert created.status_code == http_status.HTTP_201_CREATED

    # A day with no calculated trip, and a day still to come, are refused.
    for refused_day, code in [
        (day + timedelta(days=2), "CORRECTION_DAY_HAS_NO_TRIPS"),
        (lagos_day_for(datetime.now(UTC)) + timedelta(days=1), "CORRECTION_DAY_IN_FUTURE"),
    ]:
        for response in (
            preview(postgis_db_client, headers, graph.campaign.id, refused_day),
            create(postgis_db_client, headers, graph.campaign.id, refused_day),
        ):
            assert response.status_code == http_status.HTTP_409_CONFLICT
            assert response.json()["error"]["code"] == code


def test_campaign_that_never_had_calculated_pay_is_absent_and_refused(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    # The trip exists but was never priced: no payable work to correct.
    graph = build_v4_graph(postgis_db_sessionmaker, settings, "a1-never")
    headers = auth_headers(postgis_db_client, graph.admin.email, PASSWORD)
    day = lagos_day_for(graph.trip.started_at)

    states = {
        "in review": {"status": "pending_review"},
        "approved, not started": {"status": "approved", "start_at": FUTURE - timedelta(days=30)},
        "cancelled before payable work": {"status": "cancelled"},
    }
    for state, values in states.items():
        set_campaign(postgis_db_sessionmaker, graph.campaign.id, **values)
        assert not listed(postgis_db_client, headers, graph.campaign.id), state
        for response in (
            preview(postgis_db_client, headers, graph.campaign.id, day),
            create(postgis_db_client, headers, graph.campaign.id, day),
        ):
            assert response.status_code == http_status.HTTP_409_CONFLICT, state
            assert response.json()["error"]["code"] == "CORRECTION_DAY_HAS_NO_TRIPS"
