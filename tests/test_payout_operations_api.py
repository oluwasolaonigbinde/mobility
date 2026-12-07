import asyncio
from decimal import Decimal
from uuid import UUID, uuid4

from conftest import auth_headers
from sqlalchemy import func, select
from test_mny03a_earnings_release import build_graph
from test_payout_batches import _seed_authority

from app.adapters.disbursement import FakeDisbursementAdapter
from app.api.v1.disbursements import get_disbursement_adapter
from app.models.audit import AuditEvent
from app.models.disbursement import PayoutBatch, PayoutBatchLine


def test_fully_offset_selection_pays_nothing_and_leaves_no_batch(
    postgis_db_client,
    postgis_db_sessionmaker,
):
    """A13(4): a selection that recovery fully absorbs is still payable; Pay
    records the recovery and answers queued false, and a replay agrees."""
    from test_payout_recoveries import seed_debt

    from app.models.disbursement import PayoutRecoveryOffset
    from app.models.payout import EarningsLedgerEntry

    client, db = postgis_db_client, postgis_db_sessionmaker
    graph = build_graph(db, f"offset-api-{uuid4().hex[:8]}")

    async def seed():
        async with db() as session:
            funding, _ = await seed_debt(session, graph, payable="40.00")
            await session.commit()
            return str(funding.id)

    entry_id = asyncio.run(seed())
    headers = auth_headers(client, graph.admin.email)
    listed = client.get("/api/v1/admin/payout-batches/eligible?manual=false", headers=headers)
    assert listed.status_code == 200, listed.text
    [row] = [item for item in listed.json()["items"] if entry_id in item["ledger_entry_ids"]]
    assert row["amount"] == "0.00"
    assert row["payment_count"] == 0  # Settled against the debt: no payment is sent.
    client.app.dependency_overrides[get_disbursement_adapter] = lambda: FakeDisbursementAdapter()
    request_id = str(uuid4())
    body = {
        "request_id": request_id,
        "ledger_entry_ids": [entry_id],
        "expected_total": "0.00",
        "currency": "NGN",
    }
    for _ in range(2):
        settled = client.post("/api/v1/admin/payout-batches/pay", headers=headers, json=body)
        assert settled.status_code == 200, settled.text
        assert settled.json() == {
            "line_count": 0,
            "driver_count": 0,
            "total_amount": "0.00",
            "currency": "NGN",
            "queued": False,
        }

    async def check():
        async with db() as session:
            assert await session.get(PayoutBatch, UUID(request_id)) is None
            assert await session.scalar(select(func.count(PayoutRecoveryOffset.id))) == 1
            credit = await session.get(EarningsLedgerEntry, UUID(entry_id))
            assert credit.status == "paid"
            assert (
                await session.scalar(select(func.count(PayoutBatchLine.id))) == 1
            )  # Original cash only.

    asyncio.run(check())


def test_payout_reads_are_exact_bounded_and_read_only(postgis_db_client, postgis_db_sessionmaker):
    client, sessions = postgis_db_client, postgis_db_sessionmaker
    graph = build_graph(sessions, f"operations-api-{uuid4().hex[:8]}")

    async def seed():
        async with sessions() as session:
            first = await _seed_authority(session, graph, amount="100.07")
            second = await _seed_authority(session, graph, amount="25.03")
            await session.commit()
            return str(first.id), str(second.id)

    async def counts():
        async with sessions() as session:
            return tuple(
                [
                    await session.scalar(select(func.count(model.id)))
                    for model in (AuditEvent, PayoutBatch, PayoutBatchLine)
                ]
            )

    ids = asyncio.run(seed())
    headers = auth_headers(client, graph.admin.email)
    before = asyncio.run(counts())
    eligible = client.get("/api/v1/admin/payout-batches/eligible?manual=false", headers=headers)
    assert eligible.status_code == 200
    rows = eligible.json()["items"]
    assert eligible.json()["total"] == len(rows)
    assert sum(len(row["ledger_entry_ids"]) for row in rows) == 2
    assert {entry for row in rows for entry in row["ledger_entry_ids"]} == set(ids)
    assert {row["driver_name"] for row in rows} == {graph.driver.full_name}
    assert sum(Decimal(row["amount"]) for row in rows) == Decimal("125.10")
    assert all(isinstance(row["amount"], str) for row in rows)
    assert "account_number" not in eligible.text and "0123456789" not in eligible.text
    assert asyncio.run(counts()) == before
    for path in ("/payout-batches/eligible?limit=101", "/payout-lines?state=paid&offset=-1"):
        assert client.get(f"/api/v1/admin{path}", headers=headers).status_code == 422
    assert client.get("/api/v1/admin/payout-lines", headers=headers).status_code == 422

    client.app.dependency_overrides[get_disbursement_adapter] = lambda: FakeDisbursementAdapter()
    paid = client.post(
        "/api/v1/admin/payout-batches/pay",
        headers=headers,
        json={
            "request_id": str(uuid4()),
            "ledger_entry_ids": list(ids),
            "expected_total": "125.10",
            "currency": "NGN",
        },
    )
    assert paid.status_code == 200, paid.text
    assert paid.json()["line_count"] == 2 and paid.json()["queued"] is True
    sending = client.get("/api/v1/admin/payout-lines?state=sending&limit=1", headers=headers).json()
    assert sending["total"] == 2 and len(sending["items"]) == 1
    assert sending["items"][0]["automatic"] is False
    assert sending["items"][0]["sent_at"] is not None
    badges = client.get("/api/v1/admin/badge-summary", headers=headers)
    assert badges.status_code == 200
    assert badges.json()["source_counts"]["failed_payments"] == 0
    position = client.get(
        f"/api/v1/admin/payout-batches/campaigns/{graph.campaign.id}/position", headers=headers
    )
    assert position.status_code == 200
    assert position.json()["items"][0]["reserved"] == "125.10"
    assert position.json()["items"][0]["cash_paid"] == "0.00"
    assert position.json()["items"][0]["provider_verified_paid"] == "0.00"
    assert position.json()["external_blockers"]

    driver_headers = auth_headers(client, graph.driver.email)
    for path in (
        "/payout-batches/eligible",
        "/payout-lines?state=sending",
        f"/payout-batches/campaigns/{graph.campaign.id}/position",
    ):
        assert client.get(f"/api/v1/admin{path}", headers=driver_headers).status_code == 403


def _entry_ids(rows) -> set:
    return {entry for row in rows for entry in row["ledger_entry_ids"]}


def test_reserved_entry_is_not_payable_again(db_sessionmaker):
    from app.services.disbursements import create_payout_batch_draft, reserve_payout_batch
    from app.services.payout_operations import payable_driver_rows

    graph = build_graph(db_sessionmaker, f"reserved-reason-{uuid4().hex[:8]}")

    async def exercise():
        async with db_sessionmaker() as session:
            entry = await _seed_authority(session, graph)
            assert entry.id in _entry_ids(await payable_driver_rows(session, manual=None))
            batch = await create_payout_batch_draft(
                session, currency="NGN", actor_user_id=graph.admin.id, reason="Reserve verified pay"
            )
            _, lines = await reserve_payout_batch(
                session,
                batch_id=batch.id,
                ledger_entry_ids=(entry.id,),
                actor_user_id=graph.admin.id,
                reason="Reserve verified pay",
            )
            assert len(lines) == 1 and lines[0].reservation_active
            assert entry.id not in _entry_ids(await payable_driver_rows(session, manual=None))

    asyncio.run(exercise())


def test_recovery_shows_the_net_amount_pay_will_send(db_sessionmaker):
    from test_payout_recoveries import seed_debt

    from app.services.disbursements import create_payout_batch_draft, reserve_payout_batch
    from app.services.payout_operations import payable_driver_rows

    graph = build_graph(db_sessionmaker, f"recovery-display-{uuid4().hex[:8]}")

    async def exercise():
        async with db_sessionmaker() as session:
            entry, _ = await seed_debt(session, graph, payable="100.07", deduction="25.03")
            [row] = [
                row
                for row in await payable_driver_rows(session, manual=None)
                if entry.id in row["ledger_entry_ids"]
            ]
            assert row["amount"] == Decimal("75.04")
            batch = await create_payout_batch_draft(
                session, currency="NGN", actor_user_id=graph.admin.id, reason="Reserve net payout"
            )
            _, lines = await reserve_payout_batch(
                session,
                batch_id=batch.id,
                ledger_entry_ids=(entry.id,),
                actor_user_id=graph.admin.id,
                reason="Reserve net payout",
            )
            assert len(lines) == 1 and lines[0].amount == row["amount"]
            assert entry.id not in _entry_ids(await payable_driver_rows(session, manual=None))

    asyncio.run(exercise())
