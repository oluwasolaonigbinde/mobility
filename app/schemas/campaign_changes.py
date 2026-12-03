from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.campaigns import ensure_timezone_aware


class CampaignChangeProposal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    budget_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    daily_budget_amount: Decimal | None = Field(default=None, ge=Decimal("0"))
    start_at: datetime | None = None
    end_at: datetime | None = None
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("start_at", "end_at")
    @classmethod
    def aware_datetimes(cls, value: datetime | None) -> datetime | None:
        return ensure_timezone_aware(value)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("reason must not be empty")
        return normalized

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


class CampaignChangePreviewRead(AdvertiserCampaignChangePreviewRead):
    requested_liability_amount: Decimal
    available_liability_amount: Decimal


class CampaignChangeDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("reason must not be empty")
        return normalized


class AdvertiserCampaignChangeRead(BaseModel):
    campaign_name: str | None = None
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    organization_id: UUID
    requested_by_user_id: UUID
    client_request_id: UUID
    proposed_changes: dict[str, Any]
    classifications: list[str]
    status: str
    authorization_id: UUID | None
    reviewed_by_user_id: UUID | None
    reviewed_at: datetime | None
    review_reason: str | None
    applied_at: datetime | None
    created_at: datetime


class CampaignChangeRead(AdvertiserCampaignChangeRead):
    # The campaign's current dates (the pending list fills them; the proposed
    # ones are in `proposed_changes`).
    campaign_start_at: datetime | None = None
    campaign_end_at: datetime | None = None
    impact_preview: dict[str, Any]
    requested_liability_amount: Decimal
    reserved_liability_amount: Decimal | None


class AdvertiserCampaignChangeList(BaseModel):
    items: list[AdvertiserCampaignChangeRead]


class CampaignChangeList(BaseModel):
    items: list[CampaignChangeRead]
    total: int | None = None
    limit: int | None = None
    offset: int | None = None


class CampaignChangeRevisionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    request_id: UUID
    revision_number: int
    effective_from: datetime
    snapshot: dict[str, Any]
    snapshot_sha256: str
    applied_by_user_id: UUID
    created_at: datetime
