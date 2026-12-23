import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import create_test_user
from sqlalchemy import select
from test_campaign_ingestion_locks import setup_trip

from app.core import observability
from app.core.gps_health import gps_window, minute_key, record_attempt
from app.core.observability import capture_exception
from app.jobs import monitoring
from app.models.billing import PaymentGatewayEvent, PaymentGatewayProcessingAttempt
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutProviderEvent,
    PayoutProviderEventProcessingAttempt,
)
from app.models.notification import Notification
from app.models.trip import TripSession
from app.models.user import User
from app.services import business_health as health

NOW = datetime(2026, 10, 14, 12, tzinfo=UTC)


class FakeRedis:
    def __init__(self, broken=False):
        self.values = {}
        self.expiries = {}
        self.commands = []
        self.broken = broken

    def pipeline(self, **kwargs):
        self.commands = []
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass

    def hincrby(self, key, field, value):
        self.commands.append(("increment", key, field, value))
        return self

    def expire(self, key, value):
        self.commands.append(("expire", key, value))
        return self

    def hmget(self, key, *fields):
        self.commands.append(("get", key, fields))
        return self

    async def execute(self):
        if self.broken:
            raise ConnectionError("synthetic redis failure")
        result = []
        for command in self.commands:
            if command[0] == "increment":
                _, key, field, value = command
                bucket = self.values.setdefault(key, {})
                bucket[field] = bucket.get(field, 0) + value
            elif command[0] == "expire":
                self.expiries[command[1]] = command[2]
            else:
                result.append([self.values.get(command[1], {}).get(f) for f in command[2]])
        return result


def test_gps_window_counts_only_complete_minutes_without_personal_data():
    async def run():
        redis = FakeRedis()
        for offset, rejected in [(0, True), (1, True), (15, False), (16, True)]:
            await record_attempt(redis, rejected=rejected, now=NOW - timedelta(minutes=offset))
        assert await gps_window(redis, now=NOW) == (2, 1)
        assert set(redis.expiries.values()) == {3600}
        assert all(set(bucket) == {"attempts", "rejected"} for bucket in redis.values.values())
        assert all(key.startswith("cardvert:health:gps:20261014") for key in redis.values)
        assert await gps_window(FakeRedis(), now=NOW) is None
        assert await gps_window(FakeRedis(broken=True), now=NOW) is None
        assert await gps_window(None, now=NOW) is None
        redis.values[minute_key(NOW - timedelta(minutes=1))]["rejected"] = 100
        assert await gps_window(redis, now=NOW) is None

    asyncio.run(run())


@pytest.mark.parametrize(
    "mode",
    ["idle", "missing", "broken", "incomplete", "fresh", "almost_due", "tracked", "zero_tracked"],
)
def test_idle_gps_is_quiet_but_missing_tracking_still_alerts(
    db_sessionmaker, settings, monkeypatch, mode
):
    settings.email_provider = ""
    redis = None if mode == "missing" else FakeRedis(broken=mode == "broken")
    if mode == "incomplete":
        redis.values[minute_key(NOW - timedelta(minutes=1))] = {"attempts": 1}
    if mode == "zero_tracked":
        redis.values[minute_key(NOW - timedelta(minutes=1))] = {"attempts": 0, "rejected": 0}
    trip = (
        setup_trip(db_sessionmaker)[2]
        if mode in {"fresh", "almost_due", "tracked", "zero_tracked"}
        else None
    )

    async def covered(*args, **kwargs):
        return True, None

    monkeypatch.setattr(health, "check_partition_coverage", covered)

    async def run():
        async with db_sessionmaker() as session:
            if trip:
                row = await session.get(TripSession, trip.id)
                age = {
                    "fresh": timedelta(seconds=2),
                    "almost_due": timedelta(minutes=5) - timedelta(microseconds=1),
                }.get(mode, timedelta(minutes=5))
                row.started_at = NOW - age
                await session.flush()
            counts = await health.health_counts(session, now=NOW, settings=settings, redis=redis)
            assert counts.get("gps_telemetry_unavailable", 0) == int(
                mode not in {"idle", "fresh", "almost_due"}
            )
            assert counts["email_unavailable"] == 1
            assert counts["email_failures"] == 0

    asyncio.run(run())


def test_email_health_excludes_policy_refusals_but_counts_delivery_failures(
    db_sessionmaker, settings, monkeypatch
):
    admin = create_test_user(db_sessionmaker, email="policy-health@example.test", role="admin")
    settings.email_provider = "smtp"
    settings.email_smtp_host = "localhost"
    settings.email_sender_address = "health@example.test"

    async def covered(*args, **kwargs):
        return True, None

    monkeypatch.setattr(health, "check_partition_coverage", covered)

    async def run():
        async with db_sessionmaker() as session:
            for code in (
                "email_recipient_inactive",
                "email_preference_disabled",
                "email_recipient_undeliverable",
                "seed_email_suppressed",
                "smtp_unavailable",
                None,
            ):
                session.add(
                    Notification(
                        recipient_user_id=admin.id,
                        type_key="synthetic",
                        channel="transactional_email",
                        status="failed",
                        failed_at=NOW,
                        last_error_code=code,
                        payload={},
                        dedupe_fingerprint=uuid4().hex,
                    )
                )
            await session.flush()
            counts = await health.health_counts(
                session, now=NOW, settings=settings, redis=FakeRedis()
            )
            assert counts["email_failures"] == 2
            assert counts["email_unavailable"] == 0

    asyncio.run(run())


@pytest.mark.parametrize("outcome", ["ok", "reported", "error", "cancel"])
def test_cron_records_terminal_status_and_preserves_result_or_failure(monkeypatch, outcome):
    checkins = []

    def capture(**values):
        checkins.append(values)
        return "synthetic-check-in"

    monkeypatch.setattr(monitoring, "capture_checkin", capture)

    async def scheduled_job(ctx):
        assert ctx == {"marker": True}
        if outcome == "error":
            raise ValueError("synthetic job failure")
        if outcome == "cancel":
            raise asyncio.CancelledError()
        if outcome == "reported":
            # A job that keeps going after an unexpected error still ran badly.
            capture_exception(RuntimeError("synthetic caught failure"))
        return {"done": 1}

    job = monitoring.monitored_cron(scheduled_job, minute={0, 5}, unique=True)
    if outcome in {"ok", "reported"}:
        assert asyncio.run(job.coroutine({"marker": True})) == {"done": 1}
    else:
        with pytest.raises(ValueError if outcome == "error" else asyncio.CancelledError):
            asyncio.run(job.coroutine({"marker": True}))
    assert [item["status"] for item in checkins] == [
        "in_progress",
        "ok" if outcome == "ok" else "error",
    ]
    assert {item["monitor_slug"] for item in checkins} == {"cardvert-scheduled-job"}
    assert checkins[0]["monitor_config"]["schedule"]["value"] == "0,5 * * * *"
    assert checkins[1]["check_in_id"] == "synthetic-check-in"
    assert set(checkins[1]) == {"monitor_slug", "check_in_id", "status"}


def _checkin_statuses(monkeypatch) -> list[str]:
    statuses: list[str] = []

    def capture(**values):
        statuses.append(values["status"])
        return "synthetic-check-in"

    monkeypatch.setattr(monitoring, "capture_checkin", capture)
    return statuses


def test_cron_counts_errors_reported_from_child_tasks(monkeypatch):
    statuses = _checkin_statuses(monkeypatch)

    async def report():
        await asyncio.sleep(0)
        capture_exception(RuntimeError("synthetic child failure"))

    async def gathered(ctx):
        await asyncio.gather(report())
        return "gathered"

    async def spawned(ctx):
        await asyncio.create_task(report())
        return "spawned"

    async def run():
        for body in (gathered, spawned):
            job = monitoring.monitored_cron(body, minute={0})
            assert await job.coroutine({}) == body.__name__

    asyncio.run(run())
    assert statuses == ["in_progress", "error"] * 2


def test_cron_error_count_belongs_to_one_invocation(monkeypatch):
    statuses = _checkin_statuses(monkeypatch)
    calls = iter([True, False])

    async def sometimes_reports(ctx):
        if next(calls):
            capture_exception(RuntimeError("synthetic caught failure"))
        return "done"

    job = monitoring.monitored_cron(sometimes_reports, minute={0})

    async def run():
        assert await job.coroutine({}) == "done"
        assert await job.coroutine({}) == "done"

    asyncio.run(run())
    assert statuses == ["in_progress", "error", "in_progress", "ok"]


def test_overlapping_cron_runs_keep_separate_error_counts(monkeypatch):
    async def run():
        checkins: list[tuple[str, str]] = []
        both_running, reported, quiet_checked_in = (asyncio.Event() for _ in range(3))

        def capture(**values):
            checkins.append((values["monitor_slug"], values["status"]))
            if checkins[-1][0] == "cardvert-quiet-job" and checkins[-1][1] != "in_progress":
                quiet_checked_in.set()
            return "synthetic-check-in"

        monkeypatch.setattr(monitoring, "capture_checkin", capture)

        async def reports_job(ctx):
            await both_running.wait()
            capture_exception(RuntimeError("synthetic caught failure"))
            reported.set()
            # Stay open, with the error counted, until the other run checks in.
            await quiet_checked_in.wait()
            return "reports"

        async def quiet_job(ctx):
            both_running.set()
            await reported.wait()
            return "quiet"

        # arq starts every job in its own task.
        results = await asyncio.gather(
            asyncio.create_task(monitoring.monitored_cron(reports_job, minute={0}).coroutine({})),
            asyncio.create_task(monitoring.monitored_cron(quiet_job, minute={0}).coroutine({})),
        )
        assert results == ["reports", "quiet"]
        return checkins

    # The quiet run checks in while the other run's count is still live.
    assert asyncio.run(run())[2:] == [
        ("cardvert-quiet-job", "ok"),
        ("cardvert-reports-job", "error"),
    ]


def test_cancelled_cron_job_resets_the_error_count(monkeypatch):
    statuses = _checkin_statuses(monkeypatch)

    async def cancelled(ctx):
        capture_exception(RuntimeError("synthetic caught failure"))
        raise asyncio.CancelledError()

    job = monitoring.monitored_cron(cancelled, minute={0})

    async def run():
        with pytest.raises(asyncio.CancelledError):
            await job.coroutine({})
        return observability._reported_errors.get()

    assert asyncio.run(run()) is None
    assert statuses == ["in_progress", "error"]


def test_every_registered_cron_is_monitored_and_telemetry_failure_is_fail_open(monkeypatch):
    from app.jobs.worker import WorkerSettings

    jobs = WorkerSettings.cron_jobs
    assert len({job.name for job in jobs}) == len(jobs)
    assert all(hasattr(job.coroutine, "__wrapped__") for job in jobs)
    sweep = next(job for job in jobs if job.coroutine.__name__ == "sweep_business_health")
    assert sweep.minute == set(range(0, 60, 5))

    def fail(**kwargs):
        raise RuntimeError("synthetic SDK failure")

    monkeypatch.setattr(monitoring, "capture_checkin", fail)

    async def succeeds(ctx):
        return 7

    assert asyncio.run(monitoring.monitored_cron(succeeds).coroutine({})) == 7


def test_stale_trip_boundaries_and_terminal_adjudication_never_realert(db_sessionmaker, settings):
    _, _, trip, _ = setup_trip(db_sessionmaker)

    async def run():
        async with db_sessionmaker() as session:
            row = await session.get(TripSession, trip.id)
            row.started_at = NOW - timedelta(minutes=30)
            await session.flush()
            assert await health.stale_trips(session, NOW, settings) == 0
            assert await health.stale_trips(session, NOW + timedelta(microseconds=1), settings) == 1
            row.status = "ended"
            row.ended_at = NOW - timedelta(seconds=settings.trip_seal_grace_seconds)
            await session.flush()
            assert await health.stale_trips(session, NOW, settings) == 0
            later = NOW + timedelta(seconds=1)
            assert await health.stale_trips(session, later, settings) == 1
            assert (
                await health.publish_health_alerts(session, now=later, counts={"stale_trips": 1})
                == 1
            )
            row.evidence_adjudicated_at = NOW
            row.evidence_adjudication_outcome = "incomplete_grace_expired"
            row.evidence_adjudication_receipt_format_version = 2
            row.evidence_adjudication_receipt_key_version = 1
            row.evidence_adjudication_receipt_signature = "a" * 64
            await session.flush()
            for moment in (later, NOW + timedelta(days=1)):
                count = await health.stale_trips(session, moment, settings)
                assert count == 0
                assert (
                    await health.publish_health_alerts(
                        session, now=moment, counts={"stale_trips": count}
                    )
                    == 0
                )
            alert = await session.scalar(select(PayoutAutomaticAlert))
            assert alert.resolved_at is None

    asyncio.run(run())


def test_finance_daily_deduplication_is_concurrent_and_not_auto_resolved(db_sessionmaker):
    active = create_test_user(db_sessionmaker, email="health-active@example.com", role="admin")
    disabled = create_test_user(db_sessionmaker, email="health-disabled@example.com", role="admin")

    async def disable():
        async with db_sessionmaker() as session:
            row = await session.get(User, disabled.id)
            row.status = "disabled"
            await session.commit()

    asyncio.run(disable())

    async def publish():
        async with db_sessionmaker() as session:
            result = await health.publish_health_alerts(
                session, now=NOW, counts={"stuck_payouts": 2}
            )
            await session.commit()
            return result

    async def run():
        assert sorted(await asyncio.gather(publish(), publish())) == [0, 1]
        async with db_sessionmaker() as session:
            notices = list((await session.scalars(select(Notification))).all())
            assert {notice.recipient_user_id for notice in notices} == {active.id}
            assert disabled.id not in {notice.recipient_user_id for notice in notices}
            assert (
                await health.publish_health_alerts(session, now=NOW, counts={"stuck_payouts": 0})
                == 0
            )
            assert (
                await health.publish_health_alerts(
                    session, now=NOW + timedelta(days=1), counts={"stuck_payouts": 1}
                )
                == 1
            )
            alerts = list((await session.scalars(select(PayoutAutomaticAlert))).all())
            assert len(alerts) == 2 and all(a.resolved_at is None for a in alerts)
            assert all(set(a.detail) == {"check", "count"} for a in alerts)
            with pytest.raises(ValueError):
                await health.publish_health_alerts(session, now=NOW, counts={"private-trip-id": 1})

    asyncio.run(run())


def test_webhook_retry_failure_stays_unprocessed_and_boundary_is_strict(db_sessionmaker):
    async def run():
        async with db_sessionmaker() as session:
            payment = PaymentGatewayEvent(
                id=uuid4(),
                provider="synthetic",
                provider_event_id="health-payment",
                external_transaction_id="health-payment",
                event_type="payment_failed",
                commercial_terms_reference="synthetic",
                amount=Decimal("1"),
                currency="NGN",
                payer_name="Synthetic",
                occurred_at=NOW,
                evidence_fingerprint="a" * 64,
                payload={},
                received_at=NOW - timedelta(minutes=15),
            )
            payout = PayoutProviderEvent(
                id=uuid4(),
                provider="synthetic",
                provider_event_id="health-payout",
                provider_event_type="transfer.failed",
                provider_transfer_reference="synthetic",
                provider_reference="synthetic",
                amount=Decimal("1"),
                currency="NGN",
                outcome="failed",
                provider_occurred_at=NOW,
                evidence_fingerprint="b" * 64,
                received_at=NOW - timedelta(minutes=15),
            )
            session.add_all([payment, payout])
            await session.flush()
            assert await health.unprocessed_webhooks(session, NOW) == 0
            later = NOW + timedelta(seconds=1)
            assert await health.unprocessed_webhooks(session, later) == 2
            session.add_all(
                [
                    PaymentGatewayProcessingAttempt(
                        gateway_event_id=payment.id,
                        attempt_number=1,
                        outcome="failed",
                        error_code="synthetic",
                        processed_at=NOW,
                    ),
                    PayoutProviderEventProcessingAttempt(
                        provider_event_id=payout.id,
                        attempt_number=1,
                        outcome="failed",
                        error_code="synthetic",
                        processed_at=NOW,
                    ),
                ]
            )
            await session.flush()
            assert await health.unprocessed_webhooks(session, later) == 2
            session.add(
                PaymentGatewayProcessingAttempt(
                    gateway_event_id=payment.id,
                    attempt_number=2,
                    outcome="ignored_failed",
                    processed_at=NOW,
                )
            )
            await session.flush()
            assert await health.unprocessed_webhooks(session, later) == 1

    asyncio.run(run())


@pytest.mark.parametrize(
    "attempts,rejected,expected", [(19, 19, 0), (20, 4, 0), (20, 5, 5), (100, 25, 25)]
)
def test_gps_alert_threshold_and_healthy_durable_predicates(
    db_sessionmaker, settings, monkeypatch, attempts, rejected, expected
):
    settings.email_provider = "smtp"
    settings.email_smtp_host = "localhost"
    settings.email_sender_address = "health@example.test"

    async def covered(*args, **kwargs):
        return True, NOW + timedelta(days=60)

    monkeypatch.setattr(health, "check_partition_coverage", covered)

    async def run():
        redis = FakeRedis()
        redis.values[minute_key(NOW - timedelta(minutes=1))] = {
            "attempts": attempts,
            "rejected": rejected,
        }
        async with db_sessionmaker() as session:
            result = await health.health_counts(session, now=NOW, settings=settings, redis=redis)
            assert result.pop("gps_rejections") == expected
            assert set(result.values()) == {0}

    asyncio.run(run())


def test_pause_email_partition_and_unavailable_boundaries(db_sessionmaker, settings, monkeypatch):
    settings.email_provider = "smtp"
    settings.email_smtp_host = "localhost"
    settings.email_sender_address = "health@example.test"
    from app.models.disbursement import PayoutAutomaticControl

    admin = create_test_user(db_sessionmaker, email="health-boundaries@example.com", role="admin")
    covered_state = [True]

    async def coverage(*args, **kwargs):
        return covered_state[0], None

    monkeypatch.setattr(health, "check_partition_coverage", coverage)

    async def run():
        async with db_sessionmaker() as session:
            session.add(
                PayoutAutomaticControl(
                    id=1,
                    paused=True,
                    reason="Synthetic pause",
                    changed_by_user_id=admin.id,
                    changed_at=NOW - timedelta(days=1),
                    actor_password_fingerprint="a" * 64,
                )
            )
            for status, created, failed in [
                ("pending", NOW - timedelta(minutes=15), None),
                ("failed", NOW - timedelta(days=5), NOW - timedelta(days=1)),
                ("failed", NOW - timedelta(days=5), NOW - timedelta(days=1, seconds=1)),
            ]:
                session.add(
                    Notification(
                        recipient_user_id=admin.id,
                        type_key="synthetic",
                        channel="transactional_email",
                        status=status,
                        created_at=created,
                        failed_at=failed,
                        payload={},
                        dedupe_fingerprint=uuid4().hex,
                    )
                )
            await session.flush()
            result = await health.health_counts(session, now=NOW, settings=settings, redis=None)
            assert result["paused_payouts"] == 0
            assert result["email_failures"] == 1
            assert result["partition_coverage"] == 0
            assert result["gps_telemetry_unavailable"] == 1
            covered_state[0] = False
            result = await health.health_counts(
                session, now=NOW + timedelta(seconds=1), settings=settings, redis=None
            )
            assert result["paused_payouts"] == 1
            assert result["email_failures"] == 1  # pending now overdue, oldest failure aged out
            assert result["partition_coverage"] == 1

    asyncio.run(run())


def test_stuck_payouts_use_latest_progress_and_ignore_terminal_intents(db_sessionmaker):
    from test_mny03a_earnings_release import build_graph
    from test_payout_batches import _seed_authority

    from app.models.disbursement import PayoutSubmissionIntent
    from app.services.disbursements import create_payout_batch_draft, reserve_payout_batch

    graph = build_graph(db_sessionmaker, "health-stuck")

    async def run():
        async with db_sessionmaker() as session:
            entry = await _seed_authority(session, graph)
            batch = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=batch.id,
                ledger_entry_ids=(entry.id,),
                actor_user_id=graph.admin.id,
            )
            line = lines[0]
            line.created_at = NOW - timedelta(hours=1)
            line.status = "submitted"
            line.provider_transfer_reference = "synthetic-health-transfer"
            await session.flush()
            assert await health.stuck_payouts(session, NOW) == 0
            assert await health.stuck_payouts(session, NOW + timedelta(seconds=1)) == 1
            line.last_provider_evidence_at = NOW
            intent = PayoutSubmissionIntent(
                payout_batch_line_id=line.id,
                provider_name="synthetic",
                instruction_fingerprint=line.instruction_fingerprint,
                instruction=line.instruction,
                idempotency_key=line.idempotency_key,
                requested_by_user_id=graph.admin.id,
                state="pending",
                updated_at=NOW - timedelta(hours=2),
            )
            session.add(intent)
            await session.flush()
            assert await health.stuck_payouts(session, NOW) == 1
            intent.state = "cancelled"
            intent.resolved_at = NOW
            intent.updated_at = NOW
            await session.flush()
            assert await health.stuck_payouts(session, NOW) == 0

    asyncio.run(run())


def test_api_records_partial_and_replayed_gps_rejection(db_client, db_sessionmaker, monkeypatch):
    from test_trips import create_trip_ready_graph, driver_headers, ping_payload, start_trip

    from app.api.v1 import trips as api

    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    recorded = []

    async def record(_settings, attempt):
        recorded.append(attempt.rejected)

    monkeypatch.setattr(api, "record_gps_attempt", record)
    payload = ping_payload()
    valid = payload["pings"][0]
    payload["pings"] = [
        valid,
        valid | {"sequence_number": valid["sequence_number"] + 1, "speed_mps": 121},
    ]
    for _ in range(2):
        response = db_client.post(
            f"/api/v1/driver/trips/{trip_id}/pings", headers=driver_headers(db_client), json=payload
        )
        assert response.status_code == 200, response.text
        assert response.json()["accepted_count"] == 1
        assert response.json()["rejected_count"] == 1
    assert recorded == [True, True]


def test_gps_recording_uses_fake_redis_and_never_leaks_exception(settings, monkeypatch, caplog):
    from app.core import gps_health

    redis = FakeRedis()

    class Client:
        @staticmethod
        def from_url(url):
            assert url == "redis://synthetic"
            return redis

    monkeypatch.setattr(gps_health, "Redis", Client)

    async def run():
        await gps_health.record_gps_attempt(
            settings.model_copy(update={"redis_url": None}), gps_health.GPSAttempt()
        )
        configured = settings.model_copy(update={"redis_url": "redis://synthetic"})
        await gps_health.record_gps_attempt(configured, gps_health.GPSAttempt(rejected=True))
        assert sum(v["attempts"] for v in redis.values.values()) == 1
        redis.broken = True
        await gps_health.record_gps_attempt(configured, gps_health.GPSAttempt())

    asyncio.run(run())
    assert "telemetry_unavailable" in caplog.text
    assert "synthetic redis failure" not in caplog.text


def test_failed_counter_writes_invalidate_readable_window_across_recovery(
    db_sessionmaker, settings, monkeypatch
):
    settings.email_provider = "smtp"
    settings.email_smtp_host = "localhost"
    settings.email_sender_address = "health@example.test"
    from app.core import gps_health
    from app.db import session as database

    redis = FakeRedis()
    redis.values[minute_key(NOW - timedelta(minutes=1))] = {"attempts": 20, "rejected": 0}

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW - timedelta(seconds=30)

    class Client:
        @staticmethod
        def from_url(url):
            return redis

    async def covered(*args, **kwargs):
        return True, NOW + timedelta(days=60)

    monkeypatch.setattr(gps_health, "Redis", Client)
    monkeypatch.setattr(gps_health, "datetime", Clock)
    monkeypatch.setattr(database, "get_engine", lambda *_: db_sessionmaker.kw["bind"])
    monkeypatch.setattr(health, "check_partition_coverage", covered)

    async def run():
        redis.broken = True
        await gps_health.record_gps_attempt(
            settings.model_copy(update={"redis_url": "redis://synthetic"}),
            gps_health.GPSAttempt(rejected=True),
        )
        redis.broken = False
        # Readable Redis data alone falsely suggests a healthy rejection rate.
        assert await gps_window(redis, now=NOW) == (20, 0)
        async with db_sessionmaker() as other_worker:
            counts = await health.health_counts(
                other_worker, now=NOW, settings=settings, redis=redis
            )
            assert counts.get("gps_telemetry_unavailable") == 1
            assert "gps_rejections" not in counts
            alert = await other_worker.scalar(select(PayoutAutomaticAlert))
            assert alert.detail["check"] == "gps_telemetry_unavailable"
            assert alert.resolved_at is None
            assert await health.publish_health_alerts(other_worker, now=NOW, counts=counts) == 0
            await other_worker.commit()
        # Once the incomplete minute leaves the window, new complete data works;
        # the existing Finance item remains available for manual resolution.
        later = NOW + timedelta(minutes=15)
        await record_attempt(redis, rejected=False, now=later - timedelta(minutes=1))
        async with db_sessionmaker() as restarted_worker:
            counts = await health.health_counts(
                restarted_worker, now=later, settings=settings, redis=redis
            )
            assert counts.get("gps_rejections") == 0
            assert "gps_telemetry_unavailable" not in counts
            alert = await restarted_worker.scalar(select(PayoutAutomaticAlert))
            assert alert.resolved_at is None

    asyncio.run(run())


def test_counter_failure_signal_keeps_the_later_window(db_sessionmaker):
    late = NOW.replace(hour=0) - timedelta(seconds=10)

    async def run():
        # The later failure first, then an earlier one: the window never shrinks.
        for moment in (late, late - timedelta(minutes=5)):
            async with db_sessionmaker() as session:
                await health.record_gps_counter_failure(session, now=moment)
                await session.commit()
        async with db_sessionmaker() as session:
            alert = await session.scalar(select(PayoutAutomaticAlert))
            assert (
                alert.detail["counter_incomplete_until"]
                == (NOW.replace(hour=0) + timedelta(minutes=15)).isoformat()
            )

    asyncio.run(run())


def test_counter_failure_signal_survives_midnight_resolution_and_concurrent_updates(
    db_sessionmaker,
):
    admin = create_test_user(db_sessionmaker, email="gps-signal@example.com", role="admin")
    midnight = NOW.replace(hour=0)

    async def record(moment):
        async with db_sessionmaker() as session:
            await health.record_gps_counter_failure(session, now=moment)
            await session.commit()

    async def run():
        late = midnight - timedelta(seconds=10)
        early = midnight - timedelta(minutes=5)
        await asyncio.gather(record(late), record(early))
        async with db_sessionmaker() as session:
            alerts = list((await session.scalars(select(PayoutAutomaticAlert))).all())
            assert len(alerts) == 1
            alert = alerts[0]
            assert set(alert.detail) == {"check", "count", "counter_incomplete_until"}
            assert (
                alert.detail["counter_incomplete_until"]
                == (midnight + timedelta(minutes=15)).isoformat()
            )
            alert.resolved_by_user_id = admin.id
            alert.resolved_at = midnight
            alert.resolution_note = "Investigated Redis outage"
            await session.commit()
        async with db_sessionmaker() as session:
            assert await health._gps_counter_incomplete(session, midnight)
            assert await health._gps_counter_incomplete(
                session, midnight + timedelta(minutes=15) - timedelta(microseconds=1)
            )
            assert not await health._gps_counter_incomplete(
                session, midnight + timedelta(minutes=15)
            )

    asyncio.run(run())
