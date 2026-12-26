"""A campaign change that waits for driver pay can be closed after its first review (REQ-412)."""

import sqlalchemy as sa

from alembic import op

revision = "0138_close_waiting_changes"
down_revision = "0137_assignment_extensions"
branch_labels = None
depends_on = None

GUARD = "guard_campaign_change_request_mutation"
REVIEWED = "OLD.reviewed_by_user_id IS NOT NULL AND ("
# The first review stays in the audit events.
REVIEWED_AND_NOT_CLOSING = (
    "OLD.reviewed_by_user_id IS NOT NULL "
    "AND NOT (OLD.status = 'pending_funding' AND NEW.status = 'rejected') AND ("
)


def _swap_guard(old: str, new: str) -> None:
    connection = op.get_bind()
    body = connection.execute(
        sa.text(f"SELECT pg_get_functiondef('{GUARD}'::regproc)")
    ).scalar_one()
    if body.count(old) != 1:
        raise RuntimeError("the campaign change guard is not the expected one")
    connection.exec_driver_sql(body.replace(old, new))


def upgrade() -> None:
    _swap_guard(REVIEWED, REVIEWED_AND_NOT_CLOSING)


def downgrade() -> None:
    _swap_guard(REVIEWED_AND_NOT_CLOSING, REVIEWED)
