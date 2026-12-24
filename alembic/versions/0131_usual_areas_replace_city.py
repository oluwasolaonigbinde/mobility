"""A driver's usual areas replace the free-text city (REQ-405, D229).

Existing drivers start with no areas and choose them on Home or Profile; the old
city text says nothing about where in Abuja they drive, so it is not carried over.

Applicants' links are signed differently from now on (their time can be renewed), so
the ones already sent stop working; Apply sends a new one.
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0131_usual_areas_replace_city"
down_revision = "0130_advertiser_registrations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "driver_profiles",
        sa.Column(
            "usual_areas",
            postgresql.ARRAY(sa.String(32)),
            nullable=False,
            server_default=sa.text("'{}'"),
        ),
    )
    op.drop_index("ix_driver_profiles_country_city", table_name="driver_profiles")
    op.drop_column("driver_profiles", "service_city")
    op.drop_column("driver_applications", "service_city")
    op.execute(
        "UPDATE driver_application_access_tokens SET invalidated_at = now()"
        " WHERE invalidated_at IS NULL"
    )


def downgrade() -> None:
    op.add_column("driver_applications", sa.Column("service_city", sa.String(128)))
    op.add_column("driver_profiles", sa.Column("service_city", sa.String(128)))
    op.create_index(
        "ix_driver_profiles_country_city", "driver_profiles", ["country_code", "service_city"]
    )
    op.drop_column("driver_profiles", "usual_areas")
