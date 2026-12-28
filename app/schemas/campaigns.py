from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_validator,
)

from app.models.campaign import CampaignStatus, CreativePlacement, CreativeStatus, CreativeType
from app.models.organization import OrganizationStatus
from app.models.stored_file import FileScanStatus
from app.schemas.campaign_lifecycle import CampaignLifecycleReadMixin
from app.schemas.drivers import normalize_optional_text
from app.schemas.vehicles import normalize_required_text


def normalize_currency(value: str) -> str:
    normalized = normalize_required_text(value).upper()
    if len(normalized) != 3 or not normalized.isalpha():
        raise ValueError("Currency must be a three-letter code")
    return normalized


def ensure_timezone_aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None or value.tzinfo.utcoffset(value) is None:
        raise ValueError("Datetime must include timezone information")
    return value.astimezone(UTC)


# A guarantee covers at least three cars (D238), so nobody can ask for a smaller one.
MIN_GUARANTEED_CARS = 3
CarsWanted = Annotated[int, Field(ge=1, le=2_147_483_647)]


def guarantee_needs_more_cars(cars_wanted: int | None, guarantee_wanted: bool | None) -> bool:
    return bool(guarantee_wanted) and cars_wanted is not None and cars_wanted < MIN_GUARANTEED_CARS


class DecimalStringMixin(BaseModel):
    @field_serializer("budget_amount", "daily_budget_amount", check_fields=False)
    def serialize_decimal(self, value: Decimal | None) -> str | None:
        if value is None:
            return None
        return str(value)


class CampaignCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_request_id: UUID | None = None
    name: str = Field(min_length=1)
    description: str | None = None
    status: CampaignStatus = CampaignStatus.DRAFT
    start_at: datetime | None = None
    end_at: datetime | None = None
    budget_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    daily_budget_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    cars_wanted: CarsWanted | None = None
    guarantee_wanted: bool = Field(
        default=False, description="Guarantee the number of cars and days, at double the price"
    )
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("name")
    @classmethod
    def trim_name(cls, value: str) -> str:
        return normalize_required_text(value)

    @field_validator("description")
    @classmethod
    def trim_description(cls, value: str | None) -> str | None:
        return normalize_optional_text(value)

    @field_validator("currency")
    @classmethod
    def uppercase_currency(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_currency(value)

    @field_validator("start_at", "end_at")
    @classmethod
    def datetimes_must_be_aware(cls, value: datetime | None) -> datetime | None:
        return ensure_timezone_aware(value)

    @model_validator(mode="after")
    def validate_campaign_rules(self) -> "CampaignCreate":
        if (
            self.budget_amount is not None
            and self.daily_budget_amount is not None
            and self.daily_budget_amount > self.budget_amount
        ):
            raise ValueError("Daily budget must not exceed total budget")
        if self.start_at is not None and self.end_at is not None and self.start_at >= self.end_at:
            raise ValueError("The start date must be before the end date")
        if guarantee_needs_more_cars(self.cars_wanted, self.guarantee_wanted):
            raise ValueError("A guarantee needs at least 3 cars")
        return self


class CampaignUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1)
    description: str | None = None
    status: CampaignStatus | None = None
    start_at: datetime | None = None
    end_at: datetime | None = None
    budget_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    daily_budget_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    cars_wanted: CarsWanted | None = None
    guarantee_wanted: bool | None = None
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    metadata: dict[str, Any] | None = None

    @field_validator("name")
    @classmethod
    def trim_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_required_text(value)

    @field_validator("description")
    @classmethod
    def trim_description(cls, value: str | None) -> str | None:
        return normalize_optional_text(value)

    @field_validator("currency")
    @classmethod
    def uppercase_currency(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_currency(value)

    @field_validator("start_at", "end_at")
    @classmethod
    def datetimes_must_be_aware(cls, value: datetime | None) -> datetime | None:
        return ensure_timezone_aware(value)

    @model_validator(mode="after")
    def validate_campaign_rules(self) -> "CampaignUpdate":
        if (
            self.budget_amount is not None
            and self.daily_budget_amount is not None
            and self.daily_budget_amount > self.budget_amount
        ):
            raise ValueError("Daily budget must not exceed total budget")
        if self.start_at is not None and self.end_at is not None and self.start_at >= self.end_at:
            raise ValueError("The start date must be before the end date")
        return self


class CampaignRead(CampaignLifecycleReadMixin, DecimalStringMixin):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    organization_id: UUID
    name: str
    description: str | None
    status: CampaignStatus | Literal["finished"]
    start_at: datetime | None
    end_at: datetime | None
    budget_amount: Decimal | None
    daily_budget_amount: Decimal | None
    cars_wanted: int | None
    guarantee_wanted: bool
    currency: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class AdvertiserCampaignRead(CampaignRead):
    pause_kind: Literal["budget", "operational", "unknown"] | None = None


class CampaignListItemRead(AdvertiserCampaignRead):
    assignment_count: int = Field(ge=0)
    target_zone_count: int = Field(ge=0)
    # Card picture: newest clean image artwork, approved first (REQ-208).
    preview_file_id: UUID | None


class CampaignListResponse(BaseModel):
    items: list[CampaignListItemRead]
    total: int
    limit: int
    offset: int


class AdminCampaignOrganizationSummary(BaseModel):
    id: UUID
    name: str
    currency: str
    status: OrganizationStatus


class AdminCampaignPauseRead(BaseModel):
    kind: str
    reason: str
    pause_id: UUID | None
    resume_allowed: bool
    resume_explanation: str


class AdminCampaignRead(CampaignRead):
    pause: AdminCampaignPauseRead | None = None
    organization: AdminCampaignOrganizationSummary


class AdminCampaignRecordRead(AdminCampaignRead):
    """`GET /admin/campaigns/{id}`: the campaign record, with whether a job offer can be
    made on it now by the offer write's own campaign rule (`offerable_campaign_clause`)."""

    offerable: bool


class CampaignReadinessRead(BaseModel):
    """What matching and starting jobs need, from existing rows."""

    artwork_approved: bool
    pay_terms_published: bool
    funded: bool
    production_started: bool


class CampaignJobCountsRead(BaseModel):
    offered: int = Field(ge=0)
    accepted: int = Field(ge=0)
    active: int = Field(ge=0)
    # Running jobs: Active on a campaign that is Active and not past its end (REQ-359 K3).
    running: int = Field(ge=0)


class AdminCampaignListItemRead(AdminCampaignRead):
    assignment_count: int = Field(ge=0)
    target_zone_count: int = Field(ge=0)
    readiness: CampaignReadinessRead
    job_counts: CampaignJobCountsRead
    # `GET /admin/campaigns/pending-review` only: when the campaign was last
    # submitted for review (the order `oldest_first` uses); null elsewhere.
    submitted_at: datetime | None = None


class AdminCampaignListResponse(BaseModel):
    items: list[AdminCampaignListItemRead]
    total: int
    limit: int
    offset: int


class CampaignReviewReject(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        return normalize_required_text(value)


class AdvertiserCampaignReviewEventRead(BaseModel):
    # Advertisers see no staff user id (D199).
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    prior_status: str
    new_status: CampaignStatus
    rejection_reason: str | None
    reviewed_snapshot: dict[str, Any] | None
    reviewed_snapshot_sha256: str | None
    submission_event_id: UUID | None
    created_at: datetime


class CampaignReviewEventRead(AdvertiserCampaignReviewEventRead):
    actor_user_id: UUID


class AdvertiserCampaignReviewEventListResponse(BaseModel):
    items: list[AdvertiserCampaignReviewEventRead]
    total: int
    limit: int
    offset: int


class CampaignReviewEventListResponse(BaseModel):
    items: list[CampaignReviewEventRead]
    total: int
    limit: int
    offset: int


class CreativeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1)
    creative_type: CreativeType
    placement: CreativePlacement
    stored_file_id: UUID
    width_px: int | None = Field(default=None, gt=0)
    height_px: int | None = Field(default=None, gt=0)
    duration_seconds: int | None = Field(default=None, gt=0)
    status: CreativeStatus = CreativeStatus.DRAFT
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("name")
    @classmethod
    def trim_name(cls, value: str) -> str:
        return normalize_required_text(value)


class CreativeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1)
    creative_type: CreativeType | None = None
    placement: CreativePlacement | None = None
    stored_file_id: UUID | None = None
    width_px: int | None = Field(default=None, gt=0)
    height_px: int | None = Field(default=None, gt=0)
    duration_seconds: int | None = Field(default=None, gt=0)
    status: CreativeStatus | None = None
    metadata: dict[str, Any] | None = None

    @field_validator("name")
    @classmethod
    def trim_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_required_text(value)


class CreativeRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    name: str
    creative_type: CreativeType
    placement: CreativePlacement
    stored_file_id: UUID | None
    asset_source: Literal["managed_file", "legacy_url"]
    scan_status: FileScanStatus | None
    asset_url: str | None
    mime_type: str | None
    width_px: int | None
    height_px: int | None
    duration_seconds: int | None
    checksum: str | None
    status: CreativeStatus
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class CreativeListResponse(BaseModel):
    items: list[CreativeRead]
    total: int
    limit: int
    offset: int


class AdminCreativeRead(CreativeRead):
    # Staff only: advertisers never see a scan number (D227).
    qr_scans: int = Field(ge=0)


class AdminCreativeListResponse(BaseModel):
    items: list[AdminCreativeRead]
    total: int
    limit: int
    offset: int


class CreativeReviewReject(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        return normalize_required_text(value)


class AdvertiserCreativeReviewEventRead(BaseModel):
    # Advertisers see no staff user id (D199).
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    creative_id: UUID
    prior_status: str
    new_status: CreativeStatus
    rejection_reason: str | None
    reviewed_snapshot: dict[str, Any] | None
    reviewed_snapshot_sha256: str | None
    submission_event_id: UUID | None
    created_at: datetime


class CreativeReviewEventRead(AdvertiserCreativeReviewEventRead):
    actor_user_id: UUID


class AdvertiserCreativeReviewEventListResponse(BaseModel):
    items: list[AdvertiserCreativeReviewEventRead]
    total: int
    limit: int
    offset: int


class CreativeReviewEventListResponse(BaseModel):
    items: list[CreativeReviewEventRead]
    total: int
    limit: int
    offset: int


class AdminCreativeReviewItem(BaseModel):
    creative: CreativeRead
    campaign_name: str
    organization: AdminCampaignOrganizationSummary


class AdminCreativeReviewListResponse(BaseModel):
    items: list[AdminCreativeReviewItem]
    total: int
    limit: int
    offset: int
