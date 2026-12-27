import logging
from typing import Any
from uuid import UUID

from sqlalchemy import exists, select

from app.core.errors import AppError
from app.models.billing import PaymentGatewayEvent, PaymentGatewayProcessingAttempt
from app.services.billing.gateway import (
    PAYMENT_EVENT_MAX_ATTEMPTS,
    PERMANENT_PAYMENT_ERROR_CODES,
    payment_attempt_is_terminal,
    payment_event_failed_attempts,
    payment_event_is_stopped,
    process_payment_gateway_event,
    record_payment_gateway_failure,
)
from app.services.unexpected_errors import one_report_per_error, report_unexpected

logger = logging.getLogger(__name__)


async def process_payment_gateway_event_job(
    ctx: dict[str, Any], event_id: str
) -> dict[str, str | int]:
    parsed_event_id = UUID(event_id)
    async with ctx["sessionmaker"]() as session:
        stopped_after = await session.scalar(
            select(payment_event_failed_attempts())
            .select_from(PaymentGatewayEvent)
            .where(PaymentGatewayEvent.id == parsed_event_id, payment_event_is_stopped())
        )
    if stopped_after is not None:
        # D209: a redelivery or queued retry of a stopped event adds no attempt.
        return {"event_id": event_id, "outcome": "stopped", "attempt_number": stopped_after}
    return await apply_payment_event_once(ctx, parsed_event_id)


async def apply_payment_event_once(ctx: dict[str, Any], event_id: UUID) -> dict[str, str | int]:
    """One processing attempt; a failure is recorded as an attempt row."""
    async with ctx["sessionmaker"]() as session:
        try:
            attempt = await process_payment_gateway_event(session, event_id=event_id)
            await session.commit()
        except Exception as exc:
            try:
                await session.rollback()
                error_code = exc.code if isinstance(exc, AppError) else type(exc).__name__
                async with ctx["sessionmaker"]() as failure_session:
                    attempt = await record_payment_gateway_failure(
                        failure_session,
                        event_id=event_id,
                        error_code=error_code,
                    )
                    await failure_session.commit()
            except Exception as recovery_exc:
                # The failure row could not be written: neither error may vanish.
                report_unexpected(exc)
                report_unexpected(recovery_exc)
                raise
            report_unexpected(exc)
            if attempt.outcome == "failed" and attempt.error_code in PERMANENT_PAYMENT_ERROR_CODES:
                logger.error(
                    "event=payment_gateway_terminal event_id=%s reason=%s",
                    event_id,
                    attempt.error_code,
                )
            elif attempt.outcome == "failed":
                if attempt.attempt_number < PAYMENT_EVENT_MAX_ATTEMPTS:
                    raise
                if attempt.attempt_number == PAYMENT_EVENT_MAX_ATTEMPTS:
                    logger.error(
                        "event=payment_gateway_stopped event_id=%s attempts=%s reason=%s",
                        event_id,
                        attempt.attempt_number,
                        attempt.error_code,
                    )
    return {
        "event_id": str(event_id),
        "outcome": attempt.outcome,
        "attempt_number": attempt.attempt_number,
    }


async def sweep_payment_gateway_events(ctx: dict[str, Any]) -> dict[str, int]:
    """Recover committed events after request-path enqueue failure or worker retry.

    Stopped events (D209) are left out, so they can never fill the window."""
    async with ctx["sessionmaker"]() as session:
        event_ids = list(
            await session.scalars(
                select(PaymentGatewayEvent.id)
                .where(
                    ~exists().where(
                        PaymentGatewayProcessingAttempt.gateway_event_id == PaymentGatewayEvent.id,
                        payment_attempt_is_terminal(),
                    ),
                    ~payment_event_is_stopped(),
                )
                .order_by(PaymentGatewayEvent.received_at, PaymentGatewayEvent.id)
                .limit(100)
            )
        )
    processed = 0
    failed = 0
    for event_id in event_ids:
        with one_report_per_error():
            try:
                await process_payment_gateway_event_job(ctx, str(event_id))
                processed += 1
            except Exception as exc:
                # Whatever the event job did not report itself.
                report_unexpected(exc)
                failed += 1
    return {"selected": len(event_ids), "processed": processed, "failed": failed}
