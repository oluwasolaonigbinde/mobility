from datetime import datetime
from enum import StrEnum
from uuid import UUID, uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Index,
    Integer,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

STAFF_DEPARTMENTS_CHECK = (
    "staff_departments <@ ARRAY['super_admin', 'operations', 'compliance', 'finance', "
    "'customer_service']::varchar[] AND (role = 'admin' OR cardinality(staff_departments) = 0)"
)


class UserRole(StrEnum):
    ADMIN = "admin"
    ADVERTISER = "advertiser"
    DRIVER = "driver"
    FLEET_OWNER = "fleet_owner"


class UserStatus(StrEnum):
    ACTIVE = "active"
    INVITED = "invited"
    SUSPENDED = "suspended"
    DISABLED = "disabled"


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(
            "role IN ('admin', 'advertiser', 'driver', 'fleet_owner')",
            name="ck_users_role",
        ),
        CheckConstraint(
            "status IN ('active', 'invited', 'suspended', 'disabled')",
            name="ck_users_status",
        ),
        CheckConstraint(STAFF_DEPARTMENTS_CHECK, name="ck_users_staff_departments"),
        UniqueConstraint("email", name="uq_users_email"),
        Index("ix_users_email", "email", unique=True),
    )

    id: Mapped[UUID] = mapped_column(
        primary_key=True,
        default=uuid4,
        server_default=text("gen_random_uuid()"),
    )
    email: Mapped[str] = mapped_column(String(255), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[str] = mapped_column(String(255), nullable=False)
    phone: Mapped[str | None] = mapped_column(String(32))
    role: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    # REQ-346: staff departments; empty for drivers, advertisers and the two
    # automatic accounts. See app/core/staff_access.py.
    staff_departments: Mapped[list[str]] = mapped_column(
        postgresql.ARRAY(String(32)),
        default=list,
        server_default=text("'{}'::varchar[]"),
        nullable=False,
    )
    must_change_password: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        server_default=text("false"),
        nullable=False,
    )
    session_version: Mapped[int] = mapped_column(
        Integer,
        default=1,
        server_default=text("1"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )
