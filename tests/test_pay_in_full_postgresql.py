"""REQ-422: migration 0139 on a database that holds paid campaigns (D239)."""

import asyncio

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
from extension_fixtures import World
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool
from test_job_extensions_postgresql import UNGUARDED

from alembic import command

BEFORE, AFTER = "0138_close_waiting_changes", "0139_paid_in_full_first"
# What a row on company credit held in each table.
ON_CREDIT = {
    "commercial_quotation_revisions": "payment_class = 'approved_corporate_credit'",
    "commercial_terms": "payment_class = 'approved_corporate_credit'",
    "campaign_financial_authorizations": """authority_type = 'approved_credit',
        funded_cash_amount = 0, credit_limit = authorized_amount, credit_due_at = now(),
        credit_approved_by_user_id = gen_random_uuid(), credit_terms = '{}'""",
    "production_starts": """authority_basis = 'approved_credit', fully_funded_at = NULL,
        waiver_id = NULL""",
    "campaign_cancellations": "disposition = 'credit_settlement_due'",
    "refund_settlements": """disposition = 'credit_settlement_recorded', receipt_id = NULL,
        amount = 0, funding_authorized_at = NULL, eligibility_ends_at = NULL""",
}
REFUND = """INSERT INTO refund_settlements (id, commercial_terms_id, campaign_id, receipt_id,
      disposition, amount, currency, funding_authorized_at, eligibility_ends_at,
      settlement_provider, external_reference, reason, recorded_by_user_id, recorded_at)
    SELECT gen_random_uuid(), terms.id, terms.campaign_id, receipt.id, 'refund_recorded', 5, 'NGN',
      now(), now() + interval '1 day', 'bank', 'REFUND-1', 'Agreed', started.started_by_user_id,
      now()
    FROM commercial_terms terms, payment_receipts receipt, production_starts started"""


@pytest.fixture
def url():
    made = asyncio.run(create_database_from_url(configured_postgres_url()))
    try:
        yield made
    finally:
        asyncio.run(drop_database(made))


@pytest.fixture
def db_sessionmaker(url, monkeypatch):
    upgrade_to(url, "head", monkeypatch)  # The world is written by today's models.
    return async_sessionmaker(create_async_engine(url, poolclass=NullPool), expire_on_commit=False)


def stored(url) -> dict[str, list]:
    """Every row of the six tables, whatever columns they have now."""
    return {
        table: asyncio.run(fetch_all(url, f"SELECT to_jsonb(t) FROM {table} t ORDER BY t.id"))
        for table in ON_CREDIT
    }


async def credit_row_written_meanwhile(url, monkeypatch) -> None:
    """A credit row saved while the migration begins is counted, never slipped past it."""
    engine = create_async_engine(url, poolclass=NullPool)
    credit = "UPDATE commercial_terms SET payment_class = "
    waiting = text("SELECT count(*) FROM pg_locks WHERE NOT granted AND relation IS NOT NULL")
    async with engine.connect() as writer, engine.connect() as watcher:
        await writer.execute(text(UNGUARDED))
        await writer.execute(text(f"{credit}'approved_corporate_credit'"))
        migrating = asyncio.create_task(asyncio.to_thread(upgrade_to, url, AFTER, monkeypatch))
        async with asyncio.timeout(60):
            while not migrating.done() and not await watcher.scalar(waiting):
                await asyncio.sleep(0.1)
        await writer.commit()
        with pytest.raises(RuntimeError, match=r"remain in commercial_terms \(1\)$"):
            await migrating
    await execute_sql(url, (UNGUARDED, f"{credit}'standard_prepaid'"))


def test_migration_0139_keeps_paid_rows_and_stops_on_any_credit_row(
    url, db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    World(db_client, db_sessionmaker, settings).cancel_campaign()
    asyncio.run(execute_sql(url, REFUND))
    paid = stored(url)
    assert all(paid.values())

    command.downgrade(Config("alembic.ini"), BEFORE)
    before = stored(url)
    for table, credit in ON_CREDIT.items():
        asyncio.run(
            execute_sql(
                url,
                (
                    UNGUARDED,
                    f"CREATE TABLE kept AS SELECT * FROM {table}",
                    f"UPDATE {table} SET {credit}",
                ),
            )
        )
        on_credit = stored(url)
        assert on_credit != before
        with pytest.raises(RuntimeError, match=rf"remain in {table} \({len(before[table])}\)$"):
            upgrade_to(url, AFTER, monkeypatch)
        assert stored(url) == on_credit
        [(version,)] = asyncio.run(fetch_all(url, "SELECT version_num FROM alembic_version"))
        assert version == BEFORE
        asyncio.run(
            execute_sql(
                url,
                (
                    UNGUARDED,
                    f"DELETE FROM {table}",
                    f"INSERT INTO {table} SELECT * FROM kept",
                    "DROP TABLE kept",
                ),
            )
        )

    assert stored(url) == before
    asyncio.run(credit_row_written_meanwhile(url, monkeypatch))
    upgrade_to(url, AFTER, monkeypatch)
    assert stored(url) == paid
