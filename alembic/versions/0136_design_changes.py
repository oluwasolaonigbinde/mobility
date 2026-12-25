"""A new design on a running campaign: its request, its own price and invoice, and the
design each car's fitting photos show (REQ-411, D236). Going down refuses while a design
change exists.
"""

import sqlalchemy as sa

from alembic import op

revision = "0136_design_changes"
down_revision = "0135_fleets"
branch_labels = None
depends_on = None

MARKED_TABLES = ("commercial_quote_requests", "commercial_terms")
PHOTO_SETS = "installation_evidence_submissions"
GUARD = "guard_installation_evidence_submission_mutation"
GUARD_LAST = "       OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN"
GUARD_DESIGN = "       OR NEW.creative_id IS DISTINCT FROM OLD.creative_id\n"


def _user(name: str) -> sa.Column:
    return sa.Column(name, sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"))


def _design(name: str) -> sa.Column:
    return sa.Column(
        name,
        sa.Uuid(),
        sa.ForeignKey("campaign_creatives.id", ondelete="RESTRICT"),
        nullable=False,
    )


def _swap_guard(old: str, new: str) -> None:
    connection = op.get_bind()
    body = connection.execute(
        sa.text(f"SELECT pg_get_functiondef('{GUARD}'::regproc)")
    ).scalar_one()
    if body.count(old) != 1:
        raise RuntimeError("the fitting photo guard is not the expected one")
    connection.exec_driver_sql(body.replace(old, new))


def upgrade() -> None:
    op.create_table(
        "campaign_design_changes",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "campaign_id",
            sa.Uuid(),
            sa.ForeignKey("campaigns.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "requested_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("client_request_id", sa.Uuid(), nullable=False),
        _design("replaces_creative_id"),
        _design("creative_id"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("printing_started_at", sa.DateTime(timezone=True)),
        _user("printing_started_by_user_id"),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        _user("finished_by_user_id"),
        sa.Column("closed_at", sa.DateTime(timezone=True)),
        _user("closed_by_user_id"),
        sa.Column("close_reason", sa.Text()),
        sa.CheckConstraint(
            "replaces_creative_id <> creative_id", name="ck_campaign_design_changes_two_designs"
        ),
        sa.CheckConstraint(
            "(printing_started_at IS NULL) = (printing_started_by_user_id IS NULL)",
            name="ck_campaign_design_changes_printing",
        ),
        sa.CheckConstraint(
            "(finished_at IS NULL) = (finished_by_user_id IS NULL) "
            "AND (finished_at IS NULL OR printing_started_at IS NOT NULL)",
            name="ck_campaign_design_changes_finished",
        ),
        sa.CheckConstraint(
            "(closed_at IS NULL) = (closed_by_user_id IS NULL) "
            "AND (closed_at IS NULL) = (close_reason IS NULL) "
            "AND (closed_at IS NULL OR printing_started_at IS NULL)",
            name="ck_campaign_design_changes_closed",
        ),
        sa.UniqueConstraint("creative_id", name="uq_campaign_design_changes_creative"),
        sa.UniqueConstraint(
            "campaign_id",
            "requested_by_user_id",
            "client_request_id",
            name="uq_campaign_design_changes_request",
        ),
    )
    op.create_index(
        "uq_campaign_design_changes_open",
        "campaign_design_changes",
        ["campaign_id"],
        unique=True,
        postgresql_where=sa.text("closed_at IS NULL AND finished_at IS NULL"),
    )
    op.create_index(
        "ix_campaign_design_changes_replaces", "campaign_design_changes", ["replaces_creative_id"]
    )

    for table in MARKED_TABLES:
        op.add_column(
            table,
            sa.Column(
                "design_change_id",
                sa.Uuid(),
                sa.ForeignKey(
                    "campaign_design_changes.id",
                    name=f"fk_{table}_design_change",
                    ondelete="RESTRICT",
                ),
            ),
        )
        op.drop_constraint(f"uq_{table}_campaign", table, type_="unique")
        op.create_index(
            f"uq_{table}_campaign",
            table,
            ["campaign_id"],
            unique=True,
            postgresql_where=sa.text("design_change_id IS NULL"),
        )
        op.create_index(
            f"uq_{table}_design_change",
            table,
            ["design_change_id"],
            unique=True,
            postgresql_where=sa.text("design_change_id IS NOT NULL"),
        )

    connection = op.get_bind()
    if connection.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM campaign_assignments WHERE offer_terms IS NULL)")
    ).scalar_one():
        raise RuntimeError("a job has no offer terms, so the design on its car is unknown")
    op.add_column(
        PHOTO_SETS,
        sa.Column(
            "creative_id",
            sa.Uuid(),
            sa.ForeignKey(
                "campaign_creatives.id",
                name="fk_installation_evidence_submissions_creative",
                ondelete="RESTRICT",
            ),
        ),
    )
    op.execute(
        f"UPDATE {PHOTO_SETS} s SET creative_id = (a.offer_terms->'creative'->>'id')::uuid "
        "FROM campaign_assignments a WHERE a.id = s.assignment_id"
    )
    op.alter_column(PHOTO_SETS, "creative_id", nullable=False)
    _swap_guard(GUARD_LAST, GUARD_DESIGN + GUARD_LAST)


def downgrade() -> None:
    connection = op.get_bind()
    if connection.execute(
        sa.text("SELECT EXISTS (SELECT 1 FROM campaign_design_changes)")
    ).scalar_one():
        raise RuntimeError("cannot go below 0136 while a design change exists")
    _swap_guard(GUARD_DESIGN, "")
    op.drop_column(PHOTO_SETS, "creative_id")
    for table in reversed(MARKED_TABLES):
        op.drop_index(f"uq_{table}_design_change", table_name=table)
        op.drop_index(f"uq_{table}_campaign", table_name=table)
        op.drop_column(table, "design_change_id")
        op.create_unique_constraint(f"uq_{table}_campaign", table, ["campaign_id"])
    op.drop_table("campaign_design_changes")
