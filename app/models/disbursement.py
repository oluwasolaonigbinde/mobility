from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    event,
    func,
    inspect,
    text,
)
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class PayoutBatchStatus(StrEnum):
    RESERVED = "reserved"
    SUBMITTED = "submitted"
    RECONCILED = "reconciled"
    COMPLETED = "completed"
    FAILED = "failed"
    VOID = "void"


class PayoutBatchLineStatus(StrEnum):
    RESERVED = "reserved"
    SUBMITTED = "submitted"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    VOID = "void"


class PayoutVoidReason(StrEnum):
    """Why nothing was sent for a line. It decides whether the automatic run may
    send the line's pay again; Finance always may (D231)."""

    TRIP_CHANGED = "trip_changed"
    ACCOUNT_REPLACED = "account_replaced"
    APPROVAL_LOST = "approval_lost"
    EARLIER_PAYMENT_SUCCEEDED = "earlier_payment_succeeded"
    PROVIDER_REFUSED = "provider_refused"
    CANCELLED = "cancelled"


# Pay of a line voided for these reasons waits for a person.
PERSON_ONLY_VOID_REASONS = (PayoutVoidReason.PROVIDER_REFUSED, PayoutVoidReason.CANCELLED)


class PayoutSubmissionIntentState(StrEnum):
    PENDING = "pending"
    CLAIMED = "claimed"
    QUERY_ONLY = "query_only"
    RESOLVED = "resolved"
    CANCELLED = "cancelled"


class PayoutSubmissionClaimAction(StrEnum):
    SUBMIT = "submit"
    QUERY = "query"


class PayoutSubmissionObservationOutcome(StrEnum):
    SUBMITTED = "submitted"
    FOUND = "found"
    NOT_FOUND = "not_found"
    UNKNOWN = "unknown"


# D39(c) Batch C: the one non-human identity that prepares and approves
# automatic payout batches. Seeded by baseline 0106 as a disabled admin with an
# unusable password, so it can never sign in or pass require_active_admin; the
# automatic path checks its integrity instead.
CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID = UUID("6c0de000-0000-4000-8000-000000000001")
CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL = "automatic-payouts@cardvert.invalid"
CARDVERT_AUTOMATIC_PAYOUT_ACTOR_NAME = "Cardvert (automatic payouts)"


# PostgreSQL compares this literal against the automatic actor UUID.
_ACTOR_SQL = f"'{CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID}'"
_APPROVAL_MODE_CHECK = (
    f"(approval_mode = 'manual' AND automatic_run_id IS NULL "
    f"AND created_by_user_id <> {_ACTOR_SQL}) OR "
    f"(approval_mode = 'automatic' AND automatic_run_id IS NOT NULL "
    f"AND created_by_user_id = {_ACTOR_SQL} "
    f"AND approved_by_user_id IS NULL AND approved_at IS NOT NULL)"
)


class PayoutBatchApprovalMode(StrEnum):
    MANUAL = "manual"
    AUTOMATIC = "automatic"


class PayoutAutomaticAlertKind(StrEnum):
    FAILED_PAYMENT = "failed_payment"
    DUPLICATE_PAYMENT = "duplicate_payment"
    WEEKLY_LIMIT = "weekly_limit"
    RUN_FAILED = "run_failed"
    SUBMISSION_BLOCKED = "submission_blocked"
    BUSINESS_HEALTH = "business_health"
    UNPRICED_TRIP = "unpriced_trip"


class PayoutBatch(Base):
    __tablename__ = "payout_batches"
    __table_args__ = (
        CheckConstraint(
            "status IN ('reserved', 'submitted', 'reconciled', 'completed', 'failed', 'void')",
            name="ck_payout_batches_status",
        ),
        CheckConstraint("length(currency) = 3", name="ck_payout_batches_currency"),
        CheckConstraint("total_amount >= 0", name="ck_payout_batches_total_non_negative"),
        CheckConstraint(
            _APPROVAL_MODE_CHECK,
            name="ck_payout_batches_approval_mode",
        ),
        CheckConstraint("length(request_sha256) = 64", name="ck_payout_batches_request_sha256"),
        Index("ix_payout_batches_status_created", "status", "created_at"),
        Index("ix_payout_batches_automatic_run_id", "automatic_run_id"),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    total_amount: Mapped[Decimal] = mapped_column(
        Numeric(18, 2), default=Decimal("0"), server_default=text("0"), nullable=False
    )
    instruction_set_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    provider_submission_reference: Mapped[str | None] = mapped_column(Text)
    created_by_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    approved_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    approval_mode: Mapped[str] = mapped_column(
        String(16),
        default=PayoutBatchApprovalMode.MANUAL.value,
        server_default=text("'manual'"),
        nullable=False,
    )
    automatic_run_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("payout_automatic_runs.id", ondelete="RESTRICT")
    )
    # What a person's Pay request asked for; null for the automatic run's.
    request_sha256: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PayoutRecoveryOffset(Base):
    """A final noncash settlement; bank transfer outcomes never mutate it."""

    __tablename__ = "payout_recovery_offsets"
    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_payout_recovery_offsets_amount"),
        CheckConstraint("length(currency) = 3", name="ck_payout_recovery_offsets_currency"),
        CheckConstraint(
            "(actor_user_id IS NULL) <> (automatic_run_id IS NULL)",
            name="ck_payout_recovery_offsets_actor",
        ),
        CheckConstraint(
            "length(request_sha256) = 64", name="ck_payout_recovery_offsets_request_sha256"
        ),
        UniqueConstraint(
            "request_id",
            "funding_entry_id",
            "source_trip_id",
            name="uq_payout_recovery_offsets_request_source",
        ),
        Index("ix_payout_recovery_offsets_driver", "driver_profile_id", "currency"),
        Index("ix_payout_recovery_offsets_source", "source_trip_id"),
        Index("ix_payout_recovery_offsets_funding", "funding_entry_id"),
    )
    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    source_trip_id: Mapped[UUID] = mapped_column(
        ForeignKey("trip_sessions.id", ondelete="RESTRICT")
    )
    funding_entry_id: Mapped[UUID] = mapped_column(
        ForeignKey("earnings_ledger_entries.id", ondelete="RESTRICT")
    )
    driver_profile_id: Mapped[UUID] = mapped_column(
        ForeignKey("driver_profiles.id", ondelete="RESTRICT")
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(3))
    request_id: Mapped[UUID] = mapped_column()
    actor_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    automatic_run_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("payout_automatic_runs.id", ondelete="RESTRICT")
    )
    request_sha256: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


@event.listens_for(PayoutRecoveryOffset, "before_update")
@event.listens_for(PayoutRecoveryOffset, "before_delete")
def reject_payout_recovery_mutation(_mapper, _connection, _target) -> None:
    raise ValueError("Payout recovery offsets are immutable")


class PayoutBatchLine(Base):
    """One bank transfer for one driver's pay; `PayoutLineEntry` holds the pay in it."""

    __tablename__ = "payout_batch_lines"
    __table_args__ = (
        Index("ix_health_payout_line_progress", "status", "created_at"),
        CheckConstraint("amount > 0", name="ck_payout_batch_lines_amount_positive"),
        CheckConstraint("length(currency) = 3", name="ck_payout_batch_lines_currency"),
        CheckConstraint(
            "length(instruction_fingerprint) = 64",
            name="ck_payout_batch_lines_instruction_fingerprint",
        ),
        CheckConstraint(
            "status IN ('reserved', 'submitted', 'succeeded', 'failed', 'void')",
            name="ck_payout_batch_lines_status",
        ),
        CheckConstraint(
            "(status IN ('reserved', 'void') AND provider_transfer_reference IS NULL) OR "
            "(status IN ('submitted', 'succeeded', 'failed') "
            "AND provider_transfer_reference IS NOT NULL)",
            name="ck_payout_batch_lines_provider_state",
        ),
        CheckConstraint(
            "(status IN ('reserved', 'submitted') AND reservation_active = true) OR "
            "(status IN ('succeeded', 'failed', 'void') AND reservation_active = false)",
            name="ck_payout_batch_lines_active_state",
        ),
        CheckConstraint(
            "(status = 'void') = (void_reason IS NOT NULL)",
            name="ck_payout_batch_lines_void_state",
        ),
        CheckConstraint(
            "void_reason IN ('trip_changed', 'account_replaced', 'approval_lost', "
            "'earlier_payment_succeeded', 'provider_refused', 'cancelled')",
            name="ck_payout_batch_lines_void_reason",
        ),
        CheckConstraint(
            "EXTRACT(ISODOW FROM lagos_week_start) = 1",
            name="ck_payout_batch_lines_week_start_monday",
        ),
        # The target of `PayoutLineEntry`'s foreign key.
        UniqueConstraint(
            "id", "reservation_active", name="uq_payout_batch_lines_id_reservation_active"
        ),
        Index("ix_payout_batch_lines_batch_id", "batch_id"),
        Index("ix_payout_batch_lines_driver_profile_id", "driver_profile_id"),
        Index("ix_payout_batch_lines_payee_id", "payee_id"),
        Index(
            "uq_payout_batch_lines_automatic_driver_week",
            "driver_profile_id",
            "payee_id",
            "lagos_week_start",
            unique=True,
            postgresql_where=text("lagos_week_start IS NOT NULL AND status <> 'void'"),
        ),
        Index(
            "uq_payout_batch_lines_provider_transfer_reference",
            "provider_transfer_reference",
            unique=True,
            postgresql_where=text("provider_transfer_reference IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    batch_id: Mapped[UUID] = mapped_column(
        ForeignKey("payout_batches.id", ondelete="RESTRICT"), nullable=False
    )
    driver_profile_id: Mapped[UUID] = mapped_column(
        ForeignKey("driver_profiles.id", ondelete="RESTRICT"), nullable=False
    )
    # The last ended week when the automatic run made the line; null for a person's.
    lagos_week_start: Mapped[date | None] = mapped_column(Date)
    payee_id: Mapped[UUID] = mapped_column(
        ForeignKey("payees.id", ondelete="RESTRICT"), nullable=False
    )
    payee_version_id: Mapped[UUID] = mapped_column(
        ForeignKey("payee_versions.id", ondelete="RESTRICT"), nullable=False
    )
    bank_account_version_id: Mapped[UUID] = mapped_column(
        ForeignKey("payee_bank_account_versions.id", ondelete="RESTRICT"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    instruction: Mapped[dict[str, Any]] = mapped_column(
        JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False
    )
    instruction_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    status: Mapped[str] = mapped_column(
        String(16),
        default=PayoutBatchLineStatus.RESERVED,
        server_default=text("'reserved'"),
        nullable=False,
    )
    void_reason: Mapped[str | None] = mapped_column(String(32))
    provider_transfer_reference: Mapped[str | None] = mapped_column(Text)
    # The verified reversal that took the line from succeeded back to failed.
    reversal_event_id: Mapped[UUID | None] = mapped_column(
        ForeignKey(
            "payout_line_reconciliation_events.id",
            ondelete="RESTRICT",
            use_alter=True,
            name="payout_batch_lines_reversal_event_id_fkey",
        )
    )
    reconciled_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    reconciled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_provider_evidence_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reservation_active: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=text("true"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PayoutLineEntry(Base):
    """The part of a line that pays one ledger entry. What was paid for a trip, a
    campaign or a week is read here, never from the line's total."""

    __tablename__ = "payout_line_entries"
    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_payout_line_entries_amount_positive"),
        # `active` follows the line's own reservation.
        ForeignKeyConstraint(
            ["line_id", "active"],
            ["payout_batch_lines.id", "payout_batch_lines.reservation_active"],
            onupdate="CASCADE",
            ondelete="RESTRICT",
            name="payout_line_entries_line_id_active_fkey",
        ),
        Index("ix_payout_line_entries_ledger_entry_id", "ledger_entry_id"),
        Index(
            "uq_payout_line_entries_active_ledger_entry",
            "ledger_entry_id",
            unique=True,
            postgresql_where=text("active = true"),
        ),
    )

    line_id: Mapped[UUID] = mapped_column(primary_key=True)
    ledger_entry_id: Mapped[UUID] = mapped_column(
        ForeignKey("earnings_ledger_entries.id", ondelete="RESTRICT"), primary_key=True
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    active: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=text("true"), nullable=False
    )


class PayoutSubmissionIntent(Base):
    __tablename__ = "payout_submission_intents"
    __table_args__ = (
        CheckConstraint(
            "length(instruction_fingerprint) = 64",
            name="ck_payout_submission_intents_instruction_fingerprint",
        ),
        CheckConstraint(
            "length(idempotency_key) = 64",
            name="ck_payout_submission_intents_idempotency_key",
        ),
        CheckConstraint(
            "state IN ('pending', 'claimed', 'query_only', 'resolved', 'cancelled')",
            name="ck_payout_submission_intents_state",
        ),
        CheckConstraint(
            "claim_action IS NULL OR claim_action IN ('submit', 'query')",
            name="ck_payout_submission_intents_claim_action",
        ),
        CheckConstraint("generation >= 0", name="ck_payout_submission_intents_generation"),
        CheckConstraint(
            "(state IN ('pending', 'query_only') AND claim_token IS NULL "
            "AND claim_action IS NULL AND claim_expires_at IS NULL "
            "AND provider_transfer_reference IS NULL AND resolved_at IS NULL) OR "
            "(state = 'claimed' AND generation > 0 AND claim_token IS NOT NULL "
            "AND claim_action IS NOT NULL AND claim_expires_at IS NOT NULL "
            "AND provider_transfer_reference IS NULL AND resolved_at IS NULL) OR "
            "(state = 'resolved' AND claim_token IS NULL AND claim_action IS NULL "
            "AND claim_expires_at IS NULL AND provider_transfer_reference IS NOT NULL "
            "AND resolved_at IS NOT NULL) OR "
            "(state = 'cancelled' AND claim_token IS NULL AND claim_action IS NULL "
            "AND claim_expires_at IS NULL AND provider_transfer_reference IS NULL "
            "AND resolved_at IS NOT NULL)",
            name="ck_payout_submission_intents_state_fields",
        ),
        Index(
            "ix_payout_submission_intents_due",
            "state",
            "claim_expires_at",
            "updated_at",
        ),
        Index(
            "uq_payout_submission_intents_provider_transfer_reference",
            "provider_transfer_reference",
            unique=True,
            postgresql_where=text("provider_transfer_reference IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    payout_batch_line_id: Mapped[UUID] = mapped_column(
        ForeignKey("payout_batch_lines.id", ondelete="RESTRICT"), nullable=False, unique=True
    )
    provider_name: Mapped[str] = mapped_column(String(64), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    instruction: Mapped[dict[str, Any]] = mapped_column(
        JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False
    )
    instruction_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    requested_by_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    state: Mapped[str] = mapped_column(
        String(16),
        default=PayoutSubmissionIntentState.PENDING,
        server_default=text("'pending'"),
        nullable=False,
    )
    generation: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0"), nullable=False
    )
    claim_token: Mapped[UUID | None] = mapped_column(unique=True)
    claim_action: Mapped[str | None] = mapped_column(String(16))
    claim_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    provider_submission_reference: Mapped[str | None] = mapped_column(Text)
    provider_transfer_reference: Mapped[str | None] = mapped_column(Text)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class PayoutSubmissionAttempt(Base):
    __tablename__ = "payout_submission_attempts"
    __table_args__ = (
        CheckConstraint("generation > 0", name="ck_payout_submission_attempts_generation"),
        CheckConstraint(
            "action IN ('submit', 'query')", name="ck_payout_submission_attempts_action"
        ),
        CheckConstraint(
            "length(idempotency_key) = 64",
            name="ck_payout_submission_attempts_idempotency_key",
        ),
        CheckConstraint(
            "length(instruction_fingerprint) = 64",
            name="ck_payout_submission_attempts_instruction_fingerprint",
        ),
        UniqueConstraint(
            "intent_id", "generation", name="uq_payout_submission_attempts_intent_generation"
        ),
        UniqueConstraint("claim_token", name="uq_payout_submission_attempts_claim_token"),
        UniqueConstraint(
            "id",
            "intent_id",
            "generation",
            "idempotency_key",
            "instruction_fingerprint",
            name="uq_payout_submission_attempts_observation_binding",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    intent_id: Mapped[UUID] = mapped_column(
        ForeignKey("payout_submission_intents.id", ondelete="RESTRICT"), nullable=False
    )
    generation: Mapped[int] = mapped_column(Integer, nullable=False)
    claim_token: Mapped[UUID] = mapped_column(nullable=False)
    action: Mapped[str] = mapped_column(String(16), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(64), nullable=False)
    instruction_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PayoutSubmissionObservation(Base):
    __tablename__ = "payout_submission_observations"
    __table_args__ = (
        CheckConstraint("generation > 0", name="ck_payout_submission_observations_generation"),
        CheckConstraint(
            "outcome IN ('submitted', 'found', 'not_found', 'unknown')",
            name="ck_payout_submission_observations_outcome",
        ),
        CheckConstraint(
            "length(idempotency_key) = 64",
            name="ck_payout_submission_observations_idempotency_key",
        ),
        CheckConstraint(
            "length(instruction_fingerprint) = 64",
            name="ck_payout_submission_observations_instruction_fingerprint",
        ),
        CheckConstraint(
            "length(evidence_fingerprint) = 64",
            name="ck_payout_submission_observations_evidence_fingerprint",
        ),
        CheckConstraint(
            "(outcome IN ('submitted', 'found') "
            "AND provider_transfer_reference IS NOT NULL) OR "
            "(outcome IN ('not_found', 'unknown') "
            "AND provider_transfer_reference IS NULL)",
            name="ck_payout_submission_observations_provider_reference",
        ),
        ForeignKeyConstraint(
            [
                "attempt_id",
                "intent_id",
                "generation",
                "idempotency_key",
                "instruction_fingerprint",
            ],
            [
                "payout_submission_attempts.id",
                "payout_submission_attempts.intent_id",
                "payout_submission_attempts.generation",
                "payout_submission_attempts.idempotency_key",
                "payout_submission_attempts.instruction_fingerprint",
            ],
            ondelete="RESTRICT",
            name="fk_payout_submission_observations_attempt_binding",
        ),
        UniqueConstraint("attempt_id", name="uq_payout_submission_observations_attempt"),
        UniqueConstraint(
            "intent_id",
            "generation",
            name="uq_payout_submission_observations_intent_generation",
        ),
        Index("ix_payout_submission_observations_intent", "intent_id", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    attempt_id: Mapped[UUID] = mapped_column(nullable=False)
    intent_id: Mapped[UUID] = mapped_column(nullable=False)
    generation: Mapped[int] = mapped_column(Integer, nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(64), nullable=False)
    instruction_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    outcome: Mapped[str] = mapped_column(String(16), nullable=False)
    provider_submission_reference: Mapped[str | None] = mapped_column(Text)
    provider_transfer_reference: Mapped[str | None] = mapped_column(Text)
    evidence_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(64))
    # The provider's message when it refused a submit (REQ-353).
    provider_message: Mapped[str | None] = mapped_column(Text)
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


_SUBMISSION_INTENT_IDENTITY_FIELDS = frozenset(
    {
        "payout_batch_line_id",
        "provider_name",
        "idempotency_key",
        "instruction",
        "instruction_fingerprint",
        "requested_by_user_id",
        "created_at",
    }
)
_SUBMISSION_INTENT_TRANSITIONS = frozenset(
    {
        (PayoutSubmissionIntentState.PENDING.value, PayoutSubmissionIntentState.CLAIMED.value),
        (
            PayoutSubmissionIntentState.QUERY_ONLY.value,
            PayoutSubmissionIntentState.CLAIMED.value,
        ),
        (PayoutSubmissionIntentState.CLAIMED.value, PayoutSubmissionIntentState.PENDING.value),
        (
            PayoutSubmissionIntentState.CLAIMED.value,
            PayoutSubmissionIntentState.QUERY_ONLY.value,
        ),
        (PayoutSubmissionIntentState.CLAIMED.value, PayoutSubmissionIntentState.RESOLVED.value),
        (PayoutSubmissionIntentState.PENDING.value, PayoutSubmissionIntentState.CANCELLED.value),
        # REQ-353: a refused submit whose lookup found no transfer ends here.
        (PayoutSubmissionIntentState.CLAIMED.value, PayoutSubmissionIntentState.CANCELLED.value),
    }
)


@event.listens_for(PayoutSubmissionIntent, "before_update")
def validate_payout_submission_intent_update(_mapper, _connection, target) -> None:
    state = inspect(target)
    if any(
        state.attrs[field].history.has_changes() for field in _SUBMISSION_INTENT_IDENTITY_FIELDS
    ):
        raise ValueError("payout submission intent identity is immutable")
    state_history = state.attrs.state.history
    before = state_history.deleted[0] if state_history.deleted else target.state
    after = state_history.added[0] if state_history.added else target.state
    if state_history.has_changes() and (before, after) not in _SUBMISSION_INTENT_TRANSITIONS:
        raise ValueError("payout submission intent state transition is invalid")
    generation_history = state.attrs.generation.history
    generation_changed = generation_history.has_changes()
    old_generation = (
        generation_history.deleted[0] if generation_history.deleted else target.generation
    )
    entering_claimed = after == PayoutSubmissionIntentState.CLAIMED.value and (
        before
        in {
            PayoutSubmissionIntentState.PENDING.value,
            PayoutSubmissionIntentState.QUERY_ONLY.value,
            PayoutSubmissionIntentState.CLAIMED.value,
        }
    )
    leaving_claimed = before == PayoutSubmissionIntentState.CLAIMED.value and after in {
        PayoutSubmissionIntentState.PENDING.value,
        PayoutSubmissionIntentState.QUERY_ONLY.value,
        PayoutSubmissionIntentState.RESOLVED.value,
        PayoutSubmissionIntentState.CANCELLED.value,
    }
    if entering_claimed:
        if not generation_changed or target.generation != old_generation + 1:
            raise ValueError("payout submission intent generation is not monotonic")
    elif leaving_claimed:
        if generation_changed:
            raise ValueError("payout submission intent generation is not monotonic")
    elif (
        before == PayoutSubmissionIntentState.PENDING.value
        and after == PayoutSubmissionIntentState.CANCELLED.value
    ):
        if generation_changed:
            raise ValueError("payout submission intent generation is not monotonic")
    else:
        raise ValueError("payout submission intent state transition is invalid")


@event.listens_for(PayoutSubmissionIntent, "before_delete")
def reject_payout_submission_intent_delete(_mapper, _connection, _target) -> None:
    raise ValueError("payout submission intents are append-only")


@event.listens_for(PayoutSubmissionAttempt, "before_update")
@event.listens_for(PayoutSubmissionAttempt, "before_delete")
def reject_payout_submission_attempt_mutation(_mapper, _connection, _target) -> None:
    raise ValueError("payout submission attempts are append-only")


@event.listens_for(PayoutSubmissionObservation, "before_update")
@event.listens_for(PayoutSubmissionObservation, "before_delete")
def reject_payout_submission_observation_mutation(_mapper, _connection, _target) -> None:
    raise ValueError("payout submission observations are append-only")


class PayoutLineReconciliationEvent(Base):
    __tablename__ = "payout_line_reconciliation_events"
    __table_args__ = (
        CheckConstraint("source IN ('webhook', 'poll')", name="ck_payout_line_events_source"),
        CheckConstraint(
            "outcome IN ('succeeded', 'failed', 'reversed')", name="ck_payout_line_events_outcome"
        ),
        CheckConstraint(
            "length(evidence_fingerprint) = 64",
            name="ck_payout_line_events_evidence_fingerprint",
        ),
        Index("ix_payout_line_events_line_id", "line_id"),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    line_id: Mapped[UUID] = mapped_column(
        ForeignKey("payout_batch_lines.id", ondelete="RESTRICT"), nullable=False
    )
    provider_event_id: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    outcome: Mapped[str] = mapped_column(String(16), nullable=False)
    evidence_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    provider_occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    applied: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # The provider's reason for a failed transfer, when it gave one (REQ-353).
    failure_reason: Mapped[str | None] = mapped_column(Text)
    reconciled_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PayoutProviderEvent(Base):
    """Provider-authenticated transfer evidence queued for money-state processing."""

    __tablename__ = "payout_provider_events"
    __table_args__ = (
        Index("ix_health_payout_event_received", "received_at"),
        CheckConstraint(
            "outcome IN ('succeeded', 'failed')",
            name="ck_payout_provider_events_outcome",
        ),
        CheckConstraint("amount > 0", name="ck_payout_provider_events_amount"),
        CheckConstraint("length(currency) = 3", name="ck_payout_provider_events_currency"),
        CheckConstraint(
            "length(evidence_fingerprint) = 64",
            name="ck_payout_provider_events_fingerprint",
        ),
        UniqueConstraint(
            "provider", "provider_event_id", name="uq_payout_provider_events_identity"
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    provider: Mapped[str] = mapped_column(String(64), nullable=False)
    provider_event_id: Mapped[str] = mapped_column(String(255), nullable=False)
    provider_event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    provider_transfer_reference: Mapped[str] = mapped_column(String(255), nullable=False)
    provider_reference: Mapped[str] = mapped_column(String(100), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    outcome: Mapped[str] = mapped_column(String(16), nullable=False)
    provider_occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    evidence_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    failure_reason: Mapped[str | None] = mapped_column(Text)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class PayoutProviderEventProcessingAttempt(Base):
    __tablename__ = "payout_provider_event_processing_attempts"
    __table_args__ = (
        CheckConstraint("attempt_number > 0", name="ck_payout_provider_attempts_number"),
        CheckConstraint(
            "outcome IN ('processed', 'failed')", name="ck_payout_provider_attempts_outcome"
        ),
        CheckConstraint(
            "(outcome = 'processed' AND reconciliation_event_id IS NOT NULL "
            "AND error_code IS NULL) OR (outcome = 'failed' "
            "AND reconciliation_event_id IS NULL AND error_code IS NOT NULL)",
            name="ck_payout_provider_attempts_result",
        ),
        UniqueConstraint(
            "provider_event_id", "attempt_number", name="uq_payout_provider_attempt_sequence"
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    provider_event_id: Mapped[UUID] = mapped_column(
        ForeignKey("payout_provider_events.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    attempt_number: Mapped[int] = mapped_column(Integer, nullable=False)
    outcome: Mapped[str] = mapped_column(String(16), nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(128))
    reconciliation_event_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("payout_line_reconciliation_events.id", ondelete="RESTRICT")
    )
    processed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class PayoutAutomaticRun(Base):
    """One sweep that paid, or set pay against debt, for at least one driver. It
    grows with each driver's own transaction."""

    __tablename__ = "payout_automatic_runs"
    __table_args__ = (
        CheckConstraint("length(currency) = 3", name="ck_payout_automatic_runs_currency"),
        CheckConstraint(
            "total_amount >= 0",
            name="ck_payout_automatic_runs_total_nonnegative",
        ),
        CheckConstraint("line_count >= 0", name="ck_payout_automatic_runs_line_count"),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    # The last ended week when the sweep started.
    lagos_week_start: Mapped[date] = mapped_column(Date, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    total_amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    line_count: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class PayoutAutomaticControl(Base):
    """The Finance pause switch (single row, id 1, seeded by baseline 0106)."""

    __tablename__ = "payout_automatic_controls"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_payout_automatic_controls_singleton"),
        CheckConstraint(
            "(changed_by_user_id IS NULL AND changed_at IS NULL AND reason IS NULL "
            "AND paused = false) OR (changed_by_user_id IS NOT NULL AND changed_at IS NOT NULL "
            "AND reason IS NOT NULL AND length(trim(reason)) BETWEEN 3 AND 500)",
            name="ck_payout_automatic_controls_change_evidence",
        ),
        CheckConstraint(
            "length(actor_password_fingerprint) = 64",
            name="ck_payout_automatic_controls_actor_fingerprint",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    paused: Mapped[bool] = mapped_column(Boolean, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text)
    changed_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # SHA-256 of the system actor's password hash fixed at migration time.
    actor_password_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)


class PayoutAutomaticAlert(Base):
    __tablename__ = "payout_automatic_alerts"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('failed_payment', 'duplicate_payment', 'weekly_limit', "
            "'run_failed', 'submission_blocked', 'business_health', 'unpriced_trip')",
            name="ck_payout_automatic_alerts_kind",
        ),
        CheckConstraint(
            "(resolved_by_user_id IS NULL AND resolved_at IS NULL AND resolution_note IS NULL) "
            "OR (resolved_by_user_id IS NOT NULL AND resolved_at IS NOT NULL "
            "AND resolution_note IS NOT NULL AND length(trim(resolution_note)) BETWEEN 3 AND 500)",
            name="ck_payout_automatic_alerts_resolution",
        ),
        UniqueConstraint("dedupe_key", name="uq_payout_automatic_alerts_dedupe_key"),
        Index("ix_payout_automatic_alerts_created_at", "created_at"),
        Index(
            "ix_payout_automatic_alerts_open",
            "created_at",
            postgresql_where=text("resolved_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    dedupe_key: Mapped[str] = mapped_column(String(64), nullable=False)
    run_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("payout_automatic_runs.id", ondelete="RESTRICT")
    )
    batch_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("payout_batches.id", ondelete="RESTRICT")
    )
    line_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("payout_batch_lines.id", ondelete="RESTRICT")
    )
    ledger_entry_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("earnings_ledger_entries.id", ondelete="RESTRICT")
    )
    driver_profile_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("driver_profiles.id", ondelete="RESTRICT")
    )
    lagos_week_start: Mapped[date | None] = mapped_column(Date)
    amount: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    currency: Mapped[str | None] = mapped_column(String(3))
    detail: Mapped[dict[str, Any]] = mapped_column(
        JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    resolved_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolution_note: Mapped[str | None] = mapped_column(Text)
