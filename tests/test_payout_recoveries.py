"""REQ-262: an offset settles debt once, independently of bank transfers."""

import asyncio
from decimal import Decimal
from uuid import uuid4

import pytest
from database_guards import guards_lifted
from payout_fixtures import (
    _copy,
    copy_check,
    fetch,
    in_session,
    lines,
    pay_ready,
    pay_row,
    seed_debt,
    seed_released_pay,
    trip_money_position,
)
from sqlalchemy import select
from test_mny03a_earnings_release import build_graph

from app.core.errors import AppError
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutRecoveryOffset,
    PayoutVoidReason,
)
from app.models.payout import EarningsLedgerEntry
from app.models.trip import TripSession
from app.services.payout_lines import lock_batches, void_lines


def new_graph(db, tag):
    return build_graph(db, f"{tag}-{uuid4().hex[:8]}")


def position(session, trip_id):
    return trip_money_position(session, trip_session_id=trip_id, currency="NGN")


@pytest.mark.parametrize(
    "payable,cash,remaining", [("10000.00", "9900.00", "0.00"), ("40.00", "0.00", "60.00")]
)
def test_the_next_payment_takes_debt_once(db_sessionmaker, payable, cash, remaining) -> None:
    """₦100 is owed back. Pay that debt eats whole sends nothing, and either way the same
    request again gives the same answer."""
    db = db_sessionmaker
    graph = new_graph(db, "recovery")
    funding, source = in_session(db, lambda s: seed_debt(s, graph, payable=payable))
    request_id = uuid4()

    def pay():
        return in_session(
            db, lambda s: pay_ready(s, graph, request_id=request_id, expected=Decimal(cash))
        )

    result = pay()
    assert (result["total_amount"], result["queued"]) == (Decimal(cash), cash != "0.00")
    assert pay() == result
    taken = Decimal("100.00") - Decimal(remaining)
    assert [offset.amount for offset in fetch(db, PayoutRecoveryOffset)] == [taken]
    after = in_session(db, lambda s: position(s, source.trip_session_id))
    assert after.debt == Decimal(remaining)
    paid = [line for line in lines(db) if line.batch_id == request_id]
    assert [line.amount for line in paid] == ([Decimal(cash)] if result["queued"] else [])
    if not paid:
        assert fetch(db, PayoutBatch, PayoutBatch.id == request_id) == []
        [entry] = fetch(db, EarningsLedgerEntry, EarningsLedgerEntry.id == funding.id)
        assert entry.status == "paid"


def test_debt_carries_forward_and_returns_if_the_pay_that_settled_it_is_void(
    db_sessionmaker,
) -> None:
    graph = new_graph(db_sessionmaker, "partial")

    async def exercise(session):
        funding, source = await seed_debt(session, graph, payable="40.00")
        assert (await pay_ready(session, graph))["queued"] is False
        await seed_released_pay(session, graph, amount="60.00")
        assert (await pay_ready(session, graph))["queued"] is False
        assert (await position(session, source.trip_session_id)).debt == 0
        async with guards_lifted(session, EarningsLedgerEntry):
            funding.status = "voided"
        assert (await position(session, source.trip_session_id)).debt == Decimal("40.00")

    in_session(db_sessionmaker, exercise)
    assert len(fetch(db_sessionmaker, PayoutRecoveryOffset)) == 2


@pytest.mark.parametrize("cause", ["manual", "recompute"])
def test_settled_debt_returns_if_the_trip_that_settled_it_loses_its_worth(
    db_sessionmaker, cause
) -> None:
    graph = new_graph(db_sessionmaker, "funded")

    async def exercise(session):
        funding, _ = await seed_debt(session, graph, deduction="10000.00")
        assert (await pay_ready(session, graph))["queued"] is False
        session.add(
            _copy(
                funding,
                entry_type="reversal",
                status="available",
                ledger_metadata={"source_entry_id": str(funding.id)}
                if cause == "manual"
                else {"correction_order_id": str(uuid4())},
            )
        )
        await session.flush()
        return await position(session, funding.trip_session_id)

    after = in_session(db_sessionmaker, exercise)
    assert after.cash_paid == 0
    assert after.settled == after.debt == Decimal("10000.00")


def test_a_reversed_transfer_is_owed_again_with_what_was_taken_for_it(db_sessionmaker) -> None:
    """The ₦10,000 came back after ₦100 of it was taken from other pay: all of it can be
    sent, beside the other trip's new ₦100."""
    db = db_sessionmaker
    graph = new_graph(db, "reverse")

    async def exercise(session):
        funding, source = await seed_debt(session, graph)
        await pay_ready(session, graph)
        line = await session.scalar(
            select(PayoutBatchLine).where(PayoutBatchLine.status == "succeeded")
        )
        async with guards_lifted(session, PayoutBatchLine):
            line.status = "failed"
            source.status = "available"
        back = await position(session, source.trip_session_id)
        assert (back.settled, back.batch_payable, back.debt) == (
            Decimal("-100.00"),
            Decimal("10000.00"),
            0,
        )
        await copy_check(
            session, graph.trip, await session.get(TripSession, source.trip_session_id)
        )
        # The payment still waiting to be sent holds the first pay of the other trip.
        await seed_released_pay(session, graph, amount="100.00")
        return funding, source, await pay_ready(session, graph)

    funding, source, result = in_session(db, exercise)
    assert result["total_amount"] == Decimal("10100.00")
    assert lines(db)[-1].paid == {
        funding.trip_session_id: Decimal("100.00"),
        source.trip_session_id: Decimal("10000.00"),
    }
    assert len(fetch(db, PayoutRecoveryOffset)) == 1


def test_two_payments_at_once_take_debt_once(postgis_db_sessionmaker) -> None:
    db = postgis_db_sessionmaker
    graph = new_graph(db, "race")
    in_session(db, lambda s: seed_debt(s, graph))

    async def attempt():
        async with db() as session:
            try:
                await pay_ready(session, graph, expected=Decimal("9900.00"))
                await session.commit()
                return "paid"
            except AppError as exc:
                return exc.code

    async def both():
        return await asyncio.wait_for(asyncio.gather(attempt(), attempt()), 30)

    assert sorted(asyncio.run(both())) == ["PAYOUT_AMOUNT_CHANGED", "paid"]
    assert [offset.amount for offset in fetch(db, PayoutRecoveryOffset)] == [Decimal("100.00")]


def test_offset_migration_rejects_database_mutation(postgis_db_sessionmaker):
    import importlib.util
    from pathlib import Path

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import text, update
    from sqlalchemy.exc import DBAPIError

    db = postgis_db_sessionmaker
    graph = build_graph(db, f"migration-offset-{uuid4().hex[:8]}")
    path = Path(__file__).parents[1] / "alembic/versions/0121_payout_recovery_offsets.py"
    spec = importlib.util.spec_from_file_location("recovery_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    async def exercise():
        async with db() as session:
            connection = await session.connection()

            def migrate(sync):
                sync.execute(text("DROP TABLE payout_recovery_offsets"))
                sync.execute(text("DROP FUNCTION reject_payout_recovery_mutation()"))
                with Operations.context(MigrationContext.configure(sync)):
                    migration.upgrade()
                    migration.downgrade()
                    migration.upgrade()
                # Migration 0135 adds this one.
                sync.execute(
                    text("ALTER TABLE payout_recovery_offsets ADD request_sha256 varchar(64)")
                )

            await connection.run_sync(migrate)
            await seed_debt(session, graph)
            await pay_ready(session, graph)
            with pytest.raises(DBAPIError, match="immutable"):
                async with session.begin_nested():
                    await session.execute(
                        update(PayoutRecoveryOffset).values(amount=Decimal("1.00"))
                    )

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "cause,expected",
    [
        ("deduction", "100.00"),
        ("correction", "100.00"),
        ("duplicate", "100.00"),
        ("void", "1000.00"),
    ],
)
def test_debt_is_cash_above_trip_worth_not_a_fine(db_sessionmaker, cause, expected):
    graph = build_graph(db_sessionmaker, f"worth-{uuid4().hex[:8]}")

    async def exercise():
        async with db_sessionmaker() as session:
            _, source = await seed_debt(
                session,
                graph,
                cash="1000.00" if cause == "void" else "10000.00",
                deduction="200.00" if cause == "void" else "100.00",
            )
            if cause == "void":
                async with guards_lifted(session, EarningsLedgerEntry):
                    source.status = "voided"
            elif cause == "duplicate":
                async with guards_lifted(session, EarningsLedgerEntry):
                    source.amount = Decimal("9900.00")
                deduction = await session.scalar(
                    select(EarningsLedgerEntry).where(
                        EarningsLedgerEntry.trip_session_id == source.trip_session_id,
                        EarningsLedgerEntry.entry_type == "reversal",
                    )
                )
                async with guards_lifted(session, EarningsLedgerEntry):
                    deduction.status = "voided"
            elif cause == "correction":
                deduction = await session.scalar(
                    select(EarningsLedgerEntry).where(
                        EarningsLedgerEntry.trip_session_id == source.trip_session_id,
                        EarningsLedgerEntry.entry_type == "reversal",
                    )
                )
                async with guards_lifted(session, EarningsLedgerEntry):
                    deduction.ledger_metadata = {"correction_order_id": str(uuid4())}
            await session.flush()
            position = await trip_money_position(
                session, trip_session_id=source.trip_session_id, currency="NGN"
            )
            assert position.debt == Decimal(expected)
            assert position.earned_net >= 0

    asyncio.run(exercise())


@pytest.mark.parametrize("outcome", ["void", "failed"])
def test_debt_stays_settled_when_the_rest_of_the_pay_does_not_arrive(
    db_sessionmaker, outcome
) -> None:
    db = db_sessionmaker
    graph = new_graph(db, "kept")

    async def exercise(session):
        funding, source = await seed_debt(session, graph)
        request_id = uuid4()
        await pay_ready(session, graph, request_id=request_id, expected=Decimal("9900.00"))
        payments = await lock_batches(session, [request_id])
        [line] = payments.batch_lines(request_id)
        if outcome == "void":
            await void_lines(
                session,
                payments,
                [line],
                reason=PayoutVoidReason.CANCELLED,
                actor_user_id=graph.admin.id,
            )
        else:
            async with guards_lifted(session, PayoutBatchLine):
                line.status = "failed"
                line.reservation_active = False
                line.provider_transfer_reference = f"failed-{uuid4()}"
        after = await position(session, funding.trip_session_id)
        assert after.unpaid_authority == after.batch_payable == Decimal("9900.00")
        await pay_ready(session, graph, expected=Decimal("9900.00"))
        assert (await position(session, source.trip_session_id)).debt == 0

    in_session(db, exercise)
    assert len(fetch(db, PayoutRecoveryOffset)) == 1


@pytest.mark.parametrize("change", ["person", "rows", "payee_id", "account", "amount", "currency"])
def test_a_request_that_only_settled_debt_cannot_be_reused_for_another(
    db_sessionmaker, change
) -> None:
    db = db_sessionmaker
    graph, other = new_graph(db, "settled"), new_graph(db, "other")
    in_session(db, lambda s: seed_debt(s, graph, payable="40.00"))
    row = in_session(db, lambda s: pay_row(s, graph, "0.00"))
    request = {"request_id": uuid4(), "rows": [row]}
    first = in_session(db, lambda s: pay_ready(s, graph, **request))
    assert in_session(db, lambda s: pay_ready(s, graph, **request)) == first
    changed = {
        "person": {},
        "rows": {"rows": [row, row.model_copy(update={"driver_profile_id": other.profile.id})]},
        "payee_id": {"rows": [row.model_copy(update={"payee_id": uuid4()})]},
        "account": {"rows": [row.model_copy(update={"bank_account_version_id": uuid4()})]},
        "amount": {"rows": [row.model_copy(update={"amount": Decimal("1.00")})]},
        "currency": {"currency": "USD"},
    }[change]
    person = other if change == "person" else graph
    with pytest.raises(AppError) as refused:
        in_session(db, lambda s: pay_ready(s, person, **{**request, **changed}))
    assert refused.value.code == "PAYOUT_REQUEST_REUSED"
    assert len(fetch(db, PayoutRecoveryOffset)) == 1
