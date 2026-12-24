from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, UniqueConstraint, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class DriverPainting(Base):
    """A free car painting done for a driver, one per 12 completed campaigns (D234)."""

    __tablename__ = "driver_paintings"
    __table_args__ = (
        CheckConstraint(
            "milestone > 0 AND mod(milestone, 12) = 0", name="ck_driver_paintings_milestone"
        ),
        UniqueConstraint(
            "driver_profile_id", "milestone", name="uq_driver_paintings_driver_milestone"
        ),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    driver_profile_id: Mapped[UUID] = mapped_column(
        ForeignKey("driver_profiles.id", ondelete="RESTRICT"), nullable=False
    )
    milestone: Mapped[int] = mapped_column(nullable=False)
    done_on: Mapped[date] = mapped_column(nullable=False)
    recorded_by_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
