import logging
from typing import Any
from uuid import UUID

from sqlalchemy import exists, func, select, update

from app.adapters.disbursement import DisabledDisbursementAdapter, DisbursementAdapter
from app.adapters.disbursement.provider import provider_text
from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutLineReconciliationEvent,
    PayoutProviderEvent,
    PayoutProviderEventProcessingAttempt,
)
from app.services.audit import create_audit_event
from app.services.disbursements import (
    check_payout_line_automatically,
    find_due_payout_submission_intent_ids,
    process_payout_provider_event,
    process_payout_submission_intent,
    record_payout_provider_event_failure,
)
from app.services.payout_operations import STUCK_AFTER
from app.services.unexpected_errors import one_report_per_error, report_unexpected

logger = logging.getLogger(__name__)

_TERMINAL_PAYOUT_EVENT_ERRORS = frozenset(
    {
        "PAYOUT_PROVIDER_EVIDENCE_MISMATCH",
        "PAYOUT_PROVIDER_EVENT_REPLAY_CONFLICT",
        "PAYOUT_PROVIDER_OUTCOME_INVALID",
    }
)
_BOUNDED_PAYOUT_EVENT_ERRORS = frozenset({"PAYOUT_PROVIDER_LINE_NOT_FOUND"})
_MAX_BOUNDED_PAYOUT_EVENT_ATTEMPTS = 3


def _adapter(ctx: dict[str, Any]) -> DisbursementAdapter:
    return ctx.get("disbursement_adapter") or DisabledDisbursementAdapter()


def _settings(ctx: dict[str, Any]) -> Settings:
    return ctx.get("settings") or get_settings()


async def process_disbursement_intent_job(ctx: dict[str, Any], intent_id: str) -> dict[str, str]:
    parsed_intent_id = UUID(intent_id)
    outcome = await process_payout_submission_intent(
        ctx["sessionmaker"],
        intent_id=parsed_intent_id,
        adapter=_adapter(ctx),
        settings=_settings(ctx),
    )
    return {"intent_id": str(parsed_intent_id), "outcome": outcome}


async def sweep_disbursement_intents(ctx: dict[str, Any]) -> dict[str, int]:
    """The database is the catch-up authority when request-path enqueue is absent or fails."""
    async with ctx["sessionmaker"]() as session:
        intent_ids = await find_due_payout_submission_intent_ids(session, settings=_settings(ctx))
    processed = 0
    failed = 0
    for intent_id in intent_ids:
        try:
            await process_disbursement_intent_job(ctx, str(intent_id))
            processed += 1
        except Exception as exc:
            error_code = exc.code if isinstance(exc, AppError) else type(exc).__name__
            logger.warning(
                "Payout submission processing failed",
                extra={"intent_id": str(intent_id), "error_code": error_code},
            )
            try:
                async with ctx["sessionmaker"]() as session:
                    await create_audit_event(
                        session,
                        actor_user_id=None,
                        action="worker.payout_submission.failed",
                        entity_type="payout_submission_intent",
                        entity_id=str(intent_id),
                        metadata={"error_code": error_code},
                    )
                    await session.commit()
            except Exception as audit_exc:
                # Its session discarded the failed write; the next intent starts fresh.
                audit_code = (
                    audit_exc.code if isinstance(audit_exc, AppError) else type(audit_exc).__name__
                )
                logger.warning(
                    "Payout submission audit row could not be written",
                    extra={"intent_id": str(intent_id), "error_code": audit_code},
                )
                report_unexpected(audit_exc)
            finally:
                # Reported even when the audit row cannot be written.
                report_unexpected(exc)
            failed += 1
    return {"selected": len(intent_ids), "processed": processed, "failed": failed}


async def process_payout_provider_event_job(
    ctx: dict[str, Any], event_id: str
) -> dict[str, str | int]:
    parsed_event_id = UUID(event_id)
    async with ctx["sessionmaker"]() as session:
        try:
            attempt = await process_payout_provider_event(session, event_id=parsed_event_id)
            await session.commit()
        except Exception as exc:
            try:
                await session.rollback()
                error_code = exc.code if isinstance(exc, AppError) else type(exc).__name__
                async with ctx["sessionmaker"]() as failure_session:
                    await record_payout_provider_event_failure(
                        failure_session,
                        event_id=parsed_event_id,
                        error_code=error_code,
                    )
                    await failure_session.commit()
            except Exception as recovery_exc:
                # The failure row could not be written: neither error may vanish.
                report_unexpected(exc)
                report_unexpected(recovery_exc)
                raise
            report_unexpected(exc)
            raise
    await _fill_failure_reason(ctx, event_id=parsed_event_id, attempt=attempt)
    return {
        "event_id": str(parsed_event_id),
        "outcome": attempt.outcome,
        "attempt_number": attempt.attempt_number,
    }


async def _fill_failure_reason(
    ctx: dict[str, Any], *, event_id: UUID, attempt: PayoutProviderEventProcessingAttempt
) -> None:
    """REQ-353: Paystack's failure webhook has no reason. After the failure is
    committed, look the transfer up once and keep its reason when the answer is
    the same evidence. Never changes money; any problem writes nothing."""
    try:
        async with ctx["sessionmaker"]() as session:
            event = await session.get(PayoutProviderEvent, event_id)
            reconciliation = await session.get(
                PayoutLineReconciliationEvent, attempt.reconciliation_event_id
            )
        if (
            event is None
            or reconciliation is None
            or reconciliation.outcome == "succeeded"
            or reconciliation.failure_reason is not None
        ):
            return
        evidence = await _adapter(ctx).poll_line(
            provider_transfer_reference=event.provider_transfer_reference
        )
        reason = provider_text(evidence.failure_reason)
        if (
            reason is None
            or evidence.provider_event_id != event.provider_event_id
            or evidence.evidence_fingerprint != event.evidence_fingerprint
        ):
            return
        async with ctx["sessionmaker"]() as session:
            await session.execute(
                update(PayoutLineReconciliationEvent)
                .where(
                    PayoutLineReconciliationEvent.id == reconciliation.id,
                    PayoutLineReconciliationEvent.failure_reason.is_(None),
                )
                .values(failure_reason=reason)
            )
            await session.commit()
    except Exception as exc:
        logger.info(
            "Failure reason lookup wrote nothing",
            extra={"event_id": str(event_id), "error_code": type(exc).__name__},
        )
        report_unexpected(exc)


async def sweep_payout_provider_events(ctx: dict[str, Any]) -> dict[str, int]:
    async with ctx["sessionmaker"]() as session:
        bounded_failures = (
            select(func.count(PayoutProviderEventProcessingAttempt.id))
            .where(
                PayoutProviderEventProcessingAttempt.provider_event_id == PayoutProviderEvent.id,
                PayoutProviderEventProcessingAttempt.outcome == "failed",
                PayoutProviderEventProcessingAttempt.error_code.in_(_BOUNDED_PAYOUT_EVENT_ERRORS),
            )
            .correlate(PayoutProviderEvent)
            .scalar_subquery()
        )
        event_ids = list(
            await session.scalars(
                select(PayoutProviderEvent.id)
                .where(
                    ~exists().where(
                        PayoutProviderEventProcessingAttempt.provider_event_id
                        == PayoutProviderEvent.id,
                        PayoutProviderEventProcessingAttempt.outcome == "processed",
                    ),
                    ~exists().where(
                        PayoutProviderEventProcessingAttempt.provider_event_id
                        == PayoutProviderEvent.id,
                        PayoutProviderEventProcessingAttempt.outcome == "failed",
                        PayoutProviderEventProcessingAttempt.error_code.in_(
                            _TERMINAL_PAYOUT_EVENT_ERRORS
                        ),
                    ),
                    bounded_failures < _MAX_BOUNDED_PAYOUT_EVENT_ATTEMPTS,
                )
                .order_by(PayoutProviderEvent.received_at, PayoutProviderEvent.id)
                .limit(100)
            )
        )
    processed = 0
    failed = 0
    for event_id in event_ids:
        with one_report_per_error():
            try:
                await process_payout_provider_event_job(ctx, str(event_id))
                processed += 1
            except Exception as exc:
                # Whatever the event job did not report itself.
                report_unexpected(exc)
                failed += 1
    return {"selected": len(event_ids), "processed": processed, "failed": failed}


async def sweep_stuck_payout_lines(ctx: dict[str, Any]) -> dict[str, int]:
    """Hourly "Check now" for payments still sending an hour after Pay (REQ-353).

    A payment still in progress writes nothing; one line's error does not stop
    the others."""
    adapter = _adapter(ctx)
    if isinstance(adapter, DisabledDisbursementAdapter):
        return {"selected": 0, "checked": 0, "unchanged": 0}
    async with ctx["sessionmaker"]() as session:
        line_ids = list(
            await session.scalars(
                select(PayoutBatchLine.id)
                .join(PayoutBatch, PayoutBatch.id == PayoutBatchLine.batch_id)
                .where(
                    PayoutBatchLine.status == PayoutBatchLineStatus.SUBMITTED.value,
                    PayoutBatchLine.provider_transfer_reference.is_not(None),
                    PayoutBatch.approved_at <= func.now() - STUCK_AFTER,
                )
                .order_by(PayoutBatch.approved_at, PayoutBatchLine.id)
                .limit(100)
            )
        )
    checked = 0
    for line_id in line_ids:
        async with ctx["sessionmaker"]() as session:
            try:
                await check_payout_line_automatically(session, line_id=line_id, adapter=adapter)
                await session.commit()
                checked += 1
            except Exception as exc:
                await session.rollback()
                logger.info(
                    "Stuck payout check left the line unchanged",
                    extra={
                        "line_id": str(line_id),
                        "error_code": exc.code if isinstance(exc, AppError) else type(exc).__name__,
                    },
                )
                report_unexpected(exc)
    return {"selected": len(line_ids), "checked": checked, "unchanged": len(line_ids) - checked}
