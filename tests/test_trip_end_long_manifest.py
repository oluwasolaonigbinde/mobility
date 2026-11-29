"""Contract §11.1 (REQ-343): a 12-hour trip's End seals.

A 12-hour trip with one batch every 15 seconds ends with about 2,880 manifest
entries. The driver app's edge route gives only the End a 2 MiB body cap (every
other native route keeps 64 KiB), so this proves an End with 3,000 entries is
larger than the small cap, fits the End cap, and seals against the real backend.

The body comes from ``tests/long_trip_end.py``, the same generator whose
fixed-trip body ``tests/test_preprod_operations.py`` sends through real Caddy.
It records 3,000 batches, so it is kept in its own file for shard balancing.
"""

import asyncio
from datetime import UTC
from uuid import UUID

from long_trip_end import (
    BATCH_COUNT,
    fixed_trip_end_body,
    ping_batches,
    trip_end_body,
    without_digests,
)
from starlette import status as http_status
from test_trip_seal import fetch_all, fetch_trip
from test_trips import create_trip_ready_graph, driver_headers

from app.models.trip import LocationPing, TripSealReason, TripSessionStatus
from app.services.trip_evidence import verify_manifest_receipt
from app.services.trips import ingest_location_ping_batch

SMALL_BODY_LIMIT = 64 * 1024
TRIP_END_BODY_LIMIT = 2 * 1024 * 1024
# A fresh session per chunk keeps the identity map, and so each flush, small.
BATCHES_PER_SESSION = 100


def test_an_end_with_3000_batches_seals_and_needs_the_native_end_cap(
    db_client, db_sessionmaker, settings
) -> None:
    _, _, driver, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    headers = driver_headers(db_client)
    started = db_client.post(
        "/api/v1/driver/trips/start",
        headers=headers,
        json={"assignment_id": str(assignment.id), "evidence_protocol_version": 2},
    )
    assert started.status_code == http_status.HTTP_201_CREATED
    trip_id = UUID(started.json()["id"])
    started_at = fetch_trip(db_sessionmaker, trip_id).started_at.replace(tzinfo=UTC)

    # The shared helper's batches for this trip, recorded through the /pings
    # handler's own service call rather than 3,000 HTTP round trips.
    payloads = ping_batches(started_at)

    async def record_all() -> None:
        for start in range(0, BATCH_COUNT, BATCHES_PER_SESSION):
            async with db_sessionmaker() as session:
                for payload in payloads[start : start + BATCHES_PER_SESSION]:
                    result = await ingest_location_ping_batch(
                        session,
                        user_id=driver.id,
                        trip_id=trip_id,
                        payload=payload,
                        settings=settings,
                    )
                    assert result.batch.pings_accepted == 1 and not result.duplicate
                await session.commit()

    asyncio.run(record_all())

    # The End the phone sends, from the same generator the edge test pushes
    # through real Caddy. Only this trip's id and start time differ from the
    # edge test's, so only the SHA-256 digests differ; every other byte, and
    # so the length, is identical.
    body = trip_end_body(trip_id, payloads)
    edge_body = fixed_trip_end_body()
    assert len(body) == len(edge_body)
    assert without_digests(body) == without_digests(edge_body)
    assert SMALL_BODY_LIMIT < len(body) <= TRIP_END_BODY_LIMIT

    ended = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers={**headers, "Content-Type": "application/json"},
        content=body,
    )

    assert ended.status_code == http_status.HTTP_200_OK, ended.text
    assert ended.json()["status"] == "sealed"
    assert ended.json()["seal_reason"] == TripSealReason.CLIENT_COMPLETE.value
    trip = fetch_trip(db_sessionmaker, trip_id)
    assert trip.status == TripSessionStatus.SEALED.value
    assert trip.evidence_manifest_complete is True
    assert trip.evidence_manifest_verified_at is not None
    assert verify_manifest_receipt(trip, settings)
    assert len(fetch_all(db_sessionmaker, LocationPing)) == BATCH_COUNT
