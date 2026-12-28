"""A campaign says how many cars it wants, and whether they should be guaranteed (REQ-432)."""

import sqlalchemy as sa

from alembic import op

revision = "0140_campaign_cars_wanted"
down_revision = "0139_paid_in_full_first"
branch_labels = None
depends_on = None

CARS = "ck_campaigns_cars_wanted_positive"


def upgrade() -> None:
    op.add_column("campaigns", sa.Column("cars_wanted", sa.Integer()))
    op.add_column(
        "campaigns",
        sa.Column(
            "guarantee_wanted", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )
    op.create_check_constraint(CARS, "campaigns", "cars_wanted >= 1")


def downgrade() -> None:
    op.drop_constraint(CARS, "campaigns", type_="check")
    op.drop_column("campaigns", "guarantee_wanted")
    op.drop_column("campaigns", "cars_wanted")
