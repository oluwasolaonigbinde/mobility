import asyncio
from uuid import uuid4

from conftest import auth_headers, create_test_user
from sqlalchemy import select
from test_mny03a_earnings_release import build_graph
from test_payout_batches import _seed_authority

from app.adapters.disbursement import FakeDisbursementAdapter
from app.api.v1.disbursements import get_disbursement_adapter
from app.models.disbursement import PayoutBatch, PayoutSubmissionIntent
from app.models.user import UserRole
from app.services.disbursements import process_payout_submission_intent


def test_pay_api_queues_one_step_and_fails_closed_without_a_provider(
    db_client, db_sessionmaker
) -> None:
    """REQ-346 round 3 A1: Pay creates, reserves, approves and queues in one
    transaction; with payments not connected it refuses and saves nothing."""
    graph = build_graph(db_sessionmaker, f"api-{uuid4().hex[:8]}")

    async def seed():
        async with db_sessionmaker() as session:
            entry = await _seed_authority(session, graph)
            await session.commit()
            return entry.id

    entry_id = asyncio.run(seed())
    headers = auth_headers(db_client, graph.admin.email)
    body = {
        "request_id": str(uuid4()),
        "ledger_entry_ids": [str(entry_id)],
        "expected_total": "100.00",
        "currency": "NGN",
    }

    unavailable = db_client.post("/api/v1/admin/payout-batches/pay", headers=headers, json=body)
    assert unavailable.status_code == 503
    assert unavailable.json()["error"]["code"] == "DISBURSEMENT_PROVIDER_UNAVAILABLE"

    async def batch_count() -> int:
        async with db_sessionmaker() as session:
            return len((await session.scalars(select(PayoutBatch.id))).all())

    assert asyncio.run(batch_count()) == 0

    fake = FakeDisbursementAdapter()
    db_client.app.dependency_overrides[get_disbursement_adapter] = lambda: fake
    changed = db_client.post(
        "/api/v1/admin/payout-batches/pay",
        headers=headers,
        json={**body, "request_id": str(uuid4()), "expected_total": "99.00"},
    )
    assert changed.status_code == 409
    assert changed.json()["error"]["code"] == "PAYOUT_AMOUNT_CHANGED"
    assert asyncio.run(batch_count()) == 0

    paid = db_client.post("/api/v1/admin/payout-batches/pay", headers=headers, json=body)
    replayed = db_client.post("/api/v1/admin/payout-batches/pay", headers=headers, json=body)
    assert paid.status_code == replayed.status_code == 200, paid.text
    assert paid.json() == replayed.json()
    assert paid.json() == {
        "line_count": 1,
        "driver_count": 1,
        "total_amount": "100.00",
        "currency": "NGN",
        "queued": True,
    }
    assert fake.calls == []
    sending = db_client.get(
        "/api/v1/admin/payout-lines", headers=headers, params={"state": "sending"}
    )
    assert sending.status_code == 200
    assert [row["status"] for row in sending.json()["items"]] == ["sending"]
    assert sending.json()["items"][0]["by_name"] == graph.admin.full_name

    async def run_worker():
        async with db_sessionmaker() as session:
            intent_id = await session.scalar(select(PayoutSubmissionIntent.id))
        return await process_payout_submission_intent(
            db_sessionmaker, intent_id=intent_id, adapter=fake
        )

    assert asyncio.run(run_worker()) == "resolved"
    assert len(fake.calls) == 1


def test_pay_api_is_staff_only(db_client, db_sessionmaker) -> None:
    driver = create_test_user(
        db_sessionmaker,
        email=f"batch-api-driver-{uuid4().hex}@example.com",
        role=UserRole.DRIVER,
    )
    denied = db_client.post(
        "/api/v1/admin/payout-batches/pay",
        headers=auth_headers(db_client, driver.email),
        json={
            "request_id": str(uuid4()),
            "ledger_entry_ids": [str(uuid4())],
            "expected_total": "1.00",
            "currency": "NGN",
        },
    )
    assert denied.status_code == 403
