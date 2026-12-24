"""Pay is a weekly amount for 40 hours in the campaign area (REQ-408, D230).

No real driver has been paid, so every pay row worked out from a day rate is deleted
and unfinished offers and jobs that froze one are ended; staff publish the weekly
amount and offer again. Users, companies, campaigns, cars, documents, trips and GPS
are not touched. Going down clears the pay rows in the same way.
"""

import sqlalchemy as sa

from alembic import op

revision = "0132_weekly_hours_pay"
down_revision = "0131_usual_areas_replace_city"
branch_labels = None
depends_on = None

# (table, history trigger, how it is enabled)
HISTORY_TRIGGERS = (
    ("payout_recovery_offsets", "payout_recovery_offsets_immutable", "ENABLE"),
    ("payout_submission_observations", "payout_submission_observations_no_delete", "ENABLE"),
    ("payout_submission_attempts", "payout_submission_attempts_no_delete", "ENABLE"),
    ("payout_submission_intents", "payout_submission_intents_no_delete", "ENABLE"),
    ("payout_batch_lines", "payout_batch_lines_no_delete", "ENABLE"),
    ("earnings_ledger_entries", "trg_earnings_ledger_entries_guard", "ENABLE ALWAYS"),
    ("payout_calculations", "trg_payout_calculations_immutable", "ENABLE ALWAYS"),
    ("campaign_liability_reservations", "campaign_liability_reservations_transition", "ENABLE"),
    ("assignment_rule_bindings", "trg_assignment_rule_bindings_immutable", "ENABLE ALWAYS"),
    (
        "campaign_payout_rule_revisions",
        "trg_campaign_payout_rule_revisions_immutable",
        "ENABLE ALWAYS",
    ),
    ("campaign_change_requests", "campaign_change_request_guard", "ENABLE"),
)
# Children before parents.
PAY_TABLES = (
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
    "earnings_ledger_entries",
    "payout_correction_orders",
    "payout_calculations",
    "campaign_liability_reservations",
    "assignment_rule_bindings",
    "campaign_payout_rule_revisions",
    "campaign_payout_rules",
)
TERMS_TABLES = ("campaign_payout_rule_revisions", "assignment_rule_bindings")

END_UNFINISHED_JOBS = """
WITH unfinished AS (
    SELECT a.id, a.status, a.offer_terms_sha256,
        CASE WHEN a.status = 'offered' AND a.expires_at <= now()
            THEN 'expired' ELSE 'cancelled' END AS ended
    FROM campaign_assignments a JOIN campaigns c ON c.id = a.campaign_id
    WHERE a.status IN ('offered', 'accepted', 'active')
        AND (c.end_at IS NULL OR c.end_at > now())
), ended_jobs AS (
    UPDATE campaign_assignments a SET status = u.ended, updated_at = now(),
        expired_at = CASE WHEN u.ended = 'expired' THEN now() END,
        cancelled_at = CASE WHEN u.ended = 'cancelled' THEN now() END
    FROM unfinished u WHERE a.id = u.id
)
INSERT INTO campaign_activation_events
    (assignment_id, event_type, previous_status, new_status, occurred_at, metadata,
     offer_terms_sha256)
SELECT id, ended, status, ended, now(),
    CASE WHEN ended = 'expired' THEN jsonb_build_object('reason', 'offer_expired')
        ELSE jsonb_build_object('reason', 'Driver pay changed. A new offer is needed.') END,
    CASE WHEN ended = 'expired' THEN offer_terms_sha256 END
FROM unfinished
"""


def _clear_pay() -> None:
    op.execute(END_UNFINISHED_JOBS)
    for table, trigger, _ in HISTORY_TRIGGERS:
        op.execute(f"ALTER TABLE {table} DISABLE TRIGGER {trigger}")
    op.execute("DELETE FROM payout_automatic_alerts WHERE kind <> 'business_health'")
    op.execute(
        "UPDATE complaints SET reference_type = NULL, earnings_ledger_entry_id = NULL"
        " WHERE reference_type = 'payout'"
    )
    for table in PAY_TABLES:
        op.execute(f"DELETE FROM {table}")
    op.execute(
        "UPDATE campaign_change_requests SET requested_liability_amount = 0,"
        " reserved_liability_amount ="
        " CASE WHEN reserved_liability_amount IS NOT NULL THEN 0 END"
    )
    for table, trigger, enable in HISTORY_TRIGGERS:
        op.execute(f"ALTER TABLE {table} {enable} TRIGGER {trigger}")


def _reservation_guard(*frozen_columns: str) -> None:
    changed = "\n".join(
        f"             OR OLD.{column} IS DISTINCT FROM NEW.{column}" for column in frozen_columns
    )
    op.execute(f"""
CREATE OR REPLACE FUNCTION public.enforce_liability_reservation_transition() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'liability reservation is durable';
          END IF;
          IF OLD.status = 'released' THEN
            RAISE EXCEPTION 'released liability is immutable';
          END IF;
          IF OLD.id IS DISTINCT FROM NEW.id
             OR OLD.campaign_id IS DISTINCT FROM NEW.campaign_id
             OR OLD.assignment_id IS DISTINCT FROM NEW.assignment_id
             OR OLD.assignment_rule_binding_id IS DISTINCT FROM NEW.assignment_rule_binding_id
{changed}
             OR OLD.requested_amount IS DISTINCT FROM NEW.requested_amount
             OR OLD.requested_at IS DISTINCT FROM NEW.requested_at
             OR OLD.formula_version IS DISTINCT FROM NEW.formula_version THEN
            RAISE EXCEPTION 'invalid liability reservation transition';
          END IF;
          IF OLD.status = 'pending_funding' AND NEW.status = 'reserved'
             AND NEW.authorization_id IS NOT NULL
             AND NEW.reserved_amount = NEW.requested_amount
             AND NEW.reserved_at IS NOT NULL
             AND NEW.released_at IS NULL
             AND NEW.release_cancellation_id IS NULL THEN
            RETURN NEW;
          END IF;
          IF OLD.status IN ('pending_funding', 'reserved') AND NEW.status = 'released'
             AND NEW.authorization_id IS NOT DISTINCT FROM OLD.authorization_id
             AND NEW.reserved_amount IS NOT DISTINCT FROM OLD.reserved_amount
             AND NEW.reserved_at IS NOT DISTINCT FROM OLD.reserved_at
             AND NEW.released_at IS NOT NULL
             AND NEW.release_cancellation_id IS NOT NULL THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION 'invalid liability reservation transition';
        END;
        $$;
""")


def _replace_check(table: str, name: str, condition: str, *, old_name: str | None = None) -> None:
    op.drop_constraint(old_name or name, table, type_="check")
    op.create_check_constraint(name, table, condition)


def _set_formula(formula: str, terms_shape: str) -> None:
    for table in ("campaign_payout_rules", "payout_calculations"):
        op.alter_column(table, "formula_version", server_default=sa.text(f"'{formula}'"))
    _replace_check(
        "campaign_payout_rules",
        "ck_campaign_payout_rules_model_xor",
        f"formula_version = '{formula}'",
    )
    for table in TERMS_TABLES:
        _replace_check(table, f"ck_{table}_terms_shape", terms_shape)


def _calculation_fields(formula: str) -> str:
    return (
        f"formula_version = '{formula}' AND eligible_seconds IS NOT NULL"
        " AND excluded_seconds_by_reason IS NOT NULL AND inputs_fingerprint IS NOT NULL"
        " AND distance_m_by_day IS NOT NULL AND amount_by_day IS NOT NULL"
    )


def upgrade() -> None:
    _clear_pay()
    for table in TERMS_TABLES:
        op.add_column(table, sa.Column("weekly_amount_naira", sa.Numeric(14, 2), nullable=False))
    _set_formula("payout_v5", "formula_version = 'payout_v5' AND weekly_amount_naira > 0")
    for table in TERMS_TABLES:
        for column in (
            "daily_rate_naira",
            "daily_target_miles",
            "shortfall_strategy",
            "deduction_per_mile_naira",
            "minimum_miles",
            "outside_area_weight",
        ):
            op.drop_column(table, column)
    _replace_check(
        "payout_calculations",
        "ck_payout_calculations_weekly_fields",
        _calculation_fields("payout_v5"),
        old_name="ck_payout_calculations_daily_rate_fields",
    )

    op.drop_constraint(
        "ck_campaign_liability_reservations_formula",
        "campaign_liability_reservations",
        type_="check",
    )
    for column in ("covered_vehicle_days", "hourly_rate", "daily_hours_cap"):
        op.drop_column("campaign_liability_reservations", column)
    op.add_column(
        "campaign_liability_reservations", sa.Column("covered_weeks", sa.Integer(), nullable=False)
    )
    op.add_column(
        "campaign_liability_reservations",
        sa.Column("weekly_amount", sa.Numeric(14, 2), nullable=False),
    )
    op.create_check_constraint(
        "ck_campaign_liability_reservations_formula",
        "campaign_liability_reservations",
        "covered_weeks > 0 AND weekly_amount > 0 "
        "AND requested_amount > 0 AND formula_version <> ''",
    )
    _reservation_guard("covered_weeks", "weekly_amount")

    # Dropping the campaign and day takes their indexes with them.
    op.drop_column("payout_correction_orders", "campaign_id")
    op.drop_column("payout_correction_orders", "lagos_day")
    op.add_column(
        "payout_correction_orders",
        sa.Column(
            "driver_profile_id",
            sa.UUID(),
            sa.ForeignKey("driver_profiles.id", ondelete="RESTRICT"),
            nullable=False,
        ),
    )
    op.add_column(
        "payout_correction_orders", sa.Column("lagos_week_start", sa.Date(), nullable=False)
    )
    op.create_check_constraint(
        "ck_payout_correction_orders_week_start_monday",
        "payout_correction_orders",
        "EXTRACT(ISODOW FROM lagos_week_start) = 1",
    )
    op.create_index(
        "ix_payout_correction_orders_driver_week",
        "payout_correction_orders",
        ["driver_profile_id", "lagos_week_start"],
    )

    op.alter_column("payout_automatic_alerts", "lagos_day", new_column_name="lagos_week_start")
    _replace_check(
        "payout_automatic_alerts",
        "ck_payout_automatic_alerts_kind",
        "kind IN ('failed_payment', 'duplicate_payment', 'weekly_limit', "
        "'run_failed', 'submission_blocked', 'business_health', 'unpriced_trip')",
    )


def downgrade() -> None:
    _clear_pay()
    _replace_check(
        "payout_automatic_alerts",
        "ck_payout_automatic_alerts_kind",
        "kind IN ('failed_payment', 'duplicate_payment', 'daily_limit', "
        "'run_failed', 'submission_blocked', 'business_health')",
    )
    op.alter_column("payout_automatic_alerts", "lagos_week_start", new_column_name="lagos_day")

    op.drop_constraint(
        "ck_payout_correction_orders_week_start_monday", "payout_correction_orders", type_="check"
    )
    op.drop_column("payout_correction_orders", "driver_profile_id")
    op.drop_column("payout_correction_orders", "lagos_week_start")
    op.add_column(
        "payout_correction_orders",
        sa.Column(
            "campaign_id",
            sa.UUID(),
            sa.ForeignKey("campaigns.id", ondelete="CASCADE"),
            nullable=False,
        ),
    )
    op.add_column("payout_correction_orders", sa.Column("lagos_day", sa.Date(), nullable=False))
    op.create_index(
        "ix_payout_correction_orders_campaign_id", "payout_correction_orders", ["campaign_id"]
    )
    op.create_index(
        "ix_payout_correction_orders_campaign_day",
        "payout_correction_orders",
        ["campaign_id", "lagos_day"],
    )

    op.drop_constraint(
        "ck_campaign_liability_reservations_formula",
        "campaign_liability_reservations",
        type_="check",
    )
    op.drop_column("campaign_liability_reservations", "covered_weeks")
    op.drop_column("campaign_liability_reservations", "weekly_amount")
    for column, column_type in (
        ("covered_vehicle_days", sa.Integer()),
        ("hourly_rate", sa.Numeric(14, 2)),
        ("daily_hours_cap", sa.Numeric(4, 2)),
    ):
        op.add_column(
            "campaign_liability_reservations", sa.Column(column, column_type, nullable=False)
        )
    op.create_check_constraint(
        "ck_campaign_liability_reservations_formula",
        "campaign_liability_reservations",
        "covered_vehicle_days > 0 AND hourly_rate >= 0 AND daily_hours_cap > 0 "
        "AND requested_amount > 0 AND formula_version <> ''",
    )
    _reservation_guard("covered_vehicle_days", "hourly_rate", "daily_hours_cap")

    _replace_check(
        "payout_calculations",
        "ck_payout_calculations_daily_rate_fields",
        _calculation_fields("payout_v4"),
        old_name="ck_payout_calculations_weekly_fields",
    )
    for table in TERMS_TABLES:
        for column, column_type in (
            ("daily_rate_naira", sa.Numeric(14, 2)),
            ("daily_target_miles", sa.Numeric(10, 3)),
            ("shortfall_strategy", sa.Text()),
            ("deduction_per_mile_naira", sa.Numeric(14, 2)),
            ("minimum_miles", sa.Numeric(10, 3)),
            ("outside_area_weight", sa.Numeric(5, 4)),
        ):
            op.add_column(table, sa.Column(column, column_type))
    _set_formula(
        "payout_v4",
        "formula_version = 'payout_v4'"
        " AND daily_rate_naira IS NOT NULL AND daily_target_miles IS NOT NULL"
        " AND minimum_miles IS NOT NULL AND outside_area_weight IS NOT NULL"
        " AND shortfall_strategy IS NOT NULL"
        " AND daily_rate_naira > 0 AND daily_target_miles > 0"
        " AND minimum_miles = 0 AND outside_area_weight = 0"
        " AND shortfall_strategy = 'proportional' AND deduction_per_mile_naira IS NULL",
    )
    for table in TERMS_TABLES:
        op.drop_column(table, "weekly_amount_naira")
