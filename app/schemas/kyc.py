from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from app.models.kyc import KycSubmissionStatus


class DriverKycSubmissionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_request_id: UUID
    nin: SecretStr
    # None from a driver in a fleet, whose fleet is paid (D235).
    bank_account_version_id: UUID | None = None
    driver_license_file_id: UUID
    driver_photo_file_id: UUID
    agreement_version: str = Field(max_length=32)
    agreement_accepted: bool

    @field_validator("nin")
    @classmethod
    def validate_nin(cls, value: SecretStr) -> SecretStr:
        plaintext = value.get_secret_value()
        if len(plaintext) != 11 or not plaintext.isascii() or not plaintext.isdigit():
            raise ValueError("NIN must contain exactly 11 ASCII digits")
        return value


class VehicleEvidenceSubmissionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_request_id: UUID
    expected_submission_id: UUID | None = None
    registration_file_id: UUID | None = None
    insurance_file_id: UUID | None = None
    vehicle_photo_file_id: UUID | None = None


class DriverKycSubmissionRead(BaseModel):
    id: UUID
    driver_profile_id: UUID
    version: int
    status: KycSubmissionStatus
    masked_nin: str | None
    bank_account_version_id: UUID | None
    document_file_ids: dict[str, UUID]
    encryption_algorithm: str | None
    encryption_key_version: int | None
    purged_at: datetime | None = None
    created_at: datetime


class VehicleEvidenceSubmissionRead(BaseModel):
    id: UUID
    vehicle_id: UUID
    version: int
    status: KycSubmissionStatus
    snapshot_trusted: bool
    plate_number: str | None
    plate_country_code: str | None
    vehicle_type: str | None
    make: str | None
    model: str | None
    year: int | None
    color: str | None
    purged_at: datetime | None = None
    document_file_ids: dict[str, UUID]
    created_at: datetime


class SensitiveRevealRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    purpose: str = Field(min_length=3, max_length=64, pattern=r"^[a-z][a-z0-9_]{2,63}$")


class NinRevealRead(BaseModel):
    nin: str


class FileKycRetentionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dry_run: bool = True
    reason: str = Field(min_length=3, max_length=64, pattern=r"^[a-z][a-z0-9_]{2,63}$")


class FileKycRetentionRead(BaseModel):
    policy_configured: bool
    dry_run: bool
    lock_acquired: bool
    eligible_submissions: int
    purged_submissions: int
    purged_files: int
