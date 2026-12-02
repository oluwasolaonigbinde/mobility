"""Staff departments (REQ-346 stage 1).

Every human staff login becomes Super Admin so nobody is locked out when
department checks start. The two automatic accounts (automatic payouts and
report automation) hold no department; they keep their identity-based
authority. Audit events record the actor's departments; staff notices record
the department they belong to.
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0124_staff_departments"
down_revision = "0123_project_feedback"
branch_labels = None
depends_on = None

AUTOMATIC_ACCOUNT_IDS = (
    "6c0de000-0000-4000-8000-000000000001",
    "c37324b8-dddf-4d83-b923-4975d4569cd9",
)
STAFF_DEPARTMENTS_CHECK = (
    "staff_departments <@ ARRAY['super_admin', 'operations', 'compliance', 'finance', "
    "'customer_service']::varchar[] AND (role = 'admin' OR cardinality(staff_departments) = 0)"
)


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "staff_departments",
            postgresql.ARRAY(sa.String(32)),
            server_default=sa.text("'{}'::varchar[]"),
            nullable=False,
        ),
    )
    op.execute(
        sa.text(
            "UPDATE users SET staff_departments = ARRAY['super_admin']::varchar[] "
            "WHERE role = 'admin' AND id NOT IN ("
            + ", ".join(f"'{account_id}'" for account_id in AUTOMATIC_ACCOUNT_IDS)
            + ")"
        )
    )
    op.create_check_constraint("ck_users_staff_departments", "users", STAFF_DEPARTMENTS_CHECK)
    op.add_column(
        "audit_events",
        sa.Column("actor_departments", postgresql.ARRAY(sa.String(32)), nullable=True),
    )
    op.add_column(
        "notifications",
        sa.Column("staff_department", sa.String(32), nullable=True),
    )
    op.create_check_constraint(
        "ck_notifications_staff_department",
        "notifications",
        "staff_department IS NULL OR staff_department IN ('super_admin', 'operations', "
        "'compliance', 'finance', 'customer_service', 'all_staff')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_notifications_staff_department", "notifications", type_="check")
    op.drop_column("notifications", "staff_department")
    op.drop_column("audit_events", "actor_departments")
    op.drop_constraint("ck_users_staff_departments", "users", type_="check")
    op.drop_column("users", "staff_departments")
