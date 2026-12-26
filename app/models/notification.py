from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    event,
    func,
    inspect,
    text,
)
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.mutable import MutableDict
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class NotificationType(StrEnum):
    DRIVER_ID_APPROVED = "driver_id_approved"
    DRIVER_ID_REJECTED = "driver_id_rejected"
    DRIVER_CAR_APPROVED = "driver_car_approved"
    DRIVER_CAR_REJECTED = "driver_car_rejected"
    ASSIGNMENT_OFFERED = "assignment_offered"
    ASSIGNMENT_ACCEPTED = "assignment_accepted"
    DESIGN_CHANGING = "design_changing"
    JOB_END_CHANGED = "job_end_changed"
    JOB_CAMPAIGN_CANCELLED = "job_campaign_cancelled"
    JOB_STOPPED = "job_stopped"
    JOBS_NOT_CARRIED_ON = "jobs_not_carried_on"
    DRIVER_PAY_LIMIT_LOW = "driver_pay_limit_low"
    CAMPAIGN_APPROVED = "campaign_approved"
    CAMPAIGN_REJECTED = "campaign_rejected"
    CREATIVE_APPROVED = "creative_approved"
    CREATIVE_REJECTED = "creative_rejected"
    QUOTATION_READY = "quotation_ready"
    DESIGN_PRICE_READY = "design_price_ready"
    DESIGN_PRINTING = "design_printing"
    DESIGN_REQUEST_CLOSED = "design_request_closed"
    REPORT_READY = "report_ready"
    FUNDING_CONFIRMED = "funding_confirmed"
    INVOICE_CHARGE_ADDED = "invoice_charge_added"
    INVOICE_CHARGE_REDUCED = "invoice_charge_reduced"
    PAYMENT_NOT_RECEIVED = "payment_not_received"
    REFUND_SENT = "refund_sent"
    BUDGET_ALERT = "budget_alert"
    BUDGET_URGENT_ALERT = "budget_urgent_alert"
    CAMPAIGN_BUDGET_PAUSED = "campaign_budget_paused"
    CAMPAIGN_BUDGET_RESUMED = "campaign_budget_resumed"
    CAMPAIGN_CANCELLED = "campaign_cancelled"
    PAYOUT_RELEASED = "payout_released"
    PASSWORD_RESET_REQUESTED = "password_reset_requested"
    ADVERTISER_LOGIN_INVITE = "advertiser_login_invite"
    COMPANY_REGISTRATION = "company_registration"
    DRIVER_ONBOARDING_ACCESS_REQUESTED = "driver_onboarding_access_requested"
    DRIVER_ACCOUNT_SETUP_REQUESTED = "driver_account_setup_requested"
    FRAUD_HOLD_RAISED = "fraud_hold_raised"
    FRAUD_REVIEW_RESOLVED = "fraud_review_resolved"
    FRAUD_DISPUTE_REPLIED = "fraud_dispute_replied"
    ASSIGNMENT_INACTIVE = "assignment_inactive"
    DRIVER_PAINTING_EARNED = "driver_painting_earned"
    PAYOUT_AUTOMATIC_ALERT = "payout_automatic_alert"
    PAYOUT_AUTOMATIC_PAUSED = "payout_automatic_paused"
    PAYOUT_AUTOMATIC_RESUMED = "payout_automatic_resumed"
    COMPLAINT_RECEIVED = "complaint_received"
    COMPLAINT_REPLIED = "complaint_replied"
    COMPLAINT_RESOLVED = "complaint_resolved"
    FLEET_BANK_ACCOUNT_CHANGED = "fleet_bank_account_changed"
    FLEET_BANK_ACCOUNT_REFUSED = "fleet_bank_account_refused"
    FLEET_READY = "fleet_ready"
    FLEET_SUSPENDED = "fleet_suspended"
    FLEET_RESTORED = "fleet_restored"
    DRIVER_FLEET_CHANGED = "driver_fleet_changed"
    DRIVER_BANK_ACCOUNT_ADDED = "driver_bank_account_added"


class NotificationChannel(StrEnum):
    IN_APP = "in_app"
    TRANSACTIONAL_EMAIL = "transactional_email"


class NotificationStatus(StrEnum):
    PENDING = "pending"
    SENT = "sent"
    FAILED = "failed"


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (
        Index("ix_health_email_status_age", "channel", "status", "created_at", "failed_at"),
        CheckConstraint(
            "length(trim(type_key)) > 0",
            name="ck_notifications_type_key",
        ),
        CheckConstraint(
            "length(trim(template_version)) > 0",
            name="ck_notifications_template_version",
        ),
        CheckConstraint(
            "channel IN ('in_app', 'transactional_email')",
            name="ck_notifications_channel",
        ),
        CheckConstraint(
            "status IN ('pending', 'sent', 'failed')",
            name="ck_notifications_status",
        ),
        CheckConstraint("attempt_count >= 0", name="ck_notifications_attempt_count"),
        CheckConstraint(
            "staff_department IS NULL OR staff_department IN ('super_admin', 'operations', "
            "'compliance', 'finance', 'customer_service', 'all_staff')",
            name="ck_notifications_staff_department",
        ),
        # Only a registration's email goes out before its user exists (REQ-406).
        CheckConstraint(
            "(recipient_user_id IS NULL) = "
            "(type_key = 'company_registration' AND channel = 'transactional_email')",
            name="ck_notifications_recipient_required",
        ),
        UniqueConstraint(
            "recipient_user_id",
            "channel",
            "dedupe_key",
            name="uq_notifications_recipient_channel_dedupe_key",
        ),
        # The constraint above never matches a null recipient.
        Index(
            "uq_notifications_company_registration_dedupe_key",
            "dedupe_key",
            unique=True,
            postgresql_where=text("type_key = 'company_registration'"),
        ),
        UniqueConstraint(
            "provider_message_id",
            name="uq_notifications_provider_message_id",
        ),
        Index("ix_notifications_recipient_created", "recipient_user_id", "created_at"),
        Index(
            "ix_notifications_recipient_unread",
            "recipient_user_id",
            "created_at",
            postgresql_where=text("read_at IS NULL"),
        ),
        Index("ix_notifications_type_key", "type_key"),
        Index(
            "ix_notifications_email_dispatch",
            "status",
            "next_attempt_at",
            "delivery_claim_expires_at",
            postgresql_where=text("channel = 'transactional_email'"),
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    recipient_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    type_key: Mapped[str] = mapped_column(String(64), nullable=False)
    template_version: Mapped[str] = mapped_column(
        String(16), default="v1", server_default=text("'v1'"), nullable=False
    )
    payload: Mapped[dict[str, Any]] = mapped_column(
        MutableDict.as_mutable(JSON().with_variant(postgresql.JSONB(), "postgresql")),
        default=dict,
        server_default=text("'{}'"),
        nullable=False,
    )
    dedupe_key: Mapped[str | None] = mapped_column(String(255))
    channel: Mapped[str] = mapped_column(
        String(32),
        default=NotificationChannel.IN_APP.value,
        server_default=text("'in_app'"),
        nullable=False,
    )
    status: Mapped[str] = mapped_column(
        String(32),
        default=NotificationStatus.PENDING.value,
        server_default=text("'pending'"),
        nullable=False,
    )
    attempt_count: Mapped[int] = mapped_column(default=0, server_default=text("0"), nullable=False)
    provider_message_id: Mapped[str | None] = mapped_column(String(255))
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivery_claim_token: Mapped[UUID | None] = mapped_column()
    delivery_claim_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error_code: Mapped[str | None] = mapped_column(String(64))
    dedupe_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    failed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # REQ-346: the staff department a staff notice belongs to, rechecked when
    # listed, counted and marked read; 'all_staff' for budget warnings; null for
    # driver and advertiser notices and for staff notices written before it.
    staff_department: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


_FROZEN_EVIDENCE_FIELDS = frozenset(
    {
        "recipient_user_id",
        "type_key",
        "template_version",
        "channel",
        "payload",
        "dedupe_key",
        "dedupe_fingerprint",
        "created_at",
    }
)


@event.listens_for(Notification, "init", propagate=True)
def initialize_notification_defaults(_target, _args, kwargs) -> None:
    channel = kwargs.get("channel", NotificationChannel.IN_APP.value)
    channel = getattr(channel, "value", channel)
    if "status" not in kwargs:
        kwargs["status"] = (
            NotificationStatus.SENT.value
            if channel == NotificationChannel.IN_APP.value
            else NotificationStatus.PENDING.value
        )
    if "sent_at" not in kwargs:
        kwargs["sent_at"] = (
            datetime.now(UTC) if channel == NotificationChannel.IN_APP.value else None
        )


@event.listens_for(Notification, "before_update")
def reject_notification_evidence_mutation(_mapper, _connection, target: Notification) -> None:
    state = inspect(target)
    changed = sorted(
        field for field in _FROZEN_EVIDENCE_FIELDS if state.attrs[field].history.has_changes()
    )
    if changed:
        raise ValueError(f"notification evidence fields are immutable: {', '.join(changed)}")
