from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class CampaignDesignChange(Base):
    """An advertiser's paid request to put a new design on a running campaign (D236)."""

    __tablename__ = "campaign_design_changes"
    __table_args__ = (
        CheckConstraint(
            "replaces_creative_id <> creative_id", name="ck_campaign_design_changes_two_designs"
        ),
        CheckConstraint(
            "(printing_started_at IS NULL) = (printing_started_by_user_id IS NULL)",
            name="ck_campaign_design_changes_printing",
        ),
        CheckConstraint(
            "(finished_at IS NULL) = (finished_by_user_id IS NULL) "
            "AND (finished_at IS NULL OR printing_started_at IS NOT NULL)",
            name="ck_campaign_design_changes_finished",
        ),
        CheckConstraint(
            "(closed_at IS NULL) = (closed_by_user_id IS NULL) "
            "AND (closed_at IS NULL) = (close_reason IS NULL) "
            "AND (closed_at IS NULL OR printing_started_at IS NULL)",
            name="ck_campaign_design_changes_closed",
        ),
        UniqueConstraint("creative_id", name="uq_campaign_design_changes_creative"),
        UniqueConstraint(
            "campaign_id",
            "requested_by_user_id",
            "client_request_id",
            name="uq_campaign_design_changes_request",
        ),
        Index(
            "uq_campaign_design_changes_open",
            "campaign_id",
            unique=True,
            postgresql_where=text("closed_at IS NULL AND finished_at IS NULL"),
        ),
        Index("ix_campaign_design_changes_replaces", "replaces_creative_id"),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    campaign_id: Mapped[UUID] = mapped_column(
        ForeignKey("campaigns.id", ondelete="RESTRICT"), nullable=False
    )
    requested_by_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    client_request_id: Mapped[UUID] = mapped_column(nullable=False)
    replaces_creative_id: Mapped[UUID] = mapped_column(
        ForeignKey("campaign_creatives.id", ondelete="RESTRICT"), nullable=False
    )
    creative_id: Mapped[UUID] = mapped_column(
        ForeignKey("campaign_creatives.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    printing_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    printing_started_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    close_reason: Mapped[str | None] = mapped_column(Text)
