import asyncio
import importlib
import inspect
import json
import logging
import os
import pkgutil
import subprocess
import sys
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import sentry_sdk
import yaml
from arq.connections import RedisSettings
from arq.worker import get_kwargs
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

import app.jobs
from app.core.config import Settings
from app.core.observability import JsonLogFormatter
from app.jobs import worker
from app.jobs.worker import WorkerSettings, build_redis_settings, sweep_cron_minutes
from app.jobs.worker_entry import WorkerSettings as EntryWorkerSettings


@pytest.mark.parametrize("configuration", [WorkerSettings, EntryWorkerSettings])
def test_arq_registered_hooks_accept_context_and_clear_job_correlation(configuration):
    hooks = get_kwargs(configuration)
    formatter = JsonLogFormatter(service="worker", release_revision="test-release")

    def record():
        return json.loads(formatter.format(logging.makeLogRecord({"msg": "event=hook_test"})))

    async def exercise():
        context = {"job_id": "registered-job"}
        await hooks["on_job_start"](context)
        try:
            assert record()["job_id"] == "registered-job"
        finally:
            await hooks["on_job_end"](context)
        assert "job_id" not in record()

    asyncio.run(exercise())


def test_worker_settings_defaults() -> None:
    settings = Settings()

    assert settings.worker_sweep_interval_minutes == 5
    assert settings.worker_sweep_batch_size == 25
    assert settings.fraud_review_sla_days == 7
    assert WorkerSettings.health_check_interval == 30
    assert EntryWorkerSettings.health_check_interval == 30


def test_sweep_cron_minutes_tiles_the_hour() -> None:
    assert sweep_cron_minutes(5) == {0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55}
    assert sweep_cron_minutes(15) == {0, 15, 30, 45}
    assert sweep_cron_minutes(60) == {0}


def test_on_startup_and_on_shutdown_lifecycle(monkeypatch) -> None:
    # redis_url is required by the on_startup guard; no connection is made here.
    settings = Settings(
        environment="test",
        database_url=os.environ["TEST_DATABASE_URL"],
        redis_url="redis://localhost:6380/8",
    )
    monkeypatch.setattr(worker, "get_settings", lambda: settings)
    sentry_init_calls: list[dict[str, Any]] = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kwargs: sentry_init_calls.append(kwargs))

    ctx: dict[str, Any] = {}

    async def exercise() -> None:
        await worker.on_startup(ctx)
        assert ctx["settings"] is settings
        assert isinstance(ctx["engine"], AsyncEngine)
        assert isinstance(ctx["sessionmaker"], async_sessionmaker)
        async with ctx["sessionmaker"]() as session:
            result = await session.execute(text("SELECT 1"))
            assert result.scalar_one() == 1

        # engine.dispose() closes checked-in connections and swaps in a fresh pool.
        pool_before = ctx["engine"].sync_engine.pool
        assert pool_before.checkedin() == 1
        await worker.on_shutdown(ctx)
        assert ctx["engine"].sync_engine.pool is not pool_before
        assert pool_before.checkedin() == 0

    asyncio.run(exercise())

    assert sentry_init_calls == []


def test_on_startup_requires_database_url(monkeypatch) -> None:
    settings = Settings(
        environment="test",
        database_url=None,
        redis_url="redis://localhost:6380/8",
    )
    monkeypatch.setattr(worker, "get_settings", lambda: settings)

    with pytest.raises(RuntimeError, match="DATABASE_URL"):
        asyncio.run(worker.on_startup({}))


def test_on_startup_requires_redis_url(monkeypatch) -> None:
    settings = Settings(environment="test", database_url=None, redis_url=None)
    monkeypatch.setattr(worker, "get_settings", lambda: settings)

    with pytest.raises(RuntimeError, match="REDIS_URL"):
        asyncio.run(worker.on_startup({}))


def test_on_shutdown_tolerates_missing_engine() -> None:
    asyncio.run(worker.on_shutdown({}))


def test_worker_settings_importable_without_broker_or_database() -> None:
    assert {registered.name for registered in WorkerSettings.functions} == {
        "scan_file",
        "deliver_email",
        "process_disbursement_intent",
        "process_payment_gateway_event",
        "process_payout_provider_event",
        "process_trip",
        "generate_campaign_report",
    }
    # Every sweep the jobs package defines is scheduled, however many there are.
    scheduled = {inspect.unwrap(job.coroutine).__qualname__ for job in WorkerSettings.cron_jobs}
    defined = {
        name
        for module in pkgutil.iter_modules(app.jobs.__path__)
        for name, value in vars(importlib.import_module(f"app.jobs.{module.name}")).items()
        if name.startswith("sweep_")
        and inspect.iscoroutinefunction(value)
        and value.__module__ == f"app.jobs.{module.name}"
    }
    assert defined and defined <= scheduled
    assert WorkerSettings.keep_result == 0
    assert WorkerSettings.on_startup is worker.on_startup
    assert WorkerSettings.on_shutdown is worker.on_shutdown


def test_build_redis_settings_requires_redis_url() -> None:
    settings = Settings(environment="test", redis_url=None)

    with pytest.raises(RuntimeError):
        build_redis_settings(settings)


def test_build_redis_settings_parses_dsn() -> None:
    settings = Settings(redis_url="redis://localhost:6380/8")

    redis_settings = build_redis_settings(settings)

    assert isinstance(redis_settings, RedisSettings)
    assert redis_settings.host == "localhost"
    assert redis_settings.port == 6380
    assert redis_settings.database == 8
    assert redis_settings.ssl is False


DOCUMENTED_TLS_REDIS_URL = (
    "rediss://:p%40ss%2Fw%2Bd%3D@redis:6379/0"
    "?ssl_ca_certs=/run/secrets/redis_tls_ca&ssl_cert_reqs=required"
)


def test_build_redis_settings_keeps_documented_tls_ca_and_decodes_password() -> None:
    redis_settings = build_redis_settings(Settings(redis_url=DOCUMENTED_TLS_REDIS_URL))

    assert redis_settings.ssl is True
    assert redis_settings.ssl_ca_certs == "/run/secrets/redis_tls_ca"
    assert redis_settings.ssl_cert_reqs == "required"
    assert redis_settings.password == "p@ss/w+d="
    assert (redis_settings.host, redis_settings.port, redis_settings.database) == (
        "redis",
        6379,
        0,
    )


@pytest.mark.parametrize(
    ("module_name", "enqueue"),
    [
        (
            "app.core.outbox_enqueue",
            lambda module, url: module.enqueue_outbox_jobs(
                Settings(redis_url=url), {("scan_file", uuid4())}
            ),
        ),
        (
            "app.core.payment_enqueue",
            lambda module, url: module.RedisPaymentEventEnqueuer(url).enqueue_payment_event(
                uuid4()
            ),
        ),
        (
            "app.core.payout_event_enqueue",
            lambda module, url: module.RedisPayoutEventEnqueuer(url).enqueue_payout_event(uuid4()),
        ),
        (
            "app.core.trip_enqueue",
            lambda module, url: module.RedisTripProcessingEnqueuer(url).enqueue_trip_processing(
                uuid4()
            ),
        ),
    ],
)
def test_api_enqueuers_pass_the_documented_tls_ca_to_arq(monkeypatch, module_name, enqueue) -> None:
    module = importlib.import_module(module_name)
    captured: list[RedisSettings] = []

    class Pool:
        async def enqueue_job(self, *args: Any, **kwargs: Any) -> None:
            return None

    async def create_pool(settings: RedisSettings) -> Pool:
        captured.append(settings)
        return Pool()

    monkeypatch.setattr(module, "create_pool", create_pool)
    if hasattr(module, "_pools"):
        monkeypatch.setattr(module, "_pools", {})

    asyncio.run(enqueue(module, DOCUMENTED_TLS_REDIS_URL))

    [settings] = captured
    assert settings.ssl is True
    assert settings.ssl_ca_certs == "/run/secrets/redis_tls_ca"
    assert settings.ssl_cert_reqs == "required"
    assert settings.password == "p@ss/w+d="
    assert (settings.conn_timeout, settings.conn_retries) == (1, 1)


def test_worker_entry_fails_before_worker_construction_without_redis_url(tmp_path: Path) -> None:
    repo_root = Path(__file__).parents[1]
    env = os.environ.copy()
    env.pop("REDIS_URL", None)
    env["PYTHONPATH"] = os.pathsep.join(
        path for path in (str(repo_root), env.get("PYTHONPATH", "")) if path
    )
    result = subprocess.run(
        [sys.executable, "-c", "import app.jobs.worker_entry"],
        # Keep a developer's gitignored .env from satisfying the missing-config case.
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )

    assert result.returncode != 0
    assert "REDIS_URL must be configured to run the arq worker" in result.stderr
    assert "localhost:6379" not in result.stderr


def test_worker_entry_exposes_configured_worker_settings() -> None:
    env = os.environ.copy()
    env["REDIS_URL"] = "redis://redis.example:6380/8"
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from app.jobs.worker_entry import WorkerSettings; "
            "print(WorkerSettings.redis_settings.host, WorkerSettings.redis_settings.database)",
        ],
        cwd=Path(__file__).parents[1],
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "redis.example 8"


def test_compose_worker_uses_strict_entry_without_fixed_setting_knobs() -> None:
    compose_path = Path(__file__).parents[1] / "docker-compose.yml"
    compose = yaml.safe_load(compose_path.read_text())

    backend_env = compose["x-backend-env"]
    for fixed in (
        "WORKER_SWEEP_INTERVAL_MINUTES",
        "WORKER_SWEEP_BATCH_SIZE",
        "FRAUD_REVIEW_SLA_DAYS",
    ):
        assert fixed not in backend_env
    assert compose["services"]["worker"]["command"] == ("arq app.jobs.worker_entry.WorkerSettings")
    assert "ports" not in compose["services"]["worker"]
    # REQ-312: only the local compose worker keeps the demo live cars moving.
    assert "DEMO_LIVE_CAR_REFRESH" not in backend_env
    assert "DEMO_LIVE_CAR_REFRESH" not in compose["services"]["api"]["environment"]
    worker_env = compose["services"]["worker"]["environment"]
    assert worker_env["DEMO_LIVE_CAR_REFRESH"] == "true"
    assert {k: v for k, v in worker_env.items() if k != "DEMO_LIVE_CAR_REFRESH"} == backend_env
