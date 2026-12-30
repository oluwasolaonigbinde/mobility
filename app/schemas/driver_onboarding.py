from datetime import UTC, date, datetime
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from app.models.kyc import KycReviewReason, KycSubmissionStatus, VehicleReviewReason
from app.models.vehicle import VehicleType
from app.schemas.campaigns import ensure_timezone_aware
from app.schemas.stored_files import FileUploadCreate, PresignedPostRead
from app.schemas.vehicles import validate_vehicle_year

PersonDocument = Literal["driver_license", "driver_photo"]


class PersonPayeeStageStatus(StrEnum):
    NOT_SUBMITTED = "not_submitted"
    PENDING_REVIEW = KycSubmissionStatus.PENDING_REVIEW
    APPROVED = KycSubmissionStatus.APPROVED
    REJECTED = KycSubmissionStatus.REJECTED
    EXPIRED = KycSubmissionStatus.EXPIRED


class ApplicantFileUploadCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    application_access_token: SecretStr = Field(repr=False)
    upload: FileUploadCreate


class ApplicantFileUploadConfirm(BaseModel):
    model_config = ConfigDict(extra="forbid")

    application_access_token: SecretStr = Field(repr=False)


class DetailsToSendRead(BaseModel):
    """The parts of the Details asked for again. It names them and nothing already sent."""

    documents: list[PersonDocument]
    nin: bool
    bank: bool
    # Only when the driver agreement changed since they accepted it.
    agreement: bool


class ApplicationContinuationRead(BaseModel):
    step: Literal["details", "car", "review"]
    # Set only when the step is a part to send again.
    changes_reason: str | None
    # Set only when the Details are asked for again; everything else sent stays (D243).
    details_to_send: DetailsToSendRead | None
    # The fleet that is paid for this applicant's jobs; null when they are paid.
    fleet_name: str | None
    # They may still say they don't drive for it.
    can_leave_fleet: bool
    expires_at: datetime


class ApplicantFileUploadRead(BaseModel):
    upload_id: UUID
    expires_at: datetime
    upload: PresignedPostRead


class ApplicantStoredFileRead(BaseModel):
    id: UUID
    scan_status: str


class PersonPayeePartsCreate(BaseModel):
    """The person's ID, bank details and agreement. The service says which are needed."""

    model_config = ConfigDict(extra="forbid")

    client_request_id: UUID
    nin: SecretStr | None = Field(default=None, repr=False)
    # All three, or none from a driver in a fleet, whose fleet is paid (D235).
    account_name: SecretStr | None = Field(default=None, repr=False)
    account_number: SecretStr | None = Field(default=None, repr=False)
    bank_code: SecretStr | None = Field(default=None, repr=False)
    driver_license_file_id: UUID | None = None
    driver_photo_file_id: UUID | None = None
    agreement_version: str | None = Field(default=None, max_length=32)
    agreement_accepted: bool = False

    @field_validator("nin")
    @classmethod
    def validate_nin(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None:
            return None
        plaintext = value.get_secret_value()
        if len(plaintext) != 11 or not plaintext.isascii() or not plaintext.isdigit():
            raise ValueError("NIN must contain exactly 11 ASCII digits")
        return value


class PersonPayeeSubmissionCreate(PersonPayeePartsCreate):
    """An applicant's Details by their link: everything the first time, then the parts
    asked for again."""

    application_access_token: SecretStr = Field(repr=False)
    account_name_confirmed: bool = False
    bank_check_receipt: SecretStr | None = Field(default=None, repr=False)


class PersonPayeeRenewalCreate(PersonPayeePartsCreate):
    expected_submission_id: UUID


class DocumentReviewRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["accepted", "on_file", "rejected", "expired"]
    reason_code: KycReviewReason | VehicleReviewReason | None = None
    expires_on: date | None = None


class PersonPayeeStageRead(BaseModel):
    agreement_version: str | None = None
    agreement_accepted_at: datetime | None = None
    documents: dict[str, DocumentReviewRead] = Field(default_factory=dict)
    replace_nin: bool = False
    replace_bank: bool = False
    status: PersonPayeeStageStatus
    submission_id: UUID | None = None
    version: int | None = None
    masked_nin: str | None = None
    purged_at: datetime | None = None
    bank_account_verified: bool = False
    reason_code: KycReviewReason | None = None
    created_at: datetime | None = None
    decided_at: datetime | None = None

    @field_validator("agreement_accepted_at")
    @classmethod
    def utc_acceptance_time(cls, value: datetime | None) -> datetime | None:
        return value.replace(tzinfo=UTC) if value is not None and value.tzinfo is None else value


class PersonPayeeReviewDecisionCreate(BaseModel):
    document_reviews: dict[str, DocumentReviewRead] = Field(default_factory=dict)
    model_config = ConfigDict(extra="forbid")

    client_request_id: UUID
    submission_id: UUID
    decision: KycSubmissionStatus
    reason_code: KycReviewReason
    identity_match_confirmed: bool = False
    # Null when the driver sent no bank details, because their fleet is paid (D235).
    bank_account_match_confirmed: bool | None = None
    documents_readable_confirmed: bool = False

    @field_validator("decision")
    @classmethod
    def validate_terminal_decision(cls, value: KycSubmissionStatus) -> KycSubmissionStatus:
        if value == KycSubmissionStatus.PENDING_REVIEW:
            raise ValueError("Review decisions must be approved, rejected or expired")
        return value


class AdminPersonPayeeStageRead(PersonPayeeStageRead):
    document_file_ids: dict[str, UUID] = Field(default_factory=dict)
    bank_account_version_id: UUID | None = None
    encryption_algorithm: str | None = None
    encryption_key_version: int | None = None
    decided_by_user_id: UUID | None = None


class ApplicantVehicleSubmissionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    application_access_token: SecretStr = Field(repr=False)
    client_request_id: UUID
    vehicle_id: UUID | None = None
    plate_number: str = Field(min_length=1, max_length=32)
    plate_country_code: str = Field(min_length=2, max_length=2)
    vehicle_type: VehicleType
    make: str | None = Field(default=None, max_length=128)
    model: str | None = Field(default=None, max_length=128)
    year: int
    color: str | None = Field(default=None, max_length=64)
    registration_file_id: UUID
    insurance_file_id: UUID
    vehicle_photo_file_id: UUID

    @field_validator("year")
    @classmethod
    def year_is_accepted(cls, value: int) -> int:
        return validate_vehicle_year(value)


class VehicleStageRead(BaseModel):
    documents: dict[str, DocumentReviewRead] = Field(default_factory=dict)
    purged_at: datetime | None = None
    status: str = "not_submitted"
    vehicle_id: UUID | None = None
    submission_id: UUID | None = None
    version: int | None = None
    plate_number: str | None = None
    plate_country_code: str | None = None
    vehicle_type: VehicleType | None = None
    make: str | None = None
    model: str | None = None
    year: int | None = None
    color: str | None = None
    valid_until: datetime | None = None
    reason_code: VehicleReviewReason | None = None
    created_at: datetime | None = None
    decided_at: datetime | None = None


class ApplicantVehicleOption(BaseModel):
    """One of the applicant's own cars, for choosing which one to revise."""

    vehicle_id: UUID
    plate_number: str
    status: str = "not_submitted"


class ApplicantVehicleListRead(BaseModel):
    items: list[ApplicantVehicleOption]


class AdminVehicleStageRead(VehicleStageRead):
    document_file_ids: dict[str, UUID] = Field(default_factory=dict)
    decided_by_user_id: UUID | None = None


class DriverDocumentsRead(BaseModel):
    person_payee: PersonPayeeStageRead
    vehicles: list[VehicleStageRead] = Field(default_factory=list)


class AdminDriverDocumentsRead(BaseModel):
    # False while a first application still lacks its Details or its Car, and once
    # it is turned down: staff decide nothing then, and the parts show only progress.
    review_open: bool
    person_payee: AdminPersonPayeeStageRead
    vehicles: list[AdminVehicleStageRead] = Field(default_factory=list)


class VehicleReviewDecisionCreate(BaseModel):
    document_reviews: dict[str, DocumentReviewRead] = Field(default_factory=dict)
    model_config = ConfigDict(extra="forbid")

    client_request_id: UUID
    decision: KycSubmissionStatus
    reason_code: VehicleReviewReason
    owner_match_confirmed: bool = False
    vehicle_identity_confirmed: bool = False
    roadworthy_confirmed: bool = False
    pilot_car_confirmed: bool = False
    documents_readable_confirmed: bool = False
    valid_until: datetime | None = None

    @field_validator("valid_until")
    @classmethod
    def validate_valid_until(cls, value: datetime | None) -> datetime | None:
        # A staff end date with no zone is ambiguous, so it is refused, not assumed UTC.
        return ensure_timezone_aware(value)

    @field_validator("decision")
    @classmethod
    def validate_terminal_decision(cls, value: KycSubmissionStatus) -> KycSubmissionStatus:
        if value == KycSubmissionStatus.PENDING_REVIEW:
            raise ValueError("Review decisions must be approved, rejected or expired")
        return value
