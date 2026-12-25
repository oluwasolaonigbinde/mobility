"""One bank transfer per driver a week (REQ-361, D231).

A payout line is one transfer and no longer points at one ledger entry; the entries it
pays, and how much of each, are in payout_line_entries. No real driver has been paid, so
every payment row is deleted and the pay behind it is owed again. Pay worked out, trips,
bank accounts and the Pause switch are not touched. Going down clears the payment rows in
the same way.
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0133_one_transfer_a_week"
down_revision = "0132_weekly_hours_pay"
branch_labels = None
depends_on = None

HISTORY_TRIGGERS = (
    ("payout_recovery_offsets", "payout_recovery_offsets_immutable"),
    ("payout_submission_observations", "payout_submission_observations_no_delete"),
    ("payout_submission_attempts", "payout_submission_attempts_no_delete"),
    ("payout_submission_intents", "payout_submission_intents_no_delete"),
    ("payout_batch_lines", "payout_batch_lines_no_delete"),
)
# Children before parents.
PAYMENT_TABLES = (
    "payout_recovery_offsets",
    "payout_provider_event_processing_attempts",
    "payout_provider_events",
    "payout_line_reconciliation_events",
    "payout_submission_observations",
    "payout_submission_attempts",
    "payout_submission_intents",
    "payout_batch_lines",
    "payout_batches",
    "payout_automatic_runs",
)
ACTOR = "'6c0de000-0000-4000-8000-000000000001'"


def _clear_payments() -> None:
    for table, trigger in HISTORY_TRIGGERS:
        op.execute(f"ALTER TABLE {table} DISABLE TRIGGER {trigger}")
    op.execute("DELETE FROM payout_automatic_alerts WHERE kind <> 'business_health'")
    for table in PAYMENT_TABLES:
        op.execute(f"DELETE FROM {table}")
    for table, trigger in HISTORY_TRIGGERS:
        op.execute(f"ALTER TABLE {table} ENABLE TRIGGER {trigger}")
    op.execute("UPDATE earnings_ledger_entries SET status = 'available' WHERE status = 'paid'")


def _ledger_guard(settled_moves: str) -> None:
    frozen = (
        "id",
        "payout_calculation_id",
        "driver_profile_id",
        "driver_user_id",
        "campaign_id",
        "trip_session_id",
        "vehicle_id",
        "entry_type",
        "amount",
        "currency",
        "description",
        "occurred_at",
        "release_at",
        "metadata",
        "created_at",
    )
    new, old = (", ".join(f"{row}.{column}" for column in frozen) for row in ("NEW", "OLD"))
    op.execute(f"""
CREATE OR REPLACE FUNCTION public.guard_earnings_ledger_entry_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION USING ERRCODE = '55000',
              MESSAGE = 'earnings ledger entries cannot be deleted';
          END IF;
          IF ({new})
             IS DISTINCT FROM
             ({old}) THEN
            RAISE EXCEPTION USING ERRCODE = '55000',
              MESSAGE = 'earnings ledger economic identity is immutable';
          END IF;
          IF NEW.status = OLD.status
             OR (OLD.status = 'pending' AND NEW.status = 'available')
             OR (OLD.status = 'available' AND NEW.status IN ('paid', 'reversed'))
             {settled_moves} THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION USING ERRCODE = '55000',
            MESSAGE = 'unsupported earnings ledger status transition';
        END;
        $$;
""")


def _line_guard(*own_columns: str, checks: str = "", failed_again: str = "") -> None:
    frozen = (
        "batch_id",
        *own_columns,
        "payee_version_id",
        "bank_account_version_id",
        "amount",
        "currency",
        "instruction",
        "instruction_fingerprint",
        "idempotency_key",
        "created_at",
    )
    new, old = (", ".join(f"{row}.{column}" for column in frozen) for row in ("NEW", "OLD"))
    op.execute(f"""
CREATE OR REPLACE FUNCTION public.guard_payout_batch_line_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
          IF ROW({new})
             IS DISTINCT FROM
             ROW({old}) THEN
            RAISE EXCEPTION 'payout batch line identity is immutable';
          END IF;
          {checks}
          IF NOT (
            OLD.status = NEW.status
            OR (OLD.status = 'reserved' AND NEW.status IN ('submitted', 'void'))
            OR (OLD.status = 'submitted' AND NEW.status IN ('succeeded', 'failed'))
            OR (OLD.status = 'failed' AND NEW.status = 'succeeded')
            {failed_again}
          ) THEN
            RAISE EXCEPTION 'payout batch line state transition is invalid';
          END IF;
          IF OLD.provider_transfer_reference IS DISTINCT FROM NEW.provider_transfer_reference
             AND NOT (
               OLD.provider_transfer_reference IS NULL
               AND NEW.provider_transfer_reference IS NOT NULL
               AND OLD.status = 'reserved' AND NEW.status = 'submitted'
             ) THEN
            RAISE EXCEPTION 'payout provider transfer reference is immutable';
          END IF;
          IF OLD.reservation_active IS DISTINCT FROM NEW.reservation_active
             AND NOT (
               OLD.reservation_active = true
               AND NEW.reservation_active = false
               AND NEW.status IN ('succeeded', 'failed', 'void')
             ) THEN
            RAISE EXCEPTION 'payout reservation release is invalid';
          END IF;
          RETURN NEW;
        END;
        $$;
""")


# A success is undone only by a verified reversal, and only by the one being applied now:
# not one used before, not an unapplied one, and not one older than the line's last evidence.
REVERSAL_CHECKS = """
          IF NEW.void_reason IS DISTINCT FROM OLD.void_reason
             AND NOT (OLD.status = 'reserved' AND NEW.status = 'void') THEN
            RAISE EXCEPTION 'payout void reason is immutable';
          END IF;
          IF NEW.reversal_event_id IS DISTINCT FROM OLD.reversal_event_id AND NOT (
            OLD.status = 'succeeded' AND NEW.status = 'failed'
            AND EXISTS (
              SELECT 1 FROM payout_line_reconciliation_events e
              WHERE e.id = NEW.reversal_event_id AND e.line_id = NEW.id
                AND e.outcome = 'reversed' AND e.applied
                AND NOT EXISTS (
                  SELECT 1 FROM payout_line_reconciliation_events later
                  WHERE later.line_id = e.line_id AND later.applied AND later.id <> e.id
                    AND (later.created_at > e.created_at
                         OR later.provider_occurred_at > e.provider_occurred_at)
                )
            )
          ) THEN
            RAISE EXCEPTION 'payout reversal evidence is invalid';
          END IF;"""
REVERSED = """OR (OLD.status = 'succeeded' AND NEW.status = 'failed'
                AND NEW.reversal_event_id IS DISTINCT FROM OLD.reversal_event_id)"""

LINE_ENTRY_GUARDS = (
    """
CREATE FUNCTION public.guard_payout_line_entry_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
          IF ROW(NEW.line_id, NEW.ledger_entry_id, NEW.amount)
             IS DISTINCT FROM ROW(OLD.line_id, OLD.ledger_entry_id, OLD.amount) THEN
            RAISE EXCEPTION 'payout line entries are immutable';
          END IF;
          RETURN NEW;
        END;
        $$
""",
    """
CREATE FUNCTION public.check_payout_line_entries() RETURNS trigger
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
""",
    """
CREATE TRIGGER payout_line_entries_guarded BEFORE UPDATE ON payout_line_entries
    FOR EACH ROW EXECUTE FUNCTION guard_payout_line_entry_mutation()
""",
    """
CREATE TRIGGER payout_line_entries_no_delete BEFORE DELETE ON payout_line_entries
    FOR EACH ROW EXECUTE FUNCTION reject_payout_submission_history_mutation()
""",
    """
CREATE TRIGGER payout_line_entries_no_truncate BEFORE TRUNCATE ON payout_line_entries
    FOR EACH STATEMENT EXECUTE FUNCTION reject_payout_submission_history_mutation()
""",
    """
CREATE CONSTRAINT TRIGGER payout_line_entries_sum AFTER INSERT ON payout_line_entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_payout_line_entries()
""",
    """
CREATE CONSTRAINT TRIGGER payout_batch_lines_sum AFTER INSERT ON payout_batch_lines
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_payout_line_entries()
""",
)


def _replace_check(table: str, name: str, condition: str) -> None:
    op.drop_constraint(name, table, type_="check")
    op.create_check_constraint(name, table, condition)


def upgrade() -> None:
    _ledger_guard("OR (OLD.status = 'paid' AND NEW.status = 'available')")
    _clear_payments()

    op.drop_constraint("ck_payout_batches_reserved_fingerprint", "payout_batches", type_="check")
    op.alter_column("payout_batches", "instruction_set_fingerprint", nullable=False)
    _replace_check(
        "payout_batches",
        "ck_payout_batches_status",
        "status IN ('reserved', 'submitted', 'reconciled', 'completed', 'failed', 'void')",
    )
    _replace_check(
        "payout_batches",
        "ck_payout_batches_approval_mode",
        "(approval_mode = 'manual' AND automatic_run_id IS NULL "
        f"AND created_by_user_id <> {ACTOR}) OR "
        "(approval_mode = 'automatic' AND automatic_run_id IS NOT NULL "
        f"AND created_by_user_id = {ACTOR} "
        "AND approved_by_user_id IS NULL AND approved_at IS NOT NULL)",
    )

    # Dropping a column takes its indexes and checks with it.
    for table, column in (
        ("payout_batch_lines", "ledger_entry_id"),
        ("payout_batch_lines", "predecessor_line_id"),
        ("payout_automatic_controls", "candidate_cursor_at"),
        ("payout_automatic_controls", "candidate_cursor_id"),
        ("payout_automatic_runs", "period_key"),
        ("payout_automatic_runs", "batch_count"),
        ("payout_automatic_runs", "exclusions"),
        ("payout_automatic_runs", "settings_fingerprint"),
    ):
        op.drop_column(table, column)

    op.add_column("payout_automatic_runs", sa.Column("lagos_week_start", sa.Date(), nullable=False))
    op.create_check_constraint(
        "ck_payout_automatic_runs_line_count", "payout_automatic_runs", "line_count >= 0"
    )
    _replace_check(
        "payout_line_reconciliation_events",
        "ck_payout_line_events_outcome",
        "outcome IN ('succeeded', 'failed', 'reversed')",
    )

    for column in (
        sa.Column(
            "driver_profile_id",
            sa.UUID(),
            sa.ForeignKey("driver_profiles.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("lagos_week_start", sa.Date()),
        sa.Column("void_reason", sa.String(32)),
        sa.Column(
            "reversal_event_id",
            sa.UUID(),
            sa.ForeignKey(
                "payout_line_reconciliation_events.id",
                ondelete="RESTRICT",
                name="payout_batch_lines_reversal_event_id_fkey",
            ),
        ),
    ):
        op.add_column("payout_batch_lines", column)
    for name, condition in (
        ("void_state", "(status = 'void') = (void_reason IS NOT NULL)"),
        (
            "void_reason",
            "void_reason IN ('trip_changed', 'account_replaced', 'approval_lost', "
            "'earlier_payment_succeeded', 'provider_refused', 'cancelled')",
        ),
        ("week_start_monday", "EXTRACT(ISODOW FROM lagos_week_start) = 1"),
    ):
        op.create_check_constraint(f"ck_payout_batch_lines_{name}", "payout_batch_lines", condition)
    op.create_unique_constraint(
        "uq_payout_batch_lines_id_reservation_active",
        "payout_batch_lines",
        ["id", "reservation_active"],
    )
    op.create_index(
        "ix_payout_batch_lines_driver_profile_id", "payout_batch_lines", ["driver_profile_id"]
    )
    op.create_index(
        "uq_payout_batch_lines_automatic_driver_week",
        "payout_batch_lines",
        ["driver_profile_id", "lagos_week_start"],
        unique=True,
        postgresql_where=sa.text("lagos_week_start IS NOT NULL AND status <> 'void'"),
    )
    _line_guard(
        "driver_profile_id", "lagos_week_start", checks=REVERSAL_CHECKS, failed_again=REVERSED
    )

    op.create_table(
        "payout_line_entries",
        sa.Column("line_id", sa.UUID(), primary_key=True),
        sa.Column(
            "ledger_entry_id",
            sa.UUID(),
            sa.ForeignKey("earnings_ledger_entries.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.CheckConstraint("amount > 0", name="ck_payout_line_entries_amount_positive"),
        sa.ForeignKeyConstraint(
            ["line_id", "active"],
            ["payout_batch_lines.id", "payout_batch_lines.reservation_active"],
            onupdate="CASCADE",
            ondelete="RESTRICT",
            name="payout_line_entries_line_id_active_fkey",
        ),
    )
    op.create_index(
        "ix_payout_line_entries_ledger_entry_id", "payout_line_entries", ["ledger_entry_id"]
    )
    op.create_index(
        "uq_payout_line_entries_active_ledger_entry",
        "payout_line_entries",
        ["ledger_entry_id"],
        unique=True,
        postgresql_where=sa.text("active = true"),
    )
    for statement in LINE_ENTRY_GUARDS:
        op.execute(statement)


def downgrade() -> None:
    op.execute("DROP TRIGGER payout_batch_lines_sum ON payout_batch_lines")
    op.drop_table("payout_line_entries")
    op.execute("DROP FUNCTION check_payout_line_entries()")
    op.execute("DROP FUNCTION guard_payout_line_entry_mutation()")
    op.drop_column("payout_batch_lines", "reversal_event_id")
    _clear_payments()
    _ledger_guard("")

    for name in ("void_state", "void_reason", "week_start_monday"):
        op.drop_constraint(f"ck_payout_batch_lines_{name}", "payout_batch_lines", type_="check")
    op.drop_constraint(
        "uq_payout_batch_lines_id_reservation_active", "payout_batch_lines", type_="unique"
    )
    for column in ("driver_profile_id", "lagos_week_start", "void_reason"):
        op.drop_column("payout_batch_lines", column)
    op.add_column(
        "payout_batch_lines",
        sa.Column(
            "ledger_entry_id",
            sa.UUID(),
            sa.ForeignKey("earnings_ledger_entries.id", ondelete="RESTRICT"),
            nullable=False,
        ),
    )
    op.add_column(
        "payout_batch_lines",
        sa.Column(
            "predecessor_line_id",
            sa.UUID(),
            sa.ForeignKey(
                "payout_batch_lines.id",
                ondelete="RESTRICT",
                name="fk_payout_batch_lines_predecessor_line_id_payout_batch_lines",
            ),
        ),
    )
    op.create_check_constraint(
        "ck_payout_batch_lines_predecessor_not_self",
        "payout_batch_lines",
        "predecessor_line_id IS NULL OR predecessor_line_id <> id",
    )
    op.create_index(
        "ix_payout_batch_lines_ledger_entry_id", "payout_batch_lines", ["ledger_entry_id"]
    )
    op.create_index(
        "uq_payout_batch_lines_active_ledger_entry",
        "payout_batch_lines",
        ["ledger_entry_id"],
        unique=True,
        postgresql_where=sa.text("reservation_active = true"),
    )
    op.create_index(
        "uq_payout_batch_lines_predecessor",
        "payout_batch_lines",
        ["predecessor_line_id"],
        unique=True,
        postgresql_where=sa.text("predecessor_line_id IS NOT NULL"),
    )
    _line_guard("ledger_entry_id", "predecessor_line_id")

    _replace_check(
        "payout_line_reconciliation_events",
        "ck_payout_line_events_outcome",
        "outcome IN ('succeeded', 'failed')",
    )
    op.drop_constraint(
        "ck_payout_automatic_runs_line_count", "payout_automatic_runs", type_="check"
    )
    op.drop_column("payout_automatic_runs", "lagos_week_start")
    for column in (
        sa.Column("period_key", sa.String(16), nullable=False),
        sa.Column("batch_count", sa.Integer(), nullable=False),
        sa.Column("exclusions", postgresql.JSONB(), nullable=False),
        sa.Column("settings_fingerprint", sa.String(64), nullable=False),
    ):
        op.add_column("payout_automatic_runs", column)
    op.create_check_constraint(
        "ck_payout_automatic_runs_counts",
        "payout_automatic_runs",
        "batch_count >= 0 AND line_count >= batch_count",
    )
    op.create_unique_constraint(
        "uq_payout_automatic_runs_period_key", "payout_automatic_runs", ["period_key"]
    )
    op.add_column(
        "payout_automatic_controls",
        sa.Column("candidate_cursor_at", sa.DateTime(timezone=True)),
    )
    op.add_column("payout_automatic_controls", sa.Column("candidate_cursor_id", sa.UUID()))
    op.create_check_constraint(
        "ck_payout_automatic_controls_cursor_pair",
        "payout_automatic_controls",
        "(candidate_cursor_at IS NULL) = (candidate_cursor_id IS NULL)",
    )

    op.alter_column("payout_batches", "instruction_set_fingerprint", nullable=True)
    _replace_check(
        "payout_batches",
        "ck_payout_batches_status",
        "status IN ('draft', 'reserved', 'submitted', 'reconciled', 'completed', 'failed', 'void')",
    )
    _replace_check(
        "payout_batches",
        "ck_payout_batches_approval_mode",
        "(approval_mode = 'manual' AND automatic_run_id IS NULL "
        f"AND created_by_user_id <> {ACTOR}) OR "
        "(approval_mode = 'automatic' AND automatic_run_id IS NOT NULL "
        f"AND created_by_user_id = {ACTOR} "
        "AND approved_by_user_id IS NULL AND approved_at IS NOT NULL AND status <> 'draft')",
    )
    op.create_check_constraint(
        "ck_payout_batches_reserved_fingerprint",
        "payout_batches",
        "(status = 'draft' AND instruction_set_fingerprint IS NULL) OR "
        "(status <> 'draft' AND instruction_set_fingerprint IS NOT NULL)",
    )
