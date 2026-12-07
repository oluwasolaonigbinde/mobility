"""REQ-346 round 3 A1: a Pay request id is one payment decision. An exact
replay returns the first result, even after the payment settled; the same id
with another selection, total or currency is refused; recovery through Pay
itself (partial and full) replays without a second draft or audit."""

import asyncio
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from conftest import auth_headers
from sqlalchemy import func, select
from test_mny03a_earnings_release import build_graph
from test_payout_batches import _seed_authority
from test_payout_reconciliation import _admins
from test_payout_recoveries import seed_debt
from test_r22_conservation_postgresql import NOW, _poll

from app.adapters.disbursement import FakeDisbursementAdapter
from app.api.v1.disbursements import get_disbursement_adapter
from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutRecoveryOffset,
    PayoutSubmissionIntent,
)
from app.models.payout import EarningsLedgerEntry
from app.services.disbursements import pay_driver_entries, process_payout_submission_intent

PAY = "/api/v1/admin/payout-batches/pay"


def test_replay_after_settlement_returns_the_first_result_and_changes_are_refused(
    db_client, db_sessionmaker
):
    graph = build_graph(db_sessionmaker, f"pay-replay-{uuid4().hex[:8]}")
    _, reconciler = _admins(db_sessionmaker, "pay-replay")
    adapter = FakeDisbursementAdapter()

    async def seed():
        async with db_sessionmaker() as session:
            first = await _seed_authority(session, graph)
            other = await _seed_authority(session, graph, amount="5.00")
            await session.commit()
            return first.id, other.id

    entry_id, other_id = asyncio.run(seed())
    db_client.app.dependency_overrides[get_disbursement_adapter] = lambda: adapter
    headers = auth_headers(db_client, graph.admin.email)
    body = {
        "request_id": str(uuid4()),
        "ledger_entry_ids": [str(entry_id)],
        "expected_total": "100.00",
        "currency": "NGN",
    }
    paid = db_client.post(PAY, headers=headers, json=body)
    assert paid.status_code == 200, paid.text

    async def settle():
        async with db_sessionmaker() as session:
            intent_id = await session.scalar(select(PayoutSubmissionIntent.id))
        assert (
            await process_payout_submission_intent(
                db_sessionmaker, intent_id=intent_id, adapter=adapter
            )
            == "resolved"
        )
        async with db_sessionmaker() as session:
            line = await session.scalar(select(PayoutBatchLine))
            await _poll(
                session,
                adapter=adapter,
                line=line,
                reconciler_id=reconciler.id,
                outcome="succeeded",
                event=f"pay-replay-{uuid4().hex}",
                occurred_at=NOW,
            )
            await session.commit()
            return (await session.get(PayoutBatchLine, line.id)).status

    assert asyncio.run(settle()) == "succeeded"
    replay = db_client.post(PAY, headers=headers, json=body)
    assert replay.status_code == 200 and replay.json() == paid.json()

    for changed in (
        {"ledger_entry_ids": [str(entry_id), str(other_id)], "expected_total": "105.00"},
        {"ledger_entry_ids": [str(other_id)], "expected_total": "5.00"},
        {"expected_total": "99.00"},
        {"currency": "USD"},
    ):
        refused = db_client.post(PAY, headers=headers, json={**body, **changed})
        assert refused.status_code == 409, changed
        assert refused.json()["error"]["code"] == "PAYOUT_DRAFT_RETRY_CONFLICT"

    async def batch_count():
        async with db_sessionmaker() as session:
            return await session.scalar(select(func.count(PayoutBatch.id)))

    assert asyncio.run(batch_count()) == 1


@pytest.mark.parametrize(
    "payable,expected,queued", [("10000.00", "9900.00", True), ("40.00", "0.00", False)]
)
def test_recovery_through_pay_replays_without_a_second_draft_or_audit(
    db_sessionmaker, payable, expected, queued
):
    """Partial recovery (the payment goes out net of the driver's debt) and
    full recovery (the debt takes the whole pay; nothing is queued)."""
    graph = build_graph(db_sessionmaker, f"pay-recovery-{uuid4().hex[:8]}")
    adapter = FakeDisbursementAdapter()
    request_id = uuid4()

    async def seed():
        async with db_sessionmaker() as session:
            funding, _ = await seed_debt(session, graph, payable=payable)
            await session.commit()
            return funding.id

    funding_id = asyncio.run(seed())

    async def pay(total=expected):
        async with db_sessionmaker() as session:
            result = await pay_driver_entries(
                session,
                request_id=request_id,
                ledger_entry_ids=(funding_id,),
                expected_total=Decimal(total),
                currency="NGN",
                actor_user_id=graph.admin.id,
                adapter=adapter,
            )
            await session.commit()
            return result

    async def state():
        async with db_sessionmaker() as session:
            return (
                await session.scalar(select(func.count(PayoutBatch.id))),
                await session.scalar(
                    select(func.count(PayoutRecoveryOffset.id)).where(
                        PayoutRecoveryOffset.request_id == request_id
                    )
                ),
                await session.scalar(select(func.count(AuditEvent.id))),
            )

    first = asyncio.run(pay())
    assert first["queued"] is queued
    assert first["total_amount"] == Decimal(expected)
    assert first["line_count"] == first["driver_count"] == (1 if queued else 0)
    before = asyncio.run(state())
    # One batch holds the earlier paid trip; Pay adds one only when it queues.
    assert before[0] == (2 if queued else 1)
    assert before[1] == 1
    assert asyncio.run(pay()) == first
    assert asyncio.run(state()) == before
    with pytest.raises(AppError) as conflict:
        asyncio.run(pay(total="1.00"))
    assert conflict.value.code == "PAYOUT_DRAFT_RETRY_CONFLICT"
    assert adapter.calls == []


@pytest.mark.parametrize(
    "with_single,paid_counts,total",
    [(True, (3, 2), "170.00"), (False, (2, 1), "100.00")],
    ids=["three-chosen-two-paid", "two-chosen-one-paid"],
)
def test_pay_counts_drivers_paid_and_payments_apart(
    db_client, db_sessionmaker, with_single, paid_counts, total
):
    """REQ-356: one driver has two pay entries, one has one, and one driver's
    pay goes whole against money owed back. The To pay rows say how many
    payments each sends. Choosing all three, Pay answers three payments to two
    drivers; choosing only the two-entry driver and the one who owes, two
    payments to one driver. An exact replay answers the same."""
    graphs = [
        build_graph(db_sessionmaker, f"pay-count-{index}-{uuid4().hex[:8]}") for index in range(3)
    ]
    two, one, owing = graphs

    async def seed():
        async with db_sessionmaker() as session:
            first = await _seed_authority(session, two, amount="60.00")
            second = EarningsLedgerEntry(
                **{
                    column.name: getattr(first, column.name)
                    for column in EarningsLedgerEntry.__table__.columns
                    if column.name not in {"id", "amount", "created_at", "updated_at"}
                },
                amount=Decimal("40.00"),
            )
            session.add(second)
            single = await _seed_authority(session, one, amount="70.00")
            absorbed, _ = await seed_debt(session, owing, payable="40.00")
            await session.commit()
            return {
                two.profile.id: [first.id, second.id],
                one.profile.id: [single.id],
                owing.profile.id: [absorbed.id],
            }

    entries = asyncio.run(seed())
    db_client.app.dependency_overrides[get_disbursement_adapter] = lambda: FakeDisbursementAdapter()
    headers = auth_headers(db_client, two.admin.email)
    listed = db_client.get("/api/v1/admin/payout-batches/eligible?manual=false", headers=headers)
    assert listed.status_code == 200, listed.text
    rows = {
        row["driver_profile_id"]: row
        for row in listed.json()["items"]
        if row["driver_profile_id"] in {str(driver_id) for driver_id in entries}
    }
    assert {
        driver_id: (
            sorted(rows[str(driver_id)]["ledger_entry_ids"]),
            rows[str(driver_id)]["amount"],
            rows[str(driver_id)]["payment_count"],
        )
        for driver_id in entries
    } == {
        two.profile.id: (
            sorted(str(entry_id) for entry_id in entries[two.profile.id]),
            "100.00",
            2,
        ),
        one.profile.id: ([str(entries[one.profile.id][0])], "70.00", 1),
        owing.profile.id: ([str(entries[owing.profile.id][0])], "0.00", 0),
    }

    chosen = [two, owing, *([one] if with_single else [])]
    body = {
        "request_id": str(uuid4()),
        "ledger_entry_ids": [
            str(entry_id) for graph in chosen for entry_id in entries[graph.profile.id]
        ],
        "expected_total": total,
        "currency": "NGN",
    }
    paid = db_client.post(PAY, headers=headers, json=body)
    assert paid.status_code == 200, paid.text
    assert paid.json() == {
        "line_count": paid_counts[0],
        "driver_count": paid_counts[1],
        "total_amount": total,
        "currency": "NGN",
        "queued": True,
    }
    replay = db_client.post(PAY, headers=headers, json=body)
    assert replay.status_code == 200 and replay.json() == paid.json()

    async def stored():
        async with db_sessionmaker() as session:
            return set(
                await session.scalars(
                    select(PayoutBatchLine.ledger_entry_id).where(
                        PayoutBatchLine.batch_id == UUID(body["request_id"])
                    )
                )
            )

    # Exactly the chosen entries that had cash left became payments, and no other.
    assert asyncio.run(stored()) == {
        *entries[two.profile.id],
        *(entries[one.profile.id] if with_single else []),
    }
