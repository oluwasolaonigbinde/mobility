from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class AdvertiserRegistration(Base):
    """A company waiting for its emailed link (REQ-406). No user or company exists yet.

    The id names one issued link and never changes meaning: registering again
    replaces the row, so an earlier link stops working and is never sent.
    """

    __tablename__ = "advertiser_registrations"
    __table_args__ = (
        CheckConstraint("length(token_hash) = 64", name="ck_advertiser_registrations_hash"),
        CheckConstraint("expires_at > created_at", name="ck_advertiser_registrations_expiry"),
        UniqueConstraint("email", name="uq_advertiser_registrations_email"),
        Index("ix_advertiser_registrations_expires_at", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(255), nullable=False)
    company_name: Mapped[str] = mapped_column(String(255), nullable=False)
    contact_name: Mapped[str] = mapped_column(String(255), nullable=False)
    phone: Mapped[str] = mapped_column(String(32), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
