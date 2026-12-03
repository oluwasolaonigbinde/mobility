"""Cardvert issues the invoice when the terms are accepted (owner, 3 Dec 2026).

An invoice issued automatically on acceptance has no staff creator or issuer:
both user columns are empty, and the audit rows carry no actor (Cardvert, D38).
An invoice a staff member drafted still names who issued it.

The same revision lets a cancellation refund cash held before the refund
window started (walk W1, Q24): a `cash_refund_due` cancellation, and the
refunds recorded under it, may carry no funding time and no window end when
the cash never reached full funding.
"""

from alembic import op

revision = "0126_automatic_invoice"
down_revision = "0125_campaign_enquiry_closed"
branch_labels = None
depends_on = None

_DRAFT = (
    "status = 'draft' AND invoice_number IS NULL AND issued_at IS NULL AND "
    "issuer_profile_id IS NULL AND issuer_snapshot IS NULL AND issued_by_user_id IS NULL"
)
_ISSUED = (
    "status IN ('issued', 'void') AND invoice_number IS NOT NULL AND "
    "issued_at IS NOT NULL AND issuer_profile_id IS NOT NULL AND issuer_snapshot IS NOT NULL"
)


_CANCELLATION_BEFORE = (
    "(disposition = 'cash_refund_due' AND commercial_terms_id IS NOT NULL "
    "AND funding_authorized_at IS NOT NULL AND refund_eligibility_ends_at IS NOT NULL "
    "AND cutoff_at < refund_eligibility_ends_at AND refundable_amount > 0) OR "
    "(disposition <> 'cash_refund_due' AND refundable_amount = 0)"
)
_CANCELLATION_AFTER = (
    "(disposition = 'cash_refund_due' AND commercial_terms_id IS NOT NULL "
    "AND refundable_amount > 0 AND ((funding_authorized_at IS NOT NULL "
    "AND refund_eligibility_ends_at IS NOT NULL "
    "AND cutoff_at < refund_eligibility_ends_at) OR (funding_authorized_at IS NULL "
    "AND refund_eligibility_ends_at IS NULL))) OR "
    "(disposition <> 'cash_refund_due' AND refundable_amount = 0)"
)
_CREDIT_SETTLEMENT = (
    "(disposition = 'credit_settlement_recorded' AND receipt_id IS NULL "
    "AND amount = 0 AND funding_authorized_at IS NULL AND eligibility_ends_at IS NULL "
    "AND cancellation_id IS NULL AND eligibility_evaluated_at IS NULL)"
)
_REFUND_BEFORE = (
    "(disposition = 'refund_recorded' AND receipt_id IS NOT NULL AND amount > 0 "
    "AND funding_authorized_at IS NOT NULL AND eligibility_ends_at IS NOT NULL) OR "
    + _CREDIT_SETTLEMENT
)
_REFUND_AFTER = (
    "(disposition = 'refund_recorded' AND receipt_id IS NOT NULL AND amount > 0 "
    "AND ((funding_authorized_at IS NOT NULL AND eligibility_ends_at IS NOT NULL) OR "
    "(funding_authorized_at IS NULL AND eligibility_ends_at IS NULL "
    "AND cancellation_id IS NOT NULL))) OR " + _CREDIT_SETTLEMENT
)
_WINDOW_BEFORE = (
    "eligibility_evaluated_at IS NULL OR eligibility_evaluated_at < eligibility_ends_at"
)
_WINDOW_AFTER = (
    "eligibility_evaluated_at IS NULL OR eligibility_ends_at IS NULL "
    "OR eligibility_evaluated_at < eligibility_ends_at"
)


def _replace(table: str, name: str, condition: str) -> None:
    op.drop_constraint(name, table, type_="check")
    op.create_check_constraint(name, table, condition)


def upgrade() -> None:
    _replace(
        "campaign_cancellations",
        "ck_campaign_cancellations_settlement_evidence",
        _CANCELLATION_AFTER,
    )
    _replace("refund_settlements", "ck_refund_settlements_authority", _REFUND_AFTER)
    _replace("refund_settlements", "ck_refund_settlements_eligibility_window", _WINDOW_AFTER)
    op.alter_column("invoices", "created_by_user_id", nullable=True)
    op.drop_constraint("ck_invoices_issuance_state", "invoices", type_="check")
    op.create_check_constraint(
        "ck_invoices_issuance_state",
        "invoices",
        f"({_DRAFT}) OR ({_ISSUED} AND "
        "(issued_by_user_id IS NOT NULL OR created_by_user_id IS NULL))",
    )


def downgrade() -> None:
    _replace("refund_settlements", "ck_refund_settlements_eligibility_window", _WINDOW_BEFORE)
    _replace("refund_settlements", "ck_refund_settlements_authority", _REFUND_BEFORE)
    _replace(
        "campaign_cancellations",
        "ck_campaign_cancellations_settlement_evidence",
        _CANCELLATION_BEFORE,
    )
    op.drop_constraint("ck_invoices_issuance_state", "invoices", type_="check")
    op.create_check_constraint(
        "ck_invoices_issuance_state",
        "invoices",
        f"({_DRAFT}) OR ({_ISSUED} AND issued_by_user_id IS NOT NULL)",
    )
    op.alter_column("invoices", "created_by_user_id", nullable=False)
