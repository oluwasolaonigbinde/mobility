import json
import logging
import time
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from arq import Retry
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.core.errors import LOCK_NOT_AVAILABLE
from app.core.observability import capture_exception
from app.core.trip_enqueue import build_trip_enqueuer
from app.db.integrity import database_sqlstate, integrity_constraint_name
from app.services.automatic_payouts import scan_unpriced_trip_alerts
from app.services.fraud_holds import FraudScopeBusy
from app.services.trip_processing import (
    find_unprocessed_trip_page,
    process_ended_trip,
    seal_due_trips,
)
from app.services.trips import auto_end_inactive_trip, find_trips_to_auto_end, utc_now
from app.services.unexpected_errors import report_unexpected

logger = logging.getLogger(__name__)
SWEEP_CURSOR_KEY = "worker:trip-processing:sweep-cursor:v1"
SWEEP_CURSOR_CONTEXT_KEY = "_trip_processing_sweep_cursor"
# REQ-317: a report sweep can hold the trip/terms locks for 60-90 s, so a job
# that timed out waiting comes back after that hold, not straight away.
LOCK_BUSY_RETRY_SECONDS = 120


def _encode_cursor(cursor: tuple[datetime, UUID]) -> str:
    ended_at, trip_id = cursor
    return json.dumps({"ended_at": ended_at.isoformat(), "trip_id": str(trip_id)})


def _decode_cursor(raw: bytes | str | None) -> tuple[datetime, UUID] | None:
    if raw is None:
        return None
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8")
    payload = json.loads(raw)
    ended_at = datetime.fromisoformat(payload["ended_at"])
    if ended_at.tzinfo is None:
        ended_at = ended_at.replace(tzinfo=UTC)
    return ended_at, UUID(payload["trip_id"])


async def _load_sweep_cursor(ctx: dict[str, Any]) -> tuple[datetime, UUID] | None:
    redis = ctx.get("redis")
    if redis is None:
        return _decode_cursor(ctx.get(SWEEP_CURSOR_CONTEXT_KEY))
    try:
        return _decode_cursor(await redis.get(SWEEP_CURSOR_KEY))
    except Exception as exc:
        logger.exception("job=process_unprocessed_trips event=cursor_load_failed")
        capture_exception(exc)
        return None


async def _store_sweep_cursor(
    ctx: dict[str, Any],
    cursor: tuple[datetime, UUID] | None,
) -> None:
    redis = ctx.get("redis")
    if redis is None:
        if cursor is None:
            ctx.pop(SWEEP_CURSOR_CONTEXT_KEY, None)
        else:
            ctx[SWEEP_CURSOR_CONTEXT_KEY] = _encode_cursor(cursor)
        return
    try:
        if cursor is None:
            await redis.delete(SWEEP_CURSOR_KEY)
        else:
            await redis.set(SWEEP_CURSOR_KEY, _encode_cursor(cursor))
    except Exception as exc:
        logger.exception("job=process_unprocessed_trips event=cursor_store_failed")
        capture_exception(exc)


async def process_trip(ctx: dict[str, Any], trip_id: str) -> dict[str, Any]:
    parsed_trip_id = UUID(trip_id)
    settings = ctx["settings"]
    sessionmaker = ctx["sessionmaker"]
    started = time.monotonic()
    try:
        async with sessionmaker() as session:
            try:
                result = await process_ended_trip(
                    session,
                    trip_id=parsed_trip_id,
                    settings=settings,
                )
                await session.commit()
            except FraudScopeBusy:
                # Another trip in its route-replay group is busy; not a fault.
                await session.rollback()
                logger.info("job=process_trip trip_id=%s outcome=busy_retry", parsed_trip_id)
                raise Retry() from None
            except IntegrityError as exc:
                await session.rollback()
                logger.exception(
                    "job=process_trip trip_id=%s outcome=error error_class=%s constraint=%s",
                    parsed_trip_id,
                    type(exc).__name__,
                    integrity_constraint_name(exc) or "unknown",
                )
                capture_exception(exc)
                raise
            except Exception as exc:
                await session.rollback()
                if database_sqlstate(exc) == LOCK_NOT_AVAILABLE:
                    # REQ-317: another job holds this trip's locks; not a fault.
                    logger.info("job=process_trip trip_id=%s outcome=lock_busy", parsed_trip_id)
                    raise Retry(defer=LOCK_BUSY_RETRY_SECONDS) from None
                logger.exception(
                    "job=process_trip trip_id=%s outcome=error error_class=%s",
                    parsed_trip_id,
                    type(exc).__name__,
                )
                capture_exception(exc)
                raise
    except DBAPIError as exc:
        # Return the transaction and connection before redelivering the same job.
        # arq's existing attempt ceiling and the periodic sweep still apply.
        if database_sqlstate(exc) in {"40P01", "40001"}:
            raise Retry() from None
        raise
    duration_ms = int((time.monotonic() - started) * 1000)
    stages = {stage.stage: stage.outcome for stage in result.stages}
    logger.info(
        "job=process_trip trip_id=%s overall=%s stages=%s duration_ms=%d",
        parsed_trip_id,
        result.overall,
        stages,
        duration_ms,
    )
    return {
        "trip_id": str(parsed_trip_id),
        "overall": result.overall,
        "stages": stages,
        "duration_ms": duration_ms,
    }


async def process_unprocessed_trips(ctx: dict[str, Any]) -> dict[str, Any]:
    settings = ctx["settings"]
    sessionmaker = ctx["sessionmaker"]
    started = time.monotonic()
    processed = partial = failed = skipped = busy = 0
    selected = 0
    cursor = await _load_sweep_cursor(ctx)
    async with sessionmaker() as session:
        due_trips = await find_unprocessed_trip_page(
            session,
            limit=settings.worker_sweep_batch_size,
            settings=settings,
            after=cursor,
        )
    selected = len(due_trips)
    # Fresh session per trip: one trip's failure must never poison another's run (D3).
    for due_trip in due_trips:
        async with sessionmaker() as session:
            try:
                result = await process_ended_trip(
                    session,
                    trip_id=due_trip.id,
                    settings=settings,
                )
                await session.commit()
            except FraudScopeBusy:
                await session.rollback()
                skipped += 1
                logger.info(
                    "job=process_unprocessed_trips trip_id=%s outcome=busy_skipped", due_trip.id
                )
                continue
            except IntegrityError as exc:
                await session.rollback()
                failed += 1
                logger.exception(
                    "job=process_unprocessed_trips trip_id=%s outcome=error "
                    "error_class=%s constraint=%s",
                    due_trip.id,
                    type(exc).__name__,
                    integrity_constraint_name(exc) or "unknown",
                )
                capture_exception(exc)
                continue
            except Exception as exc:
                await session.rollback()
                if database_sqlstate(exc) == LOCK_NOT_AVAILABLE:
                    # REQ-317: lock wait timed out; a later sweep picks the trip up.
                    busy += 1
                    logger.info(
                        "job=process_unprocessed_trips trip_id=%s outcome=lock_busy", due_trip.id
                    )
                    continue
                failed += 1
                logger.exception(
                    "job=process_unprocessed_trips trip_id=%s outcome=error error_class=%s",
                    due_trip.id,
                    type(exc).__name__,
                )
                capture_exception(exc)
                continue
        processed += 1
        if result.overall == "partial":
            partial += 1

    if not due_trips or len(due_trips) < settings.worker_sweep_batch_size:
        await _store_sweep_cursor(ctx, None)
    else:
        last_trip = due_trips[-1]
        await _store_sweep_cursor(ctx, (last_trip.ended_at, last_trip.id))
    # Its own transaction: a failing trip's rollback can never erase its alert.
    async with sessionmaker() as session:
        await scan_unpriced_trip_alerts(session, now=utc_now())
        await session.commit()
    duration_ms = int((time.monotonic() - started) * 1000)
    logger.info(
        "job=process_unprocessed_trips selected=%d processed=%d partial=%d failed=%d "
        "skipped=%d busy=%d duration_ms=%d",
        selected,
        processed,
        partial,
        failed,
        skipped,
        busy,
        duration_ms,
    )
    return {
        "selected": selected,
        "processed": processed,
        "partial": partial,
        "failed": failed,
        "skipped": skipped,
        "busy": busy,
        "duration_ms": duration_ms,
    }


async def seal_ended_trips_job(ctx: dict[str, Any]) -> dict[str, Any]:
    settings = ctx["settings"]
    sessionmaker = ctx["sessionmaker"]
    started = time.monotonic()
    marked_ids: list[UUID] = []
    failed_ids: list[UUID] = []
    completed_ids: list[UUID] = []
    marking_error: Exception | None = None
    async with sessionmaker() as session:
        try:
            marked_ids = await seal_due_trips(
                session, settings=settings, failed_ids=failed_ids, sealed_ids=completed_ids
            )
            await session.commit()
        except Exception as exc:
            await session.rollback()
            logger.exception(
                "job=seal_ended_trips outcome=error error_class=%s",
                type(exc).__name__,
            )
            capture_exception(exc)
            # Nothing was saved. Auto-end still gets its turn below, then the
            # run fails with this error.
            marked_ids = []
            completed_ids = []
            marking_error = exc
    sealed, enqueued = await _auto_end_inactive_trips(ctx)
    duration_ms = int((time.monotonic() - started) * 1000)
    logger.info(
        "job=seal_ended_trips marked=%d completed=%d failed=%d sealed=%d enqueued=%d "
        "duration_ms=%d",
        len(marked_ids),
        len(completed_ids),
        len(failed_ids),
        sealed,
        enqueued,
        duration_ms,
    )
    if marking_error is not None:
        raise marking_error
    return {
        "marked": len(marked_ids),
        "completed": len(completed_ids),
        "failed": len(failed_ids),
        "sealed": sealed,
        "enqueued": enqueued,
        "duration_ms": duration_ms,
    }


async def _auto_end_inactive_trips(ctx: dict[str, Any]) -> tuple[int, int]:
    """REQ-264: end trips with no location for 2 hours, one transaction each (D3)."""
    settings = ctx["settings"]
    sessionmaker = ctx["sessionmaker"]
    now = utc_now()
    async with sessionmaker() as session:
        trip_ids = await find_trips_to_auto_end(
            session, now=now, limit=settings.worker_sweep_batch_size
        )
    enqueuer = build_trip_enqueuer(settings)
    sealed = enqueued = 0
    for trip_id in trip_ids:
        async with sessionmaker() as session:
            try:
                sealed_now = await auto_end_inactive_trip(
                    session, trip_id=trip_id, settings=settings, now=now
                )
                await session.commit()
            except DBAPIError as exc:
                await session.rollback()
                if database_sqlstate(exc) in {"40P01", "40001", LOCK_NOT_AVAILABLE}:
                    # Lock contention: the next sweep picks this trip up again.
                    continue
                logger.exception(
                    "job=seal_ended_trips trip_id=%s outcome=auto_end_error error_class=%s",
                    trip_id,
                    type(exc).__name__,
                )
                report_unexpected(exc)
                continue
            except Exception as exc:
                await session.rollback()
                logger.exception(
                    "job=seal_ended_trips trip_id=%s outcome=auto_end_error error_class=%s",
                    trip_id,
                    type(exc).__name__,
                )
                capture_exception(exc)
                continue
        if sealed_now:
            sealed += 1
            await enqueuer.enqueue_trip_processing(trip_id)
            enqueued += 1
    return sealed, enqueued
