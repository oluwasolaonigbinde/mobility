"""Free car paintings done for drivers, one per 12 completed campaigns (REQ-410, D234)."""

import sqlalchemy as sa

from alembic import op

revision = "0134_driver_paintings"
down_revision = "0132_weekly_hours_pay"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "driver_paintings",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column(
            "driver_profile_id",
            sa.Uuid(),
            sa.ForeignKey("driver_profiles.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("milestone", sa.Integer(), nullable=False),
        sa.Column("done_on", sa.Date(), nullable=False),
        sa.Column(
            "recorded_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "milestone > 0 AND mod(milestone, 12) = 0", name="ck_driver_paintings_milestone"
        ),
        sa.UniqueConstraint(
            "driver_profile_id", "milestone", name="uq_driver_paintings_driver_milestone"
        ),
    )


def downgrade() -> None:
    op.drop_table("driver_paintings")
