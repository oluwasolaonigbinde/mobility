"""REQ-411: migration 0136 on a database that already has jobs and fitting photos (D236)."""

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
from sqlalchemy.exc import DBAPIError

from alembic import command

BEFORE, AFTER = "0135_fleets", "0136_design_changes"


def uid(number: int) -> str:
    return f"13600000-0000-0000-0000-{number:012d}"


ANY, CAMPAIGN, DESIGN, OTHER, JOB, PHOTOS = (uid(number) for number in range(1, 7))
UNGUARDED = "SET LOCAL session_replication_role = replica"
SEEDED = (
    UNGUARDED,
    f"""INSERT INTO campaigns (id, organization_id, created_by_user_id, name, status)
        VALUES ('{CAMPAIGN}', '{ANY}', '{ANY}', 'Running', 'active')""",
    *(
        f"""INSERT INTO campaign_creatives (id, campaign_id, name, creative_type, placement, status)
            VALUES ('{design}', '{CAMPAIGN}', 'Design', 'image', 'vehicle_exterior', 'approved')"""
        for design in (DESIGN, OTHER)
    ),
    f"""INSERT INTO campaign_assignments (id, campaign_id, driver_profile_id, vehicle_id,
          assigned_by_user_id, status, offered_at, offer_terms, offer_terms_sha256)
        VALUES ('{JOB}', '{CAMPAIGN}', '{ANY}', '{ANY}', '{ANY}', 'active', now(),
          json_build_object('creative', json_build_object('id', '{DESIGN}')), repeat('a', 64))""",
    f"""INSERT INTO installation_evidence_submissions (id, assignment_id, campaign_id,
          driver_profile_id, vehicle_id, submitted_by_user_id, revision, client_request_id,
          request_fingerprint, device_id, captured_at, required_views, status)
        VALUES ('{PHOTOS}', '{JOB}', '{CAMPAIGN}', '{ANY}', '{ANY}', '{ANY}', 1, '{ANY}',
          repeat('a', 64), '{ANY}', now(), '[]', 'pending_review')""",
    f"""INSERT INTO commercial_quote_requests (id, campaign_id, organization_id, source,
          requested_by_user_id)
        VALUES ('{ANY}', '{CAMPAIGN}', '{ANY}', 'in_platform', '{ANY}')""",
)
CHANGE = f"""INSERT INTO campaign_design_changes (campaign_id, requested_by_user_id,
      client_request_id, replaces_creative_id, creative_id)
    VALUES ('{CAMPAIGN}', '{ANY}', '{ANY}', '{DESIGN}', '{OTHER}')"""


@pytest.fixture
def url(monkeypatch):
    made = asyncio.run(create_database_from_url(configured_postgres_url()))
    try:
        upgrade_to(made, BEFORE, monkeypatch)
        yield made
    finally:
        asyncio.run(drop_database(made))


def refused(url, *statements) -> str:
    with pytest.raises(DBAPIError) as error:
        asyncio.run(execute_sql(url, statements))
    return str(error.value.orig)


@pytest.mark.parametrize("seeded", [False, True])
def test_migration_0136_goes_up_down_and_up(url, monkeypatch, seeded) -> None:
    if seeded:
        asyncio.run(execute_sql(url, SEEDED))

    def after() -> None:
        rows = asyncio.run(
            fetch_all(url, "SELECT id, creative_id FROM installation_evidence_submissions")
        )
        assert [tuple(map(str, row)) for row in rows] == [(PHOTOS, DESIGN)] * seeded
        marks = asyncio.run(
            fetch_all(url, "SELECT design_change_id FROM commercial_quote_requests")
        )
        assert [mark for (mark,) in marks] == [None] * seeded

    upgrade_to(url, AFTER, monkeypatch)
    after()
    command.downgrade(Config("alembic.ini"), BEFORE)
    upgrade_to(url, AFTER, monkeypatch)
    after()
    if not seeded:
        return

    # The photos keep the design they were sent for, and a campaign one price of its own.
    assert "append-only" in refused(
        url, f"UPDATE installation_evidence_submissions SET creative_id = '{OTHER}'"
    )
    assert "uq_commercial_quote_requests_campaign" in refused(
        url,
        UNGUARDED,
        f"""INSERT INTO commercial_quote_requests (id, campaign_id, organization_id, source,
              requested_by_user_id)
            VALUES ('{OTHER}', '{CAMPAIGN}', '{ANY}', 'in_platform', '{ANY}')""",
    )

    asyncio.run(execute_sql(url, (UNGUARDED, CHANGE)))
    assert "uq_campaign_design_changes" in refused(url, UNGUARDED, CHANGE)
    with pytest.raises(RuntimeError, match="while a design change exists"):
        command.downgrade(Config("alembic.ini"), BEFORE)
    assert asyncio.run(fetch_all(url, "SELECT count(*) FROM campaign_design_changes")) == [(1,)]


def test_migration_0136_stops_at_a_job_whose_design_is_unknown(url, monkeypatch) -> None:
    unknown = f"UPDATE campaign_assignments SET offer_terms = NULL WHERE id = '{JOB}'"
    asyncio.run(execute_sql(url, (*SEEDED, unknown)))
    with pytest.raises(RuntimeError, match="no offer terms"):
        upgrade_to(url, AFTER, monkeypatch)
    assert asyncio.run(fetch_all(url, "SELECT version_num FROM alembic_version")) == [(BEFORE,)]
