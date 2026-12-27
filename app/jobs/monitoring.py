"""Sentry Cron instrumentation at the scheduler boundary, never around providers."""

import logging
from functools import wraps
from typing import Any

from arq.cron import cron
from sentry_sdk.crons import capture_checkin

from app.core.observability import count_reported_errors

logger = logging.getLogger(__name__)


def _checkin(**values: Any) -> str | None:
    try:
        return capture_checkin(**values)
    # pattern-ok: silent-broad-except: the error tracker itself is what failed
    except Exception:
        # Telemetry must never turn successful money work into a retry.
        logger.warning("event=cron_checkin_unavailable")
        return None


def _field(value: Any) -> str:
    if value is None:
        return "*"
    return ",".join(str(item) for item in sorted(value)) if isinstance(value, set) else str(value)


def monitored_cron(coroutine: Any, **options: Any) -> Any:
    slug = "cardvert-" + coroutine.__name__.replace("_", "-")
    schedule = " ".join(
        _field(options.get(key)) for key in ("minute", "hour", "day", "month", "weekday")
    )

    @wraps(coroutine)
    async def monitored(ctx: dict[str, Any]) -> Any:
        check_in_id = _checkin(
            monitor_slug=slug,
            status="in_progress",
            monitor_config={
                "schedule": {"type": "crontab", "value": schedule},
                "timezone": "UTC",
                "checkin_margin": 5,
                "max_runtime": 60,
            },
        )
        with count_reported_errors() as reported:
            try:
                result = await coroutine(ctx)
            except BaseException:
                _checkin(monitor_slug=slug, check_in_id=check_in_id, status="error")
                raise
        # A run that caught and reported an unexpected error did not go well.
        status = "error" if reported[0] else "ok"
        _checkin(monitor_slug=slug, check_in_id=check_in_id, status=status)
        return result

    return cron(monitored, **options)
