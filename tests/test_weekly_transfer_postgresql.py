"""One bank transfer per driver a week on a migrated database, where the guards of
migration 0134 are installed (REQ-361, D231)."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from alembic.config import Config
from database_helpers import (
    configured_postgres_url,
    create_database_from_url,
    drop_database,
    execute_sql,
    fetch_all,
    upgrade_to,
)
from payout_fixtures import (
    PAY_DAY,
    TRIP_START,
    clean_graph,
    copy_trips,
    fetch,
    in_session,
    lines,
    pay,
    provider_says,
    receive_webhook,
    send_due,
)
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from alembic import command
from app.adapters.disbursement import FakeDisbursementAdapter
from app.models.disbursement import PayoutBatchLine, PayoutLineReconciliationEvent
from app.models.payout import EarningsLedgerEntry
from app.services.disbursements import poll_payout_line

BEFORE, AFTER = "0133_driver_paintings", "0134_one_transfer_a_week"
MINUTE = timedelta(minutes=1)


@pytest.fixture
def migrated(monkeypatch):
    url = asyncio.run(create_database_from_url(configured_postgres_url()))
    try:
        upgrade_to(url, "head", monkeypatch)
        # The migrations make location partitions for current months only.
        any_month = "CREATE TABLE location_pings_other PARTITION OF location_pings DEFAULT"
        asyncio.run(execute_sql(url, (any_month,)))

        def sessions(**settings):
            engine = create_async_engine(
                url, poolclass=NullPool, connect_args={"server_settings": settings}
            )
            return async_sessionmaker(engine, expire_on_commit=False)

        # The trips are made with the guards off: a test trip's seal is rewritten.
        yield SimpleNamespace(
            url=url, db=sessions(), unguarded=sessions(session_replication_role="replica")
        )
    finally:
        asyncio.run(drop_database(url))


def refused(url, *statements) -> str:
    with pytest.raises(DBAPIError) as error:
        asyncio.run(execute_sql(url, statements))
    return str(error.value.orig)


def test_a_transfer_and_its_reversal_with_every_guard_installed(migrated, settings) -> None:
    db, url = migrated.db, migrated.url
    graph = clean_graph(
        migrated.unguarded, settings, "guards", weekly_amount_naira=Decimal("80000.00")
    )
    copy_trips(migrated.unguarded, graph, [TRIP_START + timedelta(days=1)])
    fake = FakeDisbursementAdapter()
    pay(db, graph, expected="2000.00")
    [line] = lines(db)

    # What a transfer holds never changes, and always adds up to it.
    assert "immutable" in refused(url, "UPDATE payout_line_entries SET amount = amount - 1")
    assert "append-only" in refused(url, "DELETE FROM payout_line_entries")
    assert "immutable" in refused(url, "UPDATE payout_batch_lines SET amount = 1")
    copied = (
        "batch_id, driver_profile_id, payee_id, payee_version_id, bank_account_version_id, currency"
    )
    wrong_total = f"""
        INSERT INTO payout_batch_lines (id, {copied}, amount, status, reservation_active,
          instruction, instruction_fingerprint, idempotency_key, void_reason)
        SELECT '{uuid4()}', {copied}, 5, 'void', false, instruction, repeat('b', 64),
          repeat('c', 64), 'cancelled' FROM payout_batch_lines"""
    assert "do not make up their line" in refused(url, wrong_total)

    # A payment that arrived is failed only by the provider's own reversal of it.
    send_due(db, settings, fake)
    provider_says(db, fake, line.id, "failed")
    provider_says(db, fake, line.id, "succeeded", at=PAY_DAY + MINUTE)
    assert {entry.status for entry in fetch(db, EarningsLedgerEntry)} == {"paid"}
    undo = "UPDATE payout_batch_lines SET status = 'failed'"
    assert "state transition is invalid" in refused(url, undo)
    provider_says(db, fake, line.id, "failed", at=PAY_DAY + 2 * MINUTE)
    assert lines(db)[0].status == "succeeded"
    # One that is older than what is known changes nothing, and cannot be used later.
    provider_says(db, fake, line.id, "reversed", at=PAY_DAY)
    assert lines(db)[0].status == "succeeded"
    [old] = fetch(
        db,
        PayoutLineReconciliationEvent,
        PayoutLineReconciliationEvent.outcome == "reversed",
    )
    assert old.applied is False
    assert "reversal evidence is invalid" in refused(url, f"{undo}, reversal_event_id = '{old.id}'")

    provider_says(db, fake, line.id, "reversed", at=PAY_DAY + 3 * MINUTE)
    assert lines(db)[0].status == "failed"
    assert {entry.status for entry in fetch(db, EarningsLedgerEntry)} == {"available"}

    # It can arrive again and be taken back by news whose transaction began first.
    async def overlap():
        async with db() as early:
            await early.execute(text("SELECT now()"))
            async with db() as session:
                again = await session.get(PayoutBatchLine, line.id)
                await receive_webhook(session, fake, again, "succeeded", at=PAY_DAY + 4 * MINUTE)
                await session.commit()
            again = await early.get(PayoutBatchLine, line.id)
            await receive_webhook(early, fake, again, "reversed", at=PAY_DAY + 5 * MINUTE)
            await early.commit()

    asyncio.run(overlap())
    assert lines(db)[0].status == "failed"
    # Once more, this time heard by asking. A used reversal never undoes a later success.
    provider_says(db, fake, line.id, "succeeded", at=PAY_DAY + 6 * MINUTE)
    for used in fetch(
        db, PayoutLineReconciliationEvent, PayoutLineReconciliationEvent.outcome == "reversed"
    ):
        refused(url, f"{undo}, reversal_event_id = '{used.id}'")
    assert "reversal evidence is invalid" in refused(url, f"{undo}, reversal_event_id = '{old.id}'")
    reference = f"fake-line-{line.id}"
    fake.set_poll_result(
        provider_transfer_reference=reference,
        provider_event_id="polled-reversal",
        outcome="failed",
        occurred_at=PAY_DAY + 7 * MINUTE,
        provider_event_type="transfer.reversed",
    )
    in_session(
        db,
        lambda session: poll_payout_line(
            session,
            line_id=line.id,
            actor_user_id=graph.admin.id,
            adapter=fake,
            reason="Checked with the bank",
        ),
    )
    assert lines(db)[0].status == "failed"

    # The money really is owed again.
    pay(db, graph, expected="2000.00")
    assert send_due(db, settings, fake) == ["resolved"]
    provider_says(db, fake, lines(db)[1].id, "succeeded", at=PAY_DAY + 8 * MINUTE)
    assert "immutable" in refused(url, "UPDATE payout_line_entries SET active = true, amount = 1")


def uid(number: int) -> str:
    return f"'13300000-0000-0000-0000-{number:012d}'::uuid"


ANY, TRIP, ENTRY, PAID, BATCH, LINE, RUN = (uid(number) for number in range(1, 8))
ENTRY_COLUMNS = """INSERT INTO earnings_ledger_entries (id, driver_profile_id, driver_user_id,
    campaign_id, trip_session_id, entry_type, status, amount, currency, occurred_at) VALUES"""
# A payment made under 0132: a sent line, its intent and attempt, a run and its alert.
OLD_PAYMENTS = (
    "SET LOCAL session_replication_role = replica",
    f"""{ENTRY_COLUMNS}
        ({ENTRY}, {ANY}, {ANY}, {ANY}, {TRIP}, 'adjustment', 'pending', 5, 'NGN', now()),
        ({PAID}, {ANY}, {ANY}, {ANY}, {TRIP}, 'adjustment', 'paid', 7, 'NGN', now())""",
    f"""INSERT INTO payout_batches (id, status, currency, total_amount, created_by_user_id,
          instruction_set_fingerprint, approved_by_user_id, approved_at)
        VALUES ({BATCH}, 'completed', 'NGN', 7, {ANY}, repeat('a', 64), {ANY}, now())""",
    f"""INSERT INTO payout_batch_lines (id, batch_id, ledger_entry_id, payee_version_id,
          bank_account_version_id, amount, currency, status, reservation_active, instruction,
          instruction_fingerprint, idempotency_key, provider_transfer_reference)
        VALUES ({LINE}, {BATCH}, {PAID}, {ANY}, {ANY}, 7, 'NGN', 'succeeded', false, '{{}}',
          repeat('a', 64), repeat('b', 64), 'TRF_old')""",
    f"""INSERT INTO payout_automatic_runs (id, period_key, currency, total_amount, batch_count,
          line_count, exclusions, settings_fingerprint)
        VALUES ({RUN}, '2026-07-21', 'NGN', 7, 1, 1, '{{}}', repeat('a', 64))""",
)


def test_migration_0134_clears_old_payments_and_owes_their_pay_again(monkeypatch) -> None:
    url = asyncio.run(create_database_from_url(configured_postgres_url()))

    def rows(query):
        return [tuple(row) for row in asyncio.run(fetch_all(url, query))]

    statuses = "SELECT status FROM earnings_ledger_entries ORDER BY amount"
    left = "SELECT count(*) FROM payout_batch_lines UNION ALL SELECT count(*) FROM payout_batches"
    try:
        upgrade_to(url, BEFORE, monkeypatch)
        asyncio.run(execute_sql(url, OLD_PAYMENTS))
        upgrade_to(url, AFTER, monkeypatch)
        assert rows(statuses) == [("pending",), ("available",)]
        assert rows(left) == [(0,), (0,)]
        assert rows("SELECT count(*) FROM payout_automatic_runs") == [(0,)]
        command.downgrade(Config("alembic.ini"), BEFORE)
        asyncio.run(execute_sql(url, OLD_PAYMENTS[:1] + OLD_PAYMENTS[2:]))
        upgrade_to(url, AFTER, monkeypatch)
        assert rows(left) == [(0,), (0,)]
    finally:
        asyncio.run(drop_database(url))
