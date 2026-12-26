"""The last check before a payment is handed over: it sees everything that changed since
Pay, and once something may have been sent only the provider's answer counts."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from database_guards import lift_guards
from payout_fixtures import (
    TRIP_START,
    add_flag,
    clean_graph,
    copy_trips,
    deduct,
    execute,
    expire_claims,
    fetch,
    in_session,
    intent_of,
    lines,
    pay,
    queued_payments,
    raise_flag,
)
from sqlalchemy import update
from test_mny03a_earnings_release import build_graph, seed_assessment_authority

from app.adapters.disbursement import (
    DisbursementInstruction,
    FakeDisbursementAdapter,
    ProviderLookup,
    ProviderLookupStatus,
)
from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutSubmissionAttempt,
    PayoutSubmissionIntent,
)
from app.models.fraud_assessment import FraudAssessment
from app.models.payout import EarningsLedgerEntry
from app.models.route_replay import RouteReplaySignature
from app.models.trip_analytics import FraudFlag, TripAnalytics
from app.models.user import User
from app.services import disbursements
from app.services.disbursements import (
    claim_payout_submission_intent,
    process_payout_submission_intent,
)
from app.services.fraud_holds import lock_fraud_hold_scope, resolve_fraud_flag

ROLES = ("created_by_user_id", "approved_by_user_id", "requested_by_user_id")


@pytest.fixture
def db(postgis_db_sessionmaker):
    return postgis_db_sessionmaker


def new_graph(db, tag):
    return build_graph(db, f"r21-{tag}-{uuid4().hex[:8]}")


def process(db, intent_id, adapter) -> str:
    return asyncio.run(process_payout_submission_intent(db, intent_id=intent_id, adapter=adapter))


def claim(db, intent_id, adapter):
    return asyncio.run(claim_payout_submission_intent(db, intent_id=intent_id, adapter=adapter))


def attempts(db, intent_id) -> list[str]:
    rows = fetch(db, PayoutSubmissionAttempt, PayoutSubmissionAttempt.intent_id == intent_id)
    return [row.action for row in sorted(rows, key=lambda row: row.generation)]


def assert_voided(db, line_id, reason) -> None:
    [line] = fetch(db, PayoutBatchLine, PayoutBatchLine.id == line_id)
    assert (line.status, line.void_reason, line.reservation_active) == ("void", reason, False)
    intent = intent_of(db, line_id)
    assert (intent.state, intent.generation) == ("cancelled", 0)


# --- what changed since Pay -----------------------------------------------------------


@pytest.mark.parametrize("change", ["hold", "assessment"])
def test_a_change_committed_while_the_send_waits_for_the_trip_is_seen(db, change) -> None:
    graph = new_graph(db, "wait")
    payment = queued_payments(db, graph)
    adapter = FakeDisbursementAdapter()

    async def exercise():
        async with db() as holder:
            await lock_fraud_hold_scope(holder, graph.trip.id)
            worker = asyncio.create_task(
                process_payout_submission_intent(
                    db, intent_id=payment.intent_ids[0], adapter=adapter
                )
            )
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(worker), timeout=1)
            if change == "assessment":
                await holder.execute(update(FraudAssessment).values(inputs_fingerprint="e" * 64))
            else:
                await raise_flag(holder, graph.trip)
            await holder.commit()
        return await asyncio.wait_for(worker, 30)

    assert asyncio.run(exercise()) == "skipped"
    assert adapter.calls == []
    assert_voided(db, payment.line_ids[0], "trip_changed")
    assert {entry.status for entry in fetch(db, EarningsLedgerEntry)} == {"available"}


@pytest.mark.parametrize("cause", ["stale_check", "correction"])
def test_one_drivers_problem_stops_that_payment_only(db, cause) -> None:
    graphs = [new_graph(db, "one") for _ in range(3)]
    payment = queued_payments(db, *graphs)
    if cause == "correction":
        deduct(db, graphs[1], "20.00")
    else:
        execute(
            db,
            update(FraudAssessment)
            .where(FraudAssessment.trip_session_id == graphs[1].trip.id)
            .values(inputs_fingerprint="f" * 64),
        )
    adapter = FakeDisbursementAdapter()
    outcomes = [process(db, intent_id, adapter) for intent_id in payment.intent_ids]
    assert outcomes == ["resolved", "skipped", "resolved"]
    assert_voided(db, payment.line_ids[1], "trip_changed")
    assert [call[1][0].line_id for call in adapter.calls] == [
        str(payment.line_ids[0]),
        str(payment.line_ids[2]),
    ]


def test_a_send_locks_its_trips_in_one_order(db, settings, monkeypatch) -> None:
    """While the first trip is taken the second is still free, whatever order the pay
    was worked out in."""
    graph = clean_graph(db, settings, f"order-{uuid4().hex[:6]}")
    copy_trips(db, graph, [TRIP_START + timedelta(days=1)])
    pay(db, graph)
    [line] = lines(db)
    low, high = sorted(line.paid, key=str)
    waiting = asyncio.Event()
    lock_scopes = disbursements.lock_fraud_hold_scopes

    async def observed(session, trip_ids):
        waiting.set()
        return await lock_scopes(session, trip_ids)

    monkeypatch.setattr(disbursements, "lock_fraud_hold_scopes", observed)

    async def exercise():
        async with db() as blocker:
            await lock_fraud_hold_scope(blocker, low)
            sending = asyncio.create_task(
                claim_payout_submission_intent(
                    db,
                    intent_id=intent_id,
                    adapter=FakeDisbursementAdapter(),
                    settings=settings,
                )
            )
            await asyncio.wait_for(waiting.wait(), timeout=10)
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(sending), timeout=0.5)
            async with db() as probe:
                await asyncio.wait_for(lock_fraud_hold_scope(probe, high), timeout=5)
            await blocker.commit()
        return await asyncio.wait_for(sending, timeout=30)

    intent_id = intent_of(db, line.id).id
    assert asyncio.run(exercise()) is not None


@pytest.mark.parametrize(
    "model,values",
    [
        (FraudAssessment, {"formula_version": "fraud_assessment_stale"}),
        (TripAnalytics, {"formula_version": "route_analytics_stale"}),
        (RouteReplaySignature, {"detector_version": "route_replay_stale"}),
        (RouteReplaySignature, {"detector_config_fingerprint": "c" * 64}),
        (EarningsLedgerEntry, {"status": "pending"}),
        (FraudFlag, {}),
    ],
)
def test_any_drift_since_pay_voids_an_unsent_payment(db, model, values) -> None:
    graph = new_graph(db, "drift")
    payment = queued_payments(db, graph)
    if values:
        execute(db, update(model).values(**values))
    else:  # A flag raised and dismissed since: the check that passed is out of date.
        flag = add_flag(db, graph, flag_status="open")
        execute(db, update(FraudFlag).values(detected_at=graph.analytics.computed_at))
        in_session(
            db,
            lambda session: resolve_fraud_flag(
                session,
                flag_id=flag.id,
                actor_user_id=graph.admin.id,
                outcome="dismissed",
                resolution_note="Dismissed after Pay.",
                now=datetime.now(UTC),
            ),
        )
    adapter = FakeDisbursementAdapter()
    assert process(db, payment.intent_ids[0], adapter) == "skipped"
    assert adapter.calls == []
    assert_voided(db, payment.line_ids[0], "trip_changed")


# --- who approved it ------------------------------------------------------------------


def separate_people(db, payment) -> dict:
    """Give the payment's three staff roles to three Finance logins. Pay writes one
    person into all of them; the last check asks about each."""

    async def go(session):
        batch = await session.get(PayoutBatch, payment.batch_id)
        payer = await session.get(User, batch.created_by_user_id)
        people = {}
        for role in ROLES:
            user = User(
                email=f"{role}-{uuid4().hex}@example.com",
                password_hash=payer.password_hash,
                full_name=role,
                role="admin",
                staff_departments=["finance"],
                status="active",
            )
            session.add(user)
            await session.flush()
            people[role] = user.id
        await session.execute(
            update(PayoutBatch).values({role: people[role] for role in ROLES[:2]})
        )
        await lift_guards(session, PayoutSubmissionIntent)
        await session.execute(
            update(PayoutSubmissionIntent).values(requested_by_user_id=people[ROLES[2]])
        )
        return people

    return in_session(db, go)


def lose_finance(db, user_id, **change) -> None:
    execute(
        db, update(User).where(User.id == user_id).values(**(change or {"status": "suspended"}))
    )


@pytest.mark.parametrize("role", ROLES)
@pytest.mark.parametrize("change", [{"status": "suspended"}, {"staff_departments": ["operations"]}])
def test_an_unsent_payment_is_voided_when_someone_behind_it_leaves_finance(
    db, role, change
) -> None:
    """REQ-346 R7, round 3 A13(3): a current Finance login can pay the driver again."""
    payment = queued_payments(db, new_graph(db, "left"))
    lose_finance(db, separate_people(db, payment)[role], **change)
    adapter = FakeDisbursementAdapter()
    assert process(db, payment.intent_ids[0], adapter) == "skipped"
    assert adapter.calls == []
    assert_voided(db, payment.line_ids[0], "approval_lost")


# --- once it may have been sent ---------------------------------------------------------


class LookupCountingAdapter(FakeDisbursementAdapter):
    lookup_calls = 0

    async def lookup_line(self, **kwargs):
        self.lookup_calls += 1
        return await super().lookup_line(**kwargs)


class LostAnswerAdapter(LookupCountingAdapter):
    async def submit_batch(self, **kwargs):
        await super().submit_batch(**kwargs)
        raise TimeoutError("provider accepted the transfer but the response was lost")


@pytest.mark.parametrize("role", ROLES)
def test_a_lost_answer_is_looked_up_whoever_left_finance(db, role) -> None:
    payment = queued_payments(db, new_graph(db, "lookup"))
    people = separate_people(db, payment)
    [intent_id] = payment.intent_ids
    adapter = LookupCountingAdapter()
    claimed = claim(db, intent_id, adapter)
    assert claimed.action == "submit"
    # The provider makes the transfer, then the worker dies before recording it.
    asyncio.run(
        adapter.submit_batch(
            batch_id=str(claimed.batch_id),
            instructions=(
                DisbursementInstruction(
                    line_id=str(claimed.line_id),
                    idempotency_key=claimed.idempotency_key,
                    instruction=claimed.instruction,
                    instruction_fingerprint=claimed.instruction_fingerprint,
                ),
            ),
        )
    )
    expire_claims(db)
    lose_finance(db, people[role])
    assert process(db, intent_id, adapter) == "resolved"
    [line] = fetch(db, PayoutBatchLine)
    assert (line.status, line.provider_transfer_reference) == ("submitted", f"fake-line-{line.id}")
    assert (len(adapter.calls), adapter.lookup_calls) == (1, 1)
    audits = fetch(db, AuditEvent, AuditEvent.action == "worker.payout_submission.authorized")
    [lookup] = [row for row in audits if row.event_metadata["claim_action"] == "query"]
    assert lookup.event_metadata["inactive_batch_authority_user_ids"] == [str(people[role])]


def test_a_payment_not_found_at_the_provider_is_not_resent_for_someone_who_left(db) -> None:
    payment = queued_payments(db, new_graph(db, "notfound"))
    people = separate_people(db, payment)
    [intent_id] = payment.intent_ids
    adapter = LookupCountingAdapter()
    assert claim(db, intent_id, adapter).action == "submit"
    # The worker dies before calling the provider at all.
    expire_claims(db)
    lose_finance(db, people["created_by_user_id"])
    assert process(db, intent_id, adapter) == "pending"
    with pytest.raises(AppError) as blocked:
        process(db, intent_id, adapter)
    assert blocked.value.code == "FORBIDDEN_ROLE"
    assert attempts(db, intent_id) == ["submit", "query"]
    assert (adapter.calls, adapter.lookup_calls) == ([], 1)


def test_an_unknown_answer_is_looked_up_after_the_approver_left(db) -> None:
    payment = queued_payments(db, new_graph(db, "unknown"))
    people = separate_people(db, payment)
    adapter = LostAnswerAdapter()
    assert process(db, payment.intent_ids[0], adapter) == "query_only"
    lose_finance(db, people["approved_by_user_id"])
    assert process(db, payment.intent_ids[0], adapter) == "resolved"
    assert (len(adapter.calls), adapter.lookup_calls) == (1, 1)


def test_a_tried_payment_is_looked_up_despite_a_hold_but_not_sent_again(db) -> None:
    graph = new_graph(db, "renew")
    payment = queued_payments(db, graph)
    [intent_id] = payment.intent_ids

    class NotFoundAdapter(LookupCountingAdapter):
        async def lookup_line(self, **kwargs):
            await super().lookup_line(**kwargs)
            return ProviderLookup(status=ProviderLookupStatus.NOT_FOUND)

    adapter = NotFoundAdapter()
    assert claim(db, intent_id, adapter).action == "submit"
    expire_claims(db)
    add_flag(db, graph, flag_status="open")
    assert process(db, intent_id, adapter) == "pending"
    with pytest.raises(AppError) as blocked:
        process(db, intent_id, adapter)
    assert blocked.value.code == "PAYOUT_ENTRY_HELD"
    assert (adapter.calls, adapter.lookup_calls) == ([], 1)
    assert [line.status for line in lines(db)] == ["reserved"]


# --- the record of the check ------------------------------------------------------------


def test_a_clean_send_records_everything_it_checked(db, settings) -> None:
    graph = new_graph(db, "audit")
    assessment_id = seed_assessment_authority(db, graph, settings)
    payment = queued_payments(db, graph)
    assert process(db, payment.intent_ids[0], FakeDisbursementAdapter()) == "resolved"
    [attempt] = fetch(db, PayoutSubmissionAttempt)
    [event] = fetch(db, AuditEvent, AuditEvent.action == "worker.payout_submission.authorized")
    facts = event.event_metadata
    assert event.entity_id == str(payment.intent_ids[0])
    assert (facts["batch_id"], facts["line_id"]) == (
        str(payment.batch_id),
        str(payment.line_ids[0]),
    )
    assert facts["claim_generation"] == attempt.generation
    assert "claim_token" not in facts and str(attempt.claim_token) not in json.dumps(facts)
    assert facts["claim_expires_at"] and facts["authorized_at"]
    assert facts["final_gate_config_fingerprint"]
    [trip] = facts["trip_authorities"]
    assert (trip["trip_session_id"], trip["assessment_id"]) == (
        str(graph.trip.id),
        str(assessment_id),
    )
    assert trip["assessment_current"] is True and trip["fraud_hold_active"] is False
    assert trip["route_replay_signature_id"]
    [entry] = facts["ledger_authorities"]
    assert (entry["status"], Decimal(entry["amount"])) == ("available", Decimal("100.00"))
