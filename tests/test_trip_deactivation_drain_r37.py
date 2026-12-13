"""R37 / OFF-006: deactivation drain and final evidence adjudication."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from starlette import status as http_status
from test_trip_seal import (
    batch_descriptor,
    make_batch_payload,
)
from test_trips import create_trip_ready_graph, driver_headers, start_trip

import app.jobs.trip_processing as trip_jobs
import app.services.trip_processing as trip_processing_service
import app.services.unexpected_errors as unexpected_errors
from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.campaign_assignment import (
    CampaignActivationEvent,
    CampaignActivationEventType,
    CampaignAssignment,
    CampaignAssignmentStatus,
)
from app.models.trip import TripSealReason, TripSession
from app.schemas.trips import (
    LocationPingBatchCreate,
    TripEndRequest,
    TripEvidenceManifestCreate,
    TripStartRequest,
)
from app.services import trips as trips_service
from app.services.trip_evidence import (
    manifest_root,
    verify_adjudication_receipt,
    verify_manifest_receipt,
)
from app.services.trip_processing import seal_due_trips
from app.services.trips import end_driver_trip, start_driver_trip


def fetch_trip(db_sessionmaker, trip_id) -> TripSession:
    async def fetch():
        async with db_sessionmaker() as session:
            return await session.get(TripSession, UUID(str(trip_id)))

    return asyncio.run(fetch())


def deactivate_assignment(db_sessionmaker, assignment_id, *, at=None) -> datetime:
    """Deactivate the way the real service does: status plus its timestamp."""
    moment = at or (datetime.now(UTC) + timedelta(seconds=5))

    async def deactivate() -> None:
        async with db_sessionmaker() as session:
            assignment = await session.get(CampaignAssignment, UUID(str(assignment_id)))
            previous_status = assignment.status
            assignment.status = CampaignAssignmentStatus.CANCELLED.value
            assignment.deactivated_at = moment
            session.add(
                CampaignActivationEvent(
                    assignment_id=assignment.id,
                    actor_user_id=None,
                    event_type=CampaignActivationEventType.DEACTIVATED.value,
                    previous_status=previous_status,
                    new_status=CampaignAssignmentStatus.CANCELLED.value,
                    occurred_at=moment,
                )
            )
            await session.commit()

    asyncio.run(deactivate())
    return moment


def reactivate_assignment(db_sessionmaker, assignment_id, *, at=None) -> datetime:
    moment = at or datetime.now(UTC)

    async def reactivate() -> None:
        async with db_sessionmaker() as session:
            assignment = await session.get(CampaignAssignment, UUID(str(assignment_id)))
            previous_status = assignment.status
            assignment.status = CampaignAssignmentStatus.ACTIVE.value
            assignment.activated_at = moment
            session.add(
                CampaignActivationEvent(
                    assignment_id=assignment.id,
                    actor_user_id=None,
                    event_type=CampaignActivationEventType.ACTIVATED.value,
                    previous_status=previous_status,
                    new_status=CampaignAssignmentStatus.ACTIVE.value,
                    occurred_at=moment,
                )
            )
            await session.commit()

    asyncio.run(reactivate())
    return moment


def expire_grace(db_sessionmaker, trip_id) -> None:
    """Stand in for the server-owned evidence-grace sweep marker."""

    async def mark() -> None:
        async with db_sessionmaker() as session:
            trip = await session.get(TripSession, UUID(str(trip_id)))
            trip.grace_expired_at = datetime.now(UTC)
            await session.commit()

    asyncio.run(mark())


def audit_actions(db_sessionmaker) -> list[str]:
    async def fetch():
        async with db_sessionmaker() as session:
            return [
                row.action for row in (await session.execute(select(AuditEvent))).scalars().all()
            ]

    return asyncio.run(fetch())


def at_ms(moment: datetime) -> str:
    return moment.replace(microsecond=moment.microsecond // 1000 * 1000).isoformat()


def multi_sample_payload(key, moments, *, batch_sequence=0) -> dict:
    return {
        "idempotency_key": key,
        "batch_sequence": batch_sequence,
        "pings": [
            {
                "recorded_at": at_ms(moment),
                "lat": 6.45,
                "lon": 3.39,
                "accuracy_m": 12.5,
                "speed_mps": 8.3,
                "heading_degrees": 180.0,
                "altitude_m": 42.0,
                "sequence_number": index,
                "metadata": {"source": "gps"},
            }
            for index, moment in enumerate(moments)
        ],
        "metadata": {"device": "phone"},
    }


def send(db_client, trip_id, payload):
    return db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=driver_headers(db_client),
        json=payload,
    )


def end_with_manifest(db_client, trip_id, descriptors, *, complete: bool):
    return db_client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers=driver_headers(db_client),
        json={
            "end_reason": "driver_ended",
            "evidence_manifest": manifest_body(trip_id, descriptors, complete=complete),
            "metadata": {},
        },
    )


def manifest_body(trip_id, descriptors, *, complete: bool) -> dict:
    ping_count = sum(entry.submitted_count for entry in descriptors)
    return {
        "version": 2,
        "root_sha256": manifest_root(
            trip_id=UUID(str(trip_id)), entries=descriptors, ping_count=ping_count
        ),
        "ping_count": ping_count,
        "complete": complete,
        "entries": [entry.model_dump() for entry in descriptors],
    }


def test_captured_evidence_survives_deactivation_and_lands_after_end(
    db_client, db_sessionmaker
) -> None:
    """Deactivate mid-trip, then End: already captured evidence still lands."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    payload = make_batch_payload("captured-before-deactivation", batch_sequence=0)
    descriptor = batch_descriptor(payload)

    deactivate_assignment(db_sessionmaker, assignment.id)

    # New capture is still refused while the trip is active — the assignment
    # authority is gone — but the refusal must be recoverable, not terminal.
    blocked = send(db_client, trip_id, payload)
    assert blocked.status_code == http_status.HTTP_400_BAD_REQUEST
    assert blocked.json()["error"]["code"] == "CAMPAIGN_ASSIGNMENT_NOT_ACTIVE"

    ended = end_with_manifest(db_client, trip_id, [descriptor], complete=True)
    assert ended.status_code == http_status.HTTP_200_OK
    assert ended.json()["status"] == "ended"

    # Ended-policy authority now accepts the exact precommitted descriptor.
    delivered = send(db_client, trip_id, payload)
    assert delivered.status_code == http_status.HTTP_200_OK
    assert delivered.json()["accepted_count"] == 1
    assert delivered.json()["evidence_scope"] == "manifest"

    reconciled = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/evidence/reconcile",
        headers=driver_headers(db_client),
    )
    assert reconciled.status_code == http_status.HTTP_200_OK
    assert reconciled.json()["status"] == "sealed"
    assert reconciled.json()["manifest_complete"] is True
    assert reconciled.json()["adjudication_outcome"] is None


def test_samples_captured_after_deactivation_are_refused_even_after_end(
    db_client, db_sessionmaker
) -> None:
    """D25: delivery after deactivation is allowed; capture after it is not."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    now = datetime.now(UTC).replace(microsecond=0)
    lapsed_at = now + timedelta(seconds=5)
    payload = multi_sample_payload(
        "straddles-deactivation", [now, lapsed_at + timedelta(seconds=5)]
    )
    descriptor = batch_descriptor(LocationPingBatchCreate.model_validate(payload))
    deactivate_assignment(db_sessionmaker, assignment.id, at=lapsed_at)
    end_with_manifest(db_client, trip_id, [descriptor], complete=True)

    delivered = send(db_client, trip_id, payload)

    assert delivered.status_code == http_status.HTTP_200_OK
    body = delivered.json()
    # The sample captured while authority still held is kept; the one captured
    # after it lapsed is durably refused, not laundered in by the ended window.
    assert (body["accepted_count"], body["rejected_count"]) == (1, 1)
    assert [entry["status"] for entry in body["sample_results"]] == ["accepted", "rejected"]
    assert body["sample_results"][1]["rejection_code"] == "INVALID_ASSIGNMENT_AUTHORITY"


def test_reactivation_does_not_launder_samples_captured_during_the_lapse(
    db_client, db_sessionmaker
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    now = datetime.now(UTC).replace(microsecond=0)
    first_lapse = now + timedelta(seconds=2)
    first_resume = now + timedelta(seconds=8)
    second_lapse = now + timedelta(seconds=12)
    second_resume = now + timedelta(seconds=18)
    deactivate_assignment(db_sessionmaker, assignment.id, at=first_lapse)
    reactivate_assignment(db_sessionmaker, assignment.id, at=first_resume)
    deactivate_assignment(db_sessionmaker, assignment.id, at=second_lapse)
    reactivate_assignment(db_sessionmaker, assignment.id, at=second_resume)

    response = send(
        db_client,
        trip_id,
        multi_sample_payload(
            "spans-the-lapse",
            [
                now,
                first_lapse,
                first_resume + timedelta(seconds=1),
                second_lapse + timedelta(seconds=1),
                second_resume + timedelta(seconds=1),
            ],
        ),
    )

    assert response.status_code == http_status.HTTP_200_OK
    body = response.json()
    # Every historical gap is refused, including the exact deactivation
    # boundary; reactivation restores authority only from its own timestamp.
    assert [entry["status"] for entry in body["sample_results"]] == [
        "accepted",
        "rejected",
        "accepted",
        "rejected",
        "accepted",
    ]
    assert body["sample_results"][1]["rejection_code"] == "INVALID_ASSIGNMENT_AUTHORITY"
    assert body["sample_results"][3]["rejection_code"] == "INVALID_ASSIGNMENT_AUTHORITY"
    assert (body["accepted_count"], body["rejected_count"]) == (3, 2)


def test_incomplete_evidence_is_not_final_while_the_grace_window_is_open(
    db_client, db_sessionmaker
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    undelivered = batch_descriptor(make_batch_payload("never-delivered", batch_sequence=0))
    end_with_manifest(db_client, trip_id, [undelivered], complete=False)

    response = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/evidence/reconcile",
        headers=driver_headers(db_client),
    )

    assert response.status_code == http_status.HTTP_409_CONFLICT
    assert response.json()["error"]["code"] == "TRIP_EVIDENCE_INCOMPLETE"
    assert fetch_trip(db_sessionmaker, trip_id).evidence_adjudicated_at is None


def test_server_grace_sweep_signs_final_incomplete_adjudication_without_client_return(
    db_client, db_sessionmaker, settings
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    undelivered = batch_descriptor(make_batch_payload("never-delivered", batch_sequence=0))
    end_with_manifest(db_client, trip_id, [undelivered], complete=False)
    trip = fetch_trip(db_sessionmaker, trip_id)
    sweep_at = trip.ended_at.replace(tzinfo=UTC) + timedelta(
        seconds=settings.trip_seal_grace_seconds + 1
    )

    async def sweep() -> list[UUID]:
        async with db_sessionmaker() as session:
            result = await seal_due_trips(session, settings=settings, now=sweep_at)
            await session.commit()
            return result

    assert asyncio.run(sweep()) == [UUID(str(trip_id))]
    adjudicated = fetch_trip(db_sessionmaker, trip_id)
    assert adjudicated.status == "ended"
    assert adjudicated.sealed_at is None
    assert adjudicated.evidence_manifest_verified_at is None
    assert adjudicated.evidence_adjudication_outcome == "incomplete_grace_expired"
    assert verify_adjudication_receipt(adjudicated, settings)
    assert audit_actions(db_sessionmaker).count("trip.evidence_adjudicated_incomplete") == 1
    replay = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/evidence/reconcile",
        headers=driver_headers(db_client),
    )
    assert replay.status_code == http_status.HTTP_200_OK
    assert replay.json()["duplicate"] is True
    assert replay.json()["receipt_signature"] == adjudicated.evidence_adjudication_receipt_signature
    assert asyncio.run(sweep()) == []


def _ended_trip_with_an_undelivered_batch(db_client, db_sessionmaker) -> str:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    undelivered = batch_descriptor(make_batch_payload("never-delivered", batch_sequence=0))
    end_with_manifest(db_client, trip_id, [undelivered], complete=False)
    return trip_id


def _assert_adjudicated_incomplete(db_sessionmaker, settings, trip_id: str) -> None:
    adjudicated = fetch_trip(db_sessionmaker, trip_id)
    assert adjudicated.status == "ended"
    assert adjudicated.evidence_adjudication_outcome == "incomplete_grace_expired"
    # Read back from the database, the stored time is the one that was signed.
    assert adjudicated.evidence_adjudicated_at is not None
    assert adjudicated.evidence_adjudicated_at.microsecond % 1000 == 0
    assert adjudicated.grace_expired_at == adjudicated.evidence_adjudicated_at
    assert verify_adjudication_receipt(adjudicated, settings)
    assert audit_actions(db_sessionmaker).count("trip.evidence_adjudicated_incomplete") == 1


def test_grace_sweep_signs_with_a_clock_that_carries_microseconds(
    db_client, db_sessionmaker, settings
) -> None:
    """REQ-378: the sweep's clock is the database's, which has microseconds."""
    trip_id = _ended_trip_with_an_undelivered_batch(db_client, db_sessionmaker)
    ended_at = fetch_trip(db_sessionmaker, trip_id).ended_at
    assert ended_at is not None
    sweep_at = ended_at.replace(tzinfo=UTC) + timedelta(
        seconds=settings.trip_seal_grace_seconds + 1, microseconds=123_457
    )

    async def sweep() -> list[UUID]:
        async with db_sessionmaker() as session:
            result = await seal_due_trips(session, settings=settings, now=sweep_at)
            await session.commit()
            return result

    assert asyncio.run(sweep()) == [UUID(str(trip_id))]
    _assert_adjudicated_incomplete(db_sessionmaker, settings, trip_id)
    stored = fetch_trip(db_sessionmaker, trip_id).evidence_adjudicated_at
    assert stored is not None
    assert stored.replace(tzinfo=UTC) == sweep_at.replace(
        microsecond=(sweep_at.microsecond // 1000) * 1000
    )


def test_the_scheduled_job_adjudicates_on_the_database_clock(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """REQ-378: the five-minute job passes no time of its own."""
    trip_id = _ended_trip_with_an_undelivered_batch(db_client, db_sessionmaker)
    # The freshly ended trip is due at once; nothing signed depends on the grace.
    monkeypatch.setattr(type(settings), "trip_seal_grace_seconds", 0)
    monkeypatch.setattr(trip_jobs, "build_trip_enqueuer", lambda _settings: None)

    result = asyncio.run(
        trip_jobs.seal_ended_trips_job({"settings": settings, "sessionmaker": db_sessionmaker})
    )

    assert result["marked"] == 1
    _assert_adjudicated_incomplete(db_sessionmaker, settings, trip_id)


def _two_ended_trips_with_an_undelivered_batch(db_client, db_sessionmaker) -> tuple[UUID, UUID]:
    """Two ended trips of one driver, each with a batch that never arrived;
    the first is the older one, so the grace sweep reaches it first."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_ids = []
    for key in ("older-never-delivered", "newer-never-delivered"):
        trip_id = start_trip(db_client, assignment.id).json()["id"]
        undelivered = batch_descriptor(make_batch_payload(key, batch_sequence=0))
        ended = end_with_manifest(db_client, trip_id, [undelivered], complete=False)
        assert ended.status_code == http_status.HTTP_200_OK, ended.text
        trip_ids.append(UUID(trip_id))
    return trip_ids[0], trip_ids[1]


def _fail_marking_for(monkeypatch, trip_id: UUID) -> None:
    """Marking this trip fails with a database error after its grace marker
    and first audit row are written."""
    real_completeness = trip_processing_service.manifest_completeness

    async def completeness(session, trip, settings):
        if trip.id == trip_id:
            await session.flush()
            await session.execute(text("select 1 / 0"))
        return await real_completeness(session, trip, settings)

    monkeypatch.setattr(trip_processing_service, "manifest_completeness", completeness)


def _fail_signing_for(monkeypatch, trip_id: UUID) -> None:
    """Signing this trip's receipt fails after its adjudication time and
    outcome are set on the trip but not yet written."""
    real_sign = trip_processing_service.sign_adjudication_receipt

    def sign(trip, settings):
        if trip.id == trip_id:
            raise RuntimeError("signing failed")
        return real_sign(trip, settings)

    monkeypatch.setattr(trip_processing_service, "sign_adjudication_receipt", sign)


def _trip_audit_actions(db_sessionmaker, trip_id: UUID) -> list[str]:
    async def fetch():
        async with db_sessionmaker() as session:
            return list(
                await session.scalars(
                    select(AuditEvent.action)
                    .where(
                        AuditEvent.entity_id == str(trip_id),
                        AuditEvent.action.like("trip.evidence_%"),
                    )
                    .order_by(AuditEvent.action)
                )
            )

    return asyncio.run(fetch())


@pytest.mark.parametrize(
    ("inject_fault", "error_class"),
    [(_fail_marking_for, DBAPIError), (_fail_signing_for, RuntimeError)],
)
def test_grace_sweep_isolates_a_trip_whose_marking_fails(
    db_client, db_sessionmaker, settings, monkeypatch, inject_fault, error_class
) -> None:
    """REQ-382: a trip that fails part-way through marking is left exactly as
    it was and does not block the next trip; once the fault is gone the next
    run adjudicates it, and its receipt replays with the same signature."""
    older, newer = _two_ended_trips_with_an_undelivered_batch(db_client, db_sessionmaker)
    newer_ended_at = fetch_trip(db_sessionmaker, newer).ended_at
    assert newer_ended_at is not None
    sweep_at = newer_ended_at.replace(tzinfo=UTC) + timedelta(
        seconds=settings.trip_seal_grace_seconds + 1, microseconds=123_457
    )
    captured: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", captured.append)

    async def sweep(at: datetime) -> list[UUID]:
        async with db_sessionmaker() as session:
            result = await seal_due_trips(session, settings=settings, now=at)
            await session.commit()
            return result

    with monkeypatch.context() as fault:
        inject_fault(fault, older)
        assert asyncio.run(sweep(sweep_at)) == [newer]

    assert len(captured) == 1 and isinstance(captured[0], error_class)
    untouched = fetch_trip(db_sessionmaker, older)
    assert untouched.grace_expired_at is None
    assert untouched.evidence_adjudicated_at is None
    assert untouched.evidence_adjudication_outcome is None
    assert untouched.evidence_adjudication_receipt_signature is None
    assert _trip_audit_actions(db_sessionmaker, older) == []
    first = fetch_trip(db_sessionmaker, newer)
    assert first.evidence_adjudication_outcome == "incomplete_grace_expired"
    assert first.grace_expired_at == first.evidence_adjudicated_at
    assert verify_adjudication_receipt(first, settings)

    later = sweep_at + timedelta(minutes=5)
    assert asyncio.run(sweep(later)) == [older]
    assert len(captured) == 1
    adjudicated = fetch_trip(db_sessionmaker, older)
    assert adjudicated.status == "ended"
    assert adjudicated.evidence_adjudication_outcome == "incomplete_grace_expired"
    assert adjudicated.evidence_adjudicated_at is not None
    assert adjudicated.evidence_adjudicated_at.replace(tzinfo=UTC) == later.replace(
        microsecond=(later.microsecond // 1000) * 1000
    )
    assert adjudicated.grace_expired_at == adjudicated.evidence_adjudicated_at
    assert verify_adjudication_receipt(adjudicated, settings)
    for trip_id in (older, newer):
        assert _trip_audit_actions(db_sessionmaker, trip_id) == [
            "trip.evidence_adjudicated_incomplete",
            "trip.evidence_grace_expired",
        ]
    unchanged = fetch_trip(db_sessionmaker, newer)
    assert (
        unchanged.evidence_adjudication_receipt_signature
        == first.evidence_adjudication_receipt_signature
    )
    replay = db_client.post(
        f"/api/v1/driver/trips/{older}/evidence/reconcile",
        headers=driver_headers(db_client),
    )
    assert replay.status_code == http_status.HTTP_200_OK, replay.text
    assert replay.json()["duplicate"] is True
    assert replay.json()["receipt_signature"] == adjudicated.evidence_adjudication_receipt_signature


def test_the_scheduled_job_counts_a_trip_whose_marking_fails(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """REQ-382: the job marks the other trip, counts the failed one and ends
    normally; the failure is reported once."""
    older, newer = _two_ended_trips_with_an_undelivered_batch(db_client, db_sessionmaker)
    monkeypatch.setattr(type(settings), "trip_seal_grace_seconds", 0)
    monkeypatch.setattr(trip_jobs, "build_trip_enqueuer", lambda _settings: None)
    captured: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", captured.append)
    _fail_marking_for(monkeypatch, older)

    result = asyncio.run(
        trip_jobs.seal_ended_trips_job({"settings": settings, "sessionmaker": db_sessionmaker})
    )

    assert (result["marked"], result["failed"]) == (1, 1)
    assert len(captured) == 1 and isinstance(captured[0], DBAPIError)
    assert fetch_trip(db_sessionmaker, older).grace_expired_at is None
    assert fetch_trip(db_sessionmaker, newer).grace_expired_at is not None


def test_expired_grace_produces_a_signed_final_adjudication_without_money(
    db_client, db_sessionmaker, settings
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    undelivered = batch_descriptor(make_batch_payload("never-delivered", batch_sequence=0))
    end_with_manifest(db_client, trip_id, [undelivered], complete=False)
    expire_grace(db_sessionmaker, trip_id)

    response = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/evidence/reconcile",
        headers=driver_headers(db_client),
    )

    assert response.status_code == http_status.HTTP_200_OK
    body = response.json()
    assert body["adjudication_outcome"] == "incomplete_grace_expired"
    assert body["adjudicated_at"] is not None
    assert body["manifest_complete"] is False
    assert body["manifest_verified_at"] is None
    assert body["receipt_signature"]
    assert body["duplicate"] is False

    trip = fetch_trip(db_sessionmaker, trip_id)
    # D25: adjudication is not a seal and never authenticates the manifest, so
    # the money chain stays closed.
    assert trip.status == "ended"
    assert trip.sealed_at is None
    assert trip.evidence_manifest_verified_at is None
    assert trip.evidence_manifest_complete is False
    assert verify_adjudication_receipt(trip, settings)
    assert "trip.evidence_adjudicated_incomplete" in audit_actions(db_sessionmaker)

    replay = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/evidence/reconcile",
        headers=driver_headers(db_client),
    )
    assert replay.status_code == http_status.HTTP_200_OK
    assert replay.json()["duplicate"] is True
    assert replay.json()["receipt_signature"] == body["receipt_signature"]
    assert replay.json()["adjudicated_at"] == body["adjudicated_at"]


def test_concurrent_reconciles_adjudicate_exactly_once_postgres(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    """Two racing reconciles must not both adjudicate or both audit."""
    _, _, driver, profile, vehicle, assignment = create_trip_ready_graph(postgis_db_sessionmaker)
    undelivered = batch_descriptor(make_batch_payload("never-delivered", batch_sequence=0))

    async def prepare() -> UUID:
        async with postgis_db_sessionmaker() as session:
            trip = await start_driver_trip(
                session,
                user_id=driver.id,
                payload=TripStartRequest(assignment_id=assignment.id, evidence_protocol_version=2),
                settings=settings,
            )
            await end_driver_trip(
                session,
                user_id=driver.id,
                trip_id=trip.id,
                payload=TripEndRequest(
                    end_reason="driver_ended",
                    evidence_manifest=TripEvidenceManifestCreate.model_validate(
                        manifest_body(trip.id, [undelivered], complete=False)
                    ),
                ),
                settings=settings,
            )
            trip.grace_expired_at = datetime.now(UTC)
            await session.commit()
            return trip.id

    trip_id = asyncio.run(prepare())

    original_lock = trips_service.acquire_campaign_terms_lock
    both_at_lock = asyncio.Event()
    lock_calls = 0

    async def barrier_lock(session, campaign_id):
        nonlocal lock_calls
        lock_calls += 1
        if lock_calls == 2:
            both_at_lock.set()
        await both_at_lock.wait()
        await original_lock(session, campaign_id)

    monkeypatch.setattr(trips_service, "acquire_campaign_terms_lock", barrier_lock)

    async def reconcile() -> str:
        async with postgis_db_sessionmaker() as session:
            try:
                result = await trips_service.reconcile_trip_evidence(
                    session, user_id=driver.id, trip_id=trip_id, settings=settings
                )
                await session.commit()
                return "duplicate" if result.duplicate else "adjudicated"
            except AppError as exc:
                await session.rollback()
                return exc.code

    async def race():
        return await asyncio.wait_for(asyncio.gather(reconcile(), reconcile()), timeout=20)

    outcomes = asyncio.run(race())

    assert lock_calls == 2
    # Exactly one transaction may write and audit the final adjudication.
    assert sorted(outcomes) == ["adjudicated", "duplicate"]

    async def fetch() -> TripSession:
        async with postgis_db_sessionmaker() as session:
            return await session.get(TripSession, trip_id)

    trip = asyncio.run(fetch())
    assert trip.evidence_adjudication_outcome == "incomplete_grace_expired"
    assert trip.status == "ended" and trip.sealed_at is None
    assert verify_adjudication_receipt(trip, settings)


@pytest.mark.parametrize("persist_timestamp", [True, False])
def test_cancellation_is_a_distinct_terminal_capture_cutoff_postgres(
    postgis_db_client, postgis_db_sessionmaker, persist_timestamp
):
    client, factory = postgis_db_client, postgis_db_sessionmaker
    _, _, _, _, _, assignment = create_trip_ready_graph(factory)
    trip_id = start_trip(client, assignment.id).json()["id"]
    now = datetime.now(UTC).replace(microsecond=0)
    cancelled_at = now + timedelta(seconds=5)
    payload = multi_sample_payload("straddles-cancellation", [now, cancelled_at])
    descriptor = batch_descriptor(LocationPingBatchCreate.model_validate(payload))

    async def cancel():
        async with factory() as session:
            row = await session.get(CampaignAssignment, assignment.id)
            row.status = "cancelled"
            row.cancelled_at = cancelled_at if persist_timestamp else None
            session.add(
                CampaignActivationEvent(
                    assignment_id=row.id,
                    actor_user_id=None,
                    event_type="cancelled",
                    previous_status="active",
                    new_status="cancelled",
                    occurred_at=cancelled_at,
                )
            )
            await session.commit()
            assert row.deactivated_at is None

    asyncio.run(cancel())
    ended = end_with_manifest(client, trip_id, [descriptor], complete=True)
    assert ended.status_code == 200, ended.text
    delivered = send(client, trip_id, payload)
    assert delivered.status_code == 200, delivered.text
    body = delivered.json()
    assert (body["accepted_count"], body["rejected_count"]) == (1, 1)
    assert body["sample_results"][1]["rejection_code"] == "INVALID_ASSIGNMENT_AUTHORITY"
    replay = send(client, trip_id, payload)
    assert replay.json()["receipt_signature"] == body["receipt_signature"]
    assert replay.json()["sample_results"] == body["sample_results"]


def test_the_scheduled_job_completes_a_trip_whose_uploads_all_arrived(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """REQ-387 / D202: on the database clock, the job seals the trip whose
    listed upload arrived after End and reports it as completed."""
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    payload = make_batch_payload("arrives-after-end", batch_sequence=0)
    ended = end_with_manifest(db_client, trip_id, [batch_descriptor(payload)], complete=False)
    assert ended.json()["status"] == "ended"
    delivered = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings", headers=driver_headers(db_client), json=payload
    )
    assert delivered.status_code == http_status.HTTP_200_OK
    monkeypatch.setattr(type(settings), "trip_seal_grace_seconds", 0)
    monkeypatch.setattr(trip_jobs, "build_trip_enqueuer", lambda _settings: None)

    result = asyncio.run(
        trip_jobs.seal_ended_trips_job({"settings": settings, "sessionmaker": db_sessionmaker})
    )

    assert (result["marked"], result["completed"], result["failed"]) == (1, 1, 0)
    assert result["sealed"] == 0  # still the two-hour automatic end only
    trip = fetch_trip(db_sessionmaker, trip_id)
    assert trip.status == "sealed"
    assert trip.seal_reason == TripSealReason.LATE_DATA_COMPLETE.value
    assert trip.evidence_manifest_verified_at is not None
    assert trip.evidence_manifest_verified_at.microsecond % 1000 == 0
    assert verify_manifest_receipt(trip, settings)


def test_reconcile_and_the_sweep_together_seal_exactly_once_postgres(
    postgis_db_sessionmaker, settings
) -> None:
    """REQ-387 / D202: the app's final call and the sweep racing on a trip
    whose uploads all arrived produce exactly one seal."""
    _, _, driver, _, _, assignment = create_trip_ready_graph(postgis_db_sessionmaker)
    payload = make_batch_payload("arrives-after-end", batch_sequence=0)

    async def prepare() -> UUID:
        async with postgis_db_sessionmaker() as session:
            trip = await start_driver_trip(
                session,
                user_id=driver.id,
                payload=TripStartRequest(assignment_id=assignment.id, evidence_protocol_version=2),
                settings=settings,
            )
            await end_driver_trip(
                session,
                user_id=driver.id,
                trip_id=trip.id,
                payload=TripEndRequest(
                    end_reason="driver_ended",
                    evidence_manifest=TripEvidenceManifestCreate.model_validate(
                        manifest_body(trip.id, [batch_descriptor(payload)], complete=False)
                    ),
                ),
                settings=settings,
            )
            await trips_service.ingest_location_ping_batch(
                session,
                user_id=driver.id,
                trip_id=trip.id,
                payload=LocationPingBatchCreate.model_validate(payload),
                settings=settings,
            )
            await session.commit()
            return trip.id

    trip_id = asyncio.run(prepare())
    sweep_at = datetime.now(UTC) + timedelta(seconds=settings.trip_seal_grace_seconds + 60)

    async def reconcile() -> str:
        async with postgis_db_sessionmaker() as session:
            result = await trips_service.reconcile_trip_evidence(
                session, user_id=driver.id, trip_id=trip_id, settings=settings
            )
            await session.commit()
            return "duplicate" if result.duplicate else "sealed"

    async def sweep() -> str:
        async with postgis_db_sessionmaker() as session:
            sealed_ids: list[UUID] = []
            await seal_due_trips(session, settings=settings, now=sweep_at, sealed_ids=sealed_ids)
            await session.commit()
            return "sealed" if sealed_ids else "skipped"

    async def race() -> list[str]:
        return list(await asyncio.wait_for(asyncio.gather(reconcile(), sweep()), timeout=20))

    outcomes = asyncio.run(race())

    assert outcomes.count("sealed") == 1
    assert set(outcomes) <= {"sealed", "duplicate", "skipped"}

    async def inspect() -> tuple[TripSession, list[str]]:
        async with postgis_db_sessionmaker() as session:
            trip = await session.get(TripSession, trip_id)
            actions = list(
                await session.scalars(
                    select(AuditEvent.action).where(AuditEvent.entity_id == str(trip_id))
                )
            )
            return trip, actions

    trip, actions = asyncio.run(inspect())
    assert trip.status == "sealed"
    assert verify_manifest_receipt(trip, settings)
    assert actions.count("trip.sealed") == 1
