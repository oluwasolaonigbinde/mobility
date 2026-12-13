"""REQ-377: money jobs report unexpected errors in full, and only those."""

import asyncio
import json
import logging
from datetime import timedelta
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import pytest
from asyncpg.exceptions import LockNotAvailableError
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError

import app.jobs.disbursements as disbursement_jobs
import app.jobs.payment_gateway as payment_jobs
import app.services.billing.budget as budget
import app.services.unexpected_errors as unexpected_errors
from app.adapters.disbursement import DisabledDisbursementAdapter, FakeDisbursementAdapter
from app.adapters.disbursement.provider import DisbursementUnavailableError
from app.adapters.payments.paystack import PaystackOutcomeUnknownError, PaystackRejectedError
from app.core.errors import AppError
from app.core.observability import exception_diagnostic
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutLineReconciliationEvent,
    PayoutProviderEvent,
    PayoutSubmissionObservation,
)
from app.services.billing.gateway import PAYMENT_EVENT_MAX_ATTEMPTS
from app.services.disbursements import (
    PROVIDER_REFUSED,
    _submission_capabilities,
    process_payout_submission_intent,
)
from app.services.unexpected_errors import is_expected_outcome, report_unexpected
from tests.test_disbursement_worker import _prepare_batch
from tests.test_mny03a_earnings_release import build_graph
from tests.test_payout_reconciliation import _admins, _submitted_batch

SECRET = "synthetic-bank-detail-never-log"


def _app_error(code: str, status_code: int = 409, cause: Exception | None = None) -> AppError:
    error = AppError(code, "Refused", status_code=status_code)
    error.__cause__ = cause
    return error


def _disabled_provider_error() -> AppError:
    try:
        _submission_capabilities(DisabledDisbursementAdapter())
    except AppError as error:
        return error
    raise AssertionError("the disabled adapter must be refused")


@pytest.fixture
def captured(monkeypatch) -> list[Exception]:
    reported: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", reported.append)
    return reported


# --- the rule ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (RuntimeError("bug"), False),
        (ValueError("bug"), False),
        (TypeError("bug"), False),
        (DBAPIError("select 1", {}, RuntimeError("connection lost")), False),
        (DBAPIError("select 1", {}, LockNotAvailableError()), True),
        (PaystackOutcomeUnknownError("timeout"), True),
        (PaystackRejectedError("refused"), True),
        (DisbursementUnavailableError("not configured"), True),
        (_app_error("PAYOUT_BATCH_AUTHORITY_CHANGED", 409), True),
        (_app_error("PAYOUT_AUTOMATIC_ACTOR_INVALID", 503), False),
        (_app_error("PAYOUT_INSTRUCTION_CHANGED", 409), False),
        (_app_error("PAYOUT_BATCH_CHANGED", 409), False),
        (_app_error("PAYOUT_SUBMISSION_INTENT_CONFLICT", 409), False),
        (_app_error("PAYOUT_SUBMISSION_INTENT_MISSING", 409), False),
        (_app_error("DISBURSEMENT_PROVIDER_UNAVAILABLE", 503), True),
        (_app_error("DISBURSEMENT_POLL_FAILED", 502, PaystackOutcomeUnknownError("x")), True),
        (_app_error("DISBURSEMENT_POLL_FAILED", 502, ValueError("adapter bug")), False),
        (
            _app_error("DISBURSEMENT_PROVIDER_UNAVAILABLE", 503, DisbursementUnavailableError()),
            True,
        ),
    ],
)
def test_only_lock_contention_provider_answers_and_business_refusals_are_expected(
    error, expected
) -> None:
    assert is_expected_outcome(error) is expected


@pytest.mark.parametrize(
    "code",
    [
        "PAYOUT_INSTRUCTION_CHANGED",
        "PAYOUT_BATCH_CHANGED",
        "PAYOUT_SUBMISSION_INTENT_CONFLICT",
        "PAYOUT_SUBMISSION_INTENT_MISSING",
        "PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID",
        "PAYOUT_PROVIDER_EVIDENCE_MISMATCH",
        "PAYOUT_PROVIDER_EVENT_REPLAY_CONFLICT",
        "PAYOUT_LEDGER_FINALITY_CONFLICT",
        "PAYOUT_PROVIDER_OUTCOME_INVALID",
        "GATEWAY_CONFIRMATION_CONFLICT",
        "PAYMENT_CHECKOUT_BINDING_MISMATCH",
        "RECEIPT_IDENTITY_CONFLICT",
    ],
)
def test_records_that_disagree_are_reported_everywhere(code) -> None:
    error = _app_error(code, 422 if code == "PAYOUT_PROVIDER_OUTCOME_INVALID" else 409)

    assert not unexpected_errors.is_expected_outcome(error)
    # Even at a site that lists the code as one of its own refusals.
    assert not unexpected_errors.is_expected_outcome(error, expected_codes=frozenset({code}))


def test_a_site_that_keeps_only_the_class_name_expects_only_its_listed_codes() -> None:
    listed = frozenset({"PAYOUT_DESTINATION_INSTRUCTION_INVALID"})
    refused = _app_error("PAYOUT_DESTINATION_INSTRUCTION_INVALID", 409)
    undecryptable = _app_error("BANK_ACCOUNT_DECRYPTION_FAILED", 409)
    assert is_expected_outcome(refused, expected_codes=listed)
    assert not is_expected_outcome(undecryptable, expected_codes=listed)
    assert not is_expected_outcome(refused, expected_codes=frozenset())


def test_reporting_never_raises_and_skips_expected_outcomes(monkeypatch) -> None:
    calls: list[Exception] = []

    def broken_capture(exc: Exception) -> None:
        calls.append(exc)
        raise RuntimeError("telemetry is down")

    monkeypatch.setattr(unexpected_errors, "capture_exception", broken_capture)
    bug = RuntimeError("bug")
    report_unexpected(bug)
    report_unexpected(PaystackOutcomeUnknownError("timeout"))
    assert calls == [bug]


# --- jobs, with the database and services replaced ---------------------------


class FakeSession:
    def __init__(self, maker: "FakeSessionmaker") -> None:
        self.maker = maker

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args) -> None:
        return None

    async def commit(self) -> None:
        self.maker.commits += 1

    async def rollback(self) -> None:
        self.maker.rollbacks += 1

    async def scalars(self, _statement):
        return list(self.maker.ids)

    async def scalar(self, _statement):
        # The payment-event job's D209 stop check: failed tries of a stopped event, else None.
        return self.maker.stopped_after

    async def get(self, model, _key):
        return self.maker.rows.get(model)

    def begin_nested(self):
        return self


class FakeSessionmaker:
    def __init__(self, *, ids=(), rows=None, stopped_after=None) -> None:
        self.ids = ids
        self.rows = rows or {}
        self.stopped_after = stopped_after
        self.commits = 0
        self.rollbacks = 0

    def __call__(self) -> FakeSession:
        return FakeSession(self)


def _raising(error: Exception):
    async def raise_error(*_args, **_kwargs):
        raise error

    return raise_error


@pytest.mark.parametrize(
    ("error", "reported", "code"),
    [
        (RuntimeError(SECRET), True, "RuntimeError"),
        (_app_error("PAYOUT_AUTOMATIC_ACTOR_INVALID", 503), True, "PAYOUT_AUTOMATIC_ACTOR_INVALID"),
        (
            _app_error("PAYOUT_BATCH_AUTHORITY_CHANGED", 409),
            False,
            "PAYOUT_BATCH_AUTHORITY_CHANGED",
        ),
        (DBAPIError("select 1", {}, LockNotAvailableError()), False, "DBAPIError"),
        # Stored instructions no longer match what was frozen: a 409, but never routine.
        (_app_error("PAYOUT_INSTRUCTION_CHANGED", 409), True, "PAYOUT_INSTRUCTION_CHANGED"),
        (_app_error("PAYOUT_BATCH_CHANGED", 409), True, "PAYOUT_BATCH_CHANGED"),
        # A payment's sending record disagrees with its frozen line, or is missing.
        (
            _app_error("PAYOUT_SUBMISSION_INTENT_CONFLICT", 409),
            True,
            "PAYOUT_SUBMISSION_INTENT_CONFLICT",
        ),
        (
            _app_error("PAYOUT_SUBMISSION_INTENT_MISSING", 409),
            True,
            "PAYOUT_SUBMISSION_INTENT_MISSING",
        ),
        (
            _app_error("PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID", 409),
            True,
            "PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID",
        ),
        # The real refusal when no payout provider is switched on, every sweep.
        (_disabled_provider_error(), False, "DISBURSEMENT_PROVIDER_UNAVAILABLE"),
    ],
)
def test_intent_sweep_reports_after_the_audit_row_and_keeps_counting(
    monkeypatch, captured, error, reported, code
) -> None:
    intent_ids = [uuid4(), uuid4()]
    audits: list[dict] = []

    async def due(_session, *, settings):
        return intent_ids

    async def audit(_session, **values):
        audits.append(values)

    monkeypatch.setattr(disbursement_jobs, "find_due_payout_submission_intent_ids", due)
    monkeypatch.setattr(disbursement_jobs, "process_payout_submission_intent", _raising(error))
    monkeypatch.setattr(disbursement_jobs, "create_audit_event", audit)
    maker = FakeSessionmaker()

    result = asyncio.run(
        disbursement_jobs.sweep_disbursement_intents(
            {"sessionmaker": maker, "settings": SimpleNamespace()}
        )
    )

    assert result == {"selected": 2, "processed": 0, "failed": 2}
    assert [item["metadata"] for item in audits] == [{"error_code": code}] * 2
    assert maker.commits == 2
    assert captured == ([error, error] if reported else [])


class _CommitFailsOnceSession(FakeSession):
    def __init__(self, maker: "FakeSessionmaker", error: Exception) -> None:
        super().__init__(maker)
        self.error = error

    async def commit(self) -> None:
        await super().commit()
        if self.maker.commits == 1:
            raise self.error


class _AuditCommitFailsOnce(FakeSessionmaker):
    def __init__(self, error: Exception) -> None:
        super().__init__()
        self.error = error

    def __call__(self) -> FakeSession:
        return _CommitFailsOnceSession(self, self.error)


@pytest.mark.parametrize(
    ("failing_step", "audit_error", "audit_reported", "audit_code"),
    [
        ("write", RuntimeError(f"audit {SECRET}"), True, "RuntimeError"),
        ("commit", RuntimeError(f"commit {SECRET}"), True, "RuntimeError"),
        # Lock contention is routine: logged, never sent to Sentry.
        ("write", DBAPIError("insert", {}, LockNotAvailableError()), False, "DBAPIError"),
    ],
)
def test_intent_sweep_carries_on_when_one_audit_row_cannot_be_written(
    monkeypatch, captured, caplog, failing_step, audit_error, audit_reported, audit_code
) -> None:
    # A migration run earlier in the same process disables module loggers.
    monkeypatch.setattr(disbursement_jobs.logger, "disabled", False)
    caplog.set_level(logging.WARNING, logger=disbursement_jobs.logger.name)
    error = RuntimeError(SECRET)
    first, second = uuid4(), uuid4()
    processed: list = []
    audits: list[dict] = []

    async def due(_session, *, settings):
        return [first, second]

    async def process(_sessionmaker, *, intent_id, adapter, settings):
        processed.append(intent_id)
        if intent_id == first:
            raise error
        return "submitted"

    async def audit(_session, **values):
        audits.append(values)
        if failing_step == "write":
            raise audit_error

    monkeypatch.setattr(disbursement_jobs, "find_due_payout_submission_intent_ids", due)
    monkeypatch.setattr(disbursement_jobs, "process_payout_submission_intent", process)
    monkeypatch.setattr(disbursement_jobs, "create_audit_event", audit)
    maker = _AuditCommitFailsOnce(audit_error) if failing_step == "commit" else FakeSessionmaker()

    with caplog.at_level(logging.WARNING, logger=disbursement_jobs.logger.name):
        result = asyncio.run(
            disbursement_jobs.sweep_disbursement_intents(
                {"sessionmaker": maker, "settings": SimpleNamespace()}
            )
        )

    # The intent after the failed audit row is still processed.
    assert processed == [first, second]
    assert result == {"selected": 2, "processed": 1, "failed": 1}
    assert [item["entity_id"] for item in audits] == [str(first)]
    # Neither error is lost: the payout failure always, the audit failure unless routine.
    assert captured == ([audit_error, error] if audit_reported else [error])
    warnings = [
        (getattr(record, "intent_id", None), getattr(record, "error_code", None))
        for record in caplog.records
        if record.message == "Payout submission audit row could not be written"
    ]
    assert warnings == [(str(first), audit_code)]
    assert SECRET not in caplog.text


@pytest.mark.parametrize(
    ("error", "reported", "code"),
    [
        (RuntimeError(SECRET), True, "RuntimeError"),
        (
            _app_error("PAYOUT_PROVIDER_LINE_NOT_FOUND", 404),
            False,
            "PAYOUT_PROVIDER_LINE_NOT_FOUND",
        ),
        # The verified transfer disagrees with the frozen payment or the ledger.
        (
            _app_error("PAYOUT_PROVIDER_EVIDENCE_MISMATCH", 409),
            True,
            "PAYOUT_PROVIDER_EVIDENCE_MISMATCH",
        ),
        (
            _app_error("PAYOUT_LEDGER_FINALITY_CONFLICT", 409),
            True,
            "PAYOUT_LEDGER_FINALITY_CONFLICT",
        ),
    ],
)
def test_payout_event_job_records_the_failure_then_reports_and_reraises(
    monkeypatch, captured, error, reported, code
) -> None:
    recorded: list[str] = []

    async def record(_session, *, event_id, error_code):
        recorded.append(error_code)

    monkeypatch.setattr(disbursement_jobs, "process_payout_provider_event", _raising(error))
    monkeypatch.setattr(disbursement_jobs, "record_payout_provider_event_failure", record)
    maker = FakeSessionmaker(ids=[uuid4()])
    ctx = {"sessionmaker": maker}

    with pytest.raises(type(error)) as raised:
        asyncio.run(disbursement_jobs.process_payout_provider_event_job(ctx, str(uuid4())))
    assert raised.value is error
    assert recorded == [code]
    assert captured == ([error] if reported else [])

    # The sweep only counts: the job it calls has already reported.
    captured.clear()
    result = asyncio.run(disbursement_jobs.sweep_payout_provider_events(ctx))
    assert result == {"selected": 1, "processed": 0, "failed": 1}
    assert captured == ([error] if reported else [])


def test_payout_event_job_reports_both_errors_when_the_failure_row_cannot_be_written(
    monkeypatch, captured
) -> None:
    original = _app_error("PAYOUT_PROVIDER_LINE_NOT_FOUND", 404)
    recovery = RuntimeError("failure row could not be written")
    monkeypatch.setattr(disbursement_jobs, "process_payout_provider_event", _raising(original))
    monkeypatch.setattr(
        disbursement_jobs, "record_payout_provider_event_failure", _raising(recovery)
    )
    ctx = {"sessionmaker": FakeSessionmaker(ids=[uuid4()])}

    with pytest.raises(RuntimeError) as raised:
        asyncio.run(disbursement_jobs.process_payout_provider_event_job(ctx, str(uuid4())))
    assert raised.value is recovery
    # The business refusal is expected; the write failure is not.
    assert captured == [recovery]

    captured.clear()
    result = asyncio.run(disbursement_jobs.sweep_payout_provider_events(ctx))
    assert result == {"selected": 1, "processed": 0, "failed": 1}
    assert captured == [recovery]


@pytest.mark.parametrize(
    ("error", "reported"),
    [
        (TypeError(SECRET), True),
        (PaystackOutcomeUnknownError("Paystack transfer is not final"), False),
        (DisbursementUnavailableError("not configured"), False),
    ],
)
def test_failure_reason_lookup_reports_only_unexpected_errors(captured, error, reported) -> None:
    class Polling(FakeDisbursementAdapter):
        async def poll_line(self, *, provider_transfer_reference):
            raise error

    rows = {
        PayoutProviderEvent: SimpleNamespace(
            provider_transfer_reference="TRF_reason",
            provider_event_id="e",
            evidence_fingerprint="f",
        ),
        PayoutLineReconciliationEvent: SimpleNamespace(
            id=uuid4(), outcome="failed", failure_reason=None
        ),
    }
    maker = FakeSessionmaker(rows=rows)

    asyncio.run(
        disbursement_jobs._fill_failure_reason(
            {"sessionmaker": maker, "disbursement_adapter": Polling()},
            event_id=uuid4(),
            attempt=cast(Any, SimpleNamespace(reconciliation_event_id=uuid4())),
        )
    )

    assert maker.commits == 0
    assert captured == ([error] if reported else [])


@pytest.mark.parametrize(
    ("error", "attempt_code", "reported", "reraised"),
    [
        (RuntimeError(SECRET), "RuntimeError", True, True),
        (
            _app_error("PAYMENT_EVENT_TERMS_MISMATCH", 409),
            "PAYMENT_EVENT_TERMS_MISMATCH",
            False,
            False,
        ),
        (_app_error("PAYMENT_CAMPAIGN_NOT_FOUND", 404), "PAYMENT_CAMPAIGN_NOT_FOUND", False, True),
        # A verified payment at odds with its checkout or receipt: reported, and
        # the retry rule stays what it was (the checkout mismatch is permanent).
        (
            _app_error("PAYMENT_CHECKOUT_BINDING_MISMATCH", 409),
            "PAYMENT_CHECKOUT_BINDING_MISMATCH",
            True,
            False,
        ),
        (
            _app_error("GATEWAY_CONFIRMATION_CONFLICT", 409),
            "GATEWAY_CONFIRMATION_CONFLICT",
            True,
            True,
        ),
        (_app_error("RECEIPT_IDENTITY_CONFLICT", 409), "RECEIPT_IDENTITY_CONFLICT", True, True),
    ],
)
def test_payment_event_job_records_the_failure_then_reports(
    monkeypatch, captured, error, attempt_code, reported, reraised
) -> None:
    recorded: list[str] = []

    async def record(_session, *, event_id, error_code):
        recorded.append(error_code)
        return SimpleNamespace(outcome="failed", error_code=error_code, attempt_number=1)

    monkeypatch.setattr(payment_jobs, "process_payment_gateway_event", _raising(error))
    monkeypatch.setattr(payment_jobs, "record_payment_gateway_failure", record)
    maker = FakeSessionmaker(ids=[uuid4()])
    ctx = {"sessionmaker": maker}

    if reraised:
        with pytest.raises(type(error)) as raised:
            asyncio.run(payment_jobs.process_payment_gateway_event_job(ctx, str(uuid4())))
        assert raised.value is error
    else:
        result = asyncio.run(payment_jobs.process_payment_gateway_event_job(ctx, str(uuid4())))
        assert result["outcome"] == "failed"
    assert recorded == [attempt_code]
    assert captured == ([error] if reported else [])

    captured.clear()
    result = asyncio.run(payment_jobs.sweep_payment_gateway_events(ctx))
    assert result == {
        "selected": 1,
        "processed": 0 if reraised else 1,
        "failed": 1 if reraised else 0,
    }
    assert captured == ([error] if reported else [])


def test_payment_event_job_reports_both_errors_when_the_failure_row_cannot_be_written(
    monkeypatch, captured
) -> None:
    original = RuntimeError("processing bug")
    recovery = RuntimeError("failure row could not be written")
    monkeypatch.setattr(payment_jobs, "process_payment_gateway_event", _raising(original))
    monkeypatch.setattr(payment_jobs, "record_payment_gateway_failure", _raising(recovery))

    with pytest.raises(RuntimeError) as raised:
        asyncio.run(
            payment_jobs.process_payment_gateway_event_job(
                {"sessionmaker": FakeSessionmaker()}, str(uuid4())
            )
        )
    assert raised.value is recovery
    assert captured == [original, recovery]


def test_payment_event_job_stops_retrying_at_the_cap(monkeypatch, captured) -> None:
    error = RuntimeError("still broken")
    recorded: list[str] = []

    async def record(_session, *, event_id, error_code):
        recorded.append(error_code)
        return SimpleNamespace(
            outcome="failed", error_code=error_code, attempt_number=PAYMENT_EVENT_MAX_ATTEMPTS
        )

    monkeypatch.setattr(payment_jobs, "process_payment_gateway_event", _raising(error))
    monkeypatch.setattr(payment_jobs, "record_payment_gateway_failure", record)

    # The 20th failed try is recorded and reported, but not raised for another retry.
    result = asyncio.run(
        payment_jobs.process_payment_gateway_event_job(
            {"sessionmaker": FakeSessionmaker()}, str(uuid4())
        )
    )
    assert (result["outcome"], result["attempt_number"]) == ("failed", PAYMENT_EVENT_MAX_ATTEMPTS)
    assert recorded == ["RuntimeError"] and captured == [error]

    # A stopped event is not processed again: no attempt, no report.
    recorded.clear()
    captured.clear()
    event_id = str(uuid4())
    result = asyncio.run(
        payment_jobs.process_payment_gateway_event_job(
            {"sessionmaker": FakeSessionmaker(stopped_after=PAYMENT_EVENT_MAX_ATTEMPTS)}, event_id
        )
    )
    assert result == {
        "event_id": event_id,
        "outcome": "stopped",
        "attempt_number": PAYMENT_EVENT_MAX_ATTEMPTS,
    }
    assert recorded == [] and captured == []


def _budget_sweep(monkeypatch, error: Exception):
    failing, healthy = uuid4(), uuid4()
    check = SimpleNamespace(campaign_id=healthy)

    async def enforce(_session, *, campaign_id):
        if campaign_id == failing:
            raise error
        return check

    monkeypatch.setattr(budget, "enforce_campaign_budget", enforce)
    monkeypatch.setattr(budget.logger, "disabled", False)
    maker = FakeSessionmaker(ids=[failing, healthy])
    checks = asyncio.run(budget.sweep_campaign_budgets(maker))
    # The failed campaign is rolled back; only the checked one is committed.
    assert (maker.commits, maker.rollbacks) == (1, 1)
    return checks, check


def test_budget_sweep_reports_a_failed_campaign_and_checks_the_rest(
    monkeypatch, captured, caplog
) -> None:
    error = RuntimeError(SECRET)
    with caplog.at_level(logging.WARNING, logger=budget.logger.name):
        checks, check = _budget_sweep(monkeypatch, error)

    assert checks == [check]
    assert captured == [error]
    records = [r for r in caplog.records if r.message == "budget_campaign_check_failed"]
    assert [(r.levelno, r.error_code) for r in records] == [(logging.WARNING, "RuntimeError")]
    assert SECRET not in caplog.text


def test_budget_failure_is_one_sentry_event_with_frames_and_no_message(monkeypatch) -> None:
    import sentry_sdk
    from sentry_sdk.transport import Transport

    from app.core.observability import _before_breadcrumb, _before_send

    class MemoryTransport(Transport):
        def __init__(self) -> None:
            super().__init__()
            self.events: list[Any] = []

        def capture_envelope(self, envelope) -> None:
            event = envelope.get_event()
            if event is not None:
                self.events.append(event)

    transport = MemoryTransport()
    client = sentry_sdk.Client(
        dsn="https://public@example.invalid/1",
        transport=transport,
        traces_sample_rate=0.0,
        send_default_pii=False,
        include_local_variables=False,
        before_send=cast(Any, _before_send),
        before_breadcrumb=cast(Any, _before_breadcrumb),
    )
    with sentry_sdk.isolation_scope() as scope:
        scope.set_client(client)
        _budget_sweep(monkeypatch, RuntimeError(SECRET))
        client.flush()

    assert len(transport.events) == 1
    exported = json.dumps(transport.events)
    assert SECRET not in exported
    (exception,) = transport.events[0]["exception"]["values"]
    assert exception["type"] == "RuntimeError"
    assert any(
        frame["function"] == "sweep_campaign_budgets" for frame in exception["stacktrace"]["frames"]
    )


# --- the payout submission path and the hourly check, on the real database ---


def _observations(sessionmaker, intent_id):
    async def read():
        async with sessionmaker() as session:
            return [
                (row.outcome, row.error_code)
                for row in await session.scalars(
                    select(PayoutSubmissionObservation)
                    .where(PayoutSubmissionObservation.intent_id == intent_id)
                    .order_by(PayoutSubmissionObservation.generation)
                )
            ]

    return read()


@pytest.mark.parametrize(
    ("make_error", "reported", "error_code"),
    [
        (lambda: RuntimeError(SECRET), True, "runtimeerror"),
        (lambda: _app_error("BANK_ACCOUNT_DECRYPTION_FAILED", 409), True, "apperror"),
        (
            lambda: _app_error("PAYOUT_DESTINATION_INSTRUCTION_INVALID", 409),
            False,
            PROVIDER_REFUSED,
        ),
        (
            lambda: PaystackRejectedError("refused", provider_message="Closed"),
            False,
            PROVIDER_REFUSED,
        ),
        (lambda: PaystackOutcomeUnknownError("timeout"), False, "paystackoutcomeunknownerror"),
    ],
    ids=["bug", "undecryptable", "refused-destination", "provider-refused", "provider-timeout"],
)
def test_submit_failure_keeps_its_observation_and_reports_only_the_unexpected(
    db_sessionmaker, captured, make_error, reported, error_code
) -> None:
    graph = build_graph(db_sessionmaker, f"report-submit-{uuid4().hex[:8]}")
    error = make_error()

    class FailingSubmit(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            raise error

    adapter = FailingSubmit()

    async def exercise():
        _, _, intent_ids = await _prepare_batch(db_sessionmaker, graph, adapter)
        await process_payout_submission_intent(
            db_sessionmaker, intent_id=intent_ids[0], adapter=adapter
        )
        return await _observations(db_sessionmaker, intent_ids[0])

    assert asyncio.run(exercise()) == [("unknown", error_code)]
    assert captured == ([error] if reported else [])


@pytest.mark.parametrize(
    ("make_error", "reported", "error_code"),
    [
        (lambda: RuntimeError(SECRET), True, "runtimeerror"),
        (lambda: _app_error("PAYOUT_DESTINATION_INSTRUCTION_INVALID", 409), True, "apperror"),
        (lambda: PaystackOutcomeUnknownError("timeout"), False, "paystackoutcomeunknownerror"),
    ],
    ids=["bug", "app-error", "provider-timeout"],
)
def test_lookup_failure_keeps_its_observation_and_reports_only_the_unexpected(
    db_sessionmaker, captured, make_error, reported, error_code
) -> None:
    graph = build_graph(db_sessionmaker, f"report-lookup-{uuid4().hex[:8]}")
    error = make_error()

    class LostSubmitThenFailingLookup(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            raise PaystackOutcomeUnknownError("timeout")

        async def lookup_line(self, *, idempotency_key, instruction_fingerprint):
            raise error

    adapter = LostSubmitThenFailingLookup()

    async def exercise():
        _, _, intent_ids = await _prepare_batch(db_sessionmaker, graph, adapter)
        states = [
            await process_payout_submission_intent(
                db_sessionmaker, intent_id=intent_ids[0], adapter=adapter
            )
            for _ in range(2)
        ]
        return states, await _observations(db_sessionmaker, intent_ids[0])

    states, observations = asyncio.run(exercise())
    assert states == ["query_only", "query_only"]
    assert observations == [("unknown", "paystackoutcomeunknownerror"), ("unknown", error_code)]
    assert captured == ([error] if reported else [])


@pytest.mark.parametrize(
    ("make_error", "reported"),
    [
        (lambda: ValueError(SECRET), True),
        (lambda: TypeError(SECRET), True),
        (lambda: PaystackOutcomeUnknownError("Paystack transfer is not final"), False),
    ],
    ids=["adapter-bug-wrapped-as-poll-failed", "adapter-bug-unwrapped", "still-sending"],
)
def test_hourly_stuck_check_reports_adapter_bugs_but_not_a_payment_still_sending(
    db_sessionmaker, captured, make_error, reported
) -> None:
    graph = build_graph(db_sessionmaker, f"report-stuck-{uuid4().hex[:8]}")
    checker, _ = _admins(db_sessionmaker, "report-stuck")
    error = make_error()

    class FailingPoll(FakeDisbursementAdapter):
        async def poll_line(self, *, provider_transfer_reference):
            raise error

    adapter = FailingPoll()

    async def exercise():
        async with db_sessionmaker() as session:
            batch, lines, _ = await _submitted_batch(session, graph, checker, adapter)
            batch_id, line_id = batch.id, lines[0].id
            await session.commit()
        async with db_sessionmaker() as session:
            stored = await session.get(PayoutBatch, batch_id)
            stored.approved_at = stored.approved_at - timedelta(hours=1, minutes=1)
            await session.commit()
        result = await disbursement_jobs.sweep_stuck_payout_lines(
            {"sessionmaker": db_sessionmaker, "disbursement_adapter": adapter}
        )
        async with db_sessionmaker() as session:
            return result, (await session.get(PayoutBatchLine, line_id)).status

    result, status = asyncio.run(exercise())
    assert result == {"selected": 1, "checked": 0, "unchanged": 1}
    assert status == "submitted"
    assert captured == ([error] if reported else [])
    if reported:
        # A ValueError reaches the job wrapped as DISBURSEMENT_POLL_FAILED; the
        # report is the adapter's own error, so the log keeps the adapter frame.
        frames = exception_diagnostic(captured[0])["frames"]
        assert any(frame["function"] == "poll_line" for frame in frames)
