"""What the app does that the real database refuses, each shown on a migrated database.

Every test here describes a defect: once it is fixed the refusal is gone, the test fails, and it
is replaced by the behaviour that was wanted.
"""

import asyncio
from decimal import Decimal

import pytest
from database_helpers import (
    configured_postgres_url,
    create_database_from_url,
    drop_database,
    upgrade_to,
)
from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool
from test_funding_applies_changes import World

from app.models.billing import CampaignFinancialAuthorization
from app.models.campaign import Campaign


@pytest.fixture
def migrated_sessionmaker(monkeypatch):
    url = asyncio.run(create_database_from_url(configured_postgres_url()))
    try:
        upgrade_to(url, "head", monkeypatch)
        engine = create_async_engine(url, poolclass=NullPool)
        yield async_sessionmaker(engine, expire_on_commit=False)
        asyncio.run(engine.dispose())
    finally:
        asyncio.run(drop_database(url))


def test_funding_cannot_be_recorded_while_an_approved_change_is_out_of_date(migrated_sessionmaker):
    """campaign_changes.apply_waiting_changes rewrites the first review when it rejects."""
    world = World(migrated_sessionmaker, "guard-stale")
    world.add_job()
    world.accept_terms()
    world.fund("10000.00")
    change_id = world.waiting_change(extra_weeks=2)

    async def edit_campaign() -> None:
        async with migrated_sessionmaker() as session:
            (await session.get(Campaign, world.campaign.id)).budget_amount = Decimal("1100.00")
            await session.commit()

    async def fundings() -> int:
        async with migrated_sessionmaker() as session:
            return await session.scalar(select(func.count(CampaignFinancialAuthorization.id)))

    asyncio.run(edit_campaign())
    with pytest.raises(DBAPIError, match="campaign change review evidence is immutable"):
        world.fund("50000.00")
    assert asyncio.run(fundings()) == 1
    assert world.change(change_id).status == "pending_funding"
