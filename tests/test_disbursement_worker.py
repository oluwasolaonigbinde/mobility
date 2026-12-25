"""The sending sweep: each payment is handed over once, and an answer that is lost,
refused or late never sends it twice."""

import asyncio
from datetime import UTC, datetime
from decimal import Decimal
from functools import partial
from uuid import uuid4

import pytest
from payout_fixtures import execute, fetch, in_session, intent_of, lines, queued_payments
from sqlalchemy import select, update
from test_mny03a_earnings_release import build_graph

import app.jobs.disbursements as disbursement_jobs
import app.services.unexpected_errors as unexpected_errors
from app.adapters.disbursement import (
    FakeDisbursementAdapter,
    ProviderLookup,
    ProviderLookupStatus,
    ProviderSubmission,
)
from app.adapters.payments.paystack import PaystackRejectedError
from app.jobs.disbursements import sweep_disbursement_intents
from app.models.audit import AuditEvent
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutBatch,
    PayoutSubmissionAttempt,
    PayoutSubmissionIntent,
    PayoutSubmissionObservation,
)
from app.models.payout import EarningsLedgerEntry
from app.models.user import User
from app.services.disbursements import (
    find_due_payout_submission_intent_ids,
    process_payout_submission_intent,
)
from app.services.payout_operations import payable_driver_rows


def new_graph(db, tag):
    return build_graph(db, f"{tag}-{uuid4().hex[:8]}")


def sweep(db, adapter):
    ctx = {"sessionmaker": db, "disbursement_adapter": adapter}
    return asyncio.run(sweep_disbursement_intents(ctx))


def swept(selected, processed, failed=0) -> dict:
    return {"selected": selected, "processed": processed, "failed": failed}


def process(db, intent_id, adapter) -> str:
    return asyncio.run(process_payout_submission_intent(db, intent_id=intent_id, adapter=adapter))


def outcomes_of(db, intent_id) -> list[tuple[str, str, str | None]]:
    """(what was asked, what came back, its error) of each try, in order."""

    async def read(session):
        rows = await session.execute(
            select(
                PayoutSubmissionAttempt.action,
                PayoutSubmissionObservation.outcome,
                PayoutSubmissionObservation.error_code,
            )
            .join(
                PayoutSubmissionObservation,
                PayoutSubmissionObservation.attempt_id == PayoutSubmissionAttempt.id,
            )
            .where(PayoutSubmissionAttempt.intent_id == intent_id)
            .order_by(PayoutSubmissionAttempt.generation)
        )
        return list(rows.tuples())

    return in_session(db, read)


def test_a_payment_is_handed_over_once(db_sessionmaker) -> None:
    db = db_sessionmaker
    adapter = FakeDisbursementAdapter()
    payment = queued_payments(db, new_graph(db, "once"))
    assert sweep(db, adapter) == swept(1, 1)
    assert sweep(db, adapter) == swept(0, 0)
    assert len(adapter.calls) == 1
    assert [batch.status for batch in fetch(db, PayoutBatch)] == ["submitted"]
    assert [line.status for line in lines(db)] == ["submitted"]
    assert intent_of(db, payment.line_ids[0]).state == "resolved"
    assert outcomes_of(db, payment.intent_ids[0]) == [("submit", "submitted", None)]


def test_an_accepted_payment_without_an_answer_is_only_asked_about(db_sessionmaker) -> None:
    db = db_sessionmaker

    class AcceptedWithoutReceipt(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            await super().submit_batch(batch_id=batch_id, instructions=instructions)
            raise TimeoutError("provider accepted before the connection timed out")

    adapter = AcceptedWithoutReceipt()
    payment = queued_payments(db, new_graph(db, "unknown"))
    [intent_id] = payment.intent_ids
    adapter.set_lookup_result(
        idempotency_key=intent_of(db, payment.line_ids[0]).idempotency_key,
        result=ProviderLookup(status=ProviderLookupStatus.UNKNOWN),
    )
    assert [process(db, intent_id, adapter) for _ in range(2)] == ["query_only"] * 2
    adapter.lookup_results.clear()
    assert process(db, intent_id, adapter) == "resolved"
    assert len(adapter.calls) == 1
    assert outcomes_of(db, intent_id) == [
        ("submit", "unknown", "timeouterror"),
        ("query", "unknown", None),
        ("query", "found", None),
    ]


@pytest.fixture
def two_at_a_time(monkeypatch) -> None:
    """The sweep takes two payments a pass, so three are more than one pass."""
    monkeypatch.setattr(
        disbursement_jobs,
        "find_due_payout_submission_intent_ids",
        partial(find_due_payout_submission_intent_ids, limit=2),
    )


def make_older(db, intent_ids, year) -> None:
    execute(
        db,
        update(PayoutSubmissionIntent)
        .where(PayoutSubmissionIntent.id.in_(intent_ids))
        .values(updated_at=datetime(year, 1, 1, tzinfo=UTC)),
    )


def test_unanswered_payments_take_turns_with_waiting_ones(db_sessionmaker, two_at_a_time) -> None:
    db = db_sessionmaker
    adapter = FakeDisbursementAdapter()
    payment = queued_payments(db, *(new_graph(db, "fair") for _ in range(3)))
    for line_id in payment.line_ids[:2]:
        adapter.set_lookup_result(
            idempotency_key=intent_of(db, line_id).idempotency_key,
            result=ProviderLookup(status=ProviderLookupStatus.UNKNOWN),
        )
    execute(
        db,
        update(PayoutSubmissionIntent)
        .where(PayoutSubmissionIntent.id.in_(payment.intent_ids[:2]))
        .values(state="query_only"),
    )
    make_older(db, payment.intent_ids[:2], 2020)
    make_older(db, payment.intent_ids[2:], 2021)
    assert sweep(db, adapter) == swept(2, 2)
    assert adapter.calls == []
    assert sweep(db, adapter) == swept(2, 2)
    assert intent_of(db, payment.line_ids[2]).state == "resolved"
    assert len(adapter.calls) == 1


@pytest.mark.parametrize("failure", ["revoked_admin", "unexpected"])
def test_payments_that_cannot_go_do_not_hold_back_later_ones(
    db_sessionmaker, two_at_a_time, failure, caplog, monkeypatch
) -> None:
    db = db_sessionmaker
    # In-process migration fileConfig disables previously imported worker loggers.
    monkeypatch.setattr(disbursement_jobs.logger, "disabled", False)
    reported: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", reported.append)
    adapter = FakeDisbursementAdapter()
    stopped = [new_graph(db, "stopped") for _ in range(2)]
    denied = queued_payments(db, *stopped)
    ready = queued_payments(db, new_graph(db, "ready"))
    make_older(db, denied.intent_ids, 2020)
    make_older(db, ready.intent_ids, 2021)
    if failure == "revoked_admin":
        execute(db, update(User).where(User.id == stopped[0].admin.id).values(status="disabled"))
    else:
        send = disbursement_jobs.process_disbursement_intent_job

        async def fail_before_claim(ctx, intent_id):
            if intent_id in {str(item) for item in denied.intent_ids}:
                raise RuntimeError("private-provider-response-must-not-be-logged")
            return await send(ctx, intent_id)

        monkeypatch.setattr(disbursement_jobs, "process_disbursement_intent_job", fail_before_claim)

    first = sweep(db, adapter)
    assert adapter.calls == []
    second = sweep(db, adapter)
    assert len(adapter.calls) == 1
    assert intent_of(db, ready.line_ids[0]).state == "resolved"
    waiting = [intent_of(db, line_id) for line_id in denied.line_ids]
    assert all(intent.generation == 0 and intent.claim_token is None for intent in waiting)
    logged = sum("Payout submission processing failed" in r.message for r in caplog.records)
    if failure == "revoked_admin":
        # A payer who lost Finance: never-sent payments are voided, so the pay can be
        # sent by someone else (REQ-346 round 3).
        assert (first, second) == (swept(2, 2), swept(1, 1))
        assert {intent.state for intent in waiting} == {"cancelled"}
        assert (logged, reported) == (0, [])
        cancelled = fetch(db, AuditEvent, AuditEvent.action == "worker.payout_submission.cancelled")
        assert sorted(event.event_metadata["line_ids"][0] for event in cancelled) == sorted(
            str(line_id) for line_id in denied.line_ids
        )
        for event in cancelled:
            assert event.actor_user_id is None
            assert event.event_metadata["reason"] == "approval_lost"
            assert event.event_metadata["inactive_batch_authority_user_ids"] == [
                str(stopped[0].admin.id)
            ]
    else:
        assert (first, second) == (swept(2, 0, 2), swept(2, 1, 1))
        assert {intent.state for intent in waiting} == {"pending"}
        # REQ-377: each unexpected failure is also reported in full, once.
        assert logged == 3
        assert [type(exc) for exc in reported] == [RuntimeError] * 3
        failures = fetch(db, AuditEvent, AuditEvent.action == "worker.payout_submission.failed")
        assert {event.entity_id for event in failures} == {str(i) for i in denied.intent_ids}
        assert [event.event_metadata for event in failures] == [{"error_code": "RuntimeError"}] * 3
        assert all(event.actor_user_id is None for event in failures)
    assert "private-provider-response" not in caplog.text


def test_a_reference_already_used_stops_that_payment_and_is_never_sent_again(
    db_sessionmaker,
) -> None:
    db = db_sessionmaker
    reference = f"same-provider-reference-{uuid4().hex}"

    class DuplicateReferenceAdapter(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            self.calls.append((batch_id, instructions))
            return ProviderSubmission(
                provider_reference=f"provider-submission-{batch_id}",
                line_references={instructions[0].line_id: reference},
            )

        async def lookup_line(self, *, idempotency_key, instruction_fingerprint):
            return ProviderLookup(
                status=ProviderLookupStatus.FOUND,
                provider_submission_reference="provider-submission-duplicate",
                provider_transfer_reference=reference,
            )

    adapter = DuplicateReferenceAdapter()
    payment = queued_payments(
        db, new_graph(db, "first"), new_graph(db, "second"), amounts=["100.00", "101.00"]
    )
    first, second = payment.intent_ids
    assert [process(db, intent, adapter) for intent in (first, second, second)] == [
        "resolved",
        "query_only",
        "query_only",
    ]
    assert len(adapter.calls) == 2
    states = {line.id: line.status for line in lines(db)}
    assert [states[line_id] for line_id in payment.line_ids] == ["submitted", "reserved"]
    duplicate = "provider_transfer_reference_duplicate"
    assert outcomes_of(db, second) == [
        ("submit", "submitted", duplicate),
        ("query", "found", duplicate),
    ]
    [batch] = fetch(db, PayoutBatch)
    assert (batch.status, batch.total_amount) == ("submitted", Decimal("201.00"))
    assert {entry.status for entry in fetch(db, EarningsLedgerEntry)} == {"available"}


def _refusal(message: str) -> PaystackRejectedError:
    exc = PaystackRejectedError("Paystack rejected the request (400)")
    exc.provider_message = message
    return exc


def test_refused_payment_ends_after_the_provider_says_it_does_not_exist(db_sessionmaker) -> None:
    """REQ-353 A2/A4: refusal -> lookup 404 -> cancelled and voided, one alert,
    never submitted again (it used to loop submit -> 404 -> submit for ever)."""
    db = db_sessionmaker
    message = "Your balance is not enough to fulfil this request"

    class RefusingAdapter(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            self.calls.append((batch_id, instructions))
            raise _refusal(f"  {message}  ")

    adapter = RefusingAdapter()
    payment = queued_payments(db, new_graph(db, "refused"))
    assert [sweep(db, adapter)["selected"] for _ in range(5)] == [1, 1, 0, 0, 0]
    assert len(adapter.calls) == 1
    [line] = lines(db)
    intent = intent_of(db, line.id)
    assert (line.status, line.void_reason) == ("void", "provider_refused")
    assert (intent.state, intent.claim_token) == ("cancelled", None)
    assert [batch.status for batch in fetch(db, PayoutBatch)] == ["void"]
    assert outcomes_of(db, intent.id) == [
        ("submit", "unknown", "provider_refused"),
        ("query", "not_found", None),
    ]
    messages = {row.provider_message for row in fetch(db, PayoutSubmissionObservation)}
    assert messages == {message, None}
    [alert] = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "submission_blocked")
    assert (alert.batch_id, alert.line_id) == (payment.batch_id, line.id)
    assert alert.detail["message"] == message
    # A5: the pay is back where Pay can take it.
    [row] = in_session(db, payable_driver_rows)
    assert row["amount"] == Decimal("100.00")


def test_refusal_after_a_lost_submit_that_landed_resolves_and_never_voids(db_sessionmaker) -> None:
    """REQ-353 A4: timeout -> lookup 404 -> resubmit refused as a duplicate ->
    lookup finds the transfer -> resolved; the line is not voided."""
    db = db_sessionmaker

    class LateLandingAdapter(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            if not self.calls:
                self.calls.append((batch_id, instructions))
                raise TimeoutError("no answer")
            # The first transfer lands late: the resubmit is refused as a duplicate.
            await super().submit_batch(batch_id=batch_id, instructions=instructions)
            raise _refusal("Duplicate Transaction Reference")

    adapter = LateLandingAdapter()
    payment = queued_payments(db, new_graph(db, "late"))
    for _ in range(5):
        sweep(db, adapter)
    assert len(adapter.calls) == 2
    assert outcomes_of(db, payment.intent_ids[0]) == [
        ("submit", "unknown", "timeouterror"),
        ("query", "not_found", None),
        ("submit", "unknown", "provider_refused"),
        ("query", "found", None),
    ]
    assert intent_of(db, payment.line_ids[0]).state == "resolved"
    assert [line.status for line in lines(db)] == ["submitted"]
    assert fetch(db, PayoutAutomaticAlert) == []
