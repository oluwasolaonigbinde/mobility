"""REQ-409: migration 0135 and its guards, on a migrated database (D235)."""

import asyncio
from datetime import timedelta
from decimal import Decimal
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
from fleet_fixtures import CRYPTO, add_fleet
from payout_fixtures import TRIP_START, clean_graph, copy_trips, in_session, lines, pay
from sqlalchemy.exc import DBAPIError
from test_weekly_transfer_postgresql import migrated  # noqa: F401 - a fixture

from alembic import command
from app.models.payee import PayeeType
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_own_bank_account_version,
    create_payee,
)

BEFORE, AFTER = "0134_one_transfer_a_week", "0135_fleets"
UNGUARDED = "SET LOCAL session_replication_role = replica"
ANY = "'13500000-0000-0000-0000-000000000001'"


def _copy(table: str, where: str, **changes: str) -> str:
    """A copy of one row with some columns changed; the values are SQL."""
    pairs = ", ".join(f"'{column}', {value}" for column, value in changes.items())
    row = f"to_jsonb(r) || jsonb_build_object({pairs})"
    return (
        f"INSERT INTO {table} SELECT (jsonb_populate_record(CAST(NULL AS {table}), {row})).* "
        f"FROM {table} r WHERE {where}"
    )


def outcome(url, *statements) -> str:
    try:
        asyncio.run(execute_sql(url, statements))
    except DBAPIError as error:
        return str(error.orig)
    return "saved"


def test_the_database_pays_only_the_payee_a_job_names(migrated, settings):  # noqa: F811
    """One line and its offsets hold one payee's pay, to that payee's own account. The
    copy of the valid line is saved, so each refusal below is for what it changed."""
    db, unguarded, url = migrated.db, migrated.unguarded, migrated.url
    graph = clean_graph(unguarded, settings, "payee", weekly_amount_naira=Decimal("80000.00"))
    copy_trips(unguarded, graph, [TRIP_START + timedelta(days=1)])
    pay(db, graph, expected="2000.00")
    [line] = lines(db)
    first_trip, second_trip = line.paid

    def fleet_payee(fleet):
        async def create(session):
            payee, version = await create_payee(
                session,
                payee_type=PayeeType.FLEET,
                subject_id=fleet.id,
                owner_user_id=fleet.owner.id,
                actor_user_id=fleet.owner.id,
                audit_action="fleet.payee.created",
            )
            account = await add_own_bank_account_version(
                session,
                payee_id=payee.id,
                details=VerifiedBankAccountDetails(
                    account_name=fleet.name, account_number="0123456789", bank_code="058"
                ),
                verification_reference=f"owner-{uuid4().hex}",
                actor_user_id=fleet.owner.id,
                crypto=CRYPTO,
            )
            return payee.id, version.id, account.id

        return create

    fleets = [add_fleet(db), add_fleet(db, "Harbour Cars")]
    payees = [in_session(db, fleet_payee(fleet)) for fleet in fleets]
    a, b = payees
    [row] = asyncio.run(
        fetch_all(
            url,
            "SELECT payee_id, payee_version_id, bank_account_version_id FROM payout_batch_lines",
        )
    )
    own = tuple(row)

    def send(payee, version, account) -> str:
        """The outcome of recording the same pay as a transfer to these ids."""
        copy = str(uuid4())
        return outcome(
            url,
            _copy(
                "payout_batch_lines",
                f"r.id = '{line.id}'",
                id=f"'{copy}'",
                payee_id=f"'{payee}'",
                payee_version_id=f"'{version}'",
                bank_account_version_id=f"'{account}'",
                status="'void'",
                reservation_active="false",
                void_reason="'cancelled'",
                lagos_week_start="NULL",
                idempotency_key=f"repeat(md5('{copy}'), 2)",
            ),
            _copy(
                "payout_line_entries",
                f"r.line_id = '{line.id}'",
                line_id=f"'{copy}'",
                active="false",
            ),
        )

    def set_job(trip_id, fleet) -> None:
        value = f"'{fleet.id}'" if fleet else "NULL"
        asyncio.run(
            execute_sql(
                url,
                (
                    UNGUARDED,
                    f"UPDATE assignment_rule_bindings SET fleet_id = {value} WHERE assignment_id ="
                    f" (SELECT assignment_id FROM trip_sessions WHERE id = '{trip_id}')",
                ),
            )
        )

    # These two tables refuse every edit, even unguarded; the cases below need some.
    for table in ("assignment_rule_bindings", "earnings_ledger_entries"):
        asyncio.run(execute_sql(url, f"ALTER TABLE {table} DISABLE TRIGGER USER"))

    wrong = "do not make up their line"
    assert send(*own) == "saved"
    assert wrong in send(*a)
    set_job(first_trip, fleets[0])
    assert send(*a) == "saved"
    assert wrong in send(*own)
    assert wrong in send(*b)
    assert wrong in send(a[0], a[1], b[2])
    assert wrong in send(b[0], a[1], a[2])
    assert wrong in send(a[0], b[1], b[2])
    assert "immutable" in outcome(url, f"UPDATE payout_batch_lines SET payee_id = '{b[0]}'")

    # The second day's trip belongs to a job accepted in the other fleet.
    other_job = str(uuid4())
    asyncio.run(
        execute_sql(
            url,
            (
                UNGUARDED,
                _copy(
                    "assignment_rule_bindings",
                    "true",
                    id="gen_random_uuid()",
                    assignment_id=f"'{other_job}'",
                    fleet_id=f"'{fleets[1].id}'",
                ),
                f"UPDATE trip_sessions SET assignment_id = '{other_job}' "
                f"WHERE id = '{second_trip}'",
            ),
        )
    )
    assert wrong in send(*a)
    assert wrong in send(*b)

    # Pay taken back for one payee comes only out of the same payee's pay.
    def offset() -> str:
        return outcome(
            url,
            f"""INSERT INTO payout_recovery_offsets (source_trip_id, funding_entry_id,
                  driver_profile_id, amount, currency, request_id, actor_user_id)
                SELECT '{first_trip}', id, driver_profile_id, 1, currency, gen_random_uuid(),
                  '{graph.admin.id}'
                FROM earnings_ledger_entries WHERE trip_session_id = '{second_trip}'""",
        )

    assert "crosses payees" in offset()
    set_job(second_trip, None)
    assert "crosses payees" in offset()
    set_job(second_trip, fleets[0])
    assert offset() == "saved"
    assert send(*a) == "saved"

    # A row that is missing is a refusal, never one row less to check.
    for table, where in (
        ("assignment_rule_bindings", f"assignment_id = '{other_job}'"),
        ("trip_sessions", f"id = '{second_trip}'"),
    ):
        asyncio.run(execute_sql(url, (UNGUARDED, f"DELETE FROM {table} WHERE {where}")))
        assert wrong in send(*a), table
        assert "crosses payees" in offset(), table
    entries = f"DELETE FROM earnings_ledger_entries WHERE trip_session_id = '{second_trip}'"
    asyncio.run(execute_sql(url, (UNGUARDED, entries)))
    assert "violates foreign key" in send(*a)


REGISTRATION = f"""INSERT INTO advertiser_registrations (id, email, company_name, contact_name,
      phone, token_hash, created_at, expires_at)
    VALUES ({ANY}, 'ada@acme.example', 'Acme', 'Ada', '+2348012345678', repeat('a', 64), now(),
      now() + interval '1 day')"""
SEEDED = (
    UNGUARDED,
    REGISTRATION,
    """INSERT INTO notifications (type_key, payload, channel, status, dedupe_key,
          dedupe_fingerprint, template_version)
        VALUES ('advertiser_registration', '{}', 'transactional_email', 'sent', 'one',
          repeat('a', 64), 'v1')""",
    "INSERT INTO data_purge_audit (event, retention_months, job_run_id) "
    "VALUES ('advertiser_registrations_purged', 1, 'old')",
    f"""INSERT INTO payees (id, tenant_id, payee_type, subject_id, created_by_user_id)
        VALUES ('13500000-0000-0000-0000-000000000002', {ANY}, 'driver', {ANY}, {ANY})""",
    f"""INSERT INTO payee_versions (id, payee_id, version, payee_type, subject_id,
          created_by_user_id)
        VALUES ({ANY}, '13500000-0000-0000-0000-000000000002', 1, 'driver', {ANY}, {ANY})""",
    f"""INSERT INTO payout_batch_lines (id, batch_id, driver_profile_id, payee_version_id,
          bank_account_version_id, amount, currency, status, reservation_active, instruction,
          instruction_fingerprint, idempotency_key, void_reason)
        VALUES ({ANY}, {ANY}, {ANY}, {ANY}, {ANY}, 7, 'NGN', 'void', false, '{{}}',
          repeat('a', 64), repeat('b', 64), 'cancelled')""",
)


@pytest.mark.parametrize("seeded", [False, True])
def test_migration_0135_goes_up_down_and_up(monkeypatch, seeded):
    url = asyncio.run(create_database_from_url(configured_postgres_url()))

    def values(query):
        return [value for (value,) in asyncio.run(fetch_all(url, query))]

    def names(prefix):
        return [
            *values(f"SELECT email FROM {prefix}_registrations"),
            *values("SELECT type_key FROM notifications"),
            *values("SELECT event FROM data_purge_audit"),
        ]

    def expected(prefix):
        kept = [f"{prefix}_registration", f"{prefix}_registrations_purged"]
        return ["ada@acme.example", *kept] if seeded else []

    def after():
        assert names("company") == expected("company")
        assert values("SELECT kind FROM company_registrations") == ["advertiser"] * seeded
        payees = values("SELECT CAST(payee_id AS text) FROM payout_batch_lines")
        assert payees == ["13500000-0000-0000-0000-000000000002"] * seeded

    try:
        upgrade_to(url, BEFORE, monkeypatch)
        if seeded:
            asyncio.run(execute_sql(url, SEEDED))
        upgrade_to(url, AFTER, monkeypatch)
        after()
        # A fleet's own waiting registration has no meaning before.
        waiting = REGISTRATION.replace(
            "advertiser_registrations (", "company_registrations (kind, "
        )
        waiting = waiting.replace("VALUES (", "VALUES ('fleet', ").replace("ada@", "fleet@")
        waiting = waiting.replace("000000000001'", "000000000009'")
        asyncio.run(execute_sql(url, waiting))
        command.downgrade(Config("alembic.ini"), BEFORE)
        assert names("advertiser") == expected("advertiser")
        upgrade_to(url, AFTER, monkeypatch)
        after()

        asyncio.run(
            execute_sql(
                url,
                (
                    UNGUARDED,
                    "INSERT INTO fleets (owner_user_id, name, join_code, status) "
                    f"VALUES ({ANY}, 'Sunrise Cabs', 'code', 'pending')",
                ),
            )
        )
        with pytest.raises(RuntimeError, match="Fleets exist"):
            command.downgrade(Config("alembic.ini"), BEFORE)
        assert values("SELECT name FROM fleets") == ["Sunrise Cabs"]

        # A plate a retired car gave up can't be held twice before.
        cars = [
            "INSERT INTO vehicles (id, driver_profile_id, plate_number, plate_number_normalized, "
            f"plate_country_code, vehicle_type, status) VALUES (gen_random_uuid(), {ANY}, "
            f"'ABC-123', 'ABC123', 'NG', 'car', '{standing}')"
            for standing in ("inactive", "active")
        ]
        asyncio.run(execute_sql(url, (UNGUARDED, "DELETE FROM fleets", *cars)))
        with pytest.raises(RuntimeError, match="share a plate"):
            command.downgrade(Config("alembic.ini"), BEFORE)
    finally:
        asyncio.run(drop_database(url))
