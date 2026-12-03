"""Close a campaign enquiry (REQ-346 round 3).

Customer Service can close an enquiry that will never become a company (junk
or a duplicate). A closed enquiry leaves the enquiries queue; an enquiry is
either converted or closed, never both. The reason is in the audit event.
"""

import sqlalchemy as sa

from alembic import op

revision = "0125_campaign_enquiry_closed"
down_revision = "0124_staff_departments"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "campaign_enquiries",
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_check_constraint(
        "ck_campaign_enquiries_closed_or_converted",
        "campaign_enquiries",
        "closed_at IS NULL OR organization_id IS NULL",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_campaign_enquiries_closed_or_converted", "campaign_enquiries", type_="check"
    )
    op.drop_column("campaign_enquiries", "closed_at")
