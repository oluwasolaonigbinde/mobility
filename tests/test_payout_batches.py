"""Finance's Pay: what it freezes, and what it refuses with nothing saved."""

import asyncio
import hashlib
import json
from decimal import Decimal
from uuid import uuid4

import pytest
from payout_fixtures import (
    fetch,
    in_session,
    lines,
    pay_ready,
    pay_row,
    raise_flag,
    seed_released_pay,
)
from sqlalchemy import update
from test_mny03a_earnings_release import build_graph, create_flag

from app.adapters.disbursement import DisabledDisbursementAdapter, FakeDisbursementAdapter
from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutLineEntry,
    PayoutSubmissionIntent,
)
from app.services.disbursements import claim_payout_submission_intent
from app.services.fraud_holds import lock_fraud_hold_scope


def _sha(value) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def two_drivers(db):
    graphs = [build_graph(db, f"pay-{uuid4().hex[:8]}") for _ in range(2)]

    async def seed(session):
        await seed_released_pay(session, graphs[0], amount="10.01")
        await seed_released_pay(session, graphs[0], amount="20.29")
        await seed_released_pay(session, graphs[1], amount="7.00")

    in_session(db, seed)
    return graphs


def test_pay_freezes_one_payment_per_driver_and_sends_nothing_itself(db_sessionmaker) -> None:
    db = db_sessionmaker
    graphs = two_drivers(db)
    fake = FakeDisbursementAdapter()
    result = in_session(db, lambda session: pay_ready(session, *graphs, adapter=fake))
    assert result == {
        "transfer_count": 2,
        "total_amount": Decimal("37.30"),
        "currency": "NGN",
        "queued": True,
    }
    assert fake.calls == []
    [batch] = fetch(db, PayoutBatch)
    assert (batch.status, batch.approval_mode, batch.total_amount) == (
        "reserved",
        "manual",
        Decimal("37.30"),
    )
    assert batch.created_by_user_id == batch.approved_by_user_id == graphs[0].admin.id
    assert batch.approved_at is not None and batch.submitted_at is None
    stored = {line.driver_profile_id: line for line in fetch(db, PayoutBatchLine)}
    assert {driver: line.amount for driver, line in stored.items()} == {
        graphs[0].profile.id: Decimal("30.30"),
        graphs[1].profile.id: Decimal("7.00"),
    }
    for line in stored.values():
        parts = fetch(db, PayoutLineEntry, PayoutLineEntry.line_id == line.id)
        assert sum(part.amount for part in parts) == line.amount
        assert line.instruction == {
            "entries_fingerprint": _sha(
                sorted([str(part.ledger_entry_id), f"{part.amount:.2f}"] for part in parts)
            ),
            "payee_version_id": str(line.payee_version_id),
            "bank_account_version_id": str(line.bank_account_version_id),
            "amount": f"{line.amount:.2f}",
            "currency": "NGN",
        }
        assert line.instruction_fingerprint == _sha(line.instruction)
        assert line.idempotency_key == _sha(
            {
                "scope": "cardvert-payout-line-v1",
                "batch_id": str(batch.id),
                "instruction_fingerprint": line.instruction_fingerprint,
            }
        )
        [intent] = fetch(
            db, PayoutSubmissionIntent, PayoutSubmissionIntent.payout_batch_line_id == line.id
        )
        assert (intent.state, intent.instruction, intent.idempotency_key) == (
            "pending",
            line.instruction,
            line.idempotency_key,
        )
    assert batch.instruction_set_fingerprint == _sha(
        {
            "currency": "NGN",
            "total_amount": "37.30",
            "line_fingerprints": sorted(line.instruction_fingerprint for line in stored.values()),
        }
    )
    [audit] = fetch(db, AuditEvent, AuditEvent.action == "admin.payout_batch.approved")
    assert (audit.actor_user_id, audit.entity_id) == (graphs[0].admin.id, str(batch.id))
    assert audit.event_metadata == {
        "transfer_count": 2,
        "total_amount": "37.30",
        "currency": "NGN",
    }


def test_a_changed_payment_is_never_sent(db_sessionmaker) -> None:
    db = db_sessionmaker
    graphs = two_drivers(db)
    in_session(db, lambda session: pay_ready(session, *graphs))
    line, other = fetch(db, PayoutBatchLine)
    [batch] = fetch(db, PayoutBatch)
    [part, *_] = fetch(db, PayoutLineEntry, PayoutLineEntry.line_id == line.id)
    [intent] = fetch(
        db, PayoutSubmissionIntent, PayoutSubmissionIntent.payout_batch_line_id == line.id
    )
    changes = [
        (PayoutBatchLine, line, "amount", Decimal("99.00")),
        (PayoutBatchLine, line, "currency", "USD"),
        (PayoutBatchLine, line, "payee_version_id", other.payee_version_id),
        (PayoutBatchLine, line, "bank_account_version_id", other.bank_account_version_id),
        (PayoutBatchLine, line, "instruction", {**line.instruction, "amount": "99.00"}),
        (PayoutBatchLine, line, "idempotency_key", "f" * 64),
        (PayoutLineEntry, part, "amount", part.amount + 1),
        (PayoutBatch, batch, "total_amount", Decimal("99.00")),
        (PayoutBatch, batch, "instruction_set_fingerprint", "f" * 64),
        (PayoutSubmissionIntent, intent, "idempotency_key", "e" * 64),
    ]
    fake = FakeDisbursementAdapter()
    for model, row, column, value in changes:
        keys = [key == getattr(row, key.name) for key in model.__table__.primary_key]

        def write(new, *, model=model, keys=keys, column=column):
            in_session(db, lambda s: s.execute(update(model).where(*keys).values(**{column: new})))

        write(value)
        with pytest.raises(AppError) as refused:
            asyncio.run(claim_payout_submission_intent(db, intent_id=intent.id, adapter=fake))
        assert refused.value.code in {
            "PAYOUT_INSTRUCTION_CHANGED",
            "PAYOUT_BATCH_CHANGED",
            "PAYOUT_SUBMISSION_INTENT_CONFLICT",
        }, column
        write(getattr(row, column))
    assert asyncio.run(claim_payout_submission_intent(db, intent_id=intent.id, adapter=fake))


def test_pay_refuses_with_nothing_saved(db_sessionmaker) -> None:
    """Every row must be what the person confirmed, for every driver they chose."""
    db = db_sessionmaker
    paid, held = two_drivers(db)
    nobody = build_graph(db, f"nobody-{uuid4().hex[:8]}")
    create_flag(db, held)

    ready, on_hold = (
        in_session(db, lambda session, graph=graph, amount=amount: pay_row(session, graph, amount))
        for graph, amount in ((paid, "30.30"), (held, "7.00"))
    )

    def refusal(*rows, **request):
        with pytest.raises(AppError) as refused:
            in_session(db, lambda session: pay_ready(session, paid, rows=rows, **request))
        return refused.value.code

    changed = "PAYOUT_AMOUNT_CHANGED"
    assert refusal(ready.model_copy(update={"amount": Decimal("30.29")})) == changed
    assert refusal(ready, currency="USD") == changed
    # Nothing can be sent for the held driver or the one without any pay.
    assert refusal(ready, on_hold) == changed
    unknown = ready.model_copy(update={"driver_profile_id": nobody.profile.id})
    assert refusal(ready, unknown) == changed
    assert refusal(ready, ready) == refusal() == "PAYOUT_ROWS_INVALID"
    assert fetch(db, PayoutBatch) == [] and lines(db) == []
    assert fetch(db, AuditEvent, AuditEvent.action == "admin.payout_batch.approved") == []
    in_session(db, lambda session: pay_ready(session, paid, expected="30.30"))


def test_submission_fails_closed_without_approved_provider(db_sessionmaker) -> None:
    db = db_sessionmaker
    paid, _ = two_drivers(db)
    with pytest.raises(AppError) as refused:
        in_session(db, lambda s: pay_ready(s, paid, adapter=DisabledDisbursementAdapter()))
    assert refused.value.code == "DISBURSEMENT_PROVIDER_UNAVAILABLE"
    assert fetch(db, PayoutBatch) == []


def test_two_people_paying_a_driver_at_once_pay_once(postgis_db_sessionmaker) -> None:
    db = postgis_db_sessionmaker
    [graph, _] = two_drivers(db)

    async def attempt():
        async with db() as session:
            try:
                await pay_ready(session, graph, expected="30.30")
                await session.commit()
                return "paid"
            except AppError as exc:
                return exc.code

    async def both():
        return await asyncio.wait_for(asyncio.gather(attempt(), attempt()), 30)

    assert sorted(asyncio.run(both())) == ["PAYOUT_AMOUNT_CHANGED", "paid"]
    assert len(lines(db)) == 1


def test_pay_waits_for_a_flag_being_raised(postgis_db_sessionmaker) -> None:
    db = postgis_db_sessionmaker
    [graph, _] = two_drivers(db)

    async def attempt():
        async with db() as session:
            try:
                await pay_ready(session, graph, expected="30.30")
            except AppError as exc:
                return exc.code

    async def race():
        async with db() as holder:
            await lock_fraud_hold_scope(holder, graph.trip.id)
            task = asyncio.create_task(attempt())
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(task), timeout=1)
            await raise_flag(holder, graph.trip)
            await holder.commit()
        return await asyncio.wait_for(task, 30)

    assert asyncio.run(race()) == "PAYOUT_AMOUNT_CHANGED"
    assert lines(db) == []
