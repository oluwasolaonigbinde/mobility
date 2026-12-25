from datetime import datetime
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Numeric, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class AssignmentExtension(Base):
    """A job carried on to its campaign's later end, and the pay held for the added
    weeks. The only change it takes is the driver's one stop."""

    __tablename__ = "assignment_extensions"
    __table_args__ = (
        CheckConstraint("ends_at > previous_end_at", name="ck_assignment_extensions_later"),
        CheckConstraint(
            "(stopped_at IS NULL) = (stops_at IS NULL) "
            "AND (stops_at IS NULL OR stops_at < ends_at)",
            name="ck_assignment_extensions_stop",
        ),
        CheckConstraint(
            "held_amount >= 0 AND (held_amount = 0 OR authorization_id IS NOT NULL)",
            name="ck_assignment_extensions_held",
        ),
        UniqueConstraint(
            "assignment_id", "previous_end_at", name="uq_assignment_extensions_from_end"
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    assignment_id: Mapped[UUID] = mapped_column(
        ForeignKey("campaign_assignments.id", ondelete="RESTRICT")
    )
    change_request_id: Mapped[UUID] = mapped_column(
        ForeignKey("campaign_change_requests.id", ondelete="RESTRICT")
    )
    previous_end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    held_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    authorization_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("campaign_financial_authorizations.id", ondelete="RESTRICT")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    stopped_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    stops_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
