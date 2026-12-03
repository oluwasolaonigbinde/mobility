import asyncio
from datetime import UTC, datetime
from uuid import uuid4

from conftest import auth_headers, create_test_user
from sqlalchemy import select
from test_mny03a_earnings_release import build_graph
from test_payout_batches import _seed_authority

from app.adapters.disbursement import FakeDisbursementAdapter
from app.api.v1.disbursements import get_disbursement_adapter
from app.models.disbursement import PayoutBatchLine, PayoutSubmissionIntent
from app.models.user import UserRole
from app.services.disbursements import process_payout_submission_intent


async def _run_submission_worker(db_sessionmaker, fake) -> None:
    async with db_sessionmaker() as session:
        intent_id = await session.scalar(select(PayoutSubmissionIntent.id))
    assert (
        await process_payout_submission_intent(db_sessionmaker, intent_id=intent_id, adapter=fake)
        == "resolved"
    )


def test_reconciliation_api_allows_reasoned_same_admin_and_verified_line_finality(
    db_client, db_sessionmaker
) -> None:
    graph = build_graph(db_sessionmaker, f"reconcile-api-{uuid4().hex[:8]}")
    reconciler = create_test_user(
        db_sessionmaker,
        email=f"reconcile-api-worker-{uuid4().hex}@example.com",
        role=UserRole.ADMIN,
    )

    async def seed():
        async with db_sessionmaker() as session:
            entry = await _seed_authority(session, graph)
            await session.commit()
            return entry.id

    entry_id = asyncio.run(seed())
    maker_headers = auth_headers(db_client, graph.admin.email)
    reconciler_headers = auth_headers(db_client, reconciler.email)
    fake = FakeDisbursementAdapter()
    db_client.app.dependency_overrides[get_disbursement_adapter] = lambda: fake

    paid = db_client.post(
        "/api/v1/admin/payout-batches/pay",
        headers=maker_headers,
        json={
            "request_id": str(uuid4()),
            "ledger_entry_ids": [str(entry_id)],
            "expected_total": "100.00",
            "currency": "NGN",
        },
    )
    assert paid.status_code == 200, paid.text
    assert fake.calls == []
    asyncio.run(_run_submission_worker(db_sessionmaker, fake))

    async def sent_line() -> PayoutBatchLine:
        async with db_sessionmaker() as session:
            return (await session.scalars(select(PayoutBatchLine))).one()

    line = asyncio.run(sent_line())
    assert line.status == "submitted"
    fake.set_poll_result(
        provider_transfer_reference=line.provider_transfer_reference,
        provider_event_id="api-poll-success",
        outcome="succeeded",
        occurred_at=datetime(2026, 8, 23, 12, 0, tzinfo=UTC),
    )
    # "Check now": any Finance login may ask; a repeat is idempotent.
    maker_poll = db_client.post(
        f"/api/v1/admin/payout-batches/lines/{line.id}/poll", headers=maker_headers
    )
    assert maker_poll.status_code == 200, maker_poll.text
    reconciled = db_client.post(
        f"/api/v1/admin/payout-batches/lines/{line.id}/poll", headers=reconciler_headers
    )
    assert reconciled.status_code == 200
    assert reconciled.json()["status"] == "paid"
    assert reconciled.json()["paid_at"] is not None
    earnings = db_client.get(
        "/api/v1/driver/earnings/summary",
        headers=auth_headers(db_client, graph.driver.email),
    )
    assert earnings.status_code == 200
    totals = earnings.json()["totals_by_currency"][0]
    assert totals["available_amount"] == "0.00"
    assert totals["paid_amount"] == "100.00"
    assert totals["lifetime_earned_amount"] == "100.00"
