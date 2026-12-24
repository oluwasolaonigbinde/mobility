import asyncio
import inspect
import logging
import os
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
import sentry_sdk
from arq.connections import RedisSettings, create_pool
from arq.cron import CronJob
from arq.worker import FailedJobs, Function, Worker
from conftest import create_test_campaign_zone
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from test_trip_processing import (
    BASE_TIME,
    add_pings,
    build_graph,
    create_test_payout_authority,
    moving_points,
    seed_analytics,
    table_counts,
)
from worker_recovery_harness import RECOVERY_JOB_REGISTRATIONS, registered_recovery_jobs

from app.core.config import get_settings
from app.core.trip_enqueue import RedisTripProcessingEnqueuer
from app.jobs import assignment_activity as assignment_activity_jobs
from app.jobs import automatic_payouts as automatic_payout_jobs
from app.jobs import budget_enforcement as budget_enforcement_jobs
from app.jobs import business_health as business_health_jobs
from app.jobs import campaign_assignments as campaign_assignment_jobs
from app.jobs import data_lifecycle as data_lifecycle_jobs
from app.jobs import demo_live_car as demo_live_car_jobs
from app.jobs import disbursements as disbursement_jobs
from app.jobs import driver_paintings as driver_painting_jobs
from app.jobs import earnings_release as earnings_release_jobs
from app.jobs import email_delivery as email_delivery_jobs
from app.jobs import file_lifecycle as file_lifecycle_jobs
from app.jobs import file_scanning as file_scanning_jobs
from app.jobs import payment_gateway as payment_gateway_jobs
from app.jobs import trip_processing as jobs
from app.jobs import vehicle_approvals as vehicle_approval_jobs
from app.jobs.worker import WorkerSettings, sweep_cron_minutes
from app.models.assignment_activity import AssignmentActivityFlag, AssignmentActivityFlagEvent
from app.models.notification import (
    Notification,
    NotificationChannel,
    NotificationStatus,
    NotificationType,
)
from app.models.user import User, UserRole, UserStatus
from app.services import report_scheduling as report_scheduling_jobs
from app.services.trip_processing import DueTrip, process_ended_trip


@pytest.fixture(autouse=True)
def _reenable_worker_loggers():
    # In-process alembic upgrades (current database schema tests) run fileConfig with
    # disable_existing_loggers=True, which disables these module loggers for the
    # rest of the pytest session; caplog assertions need them re-enabled.
    for name in ("app.core.trip_enqueue", "app.jobs.trip_processing"):
        logging.getLogger(name).disabled = False


def make_ctx(sessionmaker, settings) -> dict:
    return {"settings": settings, "sessionmaker": sessionmaker}


def test_worker_settings_registers_process_trip_and_sweep_cron() -> None:
    assert len(WorkerSettings.functions) == 7
    for index, name, coroutine in (
        (0, "scan_file", file_scanning_jobs.scan_file),
        (1, "deliver_email", email_delivery_jobs.deliver_email),
    ):
        task = WorkerSettings.functions[index]
        assert task.name == name
        assert task.coroutine is coroutine
        assert task.keep_result_s == 0
    registered = WorkerSettings.functions[3]
    assert isinstance(registered, Function)
    assert registered.name == "process_trip"
    assert registered.keep_result_s == 0
    assert registered.coroutine is jobs.process_trip
    gateway = WorkerSettings.functions[4]
    assert isinstance(gateway, Function)
    assert gateway.name == "process_payment_gateway_event"
    assert gateway.keep_result_s == 0
    disbursement = WorkerSettings.functions[5]
    assert isinstance(disbursement, Function)
    assert disbursement.name == "process_disbursement_intent"
    assert disbursement.coroutine is disbursement_jobs.process_disbursement_intent_job
    assert disbursement.keep_result_s == 0
    payout_event = WorkerSettings.functions[6]
    assert isinstance(payout_event, Function)
    assert payout_event.name == "process_payout_provider_event"
    assert payout_event.coroutine is disbursement_jobs.process_payout_provider_event_job
    assert payout_event.keep_result_s == 0

    assert len(WorkerSettings.cron_jobs) == 26
    # REQ-353: payments still sending an hour after Pay are checked once an hour.
    stuck_crons = [
        job
        for job in WorkerSettings.cron_jobs
        if inspect.unwrap(job.coroutine) is disbursement_jobs.sweep_stuck_payout_lines
    ]
    assert len(stuck_crons) == 1
    assert stuck_crons[0].minute == {40} and stuck_crons[0].hour is None
    assert stuck_crons[0].unique is True
    health_crons = [
        job
        for job in WorkerSettings.cron_jobs
        if inspect.unwrap(job.coroutine) is business_health_jobs.sweep_business_health
    ]
    assert len(health_crons) == 1
    assert health_crons[0].minute == set(range(0, 60, 5))
    assert health_crons[0].unique is True
    # REQ-312: the demo live-car refresher runs every five minutes, once at a time.
    live_car_crons = [
        job
        for job in WorkerSettings.cron_jobs
        if inspect.unwrap(job.coroutine) is demo_live_car_jobs.refresh_demo_live_cars_job
    ]
    assert len(live_car_crons) == 1
    assert live_car_crons[0].minute == sweep_cron_minutes(5)
    assert live_car_crons[0].unique is True
    existing_crons = [
        job
        for job in WorkerSettings.cron_jobs
        if job not in health_crons and job not in live_car_crons and job not in stuck_crons
    ]
    assert len(existing_crons) == 23
    cron_job = existing_crons[0]
    assert isinstance(cron_job, CronJob)
    assert inspect.unwrap(cron_job.coroutine) is jobs.process_unprocessed_trips
    assert cron_job.unique is True
    assert cron_job.max_tries == 1
    assert cron_job.keep_result_s == 0
    assert cron_job.minute == sweep_cron_minutes(get_settings().worker_sweep_interval_minutes)

    seal_cron = existing_crons[1]
    assert isinstance(seal_cron, CronJob)
    assert inspect.unwrap(seal_cron.coroutine) is jobs.seal_ended_trips_job
    assert seal_cron.unique is True
    assert seal_cron.minute == sweep_cron_minutes(get_settings().worker_sweep_interval_minutes)

    release_cron = existing_crons[2]
    assert isinstance(release_cron, CronJob)
    assert (
        inspect.unwrap(release_cron.coroutine)
        is earnings_release_jobs.sweep_earnings_release_reviews
    )

    gateway_sweep = existing_crons[3]
    assert isinstance(gateway_sweep, CronJob)
    assert (
        inspect.unwrap(gateway_sweep.coroutine) is payment_gateway_jobs.sweep_payment_gateway_events
    )
    assert gateway_sweep.unique is True
    assert release_cron.unique is True
    assert release_cron.minute == sweep_cron_minutes(get_settings().worker_sweep_interval_minutes)

    assignment_expiry = existing_crons[4]
    assert isinstance(assignment_expiry, CronJob)
    assert (
        inspect.unwrap(assignment_expiry.coroutine)
        is campaign_assignment_jobs.sweep_campaign_assignment_expiries
    )
    assert assignment_expiry.unique is True
    assert assignment_expiry.minute == sweep_cron_minutes(
        get_settings().worker_sweep_interval_minutes
    )
    vehicle_sweep = existing_crons[5]
    assert isinstance(vehicle_sweep, CronJob)
    assert (
        inspect.unwrap(vehicle_sweep.coroutine)
        is vehicle_approval_jobs.sweep_vehicle_approval_expiries
    )

    activity_sweep = existing_crons[6]
    assert isinstance(activity_sweep, CronJob)
    assert (
        inspect.unwrap(activity_sweep.coroutine)
        is assignment_activity_jobs.sweep_assignment_activity_flags
    )
    assert activity_sweep.unique is True
    assert activity_sweep.minute == sweep_cron_minutes(get_settings().worker_sweep_interval_minutes)

    email_sweep = existing_crons[7]
    assert inspect.unwrap(email_sweep.coroutine) is email_delivery_jobs.enqueue_pending_email

    budget_sweep = existing_crons[8]
    assert (
        inspect.unwrap(budget_sweep.coroutine)
        is budget_enforcement_jobs.sweep_campaign_budget_enforcement
    )
    assert budget_sweep.unique is True

    scan_sweep = existing_crons[9]
    assert isinstance(scan_sweep, CronJob)
    assert inspect.unwrap(scan_sweep.coroutine) is file_scanning_jobs.scan_pending_files
    assert scan_sweep.unique is True
    assert scan_sweep.minute == sweep_cron_minutes(get_settings().worker_sweep_interval_minutes)

    scheduled = existing_crons[10]
    assert inspect.unwrap(scheduled.coroutine) is report_scheduling_jobs.sweep_scheduled_reports
    assert scheduled.unique is True

    lifecycle_crons = {
        inspect.unwrap(cron_job.coroutine): cron_job for cron_job in existing_crons[11:-5]
    }
    assert set(lifecycle_crons) == {
        data_lifecycle_jobs.premake_ping_partitions,
        data_lifecycle_jobs.check_ping_partition_coverage,
        data_lifecycle_jobs.purge_expired_ping_partitions,
        data_lifecycle_jobs.purge_expired_advertiser_registrations,
        file_lifecycle_jobs.recover_stored_object_deletions,
        file_lifecycle_jobs.purge_orphaned_file_uploads,
        file_lifecycle_jobs.purge_expired_file_kyc,
    }
    recovery = lifecycle_crons.pop(file_lifecycle_jobs.recover_stored_object_deletions)
    assert recovery.minute == sweep_cron_minutes(get_settings().worker_sweep_interval_minutes)
    for cron_job in lifecycle_crons.values():
        assert isinstance(cron_job, CronJob)
        assert cron_job.unique is True
        # Daily, staggered hours so lifecycle DDL never stacks.
        assert len(cron_job.hour) == 1
    assert len({next(iter(job.hour)) for job in lifecycle_crons.values()}) == 6
    disbursement_sweep = existing_crons[-5]
    assert (
        inspect.unwrap(disbursement_sweep.coroutine) is disbursement_jobs.sweep_disbursement_intents
    )
    assert disbursement_sweep.unique is True
    assert disbursement_sweep.minute == sweep_cron_minutes(
        get_settings().worker_sweep_interval_minutes
    )
    provider_event_sweep = existing_crons[-4]
    assert (
        inspect.unwrap(provider_event_sweep.coroutine)
        is disbursement_jobs.sweep_payout_provider_events
    )
    assert provider_event_sweep.unique is True
    assert provider_event_sweep.minute == disbursement_sweep.minute
    automatic_sweep = existing_crons[-3]
    assert (
        inspect.unwrap(automatic_sweep.coroutine) is automatic_payout_jobs.sweep_automatic_payouts
    )
    assert automatic_sweep.unique is True
    assert automatic_sweep.minute == disbursement_sweep.minute
    # REQ-346 round 2: ready jobs start automatically at the campaign start.
    job_start_sweep = existing_crons[-2]
    assert (
        inspect.unwrap(job_start_sweep.coroutine)
        is campaign_assignment_jobs.sweep_ready_assignment_starts
    )
    assert job_start_sweep.unique is True
    assert job_start_sweep.minute == sweep_cron_minutes(
        get_settings().worker_sweep_interval_minutes
    )
    # REQ-410: Operations is told about each free car painting a driver earns.
    painting_sweep = existing_crons[-1]
    assert inspect.unwrap(painting_sweep.coroutine) is driver_painting_jobs.sweep_earned_paintings
    assert painting_sweep.unique is True
    assert painting_sweep.minute == job_start_sweep.minute

    registered_recovery = registered_recovery_jobs()
    assert {
        registration.name: inspect.unwrap(registered_recovery[registration.name].coroutine)
        for registration in RECOVERY_JOB_REGISTRATIONS
    } == {registration.name: registration.coroutine for registration in RECOVERY_JOB_REGISTRATIONS}
    assert {
        registration.name: registered_recovery[registration.name].max_tries
        for registration in RECOVERY_JOB_REGISTRATIONS
    } == {registration.name: registration.max_tries for registration in RECOVERY_JOB_REGISTRATIONS}


def test_email_recovery_queues_only_bounded_due_rows(
    db_sessionmaker, settings, monkeypatch
) -> None:
    async def run() -> None:
        now = datetime(2026, 9, 1, 12, tzinfo=UTC)
        user = User(
            email=f"worker-email-{uuid4()}@example.test",
            password_hash="hash",
            full_name="Email worker",
            role=UserRole.ADVERTISER,
            status=UserStatus.ACTIVE,
        )

        def notice(
            *,
            created_at: datetime,
            channel: str = NotificationChannel.TRANSACTIONAL_EMAIL.value,
            status: str = NotificationStatus.PENDING.value,
            next_attempt_at: datetime | None = None,
            claim_expires_at: datetime | None = None,
        ) -> Notification:
            return Notification(
                recipient_user_id=user.id,
                type_key="fraud_hold_raised",
                template_version="v1",
                payload={},
                dedupe_key=f"worker-email:{uuid4()}",
                dedupe_fingerprint=uuid4().hex,
                channel=channel,
                status=status,
                next_attempt_at=next_attempt_at,
                delivery_claim_expires_at=claim_expires_at,
                created_at=created_at,
            )

        async with db_sessionmaker() as session:
            session.add(user)
            await session.flush()
            first = notice(created_at=now - timedelta(minutes=5))
            second = notice(
                created_at=now - timedelta(minutes=4),
                next_attempt_at=now,
                claim_expires_at=now,
            )
            beyond_limit = notice(created_at=now - timedelta(minutes=3))
            future_retry = notice(
                created_at=now - timedelta(minutes=10),
                next_attempt_at=now + timedelta(seconds=1),
            )
            active_claim = notice(
                created_at=now - timedelta(minutes=9),
                claim_expires_at=now + timedelta(seconds=1),
            )
            wrong_channel = notice(
                created_at=now - timedelta(minutes=8),
                channel=NotificationChannel.IN_APP.value,
                status=NotificationStatus.SENT.value,
            )
            terminal = notice(
                created_at=now - timedelta(minutes=7),
                status=NotificationStatus.FAILED.value,
            )
            session.add_all(
                [
                    first,
                    second,
                    beyond_limit,
                    future_retry,
                    active_claim,
                    wrong_channel,
                    terminal,
                ]
            )
            await session.commit()

        calls = []

        async def enqueue(configured, jobs):
            calls.append((configured, jobs))

        def forbidden_adapter(*args):
            raise AssertionError("Outbox recovery must never send SMTP")

        monkeypatch.setattr(email_delivery_jobs, "enqueue_outbox_jobs", enqueue)
        monkeypatch.setattr(email_delivery_jobs, "build_email_adapter", forbidden_adapter)
        configured = settings.model_copy(update={"worker_sweep_batch_size": 2})
        result = await email_delivery_jobs.enqueue_pending_email(
            {"sessionmaker": db_sessionmaker, "settings": configured},
            now=now,
        )
        assert result == {"selected": 2}
        assert calls == [(configured, {("deliver_email", first.id), ("deliver_email", second.id)})]

    asyncio.run(run())


def test_file_kyc_worker_runs_with_fixed_policy(db_sessionmaker, settings, monkeypatch):
    from test_stored_files import FakeStorageProvider

    monkeypatch.setattr(
        file_lifecycle_jobs, "build_storage_provider", lambda _: FakeStorageProvider()
    )
    result = asyncio.run(
        file_lifecycle_jobs.purge_expired_file_kyc(make_ctx(db_sessionmaker, settings))
    )
    assert result == {
        "policy_configured": True,
        "lock_acquired": True,
        "eligible_submissions": 0,
        "purged_submissions": 0,
        "purged_files": 0,
    }


def test_assignment_expiry_worker_commits_bounded_sweep(
    db_sessionmaker, settings, monkeypatch
) -> None:
    due = [uuid4(), uuid4(), uuid4()]
    sessions: list[object] = []
    expired: list[object] = []

    async def fake_due(session):
        sessions.append(session)
        return due

    async def fake_expire(session, assignment_id):
        sessions.append(session)
        expired.append(assignment_id)
        return assignment_id != due[1]

    monkeypatch.setattr(campaign_assignment_jobs, "due_assignment_offer_ids", fake_due)
    monkeypatch.setattr(campaign_assignment_jobs, "expire_assignment_offer", fake_expire)
    result = asyncio.run(
        campaign_assignment_jobs.sweep_campaign_assignment_expiries(
            make_ctx(db_sessionmaker, settings)
        )
    )

    assert expired == due
    # One short session for the ids, then a fresh one for each offer.
    assert len({id(session) for session in sessions}) == 4
    assert result["expired"] == 2
    assert (result["busy"], result["failed"]) == (0, 0)
    assert result["duration_seconds"] >= 0


def test_activity_worker_cursor_reaches_tail_across_bounded_runs(db_sessionmaker, settings) -> None:
    for index in range(3):
        build_graph(
            db_sessionmaker,
            f"batch-{index}",
            started_at=datetime(2026, 1, 1, 12, tzinfo=UTC),
        )
    batch_settings = settings.model_copy(
        update={
            "worker_sweep_batch_size": 2,
        }
    )
    ctx = make_ctx(db_sessionmaker, batch_settings)

    first = asyncio.run(assignment_activity_jobs.sweep_assignment_activity_flags(ctx))
    second = asyncio.run(assignment_activity_jobs.sweep_assignment_activity_flags(ctx))

    async def flag_count() -> int:
        async with db_sessionmaker() as session:
            return int(
                await session.scalar(select(func.count()).select_from(AssignmentActivityFlag)) or 0
            )

    assert first["selected"] == 2
    assert first["cursor"] == "advanced"
    assert second["selected"] == 1
    assert second["cursor"] == "wrapped"
    assert asyncio.run(flag_count()) == 3


@pytest.mark.parametrize("failure_mode", ["get", "malformed"])
def test_activity_worker_cursor_load_failure_is_visible(
    db_sessionmaker,
    settings,
    monkeypatch,
    failure_mode,
) -> None:
    failure = RuntimeError("cursor get failed")
    captured: list[Exception] = []

    class FakeRedis:
        async def get(self, _key):
            if failure_mode == "get":
                raise failure
            return "not-a-uuid"

    monkeypatch.setattr(assignment_activity_jobs, "capture_exception", captured.append)
    ctx = {**make_ctx(db_sessionmaker, settings), "redis": FakeRedis()}

    with pytest.raises((RuntimeError, ValueError)):
        asyncio.run(assignment_activity_jobs.sweep_assignment_activity_flags(ctx))

    assert len(captured) == 1


def test_activity_worker_set_failure_retries_without_duplicate_events_or_notices(
    db_sessionmaker,
    settings,
    monkeypatch,
) -> None:
    graphs = [
        build_graph(
            db_sessionmaker,
            f"setretry{index}",
            started_at=datetime(2026, 1, 1, 12, tzinfo=UTC),
        )
        for index in range(3)
    ]
    batch_settings = settings.model_copy(update={"worker_sweep_batch_size": 2})
    failure = RuntimeError("cursor set failed")
    captured: list[Exception] = []

    class FakeRedis:
        def __init__(self):
            self.value = None
            self.fail_set = True

        async def get(self, _key):
            return self.value

        async def set(self, _key, value):
            if self.fail_set:
                self.fail_set = False
                raise failure
            self.value = value

        async def delete(self, _key):
            self.value = None
            return 1

    redis = FakeRedis()
    monkeypatch.setattr(assignment_activity_jobs, "capture_exception", captured.append)
    ctx = {**make_ctx(db_sessionmaker, batch_settings), "redis": redis}

    with pytest.raises(RuntimeError, match="cursor set failed"):
        asyncio.run(assignment_activity_jobs.sweep_assignment_activity_flags(ctx))
    second = asyncio.run(assignment_activity_jobs.sweep_assignment_activity_flags(ctx))
    third = asyncio.run(assignment_activity_jobs.sweep_assignment_activity_flags(ctx))

    async def counts():
        async with db_sessionmaker() as session:
            flags = list((await session.scalars(select(AssignmentActivityFlag))).all())
            notices = list((await session.scalars(select(Notification))).all())
            return (
                flags,
                await session.scalar(select(func.count()).select_from(AssignmentActivityFlagEvent)),
                notices,
            )

    flags, event_count, notices = asyncio.run(counts())
    assert captured == [failure]
    assert second["cursor"] == "advanced"
    assert third["cursor"] == "wrapped"
    assert len(flags) == event_count == 3
    expected = {(graph.admin.id, str(flag.id)) for graph in graphs for flag in flags}
    assert len(notices) == len(expected)
    assert {
        (notice.recipient_user_id, notice.payload["activity_flag_id"]) for notice in notices
    } == expected
    assert all(notice.type_key == NotificationType.ASSIGNMENT_INACTIVE.value for notice in notices)


def test_activity_worker_delete_failure_retries_wrap_idempotently(
    db_sessionmaker,
    settings,
    monkeypatch,
) -> None:
    build_graph(
        db_sessionmaker,
        "cursor-delete-retry",
        started_at=datetime(2026, 1, 1, 12, tzinfo=UTC),
    )
    batch_settings = settings.model_copy(update={"worker_sweep_batch_size": 2})
    failure = RuntimeError("cursor delete failed")
    captured: list[Exception] = []

    class FakeRedis:
        def __init__(self):
            self.fail_delete = True

        async def get(self, _key):
            return None

        async def delete(self, _key):
            if self.fail_delete:
                self.fail_delete = False
                raise failure
            return 0

    redis = FakeRedis()
    monkeypatch.setattr(assignment_activity_jobs, "capture_exception", captured.append)
    ctx = {**make_ctx(db_sessionmaker, batch_settings), "redis": redis}

    with pytest.raises(RuntimeError, match="cursor delete failed"):
        asyncio.run(assignment_activity_jobs.sweep_assignment_activity_flags(ctx))
    result = asyncio.run(assignment_activity_jobs.sweep_assignment_activity_flags(ctx))

    async def counts():
        async with db_sessionmaker() as session:
            return (
                await session.scalar(select(func.count()).select_from(AssignmentActivityFlagEvent)),
                await session.scalar(select(func.count()).select_from(Notification)),
            )

    assert captured == [failure]
    assert result["cursor"] == "wrapped"
    assert asyncio.run(counts()) == (1, 1)


def test_activity_worker_uses_one_database_clock_for_the_claimed_batch(
    db_sessionmaker, settings, monkeypatch
) -> None:
    graph = build_graph(db_sessionmaker, "activity-db-clock")
    frozen = datetime(2026, 1, 8, 12, tzinfo=UTC)
    captured: dict[str, object] = {}

    async def fake_clock(_session):
        return frozen

    async def fake_sweep(sessionmaker, *, assignment_ids, settings, now):
        captured.update(
            sessionmaker=sessionmaker,
            assignment_ids=assignment_ids,
            settings=settings,
            now=now,
        )
        return {
            "selected": len(assignment_ids),
            "evaluated": len(assignment_ids),
            "flags_opened": 0,
            "flags_closed": 0,
            "notices_created": 0,
            "skipped": 0,
            "errors": 0,
            "config": "applied",
        }

    monkeypatch.setattr(assignment_activity_jobs, "database_clock", fake_clock)
    monkeypatch.setattr(assignment_activity_jobs, "sweep_activity_flags", fake_sweep)

    result = asyncio.run(
        assignment_activity_jobs.sweep_assignment_activity_flags(
            make_ctx(db_sessionmaker, settings)
        )
    )

    assert result["selected"] == 1
    assert captured["assignment_ids"] == [graph.assignment.id]
    assert captured["now"] == frozen


def test_process_trip_malformed_id_fails_before_any_write(db_sessionmaker, settings) -> None:
    with pytest.raises(ValueError):
        asyncio.run(jobs.process_trip(make_ctx(db_sessionmaker, settings), "not-a-uuid"))

    counts = table_counts(db_sessionmaker)
    assert all(value == 0 for value in counts.values())


def test_process_trip_unexpected_error_rolls_back_and_reraises(
    db_sessionmaker,
    settings,
    monkeypatch,
    caplog,
) -> None:
    graph = build_graph(db_sessionmaker, "job-err")

    async def boom(session, *, trip_id, settings):
        raise RuntimeError("kaput")

    monkeypatch.setattr(jobs, "process_ended_trip", boom)
    captured: list[Exception] = []
    monkeypatch.setattr(jobs, "capture_exception", captured.append)

    with caplog.at_level(logging.ERROR, logger="app.jobs.trip_processing"):
        with pytest.raises(RuntimeError):
            asyncio.run(jobs.process_trip(make_ctx(db_sessionmaker, settings), str(graph.trip.id)))

    assert "job=process_trip" in caplog.text
    assert "error_class=RuntimeError" in caplog.text
    assert len(captured) == 1
    assert isinstance(captured[0], RuntimeError)
    assert any(record.exc_info is not None for record in caplog.records)
    counts = table_counts(db_sessionmaker)
    assert all(value == 0 for value in counts.values())


def test_process_trip_escaped_unique_integrity_error_is_captured_and_reraised(
    db_sessionmaker,
    settings,
    monkeypatch,
    caplog,
) -> None:
    graph = build_graph(db_sessionmaker, "job-race")

    async def duplicate(session, *, trip_id, settings):
        raise IntegrityError(
            "INSERT",
            {},
            Exception(
                'duplicate key value violates unique constraint "uq_trip_analytics_trip_session_id"'
            ),
        )

    captured: list[Exception] = []
    monkeypatch.setattr(jobs, "process_ended_trip", duplicate)
    monkeypatch.setattr(jobs, "capture_exception", captured.append)

    with caplog.at_level(logging.ERROR, logger="app.jobs.trip_processing"):
        with pytest.raises(IntegrityError) as exc_info:
            asyncio.run(jobs.process_trip(make_ctx(db_sessionmaker, settings), str(graph.trip.id)))

    assert captured == [exc_info.value]
    assert "constraint=uq_trip_analytics_trip_session_id" in caplog.text
    assert any(record.exc_info is not None for record in caplog.records)


def test_process_trip_unexpected_integrity_error_is_captured_and_reraised(
    db_sessionmaker,
    settings,
    monkeypatch,
    caplog,
) -> None:
    graph = build_graph(db_sessionmaker, "job-integrity")
    failure = IntegrityError("INSERT", {}, Exception("FOREIGN KEY constraint failed"))

    async def invalid_write(session, *, trip_id, settings):
        raise failure

    captured: list[Exception] = []
    monkeypatch.setattr(jobs, "process_ended_trip", invalid_write)
    monkeypatch.setattr(jobs, "capture_exception", captured.append)

    with caplog.at_level(logging.ERROR, logger="app.jobs.trip_processing"):
        with pytest.raises(IntegrityError) as exc_info:
            asyncio.run(jobs.process_trip(make_ctx(db_sessionmaker, settings), str(graph.trip.id)))

    assert exc_info.value is failure
    assert captured == [failure]
    assert any(record.exc_info is not None for record in caplog.records)
    assert "lost_write_race" not in caplog.text


def test_process_trip_logs_outcome_and_never_secrets(db_sessionmaker, settings, caplog) -> None:
    graph = build_graph(db_sessionmaker, "job-log")
    # Freeze a target area before the terms binding: outside miles never pay.
    target_zone = create_test_campaign_zone(
        db_sessionmaker,
        campaign_id=graph.campaign.id,
        created_by_user_id=graph.admin.id,
    )
    create_test_payout_authority(
        db_sessionmaker,
        campaign_id=graph.campaign.id,
        created_by_user_id=graph.admin.id,
        zone_ids=[target_zone.id],
    )
    seed_analytics(db_sessionmaker, graph)

    with caplog.at_level(logging.INFO, logger="app.jobs.trip_processing"):
        summary = asyncio.run(
            jobs.process_trip(make_ctx(db_sessionmaker, settings), str(graph.trip.id))
        )

    assert summary["overall"] == "completed"
    assert summary["stages"]["payout"] == "created"
    assert summary["duration_ms"] >= 0
    assert "job=process_trip" in caplog.text
    assert str(graph.trip.id) in caplog.text
    assert "overall=completed" in caplog.text
    for secret in ("sqlite", "postgresql", "redis://", settings.jwt_secret_key, "password"):
        assert secret not in caplog.text


def test_sweep_recovers_lost_queue_and_second_pass_is_empty(
    postgis_db_sessionmaker,
    settings,
    caplog,
) -> None:
    graph = build_graph(postgis_db_sessionmaker, "sweep")
    # Freeze a target area before the terms binding: outside miles never pay.
    target_zone = create_test_campaign_zone(
        postgis_db_sessionmaker,
        campaign_id=graph.campaign.id,
        created_by_user_id=graph.admin.id,
    )
    create_test_payout_authority(
        postgis_db_sessionmaker,
        campaign_id=graph.campaign.id,
        created_by_user_id=graph.admin.id,
        zone_ids=[target_zone.id],
    )
    add_pings(postgis_db_sessionmaker, trip_id=graph.trip.id, points=moving_points())

    # Trip ended but never enqueued (Redis flush / enqueue failure): the
    # Postgres-derived sweep must complete it without any queue state.
    ctx = make_ctx(postgis_db_sessionmaker, settings)
    with caplog.at_level(logging.INFO, logger="app.jobs.trip_processing"):
        first = asyncio.run(jobs.process_unprocessed_trips(ctx))

    assert first["selected"] == 1
    assert first["processed"] == 1
    assert first["partial"] == 0
    assert first["failed"] == 0
    assert first["skipped"] == 0
    counts = table_counts(postgis_db_sessionmaker)
    assert counts["analytics"] == 1
    assert counts["estimates"] == 1
    assert counts["calculations"] == 1
    assert counts["ledger"] == 1
    assert "job=process_unprocessed_trips" in caplog.text
    for secret in ("sqlite", "postgresql", "redis://", settings.jwt_secret_key, "password"):
        assert secret not in caplog.text

    second = asyncio.run(jobs.process_unprocessed_trips(ctx))
    assert second["selected"] == 0
    assert second["processed"] == 0


def test_sweep_isolates_per_trip_failures_and_continues(
    db_sessionmaker,
    settings,
    monkeypatch,
) -> None:
    graph_bad = build_graph(
        db_sessionmaker,
        "iso-bad",
        ended_at=BASE_TIME + timedelta(minutes=20),
    )
    graph_good = build_graph(
        db_sessionmaker,
        "iso-good",
        ended_at=BASE_TIME + timedelta(minutes=40),
    )
    # Freeze a target area before the terms binding: outside miles never pay.
    target_zone = create_test_campaign_zone(
        db_sessionmaker,
        campaign_id=graph_good.campaign.id,
        created_by_user_id=graph_good.admin.id,
    )
    create_test_payout_authority(
        db_sessionmaker,
        campaign_id=graph_good.campaign.id,
        created_by_user_id=graph_good.admin.id,
        zone_ids=[target_zone.id],
    )
    add_pings(db_sessionmaker, trip_id=graph_good.trip.id, points=moving_points())
    seed_analytics(db_sessionmaker, graph_good)

    async def selective(session, *, trip_id, settings):
        if trip_id == graph_bad.trip.id:
            raise RuntimeError("corrupt trip data")
        return await process_ended_trip(session, trip_id=trip_id, settings=settings)

    monkeypatch.setattr(jobs, "process_ended_trip", selective)
    captured: list[Exception] = []
    monkeypatch.setattr(sentry_sdk, "capture_exception", captured.append)

    counts = asyncio.run(jobs.process_unprocessed_trips(make_ctx(db_sessionmaker, settings)))

    assert counts["selected"] == 2
    assert counts["processed"] == 1
    assert counts["failed"] == 1
    assert counts["skipped"] == 0
    assert len(captured) == 1
    assert isinstance(captured[0], RuntimeError)
    rows = table_counts(db_sessionmaker)
    assert rows["calculations"] == 1
    assert rows["ledger"] == 1


def test_sweep_counts_unexpected_integrity_error_as_failed(
    db_sessionmaker,
    settings,
    monkeypatch,
    caplog,
) -> None:
    graph = build_graph(db_sessionmaker, "sweep-integrity")
    failure = IntegrityError("INSERT", {}, Exception("CHECK constraint failed: broken"))

    async def invalid_write(session, *, trip_id, settings):
        raise failure

    captured: list[Exception] = []
    monkeypatch.setattr(jobs, "process_ended_trip", invalid_write)
    monkeypatch.setattr(jobs, "capture_exception", captured.append)

    with caplog.at_level(logging.ERROR, logger="app.jobs.trip_processing"):
        summary = asyncio.run(jobs.process_unprocessed_trips(make_ctx(db_sessionmaker, settings)))

    assert summary["selected"] == 1
    assert summary["failed"] == 1
    assert summary["skipped"] == 0
    assert captured == [failure]
    assert any(record.exc_info is not None for record in caplog.records)
    assert str(graph.trip.id) in caplog.text


def test_sweep_cursor_resumes_next_occurrence_and_reaches_healthy_tail(
    db_sessionmaker,
    settings,
    monkeypatch,
) -> None:
    batch_settings = settings.model_copy(update={"worker_sweep_batch_size": 8})
    candidates = [
        DueTrip(id=uuid4(), ended_at=datetime(2026, 1, 1, index, tzinfo=UTC)) for index in range(10)
    ]
    poison_ids = {candidate.id for candidate in candidates[:8]}
    attempted: list = []

    async def find_page(session, *, limit, settings, after=None):
        start = 0
        if after is not None:
            start = next(
                index + 1
                for index, candidate in enumerate(candidates)
                if (candidate.ended_at, candidate.id) == after
            )
        return candidates[start : start + limit]

    async def process(session, *, trip_id, settings):
        attempted.append(trip_id)
        if trip_id in poison_ids:
            raise RuntimeError("poison trip")
        return SimpleNamespace(overall="completed", stages=[])

    monkeypatch.setattr(jobs, "find_unprocessed_trip_page", find_page)
    monkeypatch.setattr(jobs, "process_ended_trip", process)
    monkeypatch.setattr(jobs, "capture_exception", lambda exc: None)

    class FakeRedis:
        def __init__(self) -> None:
            self.values: dict[str, str] = {}

        async def get(self, key: str):
            return self.values.get(key)

        async def set(self, key: str, value: str):
            self.values[key] = value

        async def delete(self, key: str):
            self.values.pop(key, None)

    redis = FakeRedis()
    first_ctx = {**make_ctx(db_sessionmaker, batch_settings), "redis": redis}
    second_ctx = {**make_ctx(db_sessionmaker, batch_settings), "redis": redis}

    first = asyncio.run(jobs.process_unprocessed_trips(first_ctx))
    second = asyncio.run(jobs.process_unprocessed_trips(second_ctx))

    assert first["selected"] == 8
    assert first["processed"] == 0
    assert first["failed"] == 8
    assert first["skipped"] == 0
    assert second["selected"] == 2
    assert second["processed"] == 2
    assert second["failed"] == 0
    assert attempted[-2:] == [candidate.id for candidate in candidates[-2:]]
    assert jobs.SWEEP_CURSOR_KEY not in redis.values


@pytest.mark.parametrize("abort_count", [0, 1, 6])
def test_burst_worker_runs_enqueued_trip_end_to_end(
    postgis_db_sessionmaker, settings, monkeypatch, abort_count
) -> None:
    redis_url = os.environ.get("ARQ_TEST_REDIS_URL")
    if not redis_url:
        if os.environ.get("CI"):
            pytest.fail("ARQ_TEST_REDIS_URL missing in CI")
        pytest.skip("ARQ test Redis URL is not configured")

    graph = build_graph(postgis_db_sessionmaker, f"burst-{abort_count}")
    # Freeze a target area before the terms binding: outside miles never pay.
    target_zone = create_test_campaign_zone(
        postgis_db_sessionmaker,
        campaign_id=graph.campaign.id,
        created_by_user_id=graph.admin.id,
    )
    create_test_payout_authority(
        postgis_db_sessionmaker,
        campaign_id=graph.campaign.id,
        created_by_user_id=graph.admin.id,
        zone_ids=[target_zone.id],
    )
    add_pings(postgis_db_sessionmaker, trip_id=graph.trip.id, points=moving_points())
    original = jobs.process_ended_trip
    attempts = 0

    async def transaction_with_concurrent_update(session, **kwargs):
        nonlocal attempts
        attempts += 1
        abort = attempts <= abort_count
        if abort:
            await session.execute(text("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"))
            await session.execute(text("SELECT value FROM broker_abort_guard WHERE id=1"))
            async with postgis_db_sessionmaker() as updater:
                await updater.execute(
                    text("UPDATE broker_abort_guard SET value=value+1 WHERE id=1")
                )
                await updater.commit()
        result = await original(session, **kwargs)
        if abort:
            # PostgreSQL, not a fabricated exception, rejects this stale snapshot.
            await session.execute(text("UPDATE broker_abort_guard SET value=value+1 WHERE id=1"))
        return result

    monkeypatch.setattr(jobs, "process_ended_trip", transaction_with_concurrent_update)

    async def exercise() -> None:
        async with postgis_db_sessionmaker() as setup:
            await setup.execute(
                text("CREATE TABLE broker_abort_guard (id int PRIMARY KEY, value int)")
            )
            await setup.execute(text("INSERT INTO broker_abort_guard VALUES (1, 0)"))
            await setup.commit()
        pool = await create_pool(RedisSettings.from_dsn(redis_url))
        await pool.flushdb()

        enqueuer = RedisTripProcessingEnqueuer(redis_url)
        await enqueuer.enqueue_trip_processing(graph.trip.id)
        assert await pool.zscore("arq:queue", f"trip-process:{graph.trip.id}") is not None

        async def startup(ctx: dict) -> None:
            ctx["settings"] = settings
            ctx["sessionmaker"] = postgis_db_sessionmaker

        job_ids = []

        async def started(ctx: dict) -> None:
            job_ids.append(ctx["job_id"])

        worker = Worker(
            functions=WorkerSettings.functions,
            redis_settings=RedisSettings.from_dsn(redis_url),
            burst=True,
            poll_delay=0,
            on_startup=startup,
            on_job_start=started,
        )
        try:
            assert worker.max_tries == 5
            if abort_count >= worker.max_tries:
                with pytest.raises(FailedJobs):
                    await worker.run_check()
                assert worker.jobs_failed == 1
                assert attempts == 5
            else:
                assert await worker.run_check() == 1
                assert attempts == abort_count + 1
            assert job_ids == [f"trip-process:{graph.trip.id}"] * attempts
            assert await pool.zcard("arq:queue") == 0
        finally:
            await worker.close()
            await pool.flushdb()
            if enqueuer._pool is not None:
                await enqueuer._pool.aclose()
            await pool.aclose()

    asyncio.run(exercise())

    counts = table_counts(postgis_db_sessionmaker)
    expected = 0 if abort_count >= 5 else 1
    assert counts["analytics"] == expected
    assert counts["estimates"] == expected
    assert counts["calculations"] == expected
    assert counts["ledger"] == expected
