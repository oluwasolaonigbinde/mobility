"""Driver payment loose ends (REQ-353, 4 Dec 2026).

A submit the provider refused is remembered with the provider's message, and
when the provider's own lookup then says the transfer does not exist the
claimed intent may be cancelled (its line voided), so it is not sent again.
A failed transfer keeps the provider's reason, when it gave one, on the stored
webhook event and on the line's reconciliation event.
"""

import sqlalchemy as sa

from alembic import op

revision = "0127_payment_loose_ends"
down_revision = "0126_automatic_invoice"
branch_labels = None
depends_on = None


def _intent_guard(claimed_to: str) -> str:
    return f"""
CREATE OR REPLACE FUNCTION public.guard_payout_submission_intent_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
            BEGIN
              IF ROW(
                NEW.payout_batch_line_id,
                NEW.provider_name,
                NEW.idempotency_key,
                NEW.instruction,
                NEW.instruction_fingerprint,
                NEW.requested_by_user_id,
                NEW.created_at
              ) IS DISTINCT FROM ROW(
                OLD.payout_batch_line_id,
                OLD.provider_name,
                OLD.idempotency_key,
                OLD.instruction,
                OLD.instruction_fingerprint,
                OLD.requested_by_user_id,
                OLD.created_at
              ) THEN
                RAISE EXCEPTION 'payout submission intent identity is immutable';
              END IF;
              IF NOT (
                (OLD.state IN ('pending', 'query_only')
                  AND NEW.state = 'claimed' AND NEW.generation = OLD.generation + 1)
                OR (OLD.state = 'claimed' AND NEW.state = 'claimed'
                  AND NEW.generation = OLD.generation + 1)
                OR (OLD.state = 'claimed'
                  AND NEW.state IN ({claimed_to})
                  AND NEW.generation = OLD.generation)
                OR (OLD.state = 'pending' AND NEW.state = 'cancelled'
                  AND NEW.generation = OLD.generation)
              ) THEN
                RAISE EXCEPTION 'payout submission intent state transition is invalid';
              END IF;
              RETURN NEW;
            END;
            $$;
"""


def upgrade() -> None:
    op.add_column(
        "payout_submission_observations", sa.Column("provider_message", sa.Text(), nullable=True)
    )
    op.add_column("payout_provider_events", sa.Column("failure_reason", sa.Text(), nullable=True))
    op.add_column(
        "payout_line_reconciliation_events", sa.Column("failure_reason", sa.Text(), nullable=True)
    )
    op.execute(_intent_guard("'pending', 'query_only', 'resolved', 'cancelled'"))


def downgrade() -> None:
    op.execute(_intent_guard("'pending', 'query_only', 'resolved'"))
    op.drop_column("payout_line_reconciliation_events", "failure_reason")
    op.drop_column("payout_provider_events", "failure_reason")
    op.drop_column("payout_submission_observations", "provider_message")
