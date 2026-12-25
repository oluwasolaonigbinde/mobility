"""What the provider says about a payment: webhooks, lookups and the bank's reason."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_user
from payout_fixtures import (
    fetch,
    in_session,
    intent_of,
    lines,
    look_up_says,
    pay_ready,
    provider_says,
    queued_payments,
    receive_webhook,
    seed_released_pay,
    send_due,
    sent_payment,
    webhook,
)
from sqlalchemy import select
from test_mny03a_earnings_release import build_graph

from app.adapters.disbursement import FakeDisbursementAdapter, ProviderSubmission
from app.core.config import get_settings
from app.core.errors import AppError
from app.jobs.disbursements import process_payout_provider_event_job, sweep_stuck_payout_lines
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutLineReconciliationEvent,
)
from app.models.payout import EarningsLedgerEntry
from app.services.disbursements import ingest_payout_provider_webhook, poll_payout_line
from app.services.payout_operations import payout_line_rows

AT = datetime(2026, 8, 23, 11, 0, tzinfo=UTC)
DORMANT = "Beneficiary account is dormant"


def sent(db, fake, *tags):
    """One payment per tag, each to its own driver and accepted by the provider."""
    graphs = [build_graph(db, f"{tag}-{uuid4().hex[:8]}") for tag in tags]

    async def go(session):
        return [(graph, (await sent_payment(session, graph, fake))[1]) for graph in graphs]

    return in_session(db, go)


def staff_lookup(session, graph, line, fake):
    return poll_payout_line(
        session, line_id=line.id, actor_user_id=graph.admin.id, adapter=fake, reason="Staff check"
    )


def test_forged_duplicate_and_older_evidence_change_nothing(db_sessionmaker) -> None:
    db = db_sessionmaker
    fake = FakeDisbursementAdapter()
    [(graph, line)] = sent(db, fake, "webhook")
    success = webhook(fake, line, "succeeded", at=AT)
    with pytest.raises(AppError) as forged:
        in_session(
            db,
            lambda s: ingest_payout_provider_webhook(s, **{**success, "signature": "forged"}),
        )
    assert forged.value.code == "DISBURSEMENT_WEBHOOK_INVALID"

    async def twice(session):
        first = await receive_webhook(session, fake, line, "succeeded", at=AT, event_id="once")
        again = await receive_webhook(session, fake, line, "succeeded", at=AT, event_id="once")
        return first.reconciliation_event_id, again.reconciliation_event_id

    first, again = in_session(db, twice)
    assert first == again is not None

    look_up_says(fake, line, "reversed", at=AT - timedelta(minutes=1))
    _, ignored = in_session(db, lambda s: staff_lookup(s, graph, line, fake))
    assert ignored.applied is False
    assert [row.status for row in lines(db)] == ["succeeded"]
    assert [batch.status for batch in fetch(db, PayoutBatch)] == ["completed"]
    assert [entry.status for entry in fetch(db, EarningsLedgerEntry)] == ["paid"]


def test_line_level_partial_reconciliation_preserves_paid_and_failed_finality(
    db_sessionmaker,
) -> None:
    """Two drivers of one Pay: each payment ends by its own answer."""
    db = db_sessionmaker
    graphs = [build_graph(db, f"partial-{uuid4().hex[:8]}") for _ in range(2)]
    queued = queued_payments(db, *graphs)
    fake = FakeDisbursementAdapter()
    assert send_due(db, get_settings(), fake) == ["resolved", "resolved"]

    def statuses():
        [batch] = fetch(db, PayoutBatch)
        by_driver = {entry.driver_profile_id: entry for entry in fetch(db, EarningsLedgerEntry)}
        by_line = {line.id: line.status for line in lines(db)}
        return batch.status, [
            (by_line[line_id], by_driver[graph.profile.id].status)
            for graph, line_id in zip(graphs, queued.line_ids, strict=True)
        ]

    provider_says(db, fake, queued.line_ids[0], "succeeded")
    assert statuses() == ("submitted", [("succeeded", "paid"), ("submitted", "available")])
    provider_says(db, fake, queued.line_ids[1], "failed")
    assert statuses() == ("reconciled", [("succeeded", "paid"), ("failed", "available")])


def test_a_repeated_provider_reference_stops_only_its_own_payment(db_sessionmaker) -> None:
    db = db_sessionmaker

    class OneReference(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            return ProviderSubmission(
                provider_reference=f"batch-{batch_id}",
                line_references={item.line_id: "same-provider-reference" for item in instructions},
            )

    graphs = [build_graph(db, f"same-ref-{uuid4().hex[:8]}") for _ in range(2)]

    async def seed(session):
        for graph in graphs:
            await seed_released_pay(session, graph)
        await pay_ready(session, *graphs)

    in_session(db, seed)
    assert sorted(send_due(db, get_settings(), OneReference())) == ["query_only", "resolved"]
    stored = sorted((line.status, intent_of(db, line.id).state) for line in lines(db))
    assert stored == [("reserved", "query_only"), ("submitted", "resolved")]


def test_a_webhook_and_a_lookup_at_once_pay_once(postgis_db_sessionmaker) -> None:
    db = postgis_db_sessionmaker
    fake = FakeDisbursementAdapter()
    [(graph, line)] = sent(db, fake, "race")
    look_up_says(fake, line, "succeeded")

    async def commit(work):
        async with db() as session:
            await work(session)
            await session.commit()

    async def both():
        await asyncio.gather(
            commit(lambda s: receive_webhook(s, fake, line, "succeeded", at=AT)),
            commit(lambda s: staff_lookup(s, graph, line, fake)),
        )

    asyncio.run(both())
    assert [row.status for row in lines(db)] == ["succeeded"]
    assert [batch.status for batch in fetch(db, PayoutBatch)] == ["completed"]
    assert [entry.status for entry in fetch(db, EarningsLedgerEntry)] == ["paid"]
    assert sorted(event.applied for event in fetch(db, PayoutLineReconciliationEvent)) == [
        False,
        True,
    ]


def test_hourly_stuck_check_needs_no_staff_and_keeps_the_bank_reason(db_sessionmaker) -> None:
    """REQ-353 B1/B2/C1: payments sending for an hour are checked with no staff
    member; one still in progress (or erroring) writes nothing and does not stop
    the others; a failed one keeps the provider's reason on its row."""
    db = db_sessionmaker
    fake = FakeDisbursementAdapter()
    waiting, failing, paying = (line for _, line in sent(db, fake, "wait", "fail", "pay"))
    look_up_says(fake, failing, "failed", reason=f"  {DORMANT} ")
    look_up_says(fake, paying, "succeeded")
    ctx = {"sessionmaker": db, "disbursement_adapter": fake}
    assert asyncio.run(sweep_stuck_payout_lines(ctx)) == {
        "selected": 0,
        "checked": 0,
        "unchanged": 0,
    }

    async def an_hour_ago(session):
        for batch in await session.scalars(select(PayoutBatch)):
            batch.approved_at -= timedelta(hours=1, minutes=1)

    in_session(db, an_hour_ago)
    assert asyncio.run(sweep_stuck_payout_lines(ctx)) == {
        "selected": 3,
        "checked": 2,
        "unchanged": 1,
    }
    assert {line.id: line.status for line in lines(db)} == {
        waiting.id: "submitted",
        failing.id: "failed",
        paying.id: "succeeded",
    }
    events = {event.line_id: event for event in fetch(db, PayoutLineReconciliationEvent)}
    assert {line_id: event.failure_reason for line_id, event in events.items()} == {
        failing.id: DORMANT,
        paying.id: None,
    }
    assert all(e.source == "poll" and e.reconciled_by_user_id is None for e in events.values())
    [row] = in_session(db, lambda s: payout_line_rows(s, line_ids=(failing.id,)))["items"]
    assert (row["status"], row["failure_reason"]) == ("failed", DORMANT)


def test_failed_transfer_webhook_reason_survives_the_stored_event(db_sessionmaker) -> None:
    """REQ-353 C1: the webhook is stored first and applied later; the reason
    goes through the stored provider event to the reconciliation event."""
    db = db_sessionmaker
    fake = FakeDisbursementAdapter()
    [(_, line)] = sent(db, fake, "reason")
    in_session(
        db, lambda s: receive_webhook(s, fake, line, "failed", reason="Account name mismatch")
    )
    [event] = fetch(db, PayoutLineReconciliationEvent)
    assert (event.outcome, event.failure_reason) == ("failed", "Account name mismatch")


def test_reason_from_a_later_lookup_fills_a_webhook_failure_for_finance_only(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    """REQ-353 C1/C3: Paystack's failure webhook has no reason; a later lookup of
    the same event fills it once (never replaced), and only Finance reads it."""
    db, client = postgis_db_sessionmaker, postgis_db_client
    fake = FakeDisbursementAdapter()
    [(graph, line)] = sent(db, fake, "late-reason")
    in_session(db, lambda s: receive_webhook(s, fake, line, "failed", at=AT, event_id="failed"))
    for said in (DORMANT, "A different later reason"):
        look_up_says(fake, line, "failed", at=AT, event_id="failed", reason=said)
        in_session(db, lambda s: staff_lookup(s, graph, line, fake))
    [event] = fetch(db, PayoutLineReconciliationEvent)
    assert (event.outcome, event.failure_reason) == ("failed", DORMANT)

    reasons = {}
    for department in ("finance", "customer_service"):
        user = create_test_user(
            db, email=f"{department}-{uuid4().hex}@example.com", staff_departments=[department]
        )
        listed = client.get(
            "/api/v1/admin/payout-lines",
            headers=auth_headers(client, user.email),
            params={"state": "failed"},
        )
        assert listed.status_code == 200, listed.text
        [row] = listed.json()["items"]
        assert row["id"] == str(line.id)
        reasons[department] = row["failure_reason"]
    assert reasons == {"finance": DORMANT, "customer_service": None}


@pytest.mark.parametrize("lookup", ["reason", "raises"])
def test_worker_looks_up_the_reason_once_after_a_reasonless_failure_webhook(
    db_sessionmaker, lookup
) -> None:
    """REQ-353 C1: after the failure is committed, one lookup may add the reason;
    a failing lookup changes nothing and surfaces no error."""
    db = db_sessionmaker
    fake = FakeDisbursementAdapter()
    [(_, line)] = sent(db, fake, "job-reason")
    if lookup == "reason":
        look_up_says(fake, line, "failed", at=AT, event_id="failed", reason=DORMANT)
    told = webhook(fake, line, "failed", at=AT, event_id="failed")
    stored, _ = in_session(db, lambda s: ingest_payout_provider_webhook(s, **told))
    ctx = {"sessionmaker": db, "disbursement_adapter": fake}
    result = asyncio.run(process_payout_provider_event_job(ctx, str(stored.id)))
    assert result["outcome"] == "processed"
    assert len(fake.poll_calls) == 1
    [row] = in_session(db, lambda s: payout_line_rows(s, line_ids=(line.id,)))["items"]
    assert row["status"] == "failed"
    assert row["failure_reason"] == (DORMANT if lookup == "reason" else None)
    assert len(fetch(db, PayoutBatchLine)) == 1
