"""Fleet owners: one company, one login, one bank account, many drivers (REQ-409, D235).

A job's binding says who its pay belongs to, so the database can check that every
transfer goes to that payee's own account and that money is taken back only from the same
payee. Going down refuses while a fleet exists.
"""

import sqlalchemy as sa

from alembic import op

revision = "0135_fleets"
down_revision = "0134_one_transfer_a_week"
branch_labels = None
depends_on = None

BATCH_EVENTS = "'batches_purged', 'quarantined_batches_purged'"
LINE_WEEK_INDEX = "uq_payout_batch_lines_automatic_driver_week"
LINE_WEEK_WHERE = sa.text("lagos_week_start IS NOT NULL AND status <> 'void'")
PLATE_KEY = "uq_vehicles_plate_country_normalized"
PLATE_COLUMNS = ["plate_country_code", "plate_number_normalized"]

# Written from the line, with outer joins: a missing row fails the check instead of dropping out.
LINE_CHECK = """
CREATE OR REPLACE FUNCTION public.check_payout_line_entries() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        DECLARE
          checked_line uuid;
        BEGIN
          IF TG_TABLE_NAME = 'payout_batch_lines' THEN
            checked_line := NEW.id;
          ELSE
            checked_line := NEW.line_id;
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM payout_batch_lines l
            LEFT JOIN payees p ON p.id = l.payee_id
            LEFT JOIN payee_versions v ON v.id = l.payee_version_id
            LEFT JOIN payee_bank_account_versions a ON a.id = l.bank_account_version_id
            LEFT JOIN payout_line_entries c ON c.line_id = l.id
            LEFT JOIN earnings_ledger_entries e ON e.id = c.ledger_entry_id
            LEFT JOIN trip_sessions t ON t.id = e.trip_session_id
            LEFT JOIN assignment_rule_bindings b ON b.assignment_id = t.assignment_id
            WHERE l.id = checked_line
            GROUP BY l.id
            HAVING sum(c.amount) = l.amount
              AND bool_and(coalesce(
                e.driver_profile_id = l.driver_profile_id AND e.currency = l.currency
                AND b.id IS NOT NULL
                AND p.payee_type = CASE WHEN b.fleet_id IS NULL THEN 'driver' ELSE 'fleet' END
                AND p.subject_id = coalesce(b.fleet_id, l.driver_profile_id)
                AND v.payee_id = l.payee_id AND a.payee_version_id = v.id, false))
          ) THEN
            RAISE EXCEPTION 'payout line entries do not make up their line';
          END IF;
          RETURN NULL;
        END;
        $$
"""
LINE_CHECK_BEFORE = """
CREATE OR REPLACE FUNCTION public.check_payout_line_entries() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        DECLARE
          checked_line uuid;
        BEGIN
          IF TG_TABLE_NAME = 'payout_batch_lines' THEN
            checked_line := NEW.id;
          ELSE
            checked_line := NEW.line_id;
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM payout_batch_lines l
            JOIN payout_line_entries c ON c.line_id = l.id
            JOIN earnings_ledger_entries e ON e.id = c.ledger_entry_id
            WHERE l.id = checked_line
            GROUP BY l.id
            HAVING sum(c.amount) = l.amount
              AND bool_and(e.driver_profile_id = l.driver_profile_id AND e.currency = l.currency)
          ) THEN
            RAISE EXCEPTION 'payout line entries do not make up their line';
          END IF;
          RETURN NULL;
        END;
        $$
"""
OFFSET_CHECK = """
CREATE FUNCTION public.check_payout_recovery_offset() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM trip_sessions s
            JOIN assignment_rule_bindings owed ON owed.assignment_id = s.assignment_id
            JOIN earnings_ledger_entries e ON e.id = NEW.funding_entry_id
            JOIN trip_sessions f ON f.id = e.trip_session_id
            JOIN assignment_rule_bindings paid ON paid.assignment_id = f.assignment_id
            WHERE s.id = NEW.source_trip_id
              AND s.driver_profile_id = NEW.driver_profile_id
              AND e.driver_profile_id = NEW.driver_profile_id
              AND owed.fleet_id IS NOT DISTINCT FROM paid.fleet_id
          ) THEN
            RAISE EXCEPTION 'payout recovery offset crosses payees';
          END IF;
          RETURN NEW;
        END;
        $$
"""


def _replace_check(table: str, name: str, condition: str) -> None:
    op.drop_constraint(name, table, type_="check")
    op.create_check_constraint(name, table, condition)


def _payee_types(types: str) -> None:
    for table in ("payees", "payee_versions"):
        _replace_check(table, f"ck_{table}_type", f"payee_type IN ({types})")


def _line_guard(old_columns: str, new_columns: str) -> None:
    """Swap the fixed columns of the line guard and keep the rest of it as it stands."""
    connection = op.get_bind()
    body = connection.execute(
        sa.text("SELECT pg_get_functiondef('guard_payout_batch_line_mutation'::regproc)")
    ).scalar_one()
    for row in ("NEW", "OLD"):
        old, new = (columns.format(row=row) for columns in (old_columns, new_columns))
        if body.count(old) != 1:
            raise RuntimeError("the payout line guard is not the one this migration expects")
        body = body.replace(old, new)
    connection.exec_driver_sql(body)


def _rename_registrations(old: str, new: str) -> None:
    """The table, its keys, its emails and its purge evidence take the new name."""
    old_table, new_table = f"{old}_registrations", f"{new}_registrations"
    op.rename_table(old_table, new_table)
    for constraint in (
        f"ck_{old_table}_hash",
        f"ck_{old_table}_expiry",
        f"uq_{old_table}_email",
        f"{old_table}_pkey",
    ):
        renamed = constraint.replace(old_table, new_table)
        op.execute(f"ALTER TABLE {new_table} RENAME CONSTRAINT {constraint} TO {renamed}")
    op.execute(
        f"ALTER INDEX ix_{old_table}_expires_at RENAME TO ix_{new_table}_expires_at",
    )

    old_type, new_type = f"{old}_registration", f"{new}_registration"
    op.drop_constraint("ck_notifications_recipient_required", "notifications", type_="check")
    op.drop_index(f"uq_notifications_{old_type}_dedupe_key", "notifications")
    op.execute("ALTER TABLE notifications DISABLE TRIGGER notifications_evidence_immutable")
    op.execute(f"UPDATE notifications SET type_key = '{new_type}' WHERE type_key = '{old_type}'")
    op.execute("ALTER TABLE notifications ENABLE TRIGGER notifications_evidence_immutable")
    op.create_check_constraint(
        "ck_notifications_recipient_required",
        "notifications",
        "(recipient_user_id IS NULL) = "
        f"(type_key = '{new_type}' AND channel = 'transactional_email')",
    )
    op.create_index(
        f"uq_notifications_{new_type}_dedupe_key",
        "notifications",
        ["dedupe_key"],
        unique=True,
        postgresql_where=sa.text(f"type_key = '{new_type}'"),
    )

    for name in ("ck_data_purge_audit_event", "ck_data_purge_audit_partition_name_required"):
        op.drop_constraint(name, "data_purge_audit", type_="check")
    op.execute("ALTER TABLE data_purge_audit DISABLE TRIGGER data_purge_audit_immutable")
    op.execute(
        f"UPDATE data_purge_audit SET event = '{new_table}_purged' "
        f"WHERE event = '{old_table}_purged'"
    )
    op.execute("ALTER TABLE data_purge_audit ENABLE ALWAYS TRIGGER data_purge_audit_immutable")
    unnamed = f"{BATCH_EVENTS}, '{new_table}_purged'"
    op.create_check_constraint(
        "ck_data_purge_audit_event",
        "data_purge_audit",
        f"event IN ('purge_started', 'detach_finalized', 'dropped', {unnamed})",
    )
    op.create_check_constraint(
        "ck_data_purge_audit_partition_name_required",
        "data_purge_audit",
        f"partition_name IS NOT NULL OR event IN ({unnamed})",
    )


def upgrade() -> None:
    _replace_check(
        "users", "ck_users_role", "role IN ('admin', 'advertiser', 'driver', 'fleet_owner')"
    )
    op.create_table(
        "fleets",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), primary_key=True),
        sa.Column(
            "owner_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("join_code", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("agreement_version", sa.String(32)),
        sa.Column("agreement_accepted_at", sa.DateTime(timezone=True)),
        sa.Column(
            "refused_bank_version_id",
            sa.Uuid(),
            sa.ForeignKey("payee_bank_account_versions.id", ondelete="RESTRICT"),
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("status IN ('pending', 'active', 'suspended')", name="ck_fleets_status"),
        sa.CheckConstraint(
            "(agreement_version IS NULL) = (agreement_accepted_at IS NULL)",
            name="ck_fleets_agreement",
        ),
        sa.UniqueConstraint("owner_user_id", name="uq_fleets_owner_user_id"),
        sa.UniqueConstraint("join_code", name="uq_fleets_join_code"),
    )

    _rename_registrations("advertiser", "company")
    op.add_column(
        "company_registrations",
        sa.Column("kind", sa.String(16), server_default="advertiser", nullable=False),
    )
    op.alter_column("company_registrations", "kind", server_default=None)
    op.create_check_constraint(
        "ck_company_registrations_kind", "company_registrations", "kind IN ('advertiser', 'fleet')"
    )

    _payee_types("'driver', 'fleet'")
    for table in ("driver_profiles", "assignment_rule_bindings"):
        op.add_column(
            table,
            sa.Column("fleet_id", sa.Uuid(), sa.ForeignKey("fleets.id", ondelete="RESTRICT")),
        )
        op.create_index(f"ix_{table}_fleet_id", table, ["fleet_id"])

    op.alter_column("driver_kyc_submissions", "bank_account_version_id", nullable=True)
    op.alter_column("driver_kyc_review_decisions", "bank_account_match_confirmed", nullable=True)
    _replace_check(
        "driver_kyc_review_decisions",
        "ck_driver_kyc_review_decisions_facts",
        "(decision = 'approved' AND reason_code = 'complete_current_evidence' "
        "AND identity_match_confirmed AND bank_account_match_confirmed IS NOT FALSE "
        "AND documents_readable_confirmed) OR "
        "(decision IN ('rejected', 'expired') AND reason_code <> 'complete_current_evidence')",
    )

    op.add_column("payout_batch_lines", sa.Column("payee_id", sa.Uuid()))
    op.execute(
        "UPDATE payout_batch_lines l SET payee_id = v.payee_id "
        "FROM payee_versions v WHERE v.id = l.payee_version_id"
    )
    op.alter_column("payout_batch_lines", "payee_id", nullable=False)
    op.create_foreign_key(
        "payout_batch_lines_payee_id_fkey",
        "payout_batch_lines",
        "payees",
        ["payee_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_payout_batch_lines_payee_id", "payout_batch_lines", ["payee_id"])
    op.drop_index(LINE_WEEK_INDEX, "payout_batch_lines")
    op.create_index(
        LINE_WEEK_INDEX,
        "payout_batch_lines",
        ["driver_profile_id", "payee_id", "lagos_week_start"],
        unique=True,
        postgresql_where=LINE_WEEK_WHERE,
    )
    _line_guard("{row}.payee_version_id,", "{row}.payee_id, {row}.payee_version_id,")
    op.execute(LINE_CHECK)
    op.execute(OFFSET_CHECK)
    op.execute(
        "CREATE TRIGGER payout_recovery_offsets_one_payee BEFORE INSERT ON payout_recovery_offsets "
        "FOR EACH ROW EXECUTE FUNCTION check_payout_recovery_offset()"
    )
    for table in ("payout_batches", "payout_recovery_offsets"):
        op.add_column(table, sa.Column("request_sha256", sa.String(64)))
        op.create_check_constraint(
            f"ck_{table}_request_sha256", table, "length(request_sha256) = 64"
        )

    op.drop_constraint(PLATE_KEY, "vehicles", type_="unique")
    op.create_index(
        PLATE_KEY,
        "vehicles",
        PLATE_COLUMNS,
        unique=True,
        postgresql_where=sa.text("status <> 'inactive'"),
    )


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM fleets)")).scalar():
        raise RuntimeError("Fleets exist; the earlier schema has no place for them.")
    shared = "SELECT EXISTS (SELECT 1 FROM vehicles GROUP BY {} HAVING count(*) > 1)"
    if op.get_bind().execute(sa.text(shared.format(", ".join(PLATE_COLUMNS)))).scalar():
        raise RuntimeError("A retired and a live car share a plate; the earlier schema allows one.")

    op.drop_index(PLATE_KEY, "vehicles")
    op.create_unique_constraint(PLATE_KEY, "vehicles", PLATE_COLUMNS)

    for table in ("payout_batches", "payout_recovery_offsets"):
        op.drop_column(table, "request_sha256")
    op.execute("DROP TRIGGER payout_recovery_offsets_one_payee ON payout_recovery_offsets")
    op.execute("DROP FUNCTION check_payout_recovery_offset()")
    op.execute(LINE_CHECK_BEFORE)
    _line_guard("{row}.payee_id, {row}.payee_version_id,", "{row}.payee_version_id,")
    op.drop_index(LINE_WEEK_INDEX, "payout_batch_lines")
    op.create_index(
        LINE_WEEK_INDEX,
        "payout_batch_lines",
        ["driver_profile_id", "lagos_week_start"],
        unique=True,
        postgresql_where=LINE_WEEK_WHERE,
    )
    op.drop_column("payout_batch_lines", "payee_id")

    _replace_check(
        "driver_kyc_review_decisions",
        "ck_driver_kyc_review_decisions_facts",
        "(decision = 'approved' AND reason_code = 'complete_current_evidence' "
        "AND identity_match_confirmed AND bank_account_match_confirmed "
        "AND documents_readable_confirmed) OR "
        "(decision IN ('rejected', 'expired') AND reason_code <> 'complete_current_evidence')",
    )
    op.alter_column("driver_kyc_review_decisions", "bank_account_match_confirmed", nullable=False)
    op.alter_column("driver_kyc_submissions", "bank_account_version_id", nullable=False)
    for table in ("assignment_rule_bindings", "driver_profiles"):
        op.drop_column(table, "fleet_id")
    _payee_types("'driver'")

    op.execute("DELETE FROM company_registrations WHERE kind = 'fleet'")
    op.drop_column("company_registrations", "kind")
    _rename_registrations("company", "advertiser")

    op.drop_table("fleets")
    _replace_check("users", "ck_users_role", "role IN ('admin', 'advertiser', 'driver')")
