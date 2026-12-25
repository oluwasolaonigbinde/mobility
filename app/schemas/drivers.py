from datetime import date, datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.districts import District, UsualAreas
from app.models.driver import DriverOnboardingStatus
from app.models.fleet import FleetStatus
from app.models.user import UserStatus


def normalize_optional_text(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def normalize_optional_country_code(value: str | None) -> str | None:
    normalized = normalize_optional_text(value)
    if normalized is None:
        return None
    normalized = normalized.upper()
    if len(normalized) != 2:
        raise ValueError("Country code must be two characters")
    return normalized


class _UsualAreasUpdate(BaseModel):
    """Leaving the areas out keeps them; there is no clearing them."""

    usual_areas: UsualAreas | None = None

    @field_validator("usual_areas")
    @classmethod
    def require_an_area(cls, value: list[District] | None) -> list[District]:
        if value is None:
            raise ValueError("Choose at least one area")
        return value


class DriverProfileAdminUpdate(_UsualAreasUpdate):
    model_config = ConfigDict(extra="forbid")

    onboarding_status: DriverOnboardingStatus | None = None
    license_number: str | None = Field(default=None, max_length=128)
    country_code: str | None = Field(default=None, min_length=2, max_length=2)
    metadata: dict[str, Any] | None = None

    @field_validator("license_number")
    @classmethod
    def trim_optional_text(cls, value: str | None) -> str | None:
        return normalize_optional_text(value)

    @field_validator("country_code")
    @classmethod
    def uppercase_country_code(cls, value: str | None) -> str | None:
        return normalize_optional_country_code(value)


class DriverProfileSelfUpdate(_UsualAreasUpdate):
    model_config = ConfigDict(extra="forbid")

    license_number: str | None = Field(default=None, max_length=128)
    country_code: str | None = Field(default=None, min_length=2, max_length=2)

    @field_validator("license_number")
    @classmethod
    def trim_optional_text(cls, value: str | None) -> str | None:
        return normalize_optional_text(value)

    @field_validator("country_code")
    @classmethod
    def uppercase_country_code(cls, value: str | None) -> str | None:
        return normalize_optional_country_code(value)


# D221: why a driver's approvals are not current (empty when they are). At most
# one person code (fleet, or ID and bank) and one car code; codes only, never dates or documents.
DriverWorkBlock = Literal[
    "fleet_not_active",
    "documents_in_review",
    "documents_rejected",
    "licence_expired",
    "documents_expired",
    "bank_details_missing",
    "documents_not_approved",
    "car_in_review",
    "car_approval_expired",
    "car_rejected",
    "no_approved_car",
]


class PaintingProgressRead(BaseModel):
    """Completed campaigns towards the next free car painting (D234)."""

    model_config = ConfigDict(from_attributes=True)

    # Not yet used by a painting: passes `needed` while one is owed.
    campaigns: int
    needed: int
    painted: int
    # The lowest milestone reached (12, 24, ...) whose painting is not done.
    due_milestone: int | None


class DriverPaintingRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    milestone: int = Field(gt=0)
    done_on: date


class DriverProfileRead(BaseModel):
    id: UUID
    user_id: UUID
    email: str
    full_name: str
    phone: str | None
    onboarding_status: DriverOnboardingStatus
    license_number: str | None
    usual_areas: list[District]
    country_code: str | None
    created_at: datetime
    updated_at: datetime
    work_blocks: list[DriverWorkBlock]
    painting: PaintingProgressRead
    # The fleet paid for jobs accepted from now on; null when the driver is (D235).
    fleet_name: str | None


DriverStage = Literal[
    "applied",
    "approved",
    "available",
    "on_a_job",
    "needs_renewal",
    "suspended",
    "not_approved",
    "other",
]


class DriverAccountSetupRead(BaseModel):
    """The application's latest account setup link (never the link itself)."""

    state: Literal["none", "sent", "expired", "used"]
    sent_at: datetime | None = None
    expires_at: datetime | None = None


class DriverCurrentJobRead(BaseModel):
    assignment_id: UUID
    campaign_id: UUID
    campaign_name: str
    vehicle_id: UUID
    plate: str
    # Null until the job starts (accepted, waiting for photos).
    started_at: datetime | None


class DriverFleetRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    status: FleetStatus
    contact_name: str
    contact_email: str
    contact_phone: str | None
    # An active fleet still has approved drivers waiting to be made active.
    restore_unfinished: bool


class DriverOwnAccountRead(BaseModel):
    """A fleet driver's own account, while pay from their earlier jobs is still owed."""

    model_config = ConfigDict(from_attributes=True)

    payee_id: UUID
    bank_account_version_id: UUID
    checked: bool


class AdminDriverProfileRead(DriverProfileRead):
    metadata: dict[str, Any] = Field(default_factory=dict)
    login_status: UserStatus
    stage: DriverStage
    application_id: UUID | None = None
    account_setup: DriverAccountSetupRead | None = None
    waiting_since: datetime | None = None
    # The driver's current accepted or started job, whatever the stage.
    current_job: DriverCurrentJobRead | None = None
    # Both on a single driver's record only.
    fleet: DriverFleetRead | None = None
    own_account: DriverOwnAccountRead | None = None


class DriverProfileListResponse(BaseModel):
    items: list[AdminDriverProfileRead]
    total: int
    limit: int
    offset: int
