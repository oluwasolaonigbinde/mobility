"""REQ-397: migration 0137 and its guards on a migrated database (D237)."""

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
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool
from test_funding_applies_changes import WEEKLY_AMOUNT
from test_funding_applies_changes import World as FundingWorld

from alembic import command
from app.models.assignment_extension import AssignmentExtension

BEFORE, AFTER = "0136_design_changes", "0137_assignment_extensions"
UNGUARDED = "SET LOCAL session_replication_role = replica"
ANY = "13700000-0000-0000-0000-000000000001"
# An extension applied under the old rules, and a job that holds its pay.
SEEDED = (
    UNGUARDED,
    f"""INSERT INTO campaign_change_requests (id, campaign_id, organization_id,
          requested_by_user_id, client_request_id, request_fingerprint, proposed_changes,
          classifications, impact_preview, status, requested_liability_amount,
          reserved_liability_amount, applied_at)
        VALUES ('{ANY}', '{ANY}', '{ANY}', '{ANY}', '{ANY}', repeat('a', 64), '{{}}', '[]',
          '{{}}', 'applied', 5, 5, now())""",
    f"""INSERT INTO campaign_liability_reservations (id, campaign_id, assignment_id,
          assignment_rule_binding_id, status, covered_weeks, weekly_amount, requested_amount,
          requested_at, formula_version)
        VALUES ('{ANY}', '{ANY}', '{ANY}', '{ANY}', 'pending_funding', 2, 5, 10, now(), 'v')""",
)


@pytest.fixture
def url(monkeypatch):
    made = asyncio.run(create_database_from_url(configured_postgres_url()))
    try:
        upgrade_to(made, BEFORE, monkeypatch)
        yield made
    finally:
        asyncio.run(drop_database(made))


def _extension(**values) -> str:
    row = {
        "assignment_id": f"'{ANY}'",
        "change_request_id": f"'{ANY}'",
        "previous_end_at": "'2027-02-28'",
        "ends_at": "'2027-03-14'",
        "held_amount": "0",
        "created_at": "now()",
        **values,
    }
    return (
        f"INSERT INTO assignment_extensions ({', '.join(row)}) VALUES ({', '.join(row.values())})"
    )


def refused(url, *statements) -> str:
    with pytest.raises(DBAPIError) as error:
        asyncio.run(execute_sql(url, statements))
    return str(error.value.orig)


@pytest.mark.parametrize("seeded", [False, True])
def test_migration_0137_goes_up_down_and_up(url, monkeypatch, seeded) -> None:
    if seeded:
        asyncio.run(execute_sql(url, SEEDED))
    upgrade_to(url, AFTER, monkeypatch)
    command.downgrade(Config("alembic.ini"), BEFORE)
    upgrade_to(url, AFTER, monkeypatch)
    kept = asyncio.run(
        fetch_all(url, "SELECT requested_liability_amount FROM campaign_change_requests")
    )
    assert [amount for (amount,) in kept] == [5] * seeded


def test_an_extension_only_ever_takes_one_stop(url, monkeypatch) -> None:
    asyncio.run(execute_sql(url, SEEDED))
    upgrade_to(url, AFTER, monkeypatch)
    for values, check in (
        ({"ends_at": "'2027-02-28'"}, "later"),
        ({"stops_at": "'2027-03-01'"}, "stop"),
        ({"stops_at": "'2027-03-14'", "stopped_at": "now()"}, "stop"),
        ({"held_amount": "-1"}, "held"),
        ({"held_amount": "1"}, "held"),
    ):
        assert f"ck_assignment_extensions_{check}" in refused(url, UNGUARDED, _extension(**values))
    held = _extension(held_amount="10", authorization_id=f"'{ANY}'")
    asyncio.run(execute_sql(url, (UNGUARDED, held)))
    assert "uq_assignment_extensions_from_end" in refused(url, UNGUARDED, held)

    change = "UPDATE assignment_extensions SET"
    stop = "stopped_at = now(), stops_at = '2027-02-28'"
    for statement in (
        "DELETE FROM assignment_extensions",
        f"{change} held_amount = 0",
        f"{change} {stop}, held_amount = 11",
        f"{change} {stop}, ends_at = '2027-04-01'",
    ):
        assert "append-only" in refused(url, statement)
    asyncio.run(execute_sql(url, (f"{change} {stop}, held_amount = 0",)))
    for statement in (f"{change} stopped_at = NULL, stops_at = NULL", f"{change} {stop}"):
        assert "append-only" in refused(url, statement)
    with pytest.raises(RuntimeError, match="while a job was carried on"):
        command.downgrade(Config("alembic.ini"), BEFORE)


def test_an_extension_waits_for_pay_and_applies_with_the_guards_on(monkeypatch) -> None:
    """The amount asked for is worked out again while the change waits, and never after."""
    url = asyncio.run(create_database_from_url(configured_postgres_url()))
    try:
        upgrade_to(url, "head", monkeypatch)
        maker = async_sessionmaker(
            create_async_engine(url, poolclass=NullPool), expire_on_commit=False
        )
        world = FundingWorld(maker, "guards-on")
        world.add_job()
        world.accept_terms()
        world.fund("10000.00")
        change_id = world.waiting_change(extra_weeks=1)
        world.add_job()
        assert world.fund("30000.00") == ([change_id], [])
        assert world.change(change_id).requested_liability_amount == 2 * WEEKLY_AMOUNT

        async def held():
            async with maker() as session:
                return list(await session.scalars(select(AssignmentExtension.held_amount)))

        assert asyncio.run(held()) == [WEEKLY_AMOUNT, WEEKLY_AMOUNT]
        amount = "UPDATE campaign_change_requests SET requested_liability_amount = 1"
        assert "campaign change transition is invalid" in refused(url, amount)
    finally:
        asyncio.run(drop_database(url))
