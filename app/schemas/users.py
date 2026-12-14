from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.core.staff_access import Capability, StaffDepartment
from app.models.user import UserRole, UserStatus


class UserCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1)
    full_name: str = Field(min_length=1, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    # Staff logins only: a driver is added through `POST /admin/drivers`, which
    # starts their application (REQ-346 round 2, narrows D62).
    role: Literal[UserRole.ADMIN]
    status: UserStatus
    # REQ-346: required and non-empty for a staff login; refused for a driver.
    staff_departments: list[StaffDepartment] | None = Field(default=None, max_length=5)
    current_password: str | None = Field(
        default=None,
        min_length=1,
        json_schema_extra={"writeOnly": True},
    )

    @model_validator(mode="after")
    def staff_login_has_departments(self) -> "UserCreate":
        if not self.staff_departments:
            raise ValueError("Choose at least one department for a staff login")
        return self


class UserUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: str | None = Field(default=None, min_length=1, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    # D218: a login's role is fixed when it is created; there is no role field.
    status: UserStatus | None = None
    # REQ-346: any change needs `current_password` and ends the target's sessions.
    staff_departments: list[StaffDepartment] | None = Field(default=None, max_length=5)
    current_password: str | None = Field(
        default=None,
        min_length=1,
        json_schema_extra={"writeOnly": True},
    )


class TemporaryPasswordSet(BaseModel):
    """A Super Admin's replacement password for another staff login (REQ-365)."""

    model_config = ConfigDict(extra="forbid")

    password: str = Field(min_length=1, json_schema_extra={"writeOnly": True})
    current_password: str = Field(min_length=1, json_schema_extra={"writeOnly": True})


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    email: str
    full_name: str
    phone: str | None
    role: UserRole
    status: UserStatus
    must_change_password: bool


class AdminUserRead(UserRead):
    """A login as staff management sees it (REQ-346)."""

    staff_departments: list[StaffDepartment]


class AdminUserDetailRead(AdminUserRead):
    # False for the caller's own login and for the last active Super Admin.
    can_change_departments: bool
    can_change_status: bool
    # An active staff login other than the caller's own (REQ-365).
    can_set_temporary_password: bool


class MeStaffAccess(BaseModel):
    departments: list[StaffDepartment]
    capabilities: list[Capability]


class UserListResponse(BaseModel):
    items: list[AdminUserRead]
    total: int
    limit: int
    offset: int
