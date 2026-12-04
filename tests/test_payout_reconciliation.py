import asyncio
import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_user
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker
from test_mny03a_earnings_release import build_graph
from test_payout_batches import _seed_authority

from app.adapters.disbursement import (
    FakeDisbursementAdapter,
    ProviderSubmission,
)
from app.core.errors import AppError
from app.jobs.disbursements import process_payout_provider_event_job, sweep_stuck_payout_lines
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutLineReconciliationEvent,
    PayoutSubmissionIntent,
)
from app.models.payout import EarningsLedgerEntry
from app.models.user import UserRole
from app.services.disbursements import (
    _locked_batch_with_lines,
    approve_payout_batch,
    create_payout_batch_draft,
    ingest_payout_provider_webhook,
    poll_payout_line,
    process_payout_provider_event,
    process_payout_submission_intent,
    reconcile_payout_webhook,
    reserve_payout_batch,
    retry_failed_payout_line,
    submit_payout_batch,
    void_payout_batch,
)
from app.services.payout_operations import payout_line_rows


def _admins(db_sessionmaker, tag: str):
    checker = create_test_user(
        db_sessionmaker,
        email=f"reconcile-checker-{tag}-{uuid4().hex}@example.com",
        role=UserRole.ADMIN,
    )
    reconciler = create_test_user(
        db_sessionmaker,
        email=f"reconcile-worker-{tag}-{uuid4().hex}@example.com",
        role=UserRole.ADMIN,
    )
    return checker, reconciler


async def _submitted_batch(session, graph, checker, fake, *, line_count=1, amount="100.00"):
    entries = [
        await _seed_authority(session, graph, amount=str(Decimal(amount) + index))
        for index in range(line_count)
    ]
    batch = await create_payout_batch_draft(
        session, reason="Focused staff payout action", currency="NGN", actor_user_id=graph.admin.id
    )
    batch, lines = await reserve_payout_batch(
        session,
        reason="Focused staff payout action",
        batch_id=batch.id,
        ledger_entry_ids=tuple(entry.id for entry in entries),
        actor_user_id=graph.admin.id,
    )
    await approve_payout_batch(
        session, reason="Focused staff payout action", batch_id=batch.id, actor_user_id=checker.id
    )
    batch, lines = await submit_payout_batch(
        session,
        batch_id=batch.id,
        actor_user_id=graph.admin.id,
        adapter=fake,
    )
    intent_ids = tuple(
        await session.scalars(
            select(PayoutSubmissionIntent.id).where(
                PayoutSubmissionIntent.payout_batch_line_id.in_([line.id for line in lines])
            )
        )
    )
    await session.commit()
    worker_sessions = async_sessionmaker(session.bind, expire_on_commit=False)
    for intent_id in intent_ids:
        await process_payout_submission_intent(worker_sessions, intent_id=intent_id, adapter=fake)
    batch, lines = await _locked_batch_with_lines(session, batch.id)
    return batch, lines, entries


def test_line_level_partial_reconciliation_preserves_paid_and_failed_finality(
    db_sessionmaker,
) -> None:
    graph = build_graph(db_sessionmaker, f"partial-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db_sessionmaker, "partial")
    fake = FakeDisbursementAdapter()
    now = datetime(2026, 8, 23, 10, 0, tzinfo=UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            batch, lines, _entries = await _submitted_batch(
                session, graph, checker, fake, line_count=2
            )
            first, second = lines
            success_payload = json.dumps(
                {
                    "provider_transfer_reference": first.provider_transfer_reference,
                    "provider_event_id": "evt-success-first",
                    "outcome": "succeeded",
                    "occurred_at": now.isoformat(),
                },
                sort_keys=True,
            ).encode()
            await reconcile_payout_webhook(
                session,
                payload=success_payload,
                signature=fake.sign_webhook(success_payload),
                adapter=fake,
            )
            await session.flush()
            first_ledger = await session.get(EarningsLedgerEntry, first.ledger_entry_id)
            second_ledger = await session.get(EarningsLedgerEntry, second.ledger_entry_id)
            assert first_ledger.status == "paid"
            assert second_ledger.status == "available"
            assert batch.status == "submitted"
            await session.commit()

            fake.set_poll_result(
                provider_transfer_reference=second.provider_transfer_reference,
                provider_event_id="evt-failed-second",
                outcome="failed",
                occurred_at=now,
            )
            second_id = second.id
            second_ledger_entry_id = second.ledger_entry_id
            frozen_retry = (second.idempotency_key, second.provider_transfer_reference)
            batch, lines, _ = await poll_payout_line(
                session,
                reason="Focused staff payout action",
                line_id=second_id,
                actor_user_id=graph.admin.id,
                adapter=fake,
            )
            second = next(line for line in lines if line.id == second_id)
            second_ledger = await session.get(EarningsLedgerEntry, second_ledger_entry_id)
            assert batch.status == "reconciled"
            assert fake.poll_calls == [second.provider_transfer_reference]
            assert second.status == "failed"
            assert second_ledger.status == "available"
            _, retried = await retry_failed_payout_line(
                session, line_id=second_id, actor_user_id=graph.admin.id, adapter=fake
            )
            assert [line.predecessor_line_id for line in retried] == [second_id]
            assert retried[0].status == "reserved"
            assert retried[0].idempotency_key != frozen_retry[0]
            with pytest.raises(AppError) as again:
                await retry_failed_payout_line(
                    session, line_id=second_id, actor_user_id=graph.admin.id, adapter=fake
                )
            assert again.value.code == "PAYOUT_LINE_ALREADY_RETRIED"
            assert second.status == "failed"
            assert (second.idempotency_key, second.provider_transfer_reference) == frozen_retry
            await session.commit()
            return (
                batch.id,
                first.id,
                second.id,
                first.ledger_entry_id,
                second.ledger_entry_id,
            )

    batch_id, first_id, second_id, first_entry_id, second_entry_id = asyncio.run(exercise())

    async def verify():
        async with db_sessionmaker() as session:
            batch = await session.get(PayoutBatch, batch_id)
            lines = [
                await session.get(PayoutBatchLine, first_id),
                await session.get(PayoutBatchLine, second_id),
            ]
            ledgers = [
                await session.get(EarningsLedgerEntry, first_entry_id),
                await session.get(EarningsLedgerEntry, second_entry_id),
            ]
            events = int(
                await session.scalar(select(func.count(PayoutLineReconciliationEvent.id))) or 0
            )
            return batch, lines, ledgers, events

    batch, lines, ledgers, event_count = asyncio.run(verify())
    assert batch.status == "reconciled"
    assert [line.status for line in lines] == ["succeeded", "failed"]
    assert [ledger.status for ledger in ledgers] == ["paid", "available"]
    assert event_count == 2


def test_signed_webhook_duplicate_reordered_and_forged_evidence(db_sessionmaker) -> None:
    graph = build_graph(db_sessionmaker, f"webhook-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db_sessionmaker, "webhook")
    fake = FakeDisbursementAdapter()
    now = datetime(2026, 8, 23, 11, 0, tzinfo=UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            batch, lines, _entries = await _submitted_batch(session, graph, checker, fake)
            line = lines[0]
            success_payload = json.dumps(
                {
                    "provider_transfer_reference": line.provider_transfer_reference,
                    "provider_event_id": "webhook-success",
                    "outcome": "succeeded",
                    "occurred_at": now.isoformat(),
                },
                sort_keys=True,
            ).encode()
            with pytest.raises(AppError) as forged:
                await reconcile_payout_webhook(
                    session,
                    payload=success_payload,
                    signature="forged",
                    adapter=fake,
                )
            assert forged.value.code == "DISBURSEMENT_WEBHOOK_INVALID"
            first = await reconcile_payout_webhook(
                session,
                payload=success_payload,
                signature=fake.sign_webhook(success_payload),
                adapter=fake,
            )
            duplicate = await reconcile_payout_webhook(
                session,
                payload=success_payload,
                signature=fake.sign_webhook(success_payload),
                adapter=fake,
            )
            first_event_id = first[2].id
            duplicate_event_id = duplicate[2].id
            line_id = line.id
            ledger_entry_id = line.ledger_entry_id
            await session.commit()
            fake.set_poll_result(
                provider_transfer_reference=line.provider_transfer_reference,
                provider_event_id="older-failure",
                outcome="failed",
                occurred_at=now - timedelta(minutes=1),
            )
            batch, lines, ignored = await poll_payout_line(
                session,
                reason="Focused staff payout action",
                line_id=line_id,
                actor_user_id=reconciler.id,
                adapter=fake,
            )
            line = next(item for item in lines if item.id == line_id)
            await session.commit()
            ledger = await session.get(EarningsLedgerEntry, ledger_entry_id)
            return (
                batch,
                line,
                ledger,
                first_event_id,
                duplicate_event_id,
                ignored.applied,
            )

    batch, line, ledger, first_event, duplicate_event, ignored_applied = asyncio.run(exercise())
    assert batch.status == "completed"
    assert line.status == "succeeded"
    assert ledger.status == "paid"
    assert first_event == duplicate_event
    assert ignored_applied is False


def test_duplicate_provider_reference_is_isolated_to_conflicting_line(
    db_sessionmaker,
) -> None:
    graph = build_graph(db_sessionmaker, f"duplicate-ref-{uuid4().hex[:8]}")
    checker, _ = _admins(db_sessionmaker, "duplicate-ref")

    class DuplicateReferenceAdapter(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            return ProviderSubmission(
                provider_reference=f"duplicate-batch-{batch_id}",
                line_references={
                    instruction.line_id: "same-provider-reference" for instruction in instructions
                },
            )

    async def exercise():
        adapter = DuplicateReferenceAdapter()
        async with db_sessionmaker() as session:
            entries = [await _seed_authority(session, graph) for _ in range(2)]
            batch = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=batch.id,
                ledger_entry_ids=tuple(entry.id for entry in entries),
                actor_user_id=graph.admin.id,
            )
            await approve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=batch.id,
                actor_user_id=checker.id,
            )
            await submit_payout_batch(
                session,
                batch_id=batch.id,
                actor_user_id=graph.admin.id,
                adapter=adapter,
            )
            intent_ids = tuple(
                await session.scalars(
                    select(PayoutSubmissionIntent.id)
                    .where(
                        PayoutSubmissionIntent.payout_batch_line_id.in_([line.id for line in lines])
                    )
                    .order_by(PayoutSubmissionIntent.payout_batch_line_id)
                )
            )
            await session.commit()
        outcomes = []
        for intent_id in intent_ids:
            outcomes.append(
                await process_payout_submission_intent(
                    db_sessionmaker, intent_id=intent_id, adapter=adapter
                )
            )
        async with db_sessionmaker() as session:
            stored_lines = tuple(
                await session.scalars(
                    select(PayoutBatchLine)
                    .where(PayoutBatchLine.batch_id == batch.id)
                    .order_by(PayoutBatchLine.id)
                )
            )
            intents = tuple(
                await session.scalars(
                    select(PayoutSubmissionIntent)
                    .where(PayoutSubmissionIntent.id.in_(intent_ids))
                    .order_by(PayoutSubmissionIntent.payout_batch_line_id)
                )
            )
            return outcomes, stored_lines, intents

    outcomes, lines, intents = asyncio.run(exercise())
    assert outcomes == ["resolved", "query_only"]
    assert [line.status for line in lines] == ["submitted", "reserved"]
    assert [intent.state for intent in intents] == ["resolved", "query_only"]


def test_void_releases_only_pre_provider_reservations(db_sessionmaker) -> None:
    graph = build_graph(db_sessionmaker, f"void-{uuid4().hex[:8]}")
    checker, _ = _admins(db_sessionmaker, "void")
    fake = FakeDisbursementAdapter()

    async def exercise():
        async with db_sessionmaker() as session:
            entry = await _seed_authority(session, graph)
            batch = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            batch, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=batch.id,
                ledger_entry_ids=(entry.id,),
                actor_user_id=graph.admin.id,
            )
            await void_payout_batch(session, batch_id=batch.id, actor_user_id=graph.admin.id)
            replacement = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=replacement.id,
                ledger_entry_ids=(entry.id,),
                actor_user_id=graph.admin.id,
            )
            await approve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=replacement.id,
                actor_user_id=checker.id,
            )
            await submit_payout_batch(
                session,
                batch_id=replacement.id,
                actor_user_id=graph.admin.id,
                adapter=fake,
            )
            with pytest.raises(AppError) as unsafe:
                await void_payout_batch(
                    session, batch_id=replacement.id, actor_user_id=graph.admin.id
                )
            assert unsafe.value.code == "PAYOUT_BATCH_VOID_UNSAFE"
            await session.commit()
            return batch, lines[0], entry

    batch, line, entry = asyncio.run(exercise())
    assert batch.status == "void"
    assert line.status == "void"
    assert line.reservation_active is False
    assert entry.status == "available"


def test_postgres_submit_and_void_serialize_to_one_safe_winner(
    postgis_db_sessionmaker,
) -> None:
    graph = build_graph(postgis_db_sessionmaker, f"void-race-{uuid4().hex[:8]}")
    checker, _ = _admins(postgis_db_sessionmaker, "void-race")
    fake = FakeDisbursementAdapter()

    async def exercise():
        async with postgis_db_sessionmaker() as session:
            entry = await _seed_authority(session, graph)
            batch = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=batch.id,
                ledger_entry_ids=(entry.id,),
                actor_user_id=graph.admin.id,
            )
            await approve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=batch.id,
                actor_user_id=checker.id,
            )
            await session.commit()

        async def submit():
            async with postgis_db_sessionmaker() as session:
                try:
                    await submit_payout_batch(
                        session,
                        batch_id=batch.id,
                        actor_user_id=graph.admin.id,
                        adapter=fake,
                    )
                    await session.commit()
                    return "submitted"
                except AppError as exc:
                    return exc.code

        async def void():
            async with postgis_db_sessionmaker() as session:
                try:
                    await void_payout_batch(
                        session, batch_id=batch.id, actor_user_id=graph.admin.id
                    )
                    await session.commit()
                    return "voided"
                except AppError as exc:
                    return exc.code

        outcomes = await asyncio.gather(submit(), void())
        async with postgis_db_sessionmaker() as session:
            stored_batch = await session.get(PayoutBatch, batch.id)
            stored_line = await session.get(PayoutBatchLine, lines[0].id)
            stored_ledger = await session.get(EarningsLedgerEntry, entry.id)
            return outcomes, stored_batch, stored_line, stored_ledger

    outcomes, batch, line, ledger = asyncio.run(exercise())
    assert sum(result in {"submitted", "voided"} for result in outcomes) == 1
    assert ledger.status == "available"
    if batch.status == "void":
        assert line.status == "void"
        assert line.reservation_active is False
        assert line.provider_transfer_reference is None
    else:
        assert batch.status == "reserved"
        assert line.status == "reserved"
        assert line.reservation_active is True
        assert line.provider_transfer_reference is None


def test_postgres_webhook_and_poll_converge_to_one_paid_transition(
    postgis_db_sessionmaker,
) -> None:
    graph = build_graph(postgis_db_sessionmaker, f"reconcile-race-{uuid4().hex[:8]}")
    checker, reconciler = _admins(postgis_db_sessionmaker, "reconcile-race")
    fake = FakeDisbursementAdapter()
    occurred_at = datetime(2026, 8, 23, 13, 0, tzinfo=UTC)

    async def exercise():
        async with postgis_db_sessionmaker() as session:
            batch, lines, entries = await _submitted_batch(session, graph, checker, fake)
            batch_id = batch.id
            line_id = lines[0].id
            ledger_entry_id = entries[0].id
            provider_reference = lines[0].provider_transfer_reference
            await session.commit()

        payload = json.dumps(
            {
                "provider_transfer_reference": provider_reference,
                "provider_event_id": "race-webhook-success",
                "outcome": "succeeded",
                "occurred_at": occurred_at.isoformat(),
            },
            sort_keys=True,
        ).encode()
        fake.set_poll_result(
            provider_transfer_reference=provider_reference,
            provider_event_id="race-poll-success",
            outcome="succeeded",
            occurred_at=occurred_at,
        )

        async def webhook():
            async with postgis_db_sessionmaker() as session:
                await reconcile_payout_webhook(
                    session,
                    payload=payload,
                    signature=fake.sign_webhook(payload),
                    adapter=fake,
                )
                await session.commit()
                return "webhook"

        async def poll():
            async with postgis_db_sessionmaker() as session:
                await poll_payout_line(
                    session,
                    reason="Focused staff payout action",
                    line_id=line_id,
                    actor_user_id=reconciler.id,
                    adapter=fake,
                )
                await session.commit()
                return "poll"

        outcomes = await asyncio.gather(webhook(), poll())
        async with postgis_db_sessionmaker() as session:
            stored_batch = await session.get(PayoutBatch, batch_id)
            stored_line = await session.get(PayoutBatchLine, line_id)
            stored_ledger = await session.get(EarningsLedgerEntry, ledger_entry_id)
            events = tuple(
                (
                    await session.scalars(
                        select(PayoutLineReconciliationEvent).where(
                            PayoutLineReconciliationEvent.line_id == line_id
                        )
                    )
                ).all()
            )
            return outcomes, stored_batch, stored_line, stored_ledger, events

    outcomes, batch, line, ledger, events = asyncio.run(exercise())
    assert set(outcomes) == {"webhook", "poll"}
    assert batch.status == "completed"
    assert line.status == "succeeded"
    assert ledger.status == "paid"
    assert len(events) == 2
    assert sum(event.applied for event in events) == 1


def test_hourly_stuck_check_needs_no_staff_and_keeps_the_bank_reason(db_sessionmaker) -> None:
    """REQ-353 B1/B2/C1: payments sending for an hour are checked with no staff
    member; one still in progress (or erroring) writes nothing and does not stop
    the others; a failed one keeps the provider's reason on its row."""
    graph = build_graph(db_sessionmaker, f"stuck-check-{uuid4().hex[:8]}")
    checker, _ = _admins(db_sessionmaker, "stuck-check")
    fake = FakeDisbursementAdapter()
    occurred_at = datetime(2026, 12, 4, 9, 0, tzinfo=UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            batch, lines, _ = await _submitted_batch(session, graph, checker, fake, line_count=3)
            batch_id = batch.id
            waiting, failing, paying = sorted(lines, key=lambda line: line.id)
            await session.commit()
        for line, outcome in ((failing, "failed"), (paying, "succeeded")):
            fake.set_poll_result(
                provider_transfer_reference=line.provider_transfer_reference,
                provider_event_id=f"stuck-{outcome}",
                outcome=outcome,
                occurred_at=occurred_at,
            )
        failed_ref = failing.provider_transfer_reference
        fake.poll_results[failed_ref] = replace(
            fake.poll_results[failed_ref], failure_reason="  Beneficiary account is dormant "
        )
        ctx = {"sessionmaker": db_sessionmaker, "disbursement_adapter": fake}
        too_soon = await sweep_stuck_payout_lines(ctx)
        async with db_sessionmaker() as session:
            stored = await session.get(PayoutBatch, batch_id)
            stored.approved_at = stored.approved_at - timedelta(hours=1, minutes=1)
            await session.commit()
        checked = await sweep_stuck_payout_lines(ctx)
        async with db_sessionmaker() as session:
            statuses = {
                line.id: line.status
                for line in await session.scalars(
                    select(PayoutBatchLine).where(PayoutBatchLine.batch_id == batch_id)
                )
            }
            events = {
                event.line_id: event
                for event in await session.scalars(select(PayoutLineReconciliationEvent))
            }
            [row] = (await payout_line_rows(session, line_ids=(failing.id,)))["items"]
        return too_soon, checked, (waiting, failing, paying), statuses, events, row

    too_soon, checked, (waiting, failing, paying), statuses, events, row = asyncio.run(exercise())
    assert too_soon == {"selected": 0, "checked": 0, "unchanged": 0}
    assert checked == {"selected": 3, "checked": 2, "unchanged": 1}
    assert statuses == {waiting.id: "submitted", failing.id: "failed", paying.id: "succeeded"}
    assert set(events) == {failing.id, paying.id}
    assert all(e.source == "poll" and e.reconciled_by_user_id is None for e in events.values())
    assert events[failing.id].failure_reason == "Beneficiary account is dormant"
    assert events[paying.id].failure_reason is None
    assert row["status"] == "failed"
    assert row["failure_reason"] == "Beneficiary account is dormant"


def test_failed_transfer_webhook_reason_survives_the_stored_event(db_sessionmaker) -> None:
    """REQ-353 C1: the webhook is stored first and applied later; the reason
    goes through the stored provider event to the reconciliation event."""
    graph = build_graph(db_sessionmaker, f"webhook-reason-{uuid4().hex[:8]}")
    checker, _ = _admins(db_sessionmaker, "webhook-reason")

    class ReasonedWebhooks(FakeDisbursementAdapter):
        async def verify_webhook(self, *, payload, signature):
            evidence = await super().verify_webhook(payload=payload, signature=signature)
            return replace(
                evidence,
                provider_reference="synthetic-reference",
                amount="100.00",
                currency="NGN",
                provider_event_type="transfer.failed",
                failure_reason="Account name mismatch",
            )

    fake = ReasonedWebhooks()

    async def exercise():
        async with db_sessionmaker() as session:
            _, lines, _ = await _submitted_batch(session, graph, checker, fake)
            line = lines[0]
            await session.commit()
        payload = json.dumps(
            {
                "provider_transfer_reference": line.provider_transfer_reference,
                "provider_event_id": "webhook-failed-reason",
                "outcome": "failed",
                "occurred_at": datetime(2026, 12, 4, 9, 0, tzinfo=UTC).isoformat(),
            }
        ).encode()
        async with db_sessionmaker() as session:
            stored, _ = await ingest_payout_provider_webhook(
                session, payload=payload, signature=fake.sign_webhook(payload), adapter=fake
            )
            await session.commit()
        async with db_sessionmaker() as session:
            attempt = await process_payout_provider_event(session, event_id=stored.id)
            await session.commit()
            event = await session.get(
                PayoutLineReconciliationEvent, attempt.reconciliation_event_id
            )
        return stored, event

    stored, event = asyncio.run(exercise())
    assert stored.failure_reason == "Account name mismatch"
    assert event.outcome == "failed" and event.failure_reason == "Account name mismatch"


def test_reason_from_a_later_lookup_fills_a_webhook_failure_for_finance_only(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    """REQ-353 C1/C3: Paystack's failure webhook has no reason; a later lookup of
    the same event fills it once (never replaced), and only Finance reads it."""
    db = postgis_db_sessionmaker
    client = postgis_db_client
    graph = build_graph(db, f"late-reason-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db, "late-reason")
    fake = FakeDisbursementAdapter()
    occurred_at = datetime(2026, 12, 4, 9, 0, tzinfo=UTC)
    finance = create_test_user(
        db, email=f"finance-{uuid4().hex}@example.com", staff_departments=["finance"]
    )
    service = create_test_user(
        db, email=f"service-{uuid4().hex}@example.com", staff_departments=["customer_service"]
    )

    async def exercise():
        async with db() as session:
            _, lines, _ = await _submitted_batch(session, graph, checker, fake)
            line = lines[0]
            await session.commit()
        ref = line.provider_transfer_reference
        fake.set_poll_result(
            provider_transfer_reference=ref,
            provider_event_id="late-reason-failed",
            outcome="failed",
            occurred_at=occurred_at,
        )
        # The webhook carries the same evidence, without a reason.
        payload = json.dumps(
            {
                "provider_transfer_reference": ref,
                "provider_event_id": "late-reason-failed",
                "outcome": "failed",
                "occurred_at": occurred_at.isoformat(),
            },
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
        async with db() as session:
            await reconcile_payout_webhook(
                session, payload=payload, signature=fake.sign_webhook(payload), adapter=fake
            )
            await session.commit()
        for said in ("Beneficiary account is dormant", "A different later reason"):
            fake.poll_results[ref] = replace(fake.poll_results[ref], failure_reason=said)
            async with db() as session:
                await poll_payout_line(
                    session,
                    reason="Focused staff payout action",
                    line_id=line.id,
                    actor_user_id=reconciler.id,
                    adapter=fake,
                )
                await session.commit()
        async with db() as session:
            events = list(await session.scalars(select(PayoutLineReconciliationEvent)))
        return line, events

    line, events = asyncio.run(exercise())
    assert [(e.outcome, e.failure_reason) for e in events] == [
        ("failed", "Beneficiary account is dormant")
    ]
    reasons = {}
    for user in (finance, service):
        listed = client.get(
            "/api/v1/admin/payout-lines",
            headers=auth_headers(client, user.email),
            params={"state": "failed"},
        )
        assert listed.status_code == 200, listed.text
        [row] = [item for item in listed.json()["items"] if item["id"] == str(line.id)]
        reasons[user.email] = row["failure_reason"]
    assert reasons == {finance.email: "Beneficiary account is dormant", service.email: None}


@pytest.mark.parametrize("lookup", ["reason", "raises"])
def test_worker_looks_up_the_reason_once_after_a_reasonless_failure_webhook(
    db_sessionmaker, lookup
) -> None:
    """REQ-353 C1: after the failure is committed, one lookup may add the reason;
    a failing lookup changes nothing and surfaces no error."""
    graph = build_graph(db_sessionmaker, f"job-reason-{lookup}-{uuid4().hex[:6]}")
    checker, _ = _admins(db_sessionmaker, f"job-reason-{lookup}")

    class StoredWebhooks(FakeDisbursementAdapter):
        async def verify_webhook(self, *, payload, signature):
            evidence = await super().verify_webhook(payload=payload, signature=signature)
            return replace(
                evidence,
                provider_reference="synthetic-reference",
                amount="100.00",
                currency="NGN",
                provider_event_type="transfer.failed",
            )

    fake = StoredWebhooks()
    occurred_at = datetime(2026, 12, 4, 9, 0, tzinfo=UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            _, lines, _ = await _submitted_batch(session, graph, checker, fake)
            line = lines[0]
            await session.commit()
        ref = line.provider_transfer_reference
        fake.set_poll_result(
            provider_transfer_reference=ref,
            provider_event_id="job-reason-failed",
            outcome="failed",
            occurred_at=occurred_at,
        )
        if lookup == "reason":
            fake.poll_results[ref] = replace(
                fake.poll_results[ref], failure_reason="Beneficiary account is dormant"
            )
        else:
            del fake.poll_results[ref]  # the lookup raises
        payload = json.dumps(
            {
                "provider_transfer_reference": ref,
                "provider_event_id": "job-reason-failed",
                "outcome": "failed",
                "occurred_at": occurred_at.isoformat(),
            },
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
        async with db_sessionmaker() as session:
            stored, _ = await ingest_payout_provider_webhook(
                session, payload=payload, signature=fake.sign_webhook(payload), adapter=fake
            )
            await session.commit()
        ctx = {"sessionmaker": db_sessionmaker, "disbursement_adapter": fake}
        result = await process_payout_provider_event_job(ctx, str(stored.id))
        async with db_sessionmaker() as session:
            [row] = (await payout_line_rows(session, line_ids=(line.id,)))["items"]
        return result, row, fake.poll_calls

    result, row, poll_calls = asyncio.run(exercise())
    assert result["outcome"] == "processed"
    assert row["status"] == "failed"
    assert len(poll_calls) == 1
    expected = "Beneficiary account is dormant" if lookup == "reason" else None
    assert row["failure_reason"] == expected
