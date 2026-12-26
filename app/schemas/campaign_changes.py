from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.billing import QuotationGuarantee
from app.schemas.campaigns import ensure_timezone_aware


class CampaignChangeReason(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("reason must not be empty")
        return normalized


class CampaignChangeProposal(CampaignChangeReason):
    budget_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    daily_budget_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    start_at: datetime | None = None
    end_at: datetime | None = None

    @field_validator("start_at", "end_at")
    @classmethod
    def aware_datetimes(cls, value: datetime | None) -> datetime | None:
        return ensure_timezone_aware(value)

    @model_validator(mode="after")
    def at_least_one_change(self) -> "CampaignChangeProposal":
        change_fields = {"budget_amount", "daily_budget_amount", "start_at", "end_at"}
        selected = self.model_fields_set.intersection(change_fields)
        if not selected:
            raise ValueError("At least one campaign change is required")
        if any(getattr(self, field) is None for field in selected):
            raise ValueError("Campaign change values cannot be null")
        return self


class CampaignChangePreviewCreate(CampaignChangeProposal):
    pass


class CampaignChangeCreate(CampaignChangeProposal):
    client_request_id: UUID
    source_sha256: str = Field(min_length=64, max_length=64, pattern=r"^[0-9a-f]{64}$")
    preview_sha256: str = Field(min_length=64, max_length=64, pattern=r"^[0-9a-f]{64}$")


class AdvertiserCampaignChangePreviewRead(BaseModel):
    before: dict[str, Any]
    after: dict[str, Any]
    source_sha256: str
    preview_sha256: str
    classifications: list[str]
    currency: str
    outcome: str
    guarantee_after: QuotationGuarantee | None = Field(
        default=None, description="What the accepted guarantee becomes; null when it stays"
    )


class CampaignChangePreviewRead(AdvertiserCampaignChangePreviewRead):
    requested_liability_amount: Decimal
    available_liability_amount: Decimal


class CampaignChangeDecision(CampaignChangeReason):
    pass


class FreeExtensionCreate(CampaignChangeReason):
    client_request_id: UUID
    end_date: date = Field(description="The last Nigeria day the campaign runs")


class AdvertiserCampaignChangeRead(BaseModel):
    # Advertisers see no staff user id (D199).
    campaign_name: str | None = None
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    organization_id: UUID
    client_request_id: UUID
    proposed_changes: dict[str, Any]
    classifications: list[str]
    status: str
    authorization_id: UUID | None
    reviewed_at: datetime | None
    review_reason: str | None
    applied_at: datetime | None
    created_at: datetime
    # The campaign ended or was cancelled while the change still waited: it never applies.
    campaign_ended_first: bool = False


class PriceOwing(BaseModel):
    paid_amount: Decimal
    price_amount: Decimal


class DriverPayNeed(BaseModel):
    """What a later end needs of the campaign's driver pay limit: how much it lacks after
    what is spare, the limit in force (zero without one), and the total that covers it.
    Nothing is spare while the advertiser still owes part of the price, which `owing`
    then gives."""

    short_amount: Decimal
    limit_amount: Decimal
    limit_needed_amount: Decimal
    owing: PriceOwing | None = None


class CampaignChangeRead(AdvertiserCampaignChangeRead):
    requested_by_user_id: UUID
    reviewed_by_user_id: UUID | None
    # The campaign's current dates (the pending list fills them; the proposed
    # ones are in `proposed_changes`).
    campaign_start_at: datetime | None = None
    campaign_end_at: datetime | None = None
    impact_preview: dict[str, Any]
    requested_liability_amount: Decimal
    # The campaign changed after this request: it can never apply, only be rejected.
    out_of_date: bool = False
    # For a change that holds more driver pay; the list of changes to decide leaves it out.
    driver_pay: DriverPayNeed | None = None
    # What the accepted guarantee becomes if it applies; null when it stays, and in that list.
    guarantee_after: QuotationGuarantee | None = None


class AdvertiserCampaignChangeList(BaseModel):
    items: list[AdvertiserCampaignChangeRead]


class CampaignChangeList(BaseModel):
    items: list[CampaignChangeRead]
    total: int | None = None
    limit: int | None = None
    offset: int | None = None
