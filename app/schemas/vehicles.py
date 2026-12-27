from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.vehicle import VehicleStatus, VehicleType
from app.schemas.drivers import normalize_optional_text


def normalize_required_text(value: str) -> str:
    stripped = value.strip()
    if not stripped:
        raise ValueError("Value must not be blank")
    return stripped


def normalize_plate_country_code(value: str) -> str:
    normalized = normalize_required_text(value).upper()
    if len(normalized) != 2:
        raise ValueError("Plate country code must be two characters")
    return normalized


# D226: the oldest car Cardvert accepts.
MIN_CAR_YEAR = 2010
CAR_YEAR_MESSAGE = f"Cardvert accepts cars from {MIN_CAR_YEAR} or newer."


def validate_vehicle_year(value: int) -> int:
    if value < MIN_CAR_YEAR:
        raise ValueError(CAR_YEAR_MESSAGE)
    max_year = datetime.now(UTC).year + 1
    if value > max_year:
        raise ValueError(f"Vehicle year must not be later than {max_year}")
    return value


class VehicleCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plate_number: str = Field(min_length=1, max_length=32)
    plate_country_code: str = Field(min_length=2, max_length=2)
    vehicle_type: VehicleType
    make: str | None = Field(default=None, max_length=128)
    model: str | None = Field(default=None, max_length=128)
    year: int
    color: str | None = Field(default=None, max_length=64)
    status: VehicleStatus = VehicleStatus.PENDING
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("plate_number")
    @classmethod
    def trim_plate_number(cls, value: str) -> str:
        return normalize_required_text(value)

    @field_validator("plate_country_code")
    @classmethod
    def uppercase_plate_country_code(cls, value: str) -> str:
        return normalize_plate_country_code(value)

    @field_validator("make", "model", "color")
    @classmethod
    def trim_optional_text(cls, value: str | None) -> str | None:
        return normalize_optional_text(value)

    @field_validator("year")
    @classmethod
    def year_is_accepted(cls, value: int) -> int:
        return validate_vehicle_year(value)


class VehicleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plate_number: str | None = Field(default=None, min_length=1, max_length=32)
    plate_country_code: str | None = Field(default=None, min_length=2, max_length=2)
    vehicle_type: VehicleType | None = None
    make: str | None = Field(default=None, max_length=128)
    model: str | None = Field(default=None, max_length=128)
    year: int | None = None
    color: str | None = Field(default=None, max_length=64)
    status: VehicleStatus | None = None
    metadata: dict[str, Any] | None = None

    @field_validator("plate_number")
    @classmethod
    def trim_plate_number(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_required_text(value)

    @field_validator("plate_country_code")
    @classmethod
    def uppercase_plate_country_code(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_plate_country_code(value)

    @field_validator("make", "model", "color")
    @classmethod
    def trim_optional_text(cls, value: str | None) -> str | None:
        return normalize_optional_text(value)

    @field_validator("year")
    @classmethod
    def year_is_accepted(cls, value: int | None) -> int | None:
        return None if value is None else validate_vehicle_year(value)


# D221: why a car cannot be used for work; null when it can.
VehicleWorkBlock = Literal[
    "car_in_review", "car_approval_expired", "car_rejected", "no_approved_car"
]


class VehicleRead(BaseModel):
    id: UUID
    driver_profile_id: UUID
    plate_number: str
    plate_number_normalized: str
    plate_country_code: str
    vehicle_type: VehicleType
    make: str | None
    model: str | None
    year: int | None
    color: str | None
    status: VehicleStatus
    created_at: datetime
    updated_at: datetime
    # D221: Active with a current approval (or a demo car with no review record).
    work_ready: bool
    work_block: VehicleWorkBlock | None


class VehicleListResponse(BaseModel):
    items: list[VehicleRead]
    total: int
    limit: int
    offset: int


class VehicleDriverSummary(BaseModel):
    id: UUID
    user_id: UUID
    email: str
    full_name: str
    phone: str | None


class VehicleCurrentJobRead(BaseModel):
    assignment_id: UUID
    campaign_id: UUID
    campaign_name: str
    driver_profile_id: UUID
    driver_name: str
    # Null until the job starts (accepted, waiting for photos).
    started_at: datetime | None


class AdminVehicleRead(VehicleRead):
    metadata: dict[str, Any] = Field(default_factory=dict)
    driver_profile: VehicleDriverSummary
    approval_valid_until: datetime | None = None
    # With `status=pending` only: when the latest submission awaiting review
    # was submitted (the order `oldest_first` uses); null otherwise.
    waiting_since: datetime | None = None
    current_job: VehicleCurrentJobRead | None = None


class AdminVehicleListResponse(BaseModel):
    items: list[AdminVehicleRead]
    total: int
    limit: int
    offset: int
