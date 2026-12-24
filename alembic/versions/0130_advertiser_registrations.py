"""Advertisers register their own company (REQ-406).

A pending registration holds the details until its emailed link is used. Its
email goes out before any user exists, so that one notification type has no
recipient user, and its daily purge gets its own evidence event.

Downgrading fails while such a notification or evidence row exists: both are
append-only and have no place in the earlier schema.
"""

import sqlalchemy as sa

from alembic import op

revision = "0130_advertiser_registrations"
down_revision = "0129_setup_link_needs_no_current_approvals"
branch_labels = None
depends_on = None

BATCH_EVENTS = "'batches_purged', 'quarantined_batches_purged'"
REGISTRATION_EVENT = "'advertiser_registrations_purged'"


def _purge_event_checks(unnamed_events: str) -> None:
    for name in ("ck_data_purge_audit_event", "ck_data_purge_audit_partition_name_required"):
        op.drop_constraint(name, "data_purge_audit", type_="check")
    op.create_check_constraint(
        "ck_data_purge_audit_event",
        "data_purge_audit",
        f"event IN ('purge_started', 'detach_finalized', 'dropped', {unnamed_events})",
    )
    op.create_check_constraint(
        "ck_data_purge_audit_partition_name_required",
        "data_purge_audit",
        f"partition_name IS NOT NULL OR event IN ({unnamed_events})",
    )


def upgrade() -> None:
    op.create_table(
        "advertiser_registrations",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("company_name", sa.String(255), nullable=False),
        sa.Column("contact_name", sa.String(255), nullable=False),
        sa.Column("phone", sa.String(32), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("length(token_hash) = 64", name="ck_advertiser_registrations_hash"),
        sa.CheckConstraint("expires_at > created_at", name="ck_advertiser_registrations_expiry"),
        sa.UniqueConstraint("email", name="uq_advertiser_registrations_email"),
    )
    op.create_index(
        "ix_advertiser_registrations_expires_at", "advertiser_registrations", ["expires_at"]
    )
    op.alter_column("notifications", "recipient_user_id", nullable=True)
    op.create_check_constraint(
        "ck_notifications_recipient_required",
        "notifications",
        "(recipient_user_id IS NULL) = "
        "(type_key = 'advertiser_registration' AND channel = 'transactional_email')",
    )
    op.create_index(
        "uq_notifications_advertiser_registration_dedupe_key",
        "notifications",
        ["dedupe_key"],
        unique=True,
        postgresql_where=sa.text("type_key = 'advertiser_registration'"),
    )
    _purge_event_checks(f"{BATCH_EVENTS}, {REGISTRATION_EVENT}")


def downgrade() -> None:
    _purge_event_checks(BATCH_EVENTS)
    op.drop_index("uq_notifications_advertiser_registration_dedupe_key", "notifications")
    op.drop_constraint("ck_notifications_recipient_required", "notifications", type_="check")
    op.alter_column("notifications", "recipient_user_id", nullable=False)
    op.drop_table("advertiser_registrations")
