"""Jobs carry on when their campaign is extended, each holding its own added weeks
(REQ-397, D237). Going down refuses while a job was carried on.
"""

import sqlalchemy as sa

from alembic import op

revision = "0137_assignment_extensions"
down_revision = "0136_design_changes"
branch_labels = None
depends_on = None

CHANGES = "campaign_change_requests"
RESERVATIONS = "campaign_liability_reservations"
FORMULA = "ck_campaign_liability_reservations_formula"
# Approving a change works its driver pay out again, so only a decided one is frozen.
CHANGE_GUARD = "guard_campaign_change_request_mutation"
FROZEN_AMOUNT = " OR NEW.requested_liability_amount IS DISTINCT FROM OLD.requested_liability_amount"
BEFORE_CREATED = " OR NEW.created_at IS DISTINCT FROM OLD.created_at"


def _id(name: str, table: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(
        name, sa.Uuid(), sa.ForeignKey(f"{table}.id", ondelete="RESTRICT"), nullable=nullable
    )


def _time(name: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _swap_guard(old: str, new: str) -> None:
    connection = op.get_bind()
    body = connection.execute(
        sa.text(f"SELECT pg_get_functiondef('{CHANGE_GUARD}'::regproc)")
    ).scalar_one()
    if body.count(old) != 1:
        raise RuntimeError("the campaign change guard is not the expected one")
    connection.exec_driver_sql(body.replace(old, new))


def _replace_checks(table: str, checks: dict[str, str]) -> None:
    for name, condition in checks.items():
        op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, condition)


def upgrade() -> None:
    op.create_table(
        "assignment_extensions",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        _id("assignment_id", "campaign_assignments"),
        _id("change_request_id", CHANGES),
        _time("previous_end_at"),
        _time("ends_at"),
        sa.Column("held_amount", sa.Numeric(14, 2), nullable=False),
        _id("authorization_id", "campaign_financial_authorizations", nullable=True),
        _time("created_at"),
        _time("stopped_at", nullable=True),
        _time("stops_at", nullable=True),
        sa.CheckConstraint("ends_at > previous_end_at", name="ck_assignment_extensions_later"),
        sa.CheckConstraint(
            "(stopped_at IS NULL) = (stops_at IS NULL) "
            "AND (stops_at IS NULL OR stops_at < ends_at)",
            name="ck_assignment_extensions_stop",
        ),
        sa.CheckConstraint(
            "held_amount >= 0 AND (held_amount = 0 OR authorization_id IS NOT NULL)",
            name="ck_assignment_extensions_held",
        ),
        sa.UniqueConstraint(
            "assignment_id", "previous_end_at", name="uq_assignment_extensions_from_end"
        ),
    )
    op.execute("""
CREATE FUNCTION public.guard_assignment_extension_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    DECLARE stop_fields text[] := ARRAY['stopped_at', 'stops_at', 'held_amount'];
    BEGIN
      IF TG_OP = 'UPDATE' AND OLD.stopped_at IS NULL AND NEW.stopped_at IS NOT NULL
         AND NEW.held_amount <= OLD.held_amount
         AND to_jsonb(NEW) - stop_fields = to_jsonb(OLD) - stop_fields THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'a job extension is append-only, except for one stop';
    END $$""")
    op.execute(
        "CREATE TRIGGER assignment_extension_guard BEFORE DELETE OR UPDATE"
        " ON public.assignment_extensions FOR EACH ROW"
        " EXECUTE FUNCTION public.guard_assignment_extension_mutation()"
    )
    _replace_checks(
        CHANGES,
        {
            "ck_campaign_change_requests_liability": "requested_liability_amount >= 0",
            "ck_campaign_change_requests_applied_state": (
                "(status = 'applied') = (applied_at IS NOT NULL)"
            ),
        },
    )
    op.drop_column(CHANGES, "reserved_liability_amount")
    _swap_guard(FROZEN_AMOUNT, "")
    _replace_checks(
        RESERVATIONS,
        {
            FORMULA: "covered_weeks >= 0 AND weekly_amount > 0 "
            "AND requested_amount >= 0 AND formula_version <> ''"
        },
    )


def downgrade() -> None:
    connection = op.get_bind()
    if connection.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM assignment_extensions)")
    ).scalar_one():
        raise RuntimeError("cannot go below 0137 while a job was carried on")
    _replace_checks(
        RESERVATIONS,
        {
            FORMULA: "covered_weeks > 0 AND weekly_amount > 0 "
            "AND requested_amount > 0 AND formula_version <> ''"
        },
    )
    _swap_guard(BEFORE_CREATED, FROZEN_AMOUNT + BEFORE_CREATED)
    op.add_column(
        CHANGES, sa.Column("reserved_liability_amount", sa.Numeric(14, 2), server_default="0")
    )
    op.alter_column(CHANGES, "reserved_liability_amount", server_default=None)
    _replace_checks(
        CHANGES,
        {
            "ck_campaign_change_requests_liability": "requested_liability_amount >= 0 AND "
            "(reserved_liability_amount IS NULL OR reserved_liability_amount >= 0)",
            "ck_campaign_change_requests_applied_state": "(status = 'applied' AND "
            "applied_at IS NOT NULL AND reserved_liability_amount IS NOT NULL) OR "
            "(status <> 'applied' AND applied_at IS NULL)",
        },
    )
    op.drop_table("assignment_extensions")
    op.execute("DROP FUNCTION public.guard_assignment_extension_mutation()")
