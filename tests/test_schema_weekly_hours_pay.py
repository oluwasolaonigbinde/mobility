"""Migration 0132 (D230) clears day-rate pay, ends unfinished jobs and keeps the rest."""

import asyncio

from alembic.config import Config
from database_helpers import (
    configured_postgres_url,
    create_database_from_url,
    drop_database,
    execute_sql,
    fetch_all,
    upgrade_to,
)

from alembic import command

BEFORE, AFTER = "0131_usual_areas_replace_city", "0132_weekly_hours_pay"


def uid(number: int) -> str:
    return f"'13200000-0000-0000-0000-{number:012d}'::uuid"


ANY, RUNNING, ENDED = uid(1), uid(2), uid(3)
OFFERED, LAPSED, ACCEPTED, ACTIVE, OLD = (uid(number) for number in range(10, 15))
TERMS = (
    "daily_rate_naira, daily_target_miles, minimum_miles, outside_area_weight, shortfall_strategy"
)
DAY_RATE = "8000, 70, 0, 0, 'proportional'"
DAY_RATE_ROWS = (
    "SET LOCAL session_replication_role = replica",
    f"""INSERT INTO campaigns (id, organization_id, created_by_user_id, name, status, end_at)
        VALUES ({RUNNING}, {ANY}, {ANY}, 'Running', 'active', now() + interval '9 days'),
               ({ENDED}, {ANY}, {ANY}, 'Ended', 'active', now() - interval '9 days')""",
    f"""INSERT INTO campaign_assignments (id, campaign_id, driver_profile_id, vehicle_id,
          assigned_by_user_id, status, offered_at, expires_at)
        SELECT job, campaign, {ANY}, gen_random_uuid(), {ANY}, status, now(), expires
        FROM (VALUES ({OFFERED}, {RUNNING}, 'offered', now() + interval '1 day'),
                     ({LAPSED}, {RUNNING}, 'offered', now() - interval '1 day'),
                     ({ACCEPTED}, {RUNNING}, 'accepted', NULL),
                     ({ACTIVE}, {RUNNING}, 'active', NULL),
                     ({OLD}, {ENDED}, 'active', NULL)) AS jobs (job, campaign, status, expires)""",
    f"""INSERT INTO campaign_payout_rules (id, campaign_id, created_by_user_id, status, currency)
        VALUES ({ANY}, {RUNNING}, {ANY}, 'active', 'NGN')""",
    f"""INSERT INTO campaign_payout_rule_revisions (id, campaign_id, payout_rule_id,
          revision_number, effective_from, {TERMS}, formula_version, reason, created_by_user_id,
          currency)
        VALUES ({ANY}, {RUNNING}, {ANY}, 1, now(), {DAY_RATE}, 'payout_v4', 'Day rate', {ANY},
          'NGN')""",
    f"""INSERT INTO assignment_rule_bindings (id, assignment_id, revision_id, {TERMS},
          formula_version, premium_zone_geometry_hash, currency)
        VALUES ({ANY}, {ACTIVE}, {ANY}, {DAY_RATE}, 'payout_v4', repeat('a', 64), 'NGN')""",
    f"""INSERT INTO payout_calculations (id, trip_session_id, trip_analytics_id,
          impression_estimate_id, payout_rule_id, assignment_id, campaign_id, driver_profile_id,
          vehicle_id, status, currency, calculated_at, eligible_seconds,
          excluded_seconds_by_reason, inputs_fingerprint, distance_m_by_day, amount_by_day)
        VALUES ({ANY}, {ANY}, {ANY}, {ANY}, {ANY}, {ACTIVE}, {RUNNING}, {ANY}, {ANY},
          'calculated', 'NGN', now(), 1, '{{}}', 'x', '{{}}', '{{}}')""",
    f"""INSERT INTO earnings_ledger_entries (id, payout_calculation_id, driver_profile_id,
          driver_user_id, campaign_id, trip_session_id, vehicle_id, entry_type, status, amount,
          currency, occurred_at)
        VALUES ({ANY}, {ANY}, {ANY}, {ANY}, {RUNNING}, {ANY}, {ANY}, 'trip_payout', 'pending', 5,
          'NGN', now())""",
    f"""INSERT INTO campaign_liability_reservations (id, campaign_id, assignment_id,
          assignment_rule_binding_id, status, covered_vehicle_days, hourly_rate, daily_hours_cap,
          requested_amount, requested_at, formula_version)
        VALUES ({ANY}, {RUNNING}, {ACTIVE}, {ANY}, 'pending_funding', 1, 8000, 1, 8000, now(),
          'day')""",
    f"""INSERT INTO complaints (id, party, driver_profile_id, raised_by_user_id, category,
          client_request_id, last_message_at, reference_type, earnings_ledger_entry_id)
        VALUES ({ANY}, 'driver', {ANY}, {ANY}, 'payment', {ANY}, now(), 'payout', {ANY})""",
    """INSERT INTO payout_automatic_alerts (kind, dedupe_key, detail)
        VALUES ('failed_payment', 'a', '{}'), ('business_health', 'b', '{}')""",
)
PAY_TABLES = (
    "campaign_payout_rules",
    "campaign_payout_rule_revisions",
    "assignment_rule_bindings",
    "payout_calculations",
    "earnings_ledger_entries",
    "campaign_liability_reservations",
)
TRIGGERS = """SELECT tgrelid::regclass::text, tgname::text, tgenabled::text
    FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2"""


def test_day_rate_pay_goes_unfinished_jobs_end_and_the_rest_stays(monkeypatch) -> None:
    url = asyncio.run(create_database_from_url(configured_postgres_url()))

    def rows(query: str) -> list[tuple]:
        return [tuple(row) for row in asyncio.run(fetch_all(url, query))]

    try:
        upgrade_to(url, BEFORE, monkeypatch)
        asyncio.run(execute_sql(url, DAY_RATE_ROWS))
        triggers = rows(TRIGGERS)
        upgrade_to(url, AFTER, monkeypatch)
        assert {table: rows(f"SELECT 1 FROM {table}") for table in PAY_TABLES} == dict.fromkeys(
            PAY_TABLES, []
        )
        # Every history guard is back exactly as it was.
        assert rows(TRIGGERS) == triggers
        assert rows("SELECT id, status FROM campaign_assignments ORDER BY id") == [
            (rows(f"SELECT {job}")[0][0], ended)
            for job, ended in (
                (OFFERED, "cancelled"),
                (LAPSED, "expired"),
                (ACCEPTED, "cancelled"),
                (ACTIVE, "cancelled"),
                (OLD, "active"),
            )
        ]
        events = "SELECT previous_status, new_status FROM campaign_activation_events ORDER BY 1, 2"
        assert rows(events) == [
            ("accepted", "cancelled"),
            ("active", "cancelled"),
            ("offered", "cancelled"),
            ("offered", "expired"),
        ]
        assert rows(
            "SELECT category, reference_type, earnings_ledger_entry_id FROM complaints"
        ) == [("payment", None, None)]
        assert rows("SELECT kind FROM payout_automatic_alerts") == [("business_health",)]

        command.downgrade(Config("alembic.ini"), BEFORE)
        assert rows(TRIGGERS) == triggers
        # Migration 0136 needs the design of every job.
        terms = f"json_build_object('creative', json_build_object('id', {ANY}))"
        unguarded = "SET LOCAL session_replication_role = replica"
        asyncio.run(
            execute_sql(url, (unguarded, f"UPDATE campaign_assignments SET offer_terms = {terms}"))
        )
        upgrade_to(url, "head", monkeypatch)
        command.check(Config("alembic.ini"))
    finally:
        asyncio.run(drop_database(url))
