"""One trip's money through failures and late answers: never owed twice, never lost."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from payout_fixtures import (
    PAY_DAY,
    add_bank_account,
    expire_claims,
    fetch,
    in_session,
    intent_of,
    lines,
    pay_ready,
    provider_says,
    send_due,
    sent_payment,
)
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from test_mny03a_earnings_release import build_graph

from app.adapters.disbursement import FakeDisbursementAdapter
from app.core.config import get_settings
from app.db.base import Base
from app.models.disbursement import PayoutAutomaticAlert, PayoutBatchLine
from app.models.payout import EarningsLedgerEntry
from app.services.disbursements import claim_payout_submission_intent
from app.services.payout_balances import driver_money_balance
from tests.database_helpers import (
    configured_postgres_url,
    create_database_from_url,
    drop_database,
    upgrade_to,
)


def balance(db, graph):
    return in_session(
        db,
        lambda session: driver_money_balance(
            session, driver_profile_id=graph.profile.id, currency="NGN"
        ),
    )


def sent(db, fake, *, amount="100.00"):
    graph = build_graph(db, f"r22-{uuid4().hex[:8]}")
    _, line, _ = in_session(db, lambda s: sent_payment(s, graph, fake, amount=amount))
    return graph, line.id


def test_pay_on_its_way_is_only_in_flight(postgis_db_sessionmaker) -> None:
    db = postgis_db_sessionmaker
    graph, _ = sent(db, FakeDisbursementAdapter())
    money = balance(db, graph)
    assert (money.reserved, money.in_flight, money.cash_paid, money.batch_payable) == (
        0,
        Decimal("100.00"),
        0,
        0,
    )


@pytest.mark.parametrize("second", ["not_sent", "not_found", "failed", "succeeded"])
@pytest.mark.parametrize("amount", ["100.00", "600000000000.00"])
def test_a_first_payment_that_succeeds_after_all(postgis_db_sessionmaker, second, amount) -> None:
    """It failed, its pay was sent again to the driver's new account, then the first
    arrived. An unsent second payment is dropped; two that arrive are both counted, the
    excess is owed back, and Finance is told once."""
    db = postgis_db_sessionmaker
    fake = FakeDisbursementAdapter()
    graph, first = sent(db, fake, amount=amount)
    provider_says(db, fake, first, "failed")
    assert balance(db, graph).batch_payable == Decimal(amount)
    in_session(db, lambda s: add_bank_account(s, graph, account_number="9876543210"))
    in_session(db, lambda s: pay_ready(s, graph))
    old, new = fetch(db, PayoutBatchLine)
    if old.id != first:
        old, new = new, old
    assert old.bank_account_version_id != new.bank_account_version_id
    assert old.idempotency_key != new.idempotency_key
    assert (balance(db, graph).reserved, balance(db, graph).batch_payable) == (Decimal(amount), 0)

    if second == "not_found":
        claim = asyncio.run(
            claim_payout_submission_intent(db, intent_id=intent_of(db, new.id).id, adapter=fake)
        )
        assert claim.action == "submit"
        expire_claims(db)
        assert send_due(db, get_settings(), fake) == ["pending"]
    elif second != "not_sent":
        assert send_due(db, get_settings(), fake) == ["resolved"]
    if second == "failed":
        provider_says(db, fake, new.id, "failed", at=PAY_DAY + timedelta(seconds=30))
    provider_says(db, fake, first, "succeeded", at=PAY_DAY + timedelta(minutes=1))
    if second == "succeeded":
        provider_says(db, fake, new.id, "succeeded", at=PAY_DAY + timedelta(minutes=2))

    states = {line.id: (line.status, line.void_reason) for line in lines(db)}
    assert states[first] == ("succeeded", None)
    assert (
        states[new.id]
        == {
            "not_sent": ("void", "earlier_payment_succeeded"),
            "not_found": ("reserved", None),
            "failed": ("failed", None),
            "succeeded": ("succeeded", None),
        }[second]
    )
    assert [entry.status for entry in fetch(db, EarningsLedgerEntry)] == ["paid"]
    money = balance(db, graph)
    paid = Decimal(amount) * (2 if second == "succeeded" else 1)
    assert (money.cash_paid, money.earned_net, money.batch_payable) == (paid, Decimal(amount), 0)
    alerts = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "duplicate_payment")
    if second != "succeeded":
        assert alerts == []
        return
    [alert] = alerts
    assert alert.amount == Decimal(amount)
    assert alert.detail == {
        "succeeded_line_ids": sorted([str(first), str(new.id)]),
        "trip_session_ids": [str(graph.trip.id)],
    }


def test_current_database_guards_and_owned_drift(monkeypatch) -> None:
    migration_url = asyncio.run(create_database_from_url(configured_postgres_url()))

    async def inspect_and_seed() -> None:
        engine = create_async_engine(migration_url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.execute(text("SET LOCAL session_replication_role = replica"))
                await connection.execute(
                    text(
                        "INSERT INTO payout_batches "
                        "(id, status, currency, total_amount, instruction_set_fingerprint, "
                        "created_by_user_id) VALUES "
                        "('84000000-0000-0000-0000-000000000001', 'reserved', 'NGN', 1, "
                        "repeat('a', 64), '84000000-0000-0000-0000-000000000002')"
                    )
                )
                for line_id, predecessor, status, reference, active in (
                    (
                        "84000000-0000-0000-0000-000000000003",
                        "NULL",
                        "failed",
                        "'legacy-r22-root'",
                        "false",
                    ),
                    (
                        "84000000-0000-0000-0000-000000000004",
                        "'84000000-0000-0000-0000-000000000003'",
                        "reserved",
                        "NULL",
                        "true",
                    ),
                ):
                    await connection.execute(
                        text(
                            "INSERT INTO payout_batch_lines "
                            "(id, batch_id, ledger_entry_id, predecessor_line_id, "
                            "payee_version_id, bank_account_version_id, amount, currency, "
                            "instruction, instruction_fingerprint, idempotency_key, status, "
                            "provider_transfer_reference, reservation_active) VALUES "
                            f"('{line_id}', '84000000-0000-0000-0000-000000000001', "
                            "'84000000-0000-0000-0000-000000000005', "
                            f"{predecessor}, "
                            "'84000000-0000-0000-0000-000000000006', "
                            "'84000000-0000-0000-0000-000000000007', 1, 'NGN', "
                            "'{}'::jsonb, repeat('b', 64), "
                            f"repeat('{line_id[-1]}', 64), '{status}', {reference}, {active})"
                        )
                    )
                await connection.execute(
                    text(
                        "INSERT INTO payout_recovery_incidents "
                        "(id, ledger_entry_id, chain_root_line_id, exposure_line_id, "
                        "created_by_user_id, kind, status, amount, currency, dedupe_key) "
                        "VALUES ('84000000-0000-0000-0000-000000000008', "
                        "'84000000-0000-0000-0000-000000000005', "
                        "'84000000-0000-0000-0000-000000000003', "
                        "'84000000-0000-0000-0000-000000000004', "
                        "'84000000-0000-0000-0000-000000000002', "
                        "'duplicate_cash', 'contingent', 1, 'NGN', repeat('8', 64))"
                    )
                )
            with pytest.raises(DBAPIError, match="identity is immutable"):
                async with engine.begin() as connection:
                    await connection.execute(
                        text(
                            "UPDATE payout_batch_lines SET amount = 2 "
                            "WHERE id = '84000000-0000-0000-0000-000000000003'"
                        )
                    )
            with pytest.raises(DBAPIError, match="state transition is invalid"):
                async with engine.begin() as connection:
                    await connection.execute(
                        text(
                            "UPDATE payout_batch_lines "
                            "SET status = 'reserved', reservation_active = true "
                            "WHERE id = '84000000-0000-0000-0000-000000000003'"
                        )
                    )
            with pytest.raises(DBAPIError, match="reference is immutable"):
                async with engine.begin() as connection:
                    await connection.execute(
                        text(
                            "UPDATE payout_batch_lines "
                            "SET provider_transfer_reference = 'rewritten' "
                            "WHERE id = '84000000-0000-0000-0000-000000000003'"
                        )
                    )
            with pytest.raises(DBAPIError, match="append-only"):
                async with engine.begin() as connection:
                    await connection.execute(
                        text(
                            "DELETE FROM payout_recovery_incidents "
                            "WHERE id = '84000000-0000-0000-0000-000000000008'"
                        )
                    )
        finally:
            await engine.dispose()

    async def compare_owned() -> list:
        engine = create_async_engine(migration_url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                diffs = await connection.run_sync(
                    lambda sync_connection: compare_metadata(
                        MigrationContext.configure(
                            sync_connection,
                            opts={"compare_type": False, "compare_server_default": False},
                        ),
                        Base.metadata,
                    )
                )
            return [
                diff
                for diff in diffs
                if any(
                    name in repr(diff)
                    for name in (
                        "payout_batch_lines",
                        "payout_submission_intents",
                        "payout_recovery_incidents",
                        "payout_debt_obligations",
                    )
                )
            ]
        finally:
            await engine.dispose()

    try:
        upgrade_to(migration_url, "0106_development_baseline", monkeypatch)
        upgrade_to(migration_url, "0106_development_baseline", monkeypatch)
        asyncio.run(inspect_and_seed())
        upgrade_to(migration_url, "head", monkeypatch)
        assert asyncio.run(compare_owned()) == []
    finally:
        asyncio.run(drop_database(migration_url))
