"""REQ-412: closing a change that waits for driver pay, on a migrated database (D238)."""

import asyncio
from datetime import datetime, time
from uuid import UUID

import pytest
from alembic.config import Config
from database_helpers import (
    configured_postgres_url,
    create_database_from_url,
    drop_database,
    execute_sql,
    upgrade_to,
)
from extension_fixtures import WEEK, monday
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool
from test_campaign_guarantees import WHY, Guaranteed, _take_back, _waiting
from test_job_extensions_postgresql import ANY, UNGUARDED, refused

from alembic import command
from app.models.audit import AuditEvent
from app.models.billing import CampaignFinancialAuthorization
from app.models.campaign_change import CampaignChangeRequest
from app.services.campaign_changes import FUNDING_STALE_REASON
from app.services.payout_eligibility import LAGOS_TZ

BEFORE, AFTER = "0137_assignment_extensions", "0138_close_waiting_changes"
OTHER = "13800000-0000-0000-0000-000000000001"
CHANGE = "UPDATE campaign_change_requests SET"
NEW_REVIEW = f"reviewed_by_user_id = '{OTHER}', reviewed_at = now(), review_reason = 'Closed'"


@pytest.fixture
def url(monkeypatch):
    made = asyncio.run(create_database_from_url(configured_postgres_url()))
    try:
        upgrade_to(made, BEFORE, monkeypatch)
        yield made
    finally:
        asyncio.run(drop_database(made))


def _reviewed(status: str) -> tuple[str, ...]:
    """The only change there is: reviewed once, and now in this status."""
    return (
        UNGUARDED,
        "DELETE FROM campaign_change_requests",
        f"""INSERT INTO campaign_change_requests (id, campaign_id, organization_id,
              requested_by_user_id, client_request_id, request_fingerprint, proposed_changes,
              classifications, impact_preview, status, requested_liability_amount,
              reviewed_by_user_id, reviewed_at, review_reason, applied_at)
            VALUES ('{ANY}', '{ANY}', '{ANY}', '{ANY}', '{ANY}', repeat('a', 64), '{{}}', '[]',
              '{{}}', '{status}', 5, '{ANY}', now() - interval '1 day', 'Agreed',
              {"now()" if status == "applied" else "NULL"})""",
    )


def test_a_review_changes_only_when_a_waiting_change_is_closed(url, monkeypatch) -> None:
    close = f"{CHANGE} status = 'rejected', {NEW_REVIEW}"
    # Only the guard is under test, so the reviewers need not exist.
    reviewer = "campaign_change_requests_reviewed_by_user_id_fkey"
    unlink = f"ALTER TABLE campaign_change_requests DROP CONSTRAINT {reviewer}"
    asyncio.run(execute_sql(url, (unlink, *_reviewed("pending_funding"))))
    assert "review evidence is immutable" in refused(url, close)

    upgrade_to(url, AFTER, monkeypatch)
    for values in (
        NEW_REVIEW,
        "review_reason = 'Other'",
        "reviewed_at = now()",
        f"reviewed_by_user_id = '{OTHER}'",
        f"status = 'applied', {NEW_REVIEW}",
    ):
        assert "review evidence is immutable" in refused(url, f"{CHANGE} {values}")
    for values in ("proposed_changes = '[1]'", "created_at = now()"):
        assert "append-only" in refused(url, f"{CHANGE} status = 'rejected', {values}")
    assert "append-only" in refused(url, "DELETE FROM campaign_change_requests")
    asyncio.run(execute_sql(url, close))
    for status in ("pending_admin", "applied", "rejected"):
        asyncio.run(execute_sql(url, _reviewed(status)))
        assert "review evidence is immutable" in refused(url, close)

    command.downgrade(Config("alembic.ini"), BEFORE)
    asyncio.run(execute_sql(url, _reviewed("pending_funding")))
    assert "review evidence is immutable" in refused(url, close)
    upgrade_to(url, AFTER, monkeypatch)
    asyncio.run(execute_sql(url, close))


@pytest.fixture
def db_sessionmaker(url, monkeypatch):
    """Every table as the migrations make it, with its guards."""
    upgrade_to(url, "head", monkeypatch)
    return async_sessionmaker(create_async_engine(url, poolclass=NullPool), expire_on_commit=False)


def _change(world, change_id: str) -> tuple:
    async def read(session):
        row = await session.scalar(
            select(CampaignChangeRequest).where(CampaignChangeRequest.id == change_id)
        )
        return row.status, row.review_reason

    return world.run(read)


def _first_review(world, change_id: str) -> tuple:
    """Who first agreed to the change that then waited, and why."""

    async def read(session):
        event = await session.scalar(
            select(AuditEvent).where(
                AuditEvent.entity_id == change_id,
                AuditEvent.action == "admin.campaign_change.pending_funding",
            )
        )
        return event.actor_user_id, event.event_metadata["reason"]

    return world.run(read)


def test_waiting_changes_are_closed_and_free_time_applies(
    db_client, db_sessionmaker, settings
) -> None:
    world = Guaranteed(db_client, db_sessionmaker, settings)

    async def approved_with_one_week_spare(session) -> None:
        await session.execute(text(UNGUARDED))
        await session.execute(
            update(CampaignFinancialAuthorization).values(max_driver_liability=held + WEEK)
        )

    held = world.held()
    world.run(approved_with_one_week_spare)
    world.drove(2, 0, 1, 2)
    assert world.staff_count()["delivered_car_days"] == 3
    # Operations closes the advertiser's approved change, then free time that waits.
    own = world.move_end(monday(6))
    assert own["status"] == "pending_funding"
    _take_back(world, own)
    free = world.ok(world.give(monday(6).date()), 201)
    assert free["status"] == "pending_funding"
    _take_back(world, free)
    operations = UUID(
        world.ok(world.client.get("/api/v1/me", headers=world.operations))["user"]["id"]
    )
    for change, reason in ((own, "Agreed"), (free, WHY)):
        assert _change(world, change["id"]) == ("rejected", "Not needed")
        assert _first_review(world, change["id"]) == (operations, reason)

    # Funding closes the one that can no longer apply, saves, and applies free time.
    stale = world.move_end(monday(7))
    assert stale["status"] == "pending_funding"
    assert world.move_end(monday(5))["status"] == "applied"
    given = world.ok(world.give(monday(7).date()), 201)
    assert given["status"] == "pending_funding"
    world.run(world.raising_driver_pay(str(world.held() + 9 * WEEK)))
    assert _change(world, stale["id"]) == ("rejected", FUNDING_STALE_REASON)
    assert _first_review(world, stale["id"]) == (operations, "Agreed")
    assert _change(world, given["id"]) == ("applied", WHY)
    assert _waiting(world) == []
    assert world.end_at() == datetime.combine(monday(7).date(), time(23, 59), LAGOS_TZ)
    assert len(world.rows(world.job)) == 2
    assert world.owner_count()["delivered_car_days"] == 3
