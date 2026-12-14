"""A driver's set-up link no longer needs current approvals (REQ-393, D221).

The link was bound to a digest of the approval evidence, so a licence or car
that lapsed before the driver opened it left them unable to sign in to renew.
The link now needs only an approved, Active driver; the digest goes.
"""

import sqlalchemy as sa

from alembic import op

revision = "0129_setup_link_needs_no_current_approvals"
down_revision = "0128_approved_drivers_stay_active"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint(
        "ck_driver_setup_tokens_evidence_hash", "driver_account_setup_tokens", type_="check"
    )
    op.drop_column("driver_account_setup_tokens", "evidence_sha256")


def downgrade() -> None:
    op.add_column(
        "driver_account_setup_tokens",
        sa.Column(
            "evidence_sha256",
            sa.String(64),
            nullable=False,
            server_default=sa.text("repeat('0', 64)"),
        ),
    )
    op.create_check_constraint(
        "ck_driver_setup_tokens_evidence_hash",
        "driver_account_setup_tokens",
        "length(evidence_sha256) = 64",
    )
