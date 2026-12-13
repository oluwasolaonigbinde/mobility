"""REQ-388 P-a (D203): a payout Paystack reports as abandoned, blocked or
rejected is a failed payment, so Failed payments, Retry and the paid-twice
alert apply; `otp` stays "still sending". Paystack's answers come from the
real adapter over a recorded transport; no network is used."""

import asyncio
from datetime import timedelta
from uuid import uuid4

import pytest
from paystack_fixtures import SYNTHETIC_TEST_KEY, RecordingTransport, ok, transfer
from sqlalchemy import select
from test_mny03a_earnings_release import build_graph
from test_payout_reconciliation import _admins, _submitted_batch

from app.adapters.disbursement import FakeDisbursementAdapter
from app.adapters.disbursement.paystack import PaystackDisbursementAdapter
from app.adapters.payments.paystack import PaystackClient
from app.core.errors import AppError
from app.jobs.disbursements import sweep_stuck_payout_lines
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutBatch,
    PayoutBatchLine,
    PayoutLineReconciliationEvent,
    PayoutSubmissionIntent,
)
from app.models.payout import EarningsLedgerEntry
from app.services.disbursements import (
    failed_payment_retry_amounts,
    poll_payout_line,
    process_payout_submission_intent,
    retry_failed_payout_line,
)
from app.services.payout_operations import payout_line_rows


class PaystackLookups(FakeDisbursementAdapter):
    """Sends through the fake; a lookup of a reference named in `statuses`
    goes through the real Paystack adapter, answering with that status."""

    def __init__(self) -> None:
        super().__init__()
        self.statuses: dict[str, str] = {}

    async def poll_line(self, *, provider_transfer_reference):
        status = self.statuses.get(provider_transfer_reference)
        if status is None:
            return await super().poll_line(provider_transfer_reference=provider_transfer_reference)
        self.poll_calls.append(provider_transfer_reference)
        answer = transfer(
            reference="cvp_synthetic", status=status, transfer_code=provider_transfer_reference
        )
        paystack = PaystackDisbursementAdapter(
            PaystackClient(SYNTHETIC_TEST_KEY, transport=RecordingTransport(ok(answer)))
        )
        return await paystack.poll_line(provider_transfer_reference=provider_transfer_reference)


async def _intent_id(session, line_id):
    return await session.scalar(
        select(PayoutSubmissionIntent.id).where(
            PayoutSubmissionIntent.payout_batch_line_id == line_id
        )
    )


@pytest.mark.parametrize("retry", ["sent", "queued"])
def test_abandoned_payment_fails_retries_once_and_a_late_success_is_caught(
    db_sessionmaker, retry
) -> None:
    graph = build_graph(db_sessionmaker, f"abandoned-{retry}-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db_sessionmaker, f"abandoned-{retry}")
    adapter = PaystackLookups()
    ctx = {"sessionmaker": db_sessionmaker, "disbursement_adapter": adapter}

    async def exercise():
        async with db_sessionmaker() as session:
            batch, [line], [entry] = await _submitted_batch(session, graph, checker, adapter)
            stored = await session.get(PayoutBatch, batch.id)
            stored.approved_at = stored.approved_at - timedelta(hours=1, minutes=1)
            await session.commit()
        ref = line.provider_transfer_reference

        # Waiting for a one-time code: still sending, nothing written.
        adapter.statuses[ref] = "otp"
        assert await sweep_stuck_payout_lines(ctx) == {"selected": 1, "checked": 0, "unchanged": 1}
        async with db_sessionmaker() as session:
            assert (await session.get(PayoutBatchLine, line.id)).status == "submitted"
            assert list(await session.scalars(select(PayoutLineReconciliationEvent))) == []

        adapter.statuses[ref] = "abandoned"
        assert await sweep_stuck_payout_lines(ctx) == {"selected": 1, "checked": 1, "unchanged": 0}
        async with db_sessionmaker() as session:
            failed = await session.get(PayoutBatchLine, line.id)
            assert (failed.status, failed.reservation_active) == ("failed", False)
            assert (await session.get(EarningsLedgerEntry, entry.id)).status == "available"
            assert await failed_payment_retry_amounts(session) == {line.id: line.amount}
            [row] = (await payout_line_rows(session, line_ids=(line.id,)))["items"]
            assert row["failure_reason"] == "Paystack did not send it (abandoned)"
            [event] = list(await session.scalars(select(PayoutLineReconciliationEvent)))
            assert event.provider_event_id == f"transfer.failed:{ref}"

        async with db_sessionmaker() as session:
            _, [child] = await retry_failed_payout_line(
                session, line_id=line.id, actor_user_id=graph.admin.id, adapter=adapter
            )
            child_id = child.id
            await session.commit()
            with pytest.raises(AppError) as again:
                await retry_failed_payout_line(
                    session, line_id=line.id, actor_user_id=graph.admin.id, adapter=adapter
                )
            assert again.value.code == "PAYOUT_LINE_ALREADY_RETRIED"
            await session.rollback()
            assert await failed_payment_retry_amounts(session) == {}
            child_intent = await _intent_id(session, child_id)
        if retry == "sent":
            outcome = await process_payout_submission_intent(
                db_sessionmaker, intent_id=child_intent, adapter=adapter
            )
            assert outcome == "resolved"
            async with db_sessionmaker() as session:
                sent_child = await session.get(PayoutBatchLine, child_id)
                adapter.statuses[sent_child.provider_transfer_reference] = "success"
                await poll_payout_line(
                    session,
                    reason="Focused staff payout action",
                    line_id=child_id,
                    actor_user_id=reconciler.id,
                    adapter=adapter,
                )
                await session.commit()

        # Paystack completes the first transfer after all.
        adapter.statuses[ref] = "success"
        async with db_sessionmaker() as session:
            await poll_payout_line(
                session,
                reason="Focused staff payout action",
                line_id=line.id,
                actor_user_id=reconciler.id,
                adapter=adapter,
            )
            await session.commit()
        async with db_sessionmaker() as session:
            first = await session.get(PayoutBatchLine, line.id)
            second = await session.get(PayoutBatchLine, child_id)
            second_intent = await session.get(PayoutSubmissionIntent, child_intent)
            alerts = list(
                await session.scalars(
                    select(PayoutAutomaticAlert).where(
                        PayoutAutomaticAlert.kind == "duplicate_payment",
                        PayoutAutomaticAlert.ledger_entry_id == entry.id,
                    )
                )
            )
        return first, second, second_intent, alerts

    first, second, second_intent, alerts = asyncio.run(exercise())
    assert first.status == "succeeded"
    if retry == "sent":
        assert second.status == "succeeded"
        assert len(adapter.calls) == 2
        [alert] = alerts
        assert set(alert.detail["succeeded_line_ids"]) == {str(first.id), str(second.id)}
    else:
        assert (second.status, second.reservation_active) == ("void", False)
        assert second_intent.state == "cancelled"
        assert len(adapter.calls) == 1
        assert alerts == []
