"""One deterministic 3,000-entry trip End body, shared by the seal and edge tests.

Contract §11.1 (REQ-343) needs an End with at least 3,000 manifest entries to
seal through the real edge. ``tests/test_trip_end_long_manifest.py`` seals a
body from :func:`trip_end_body` against the real backend, and
``tests/test_preprod_operations.py`` sends a body from the same function
through a real Caddy, so the two proofs are about the same bytes.

The body is a pure function of the trip id and the trip's start time: the
trip id feeds only ``root_sha256`` and the start time feeds only the
``payload_hash`` of each entry. Every other byte (keys, sequences, counts,
field order and separators) is fixed, so two bodies differ only inside those
3,001 lowercase SHA-256 hex digests and always have the same length.
"""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime, timedelta
from uuid import UUID

from app.schemas.trips import LocationPingBatchCreate, TripEvidenceManifestEntryCreate
from app.services.trip_evidence import batch_payload_hash, manifest_root

BATCH_COUNT = 3000
# The edge test's stand-in trip; the seal test uses the real trip's values.
FIXED_TRIP_ID = UUID("3f2b8c1e-5d47-4a9b-8e21-7c6d5b4a3f10")
FIXED_STARTED_AT = datetime(2026, 11, 27, 8, 0, 0, 123456, tzinfo=UTC)

_DIGEST = re.compile(rb'"[0-9a-f]{64}"')


def ping_batches(started_at: datetime) -> list[LocationPingBatchCreate]:
    """One ping per batch, 100 ms apart, ending at ``started_at`` (inside the start skew)."""
    end = started_at.replace(microsecond=started_at.microsecond // 1000 * 1000)
    return [
        LocationPingBatchCreate.model_validate(
            {
                "idempotency_key": str(UUID(int=(0xC4 << 120) | sequence)),
                "batch_sequence": sequence,
                "pings": [
                    {
                        "recorded_at": (
                            end - timedelta(milliseconds=100 * (BATCH_COUNT - sequence))
                        ).isoformat(),
                        "lat": 6.45,
                        "lon": 3.39,
                        "accuracy_m": 12.5,
                        "speed_mps": 8.3,
                        "heading_degrees": 180.0,
                        "altitude_m": 42.0,
                        "sequence_number": sequence + 1,
                        "metadata": {"source": "gps"},
                    }
                ],
                "metadata": {"device": "phone"},
            }
        )
        for sequence in range(BATCH_COUNT)
    ]


def trip_end_body(trip_id: UUID, batches: list[LocationPingBatchCreate]) -> bytes:
    """The exact End request body the phone sends after ``batches``."""
    entries = [
        TripEvidenceManifestEntryCreate(
            batch_sequence=batch.batch_sequence,
            idempotency_key=batch.idempotency_key,
            payload_hash_version=2,
            payload_hash=batch_payload_hash(batch),
            submitted_count=len(batch.pings),
        )
        for batch in batches
    ]
    ping_count = sum(entry.submitted_count for entry in entries)
    return json.dumps(
        {
            "end_reason": "driver_ended",
            "evidence_manifest": {
                "version": 2,
                "root_sha256": manifest_root(
                    trip_id=trip_id, entries=entries, ping_count=ping_count
                ),
                "ping_count": ping_count,
                "complete": True,
                "entries": [entry.model_dump() for entry in entries],
            },
            "metadata": {"client": "android"},
        }
    ).encode()


def fixed_trip_end_body() -> bytes:
    """The body for the fixed stand-in trip, as the edge test sends it."""
    return trip_end_body(FIXED_TRIP_ID, ping_batches(FIXED_STARTED_AT))


def without_digests(body: bytes) -> bytes:
    """``body`` with every SHA-256 hex digest blanked, to compare the fixed bytes."""
    return _DIGEST.sub(b'"' + b"0" * 64 + b'"', body)
