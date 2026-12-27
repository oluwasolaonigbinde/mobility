from collections.abc import Awaitable, Callable
from typing import Any, ClassVar

from arq.connections import RedisSettings
from arq.worker import func
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.adapters.disbursement.paystack import build_disbursement_adapter
from app.adapters.storage import build_storage_provider
from app.core.config import Settings, arq_redis_settings, get_settings
from app.core.observability import (
    begin_job_logging,
    configure_logging,
    end_job_logging,
    init_error_tracking,
)
from app.db.outbox_session import OutboxSession
from app.db.session import create_database_engine
from app.jobs.assignment_activity import sweep_assignment_activity_flags
from app.jobs.automatic_payouts import sweep_automatic_payouts
from app.jobs.budget_enforcement import sweep_campaign_budget_enforcement
from app.jobs.business_health import sweep_business_health
from app.jobs.campaign_assignments import (
    sweep_campaign_assignment_expiries,
    sweep_ready_assignment_starts,
)
from app.jobs.campaign_reports import generate_campaign_report
from app.jobs.data_lifecycle import (
    check_ping_partition_coverage,
    premake_ping_partitions,
    purge_expired_company_registrations,
    purge_expired_ping_partitions,
)
from app.jobs.demo_live_car import refresh_demo_live_cars_job
from app.jobs.disbursements import (
    process_disbursement_intent_job,
    process_payout_provider_event_job,
    sweep_disbursement_intents,
    sweep_payout_provider_events,
    sweep_stuck_payout_lines,
)
from app.jobs.driver_paintings import sweep_earned_paintings
from app.jobs.earnings_release import sweep_earnings_release_reviews
from app.jobs.email_delivery import deliver_email, enqueue_pending_email
from app.jobs.file_lifecycle import (
    purge_expired_file_kyc,
    purge_orphaned_file_uploads,
    recover_stored_object_deletions,
)
from app.jobs.file_scanning import scan_file, scan_pending_files
from app.jobs.monitoring import monitored_cron as cron
from app.jobs.payment_gateway import (
    process_payment_gateway_event_job,
    sweep_payment_gateway_events,
)
from app.jobs.trip_processing import (
    process_trip,
    process_unprocessed_trips,
    seal_ended_trips_job,
)
from app.jobs.vehicle_approvals import sweep_vehicle_approval_expiries
from app.services.paystack_disbursements import build_paystack_destination_resolver
from app.services.report_scheduling import sweep_scheduled_reports


def sweep_cron_minutes(interval_minutes: int, *, offset: int = 0) -> set[int]:
    return {(minute + offset) % 60 for minute in range(0, 60, interval_minutes)}


# REQ-317: scheduled reports read the same terms and trip rows the money sweeps
# lock, so they start two minutes later. This lowers contention; it is a
# mitigation, not a guarantee, and lock-busy work is still retried or deferred.
REPORT_SWEEP_OFFSET_MINUTES = 2


def build_redis_settings(settings: Settings | None = None) -> RedisSettings:
    settings = settings or get_settings()
    if not settings.redis_url:
        raise RuntimeError("REDIS_URL must be configured to run the arq worker")
    return arq_redis_settings(settings.redis_url)


def _optional_redis_settings() -> RedisSettings | None:
    return build_redis_settings() if get_settings().redis_url else None


async def on_startup(ctx: dict[str, Any]) -> None:
    settings = get_settings()
    configure_logging(settings, service="worker")
    # Guard the redis_settings=None import fallback: never run against arq's
    # implicit localhost default.
    if not settings.redis_url:
        raise RuntimeError("REDIS_URL must be configured to run the arq worker")
    if not settings.database_url:
        raise RuntimeError("DATABASE_URL is not configured")
    # Created here (not at import) so the engine binds to the worker process's event loop.
    engine = create_database_engine(settings.database_url, worker=True)
    ctx["settings"] = settings
    ctx["engine"] = engine
    ctx["sessionmaker"] = async_sessionmaker(
        engine,
        class_=OutboxSession,
        expire_on_commit=False,
        info={"enqueue_settings": settings},
    )
    ctx["disbursement_adapter"] = build_disbursement_adapter(
        settings,
        destination_resolver=build_paystack_destination_resolver(settings, ctx["sessionmaker"]),
    )
    ctx["storage"] = build_storage_provider(settings)
    init_error_tracking(settings)


async def on_shutdown(ctx: dict[str, Any]) -> None:
    engine = ctx.get("engine")
    if engine is not None:
        await engine.dispose()


class WorkerSettings:
    max_jobs = 10
    job_timeout = 300
    health_check_interval = 30
    # arq reads worker options from this class's raw __dict__ (arq.worker.get_kwargs), so
    # redis_settings cannot be a lazy property. It resolves at import when REDIS_URL is set
    # and stays None otherwise (unconfigured test imports never need a broker).
    # keep_result=0: a deterministic job id must never suppress catch-up via a
    # stale result key — dedup applies only while queued/running (D4).
    functions: ClassVar[list] = [
        func(scan_file, name="scan_file", keep_result=0),
        func(deliver_email, name="deliver_email", keep_result=0),
        func(generate_campaign_report, name="generate_campaign_report", max_tries=3, keep_result=0),
        func(process_trip, name="process_trip", keep_result=0),
        func(
            process_payment_gateway_event_job,
            name="process_payment_gateway_event",
            keep_result=0,
        ),
        func(
            process_disbursement_intent_job,
            name="process_disbursement_intent",
            keep_result=0,
        ),
        func(
            process_payout_provider_event_job,
            name="process_payout_provider_event",
            keep_result=0,
        ),
    ]
    cron_jobs: ClassVar[list] = [
        cron(sweep_business_health, minute=sweep_cron_minutes(5), unique=True),
        cron(
            process_unprocessed_trips,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        # Evidence-grace sweep: when the closing window ends it runs the exact
        # End-record check and seals the trip or judges it incomplete (D202).
        cron(
            seal_ended_trips_job,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_earnings_release_reviews,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_payment_gateway_events,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_campaign_assignment_expiries,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_vehicle_approval_expiries,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_assignment_activity_flags,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            enqueue_pending_email,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_campaign_budget_enforcement,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            scan_pending_files,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_scheduled_reports,
            minute=sweep_cron_minutes(
                get_settings().worker_sweep_interval_minutes,
                offset=REPORT_SWEEP_OFFSET_MINUTES,
            ),
            unique=True,
        ),
        # Data lifecycle (S4): daily, staggered hours so DDL never stacks.
        cron(premake_ping_partitions, hour={1}, minute={10}, unique=True),
        cron(check_ping_partition_coverage, hour={7}, minute={20}, unique=True),
        cron(purge_expired_ping_partitions, hour={3}, minute={30}, unique=True),
        cron(purge_expired_company_registrations, hour={4}, minute={40}, unique=True),
        cron(
            recover_stored_object_deletions,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(purge_orphaned_file_uploads, hour={5}, minute={50}, unique=True),
        cron(purge_expired_file_kyc, hour={6}, minute={0}, unique=True),
        cron(
            sweep_disbursement_intents,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_payout_provider_events,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        # REQ-353: payments still sending an hour after Pay are checked hourly.
        cron(sweep_stuck_payout_lines, minute={40}, unique=True),
        cron(
            sweep_automatic_payouts,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        # REQ-312: demo-only; a no-op unless DEMO_LIVE_CAR_REFRESH is set (local compose).
        cron(refresh_demo_live_cars_job, minute=sweep_cron_minutes(5), unique=True),
        # REQ-346 round 2: ready jobs start at the campaign start without staff.
        cron(
            sweep_ready_assignment_starts,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
        cron(
            sweep_earned_paintings,
            minute=sweep_cron_minutes(get_settings().worker_sweep_interval_minutes),
            unique=True,
        ),
    ]
    # Worker-level too: finish_failed_job stores max-retries failures under the
    # deterministic job id using this value (func-level keep_result not consulted).
    keep_result = 0
    on_job_start: ClassVar[Callable[[dict], Awaitable[None]]] = begin_job_logging
    on_job_end: ClassVar[Callable[[dict], Awaitable[None]]] = end_job_logging
    on_startup = on_startup
    on_shutdown = on_shutdown
    redis_settings = _optional_redis_settings()
