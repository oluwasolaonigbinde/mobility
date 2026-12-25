from datetime import datetime
from enum import StrEnum
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, String, UniqueConstraint, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class FleetStatus(StrEnum):
    PENDING = "pending"
    ACTIVE = "active"
    SUSPENDED = "suspended"


class Fleet(Base):
    """A company whose drivers work for Cardvert and which is paid for them (D235).

    Its owner is one user, who holds the contact details; its bank account is a payee.
    """

    __tablename__ = "fleets"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'active', 'suspended')", name="ck_fleets_status"),
        CheckConstraint(
            "(agreement_version IS NULL) = (agreement_accepted_at IS NULL)",
            name="ck_fleets_agreement",
        ),
        UniqueConstraint("owner_user_id", name="uq_fleets_owner_user_id"),
        UniqueConstraint("join_code", name="uq_fleets_join_code"),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True, default=uuid4, server_default=text("gen_random_uuid()")
    )
    owner_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    join_code: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    agreement_version: Mapped[str | None] = mapped_column(String(32))
    agreement_accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The account version Finance could not confirm; a newer one asks for a new check.
    refused_bank_version_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("payee_bank_account_versions.id", ondelete="RESTRICT")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )
