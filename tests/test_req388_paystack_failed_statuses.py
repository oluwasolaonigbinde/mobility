"""REQ-388 P-a (D203): a payout Paystack reports as abandoned, blocked or
rejected is a failed payment, so Failed payments, a new payment and the
paid-twice alert apply; `otp` stays "still sending". Paystack's answers come from the
real adapter over a recorded transport; no network is used."""

import asyncio
from datetime import timedelta
from uuid import uuid4

import pytest
from payout_fixtures import (
    execute,
    fetch,
    in_session,
    intent_of,
    lines,
    pay_ready,
    send_due,
    sent_payment,
)
from paystack_fixtures import SYNTHETIC_TEST_KEY, RecordingTransport, ok, transfer
from sqlalchemy import update
from test_mny03a_earnings_release import build_graph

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
)
from app.services.disbursements import (
    failed_payments_waiting,
    poll_payout_line,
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


@pytest.mark.parametrize("second_sent", [True, False])
def test_abandoned_payment_fails_is_paid_again_once_and_a_late_success_is_caught(
    db_sessionmaker, settings, second_sent
) -> None:
    db = db_sessionmaker
    graph = build_graph(db, f"abandoned-{uuid4().hex[:8]}")
    adapter = PaystackLookups()
    ctx = {"sessionmaker": db, "disbursement_adapter": adapter}
    batch, line, entry = in_session(db, lambda s: sent_payment(s, graph, adapter))
    execute(
        db,
        update(PayoutBatch).values(approved_at=batch.approved_at - timedelta(hours=1, minutes=1)),
    )
    ref = line.provider_transfer_reference

    # Waiting for a one-time code: still sending, nothing written.
    adapter.statuses[ref] = "otp"
    swept = asyncio.run(sweep_stuck_payout_lines(ctx))
    assert swept == {"selected": 1, "checked": 0, "unchanged": 1}
    assert [row.status for row in lines(db)] == ["submitted"]
    assert fetch(db, PayoutLineReconciliationEvent) == []

    adapter.statuses[ref] = "abandoned"
    swept = asyncio.run(sweep_stuck_payout_lines(ctx))
    assert swept == {"selected": 1, "checked": 1, "unchanged": 0}
    assert [row.status for row in lines(db)] == ["failed"]
    assert in_session(db, failed_payments_waiting) == {line.id: line.amount}
    [row] = in_session(db, lambda s: payout_line_rows(s, line_ids=(line.id,)))["items"]
    assert row["failure_reason"] == "Paystack did not send it (abandoned)"
    [event] = fetch(db, PayoutLineReconciliationEvent)
    assert event.provider_event_id == f"transfer.failed:{ref}"

    in_session(db, lambda s: pay_ready(s, graph, expected=line.amount, adapter=adapter))
    with pytest.raises(AppError) as again:
        in_session(db, lambda s: pay_ready(s, graph, expected=line.amount, adapter=adapter))
    assert again.value.code == "PAYOUT_AMOUNT_CHANGED"
    assert in_session(db, failed_payments_waiting) == {}

    def look_up(looked_up):
        in_session(
            db,
            lambda s: poll_payout_line(
                s,
                reason="Focused staff payout action",
                line_id=looked_up.id,
                actor_user_id=graph.admin.id,
                adapter=adapter,
            ),
        )

    if second_sent:
        assert send_due(db, settings, adapter) == ["resolved"]
        [second] = fetch(db, PayoutBatchLine, PayoutBatchLine.id != line.id)
        adapter.statuses[second.provider_transfer_reference] = "success"
        look_up(second)

    # Paystack completes the first transfer after all.
    adapter.statuses[ref] = "success"
    look_up(line)
    first, second = lines(db)
    assert first.status == "succeeded"
    alerts = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "duplicate_payment")
    if second_sent:
        assert second.status == "succeeded" and len(adapter.calls) == 2
        [alert] = alerts
        assert alert.detail["trip_session_ids"] == [str(entry.trip_session_id)]
        assert set(alert.detail["succeeded_line_ids"]) == {str(first.id), str(second.id)}
    else:
        assert (second.status, second.void_reason) == ("void", "earlier_payment_succeeded")
        assert intent_of(db, second.id).state == "cancelled"
        assert len(adapter.calls) == 1 and alerts == []
