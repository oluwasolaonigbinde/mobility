"""Approved drivers stay Active (REQ-393, D221, 13 Dec 2026).

Data only, no schema change. Before D221 a driver whose document or car
approval lapsed was written back to Waiting. A driver stored as Waiting whose
application was approved was such a driver: they are Active again. The work
gates still refuse jobs until their approvals are current.
"""

from alembic import op

revision = "0128_approved_drivers_stay_active"
down_revision = "0127_payment_loose_ends"
branch_labels = None
depends_on = None

APPROVED_DRIVERS_ACTIVE = """
UPDATE driver_profiles
SET onboarding_status = 'active'
WHERE onboarding_status = 'pending'
  AND id IN (SELECT driver_profile_id FROM driver_applications WHERE status = 'approved')
"""


def upgrade() -> None:
    op.execute(APPROVED_DRIVERS_ACTIVE)


def downgrade() -> None:
    pass
