"""Every campaign is paid in full first: company credit and the payment choice go (D239).

The upgrade changes nothing and stops when any record is still on company credit.
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0139_paid_in_full_first"
down_revision = "0138_close_waiting_changes"
branch_labels = None
depends_on = None

CREDIT_ROWS = {
    "commercial_quotation_revisions": "payment_class <> 'standard_prepaid'",
    "commercial_terms": "payment_class <> 'standard_prepaid'",
    "campaign_financial_authorizations": "authority_type <> 'prepaid_cash'",
    "production_starts": "authority_basis = 'approved_credit'",
    "campaign_cancellations": "disposition = 'credit_settlement_due'",
    "refund_settlements": "disposition = 'credit_settlement_recorded'",
}
PRICED = {
    "commercial_quotation_revisions": "ck_commercial_quote_payment_class",
    "commercial_terms": "ck_commercial_terms_payment_class",
}
APPROVALS = "campaign_financial_authorizations"
REFUND = (
    "amount > 0 AND ((funding_authorized_at IS NOT NULL AND eligibility_ends_at IS NOT NULL) OR "
    "(funding_authorized_at IS NULL AND eligibility_ends_at IS NULL "
    "AND cancellation_id IS NOT NULL))"
)


def _replace(table: str, name: str, condition: str) -> None:
    op.drop_constraint(name, table, type_="check")
    op.create_check_constraint(name, table, condition)


def _refuse_credit_rows() -> None:
    # Held to the end, so no credit row is written after the count.
    op.execute(f"LOCK TABLE {', '.join(CREDIT_ROWS)} IN ACCESS EXCLUSIVE MODE")
    connection = op.get_bind()
    counts = {
        table: connection.scalar(sa.text(f"SELECT count(*) FROM {table} WHERE {credit}"))
        for table, credit in CREDIT_ROWS.items()
    }
    found = ", ".join(f"{table} ({count})" for table, count in counts.items() if count)
    if found:
        raise RuntimeError(f"Nothing was changed: records on company credit remain in {found}")


def upgrade() -> None:
    _refuse_credit_rows()
    for table, check in PRICED.items():
        op.drop_constraint(check, table, type_="check")
        op.drop_column(table, "payment_class")
        op.drop_column(table, "payment_terms")
    op.drop_constraint("ck_campaign_financial_authorizations_type", APPROVALS, type_="check")
    _replace(
        APPROVALS,
        "ck_campaign_financial_authorizations_evidence",
        "funded_cash_amount = authorized_amount",
    )
    for column in (
        "authority_type",
        "credit_limit",
        "credit_due_at",
        "credit_approved_by_user_id",
        "credit_terms",
    ):
        op.drop_column(APPROVALS, column)
    op.drop_constraint("ck_production_starts_funding_basis", "production_starts", type_="check")
    _replace(
        "production_starts",
        "ck_production_starts_authority_basis",
        "authority_basis IN ('standard_window_elapsed', 'advertiser_expedited_waiver')",
    )
    op.alter_column("production_starts", "fully_funded_at", nullable=False)
    _replace(
        "campaign_cancellations",
        "ck_campaign_cancellations_disposition",
        "disposition IN ('cash_refund_due', 'cash_refund_not_due', 'no_settlement')",
    )
    _replace(
        "refund_settlements",
        "ck_refund_settlements_disposition",
        "disposition = 'refund_recorded'",
    )
    _replace("refund_settlements", "ck_refund_settlements_authority", REFUND)
    op.alter_column("refund_settlements", "receipt_id", nullable=False)


def downgrade() -> None:
    op.alter_column("refund_settlements", "receipt_id", nullable=True)
    _replace(
        "refund_settlements",
        "ck_refund_settlements_authority",
        f"(disposition = 'refund_recorded' AND receipt_id IS NOT NULL AND {REFUND}) OR "
        "(disposition = 'credit_settlement_recorded' AND receipt_id IS NULL "
        "AND amount = 0 AND funding_authorized_at IS NULL AND eligibility_ends_at IS NULL "
        "AND cancellation_id IS NULL AND eligibility_evaluated_at IS NULL)",
    )
    _replace(
        "refund_settlements",
        "ck_refund_settlements_disposition",
        "disposition IN ('refund_recorded', 'credit_settlement_recorded')",
    )
    _replace(
        "campaign_cancellations",
        "ck_campaign_cancellations_disposition",
        "disposition IN ('cash_refund_due', 'cash_refund_not_due', "
        "'credit_settlement_due', 'no_settlement')",
    )
    op.alter_column("production_starts", "fully_funded_at", nullable=True)
    _replace(
        "production_starts",
        "ck_production_starts_authority_basis",
        "authority_basis IN ('standard_window_elapsed', "
        "'advertiser_expedited_waiver', 'approved_credit')",
    )
    op.create_check_constraint(
        "ck_production_starts_funding_basis",
        "production_starts",
        "(authority_basis IN ('standard_window_elapsed', 'advertiser_expedited_waiver') "
        "AND fully_funded_at IS NOT NULL) OR "
        "(authority_basis = 'approved_credit' AND fully_funded_at IS NULL)",
    )
    op.add_column(
        APPROVALS,
        sa.Column("authority_type", sa.String(32), server_default="prepaid_cash", nullable=False),
    )
    op.add_column(APPROVALS, sa.Column("credit_limit", sa.Numeric(14, 2)))
    op.add_column(APPROVALS, sa.Column("credit_due_at", sa.DateTime(timezone=True)))
    op.add_column(
        APPROVALS,
        sa.Column(
            "credit_approved_by_user_id",
            sa.Uuid(),
            sa.ForeignKey(
                "users.id",
                name="campaign_financial_authorizatio_credit_approved_by_user_id_fkey",
                ondelete="RESTRICT",
            ),
        ),
    )
    op.add_column(APPROVALS, sa.Column("credit_terms", sa.JSON()))
    op.create_check_constraint(
        "ck_campaign_financial_authorizations_type",
        APPROVALS,
        "authority_type IN ('prepaid_cash', 'approved_credit')",
    )
    _replace(
        APPROVALS,
        "ck_campaign_financial_authorizations_evidence",
        "(authority_type = 'prepaid_cash' AND funded_cash_amount = authorized_amount "
        "AND credit_limit IS NULL AND credit_due_at IS NULL AND "
        "credit_approved_by_user_id IS NULL AND credit_terms IS NULL) OR "
        "(authority_type = 'approved_credit' AND funded_cash_amount = 0 "
        "AND credit_limit = authorized_amount AND credit_due_at IS NOT NULL AND "
        "credit_approved_by_user_id IS NOT NULL AND credit_terms IS NOT NULL)",
    )
    for table, check in PRICED.items():
        op.add_column(
            table,
            sa.Column(
                "payment_class", sa.String(40), server_default="standard_prepaid", nullable=False
            ),
        )
        op.add_column(
            table,
            sa.Column(
                "payment_terms",
                postgresql.JSONB(),
                server_default=sa.text("'{}'"),
                nullable=False,
            ),
        )
        op.create_check_constraint(
            check, table, "payment_class IN ('standard_prepaid', 'approved_corporate_credit')"
        )
