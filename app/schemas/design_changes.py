from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.billing import QuoteRevisionRead
from app.schemas.campaigns import normalize_required_text

DesignChangeStep = Literal[
    "in_review",
    "to_price",
    "priced",
    "awaiting_payment",
    "paid",
    "changing_cars",
    "finished",
    "closed",
]

DesignCloseBlock = Literal["money_held", "not_credited"]

DesignClosedAs = Literal["sent_back", "withdrawn", "closed_by_terrax"]


class DesignChangeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_request_id: UUID
    replaces_creative_id: UUID
    stored_file_id: UUID
    name: str = Field(min_length=1)

    @field_validator("name")
    @classmethod
    def trim_name(cls, value: str) -> str:
        return normalize_required_text(value)


class DesignChangeClose(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        return normalize_required_text(value)


class DesignChangeRead(BaseModel):
    """A new design as the advertiser follows it: nothing about staff or single cars."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    step: DesignChangeStep
    replaces_creative_id: UUID
    creative_id: UUID
    quotation: QuoteRevisionRead | None = Field(description="The latest price sent, if any")
    created_at: datetime
    printing_started_at: datetime | None
    finished_at: datetime | None
    closed_at: datetime | None
    closed_as: DesignClosedAs | None = Field(
        description="Sent back by the review, withdrawn by the advertiser, or closed by Terrax"
    )
    close_reason: str | None


class DesignChangeList(BaseModel):
    items: list[DesignChangeRead]
    replaceable_creative_ids: list[UUID] = Field(
        description="The designs the advertiser can ask to replace now; empty when it can't ask"
    )


class AdminDesignChangeRead(DesignChangeRead):
    quote_request_id: UUID | None = Field(description="What Finance prices, once approved")
    commercial_terms_id: UUID | None = Field(description="The accepted price, once accepted")
    close_block: DesignCloseBlock | None = Field(
        description="What keeps an accepted request open, in the order Finance clears it: "
        "money is held for it, then its price isn't credited to zero"
    )
    requested_by_user_id: UUID
    printing_started_by_user_id: UUID | None
    finished_by_user_id: UUID | None
    closed_by_user_id: UUID | None
    jobs_left: int = Field(
        description="Open offers and current jobs still on the replaced design; Finish needs none"
    )


class AdminDesignChangeList(BaseModel):
    items: list[AdminDesignChangeRead]
