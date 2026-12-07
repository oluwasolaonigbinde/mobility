"""REQ-346 round 3 A3: Retry sends one failed payment again in one step; the
failed_payments count, the Overview and the payment list agree before and
after, and the payment's failed-payment alert closes with it."""

import asyncio
from uuid import uuid4

import pytest
from conftest import auth_headers
from sqlalchemy import select
from test_mny03a_earnings_release import build_graph
from test_payout_reconciliation import _admins, _submitted_batch
from test_r22_conservation_postgresql import NOW, _poll

from app.adapters.disbursement import FakeDisbursementAdapter
from app.api.v1.disbursements import get_disbursement_adapter
from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.disbursement import PayoutAutomaticAlert


def test_retry_clears_the_failed_payment_everywhere_and_closes_its_alert(
    db_client, db_sessionmaker
):
    graph = build_graph(db_sessionmaker, f"retry-api-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db_sessionmaker, "retry-api")
    adapter = FakeDisbursementAdapter()

    async def fail():
        async with db_sessionmaker() as session:
            _, lines, entries = await _submitted_batch(session, graph, checker, adapter)
            await _poll(
                session,
                adapter=adapter,
                line=lines[0],
                reconciler_id=reconciler.id,
                outcome="failed",
                event=f"retry-api-failed-{uuid4().hex}",
                occurred_at=NOW,
            )
            # The alert scan raises this for an automatic run's failed payment.
            alert = PayoutAutomaticAlert(
                kind="failed_payment",
                dedupe_key=uuid4().hex,
                detail={},
                line_id=lines[0].id,
                batch_id=lines[0].batch_id,
                ledger_entry_id=entries[0].id,
            )
            session.add(alert)
            await session.commit()
            return lines[0].id, entries[0].id, alert.id

    line_id, entry_id, alert_id = asyncio.run(fail())
    db_client.app.dependency_overrides[get_disbursement_adapter] = lambda: adapter
    headers = auth_headers(db_client, graph.admin.email)

    def counts() -> tuple[int, int, int]:
        badges = db_client.get("/api/v1/admin/badge-summary", headers=headers).json()
        overview = db_client.get("/api/v1/admin/overview-summary", headers=headers).json()
        [source] = [row for row in overview["sources"] if row["id"] == "failed_payments"]
        listed = db_client.get(
            "/api/v1/admin/payout-lines", headers=headers, params={"state": "failed"}
        ).json()
        return badges["source_counts"]["failed_payments"], source["count"], listed["total"]

    assert counts() == (1, 1, 1)
    # The failed payment's own alert is never a second Problems row.
    alerts = db_client.get("/api/v1/admin/payouts/automatic/alerts", headers=headers).json()
    assert alert_id not in {row["id"] for row in alerts["items"]}

    retry = f"/api/v1/admin/payout-batches/lines/{line_id}/retry"
    sent = db_client.post(retry, headers=headers)
    assert sent.status_code == 200, sent.text
    assert sent.json() == {
        "line_count": 1,
        "driver_count": 1,
        "total_amount": "100.00",
        "currency": "NGN",
        "queued": True,
    }
    assert counts() == (0, 0, 0)
    sending = db_client.get(
        "/api/v1/admin/payout-lines", headers=headers, params={"state": "sending"}
    ).json()
    [new_line] = sending["items"]
    assert new_line["by_name"] == graph.admin.full_name

    again = db_client.post(retry, headers=headers)
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "PAYOUT_LINE_ALREADY_RETRIED"
    not_failed = db_client.post(
        f"/api/v1/admin/payout-batches/lines/{new_line['id']}/retry", headers=headers
    )
    assert not_failed.status_code == 409
    assert not_failed.json()["error"]["code"] == "PAYOUT_LINE_NOT_FAILED"
    mixed = db_client.post(
        "/api/v1/admin/payout-batches/pay",
        headers=headers,
        json={
            "request_id": str(uuid4()),
            "ledger_entry_ids": [str(entry_id)],
            "expected_total": "100.00",
            "currency": "USD",
        },
    )
    assert mixed.status_code == 422
    assert mixed.json()["error"]["code"] == "PAYOUT_CURRENCY_MIXED"

    async def inspect():
        async with db_sessionmaker() as session:
            alert = await session.get(PayoutAutomaticAlert, alert_id)
            assert alert.resolved_at is not None
            assert alert.resolved_by_user_id == graph.admin.id
            assert alert.resolution_note == "Sent again"
            audit = await session.scalar(
                select(AuditEvent).where(
                    AuditEvent.action == "admin.payout_automatic_alert.resolved",
                    AuditEvent.entity_id == str(alert_id),
                )
            )
            assert audit is not None and audit.actor_user_id == graph.admin.id

    asyncio.run(inspect())


def test_retry_after_the_retried_payment_was_cancelled_before_sending(db_sessionmaker):
    """A2: the payment sent again was cancelled before it ever reached the bank
    (the person who retried it left Finance); the failure can be retried again
    by a current Finance login, and the new payment chains from the cancelled
    one."""
    from app.models.disbursement import PayoutBatchLine, PayoutSubmissionIntent
    from app.models.user import User
    from app.services.disbursements import (
        process_payout_submission_intent,
        retry_failed_payout_line,
    )

    graph = build_graph(db_sessionmaker, f"retry-cancelled-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db_sessionmaker, "retry-cancelled")
    adapter = FakeDisbursementAdapter()

    async def exercise():
        async with db_sessionmaker() as session:
            _, lines, _ = await _submitted_batch(session, graph, checker, adapter)
            failed_id = lines[0].id
            await _poll(
                session,
                adapter=adapter,
                line=lines[0],
                reconciler_id=reconciler.id,
                outcome="failed",
                event=f"retry-cancelled-{uuid4().hex}",
                occurred_at=NOW,
            )
            await session.commit()
        async with db_sessionmaker() as session:
            _, [first_retry] = await retry_failed_payout_line(
                session, line_id=failed_id, actor_user_id=graph.admin.id, adapter=adapter
            )
            first_retry_id = first_retry.id
            (await session.get(User, graph.admin.id)).status = "suspended"
            await session.commit()
        async with db_sessionmaker() as session:
            intent_id = await session.scalar(
                select(PayoutSubmissionIntent.id).where(
                    PayoutSubmissionIntent.payout_batch_line_id == first_retry_id
                )
            )
        assert (
            await process_payout_submission_intent(
                db_sessionmaker, intent_id=intent_id, adapter=adapter
            )
            == "skipped"
        )
        async with db_sessionmaker() as session:
            cancelled = await session.get(PayoutBatchLine, first_retry_id)
            assert (cancelled.status, cancelled.reservation_active) == ("void", False)
            _, [second_retry] = await retry_failed_payout_line(
                session, line_id=failed_id, actor_user_id=reconciler.id, adapter=adapter
            )
            await session.commit()
            assert second_retry.predecessor_line_id == first_retry_id
            assert second_retry.status == "reserved" and second_retry.reservation_active
            with pytest.raises(AppError) as again:
                await retry_failed_payout_line(
                    session, line_id=failed_id, actor_user_id=reconciler.id, adapter=adapter
                )
            assert again.value.code == "PAYOUT_LINE_ALREADY_RETRIED"
            return second_retry.id

    second_id = asyncio.run(exercise())

    async def send():
        async with db_sessionmaker() as session:
            intent_id = await session.scalar(
                select(PayoutSubmissionIntent.id).where(
                    PayoutSubmissionIntent.payout_batch_line_id == second_id
                )
            )
        return await process_payout_submission_intent(
            db_sessionmaker, intent_id=intent_id, adapter=adapter
        )

    assert asyncio.run(send()) == "resolved"
    assert len(adapter.calls) == 2  # the original payment and the second retry only


@pytest.mark.parametrize("taken", ["30.00", "100.00"])
def test_a_correction_after_the_failure_lowers_what_retry_sends(db_client, db_sessionmaker, taken):
    """`retry_amount` is exactly what Retry sends: a correction between the
    failure and the retry lowers it. A correction that takes all the trip's
    pay leaves nothing unpaid, so the payment is no longer a failed payment
    waiting for Finance (A3) anywhere, and Retry refuses it."""
    from decimal import Decimal

    from app.models.payout import EarningsLedgerEntry

    graph = build_graph(db_sessionmaker, f"retry-amount-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db_sessionmaker, "retry-amount")
    adapter = FakeDisbursementAdapter()

    async def fail_then_correct():
        async with db_sessionmaker() as session:
            _, lines, entries = await _submitted_batch(session, graph, checker, adapter)
            await _poll(
                session,
                adapter=adapter,
                line=lines[0],
                reconciler_id=reconciler.id,
                outcome="failed",
                event=f"retry-amount-failed-{uuid4().hex}",
                occurred_at=NOW,
            )
            entry = entries[0]
            session.add(
                EarningsLedgerEntry(
                    driver_profile_id=entry.driver_profile_id,
                    driver_user_id=entry.driver_user_id,
                    campaign_id=entry.campaign_id,
                    trip_session_id=entry.trip_session_id,
                    vehicle_id=entry.vehicle_id,
                    entry_type="reversal",
                    status="available",
                    amount=Decimal(taken),
                    currency="NGN",
                    occurred_at=NOW,
                    ledger_metadata={"source_entry_id": str(entry.id), "lagos_day": "2026-08-21"},
                )
            )
            await session.commit()
            return lines[0].id

    line_id = asyncio.run(fail_then_correct())
    db_client.app.dependency_overrides[get_disbursement_adapter] = lambda: adapter
    headers = auth_headers(db_client, graph.admin.email)

    def failed_rows():
        response = db_client.get(
            "/api/v1/admin/payout-lines", headers=headers, params={"state": "failed"}
        )
        assert response.status_code == 200, response.text
        return response.json()

    def counts() -> tuple[int, int]:
        badges = db_client.get("/api/v1/admin/badge-summary", headers=headers).json()
        overview = db_client.get("/api/v1/admin/overview-summary", headers=headers).json()
        [source] = [row for row in overview["sources"] if row["id"] == "failed_payments"]
        return badges["source_counts"]["failed_payments"], source["count"]

    retry = f"/api/v1/admin/payout-batches/lines/{line_id}/retry"
    if taken == "100.00":
        assert failed_rows()["total"] == 0
        assert counts() == (0, 0)
        refused = db_client.post(retry, headers=headers)
        assert refused.status_code == 409
        assert refused.json()["error"]["code"] == "PAYOUT_ENTRY_INELIGIBLE"
        return
    [row] = failed_rows()["items"]
    assert (row["amount"], row["retry_amount"]) == ("100.00", "70.00")
    assert counts() == (1, 1)
    sent = db_client.post(retry, headers=headers)
    assert sent.status_code == 200, sent.text
    assert sent.json()["total_amount"] == row["retry_amount"]
    assert failed_rows()["total"] == 0 and counts() == (0, 0)
    sending = db_client.get(
        "/api/v1/admin/payout-lines", headers=headers, params={"state": "sending"}
    ).json()
    assert [(item["amount"], item["retry_amount"]) for item in sending["items"]] == [
        ("70.00", None)
    ]
