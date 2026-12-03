from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.campaign_assignment import CampaignAssignmentStatus
from app.schemas.campaign_assignments import DriverActiveCampaignAssignment


class BadgeSource(BaseModel):
    id: str
    count: int
    oldest_at: datetime | None = Field(
        description="When the oldest waiting record entered its waiting state"
    )


class AdminBadgeSummary(BaseModel):
    """Waiting work for the caller's departments only (Super Admin: all)."""

    total: int = Field(ge=0)
    source_counts: dict[str, int]
    sources: list[BadgeSource]


class DriverCurrentJob(DriverActiveCampaignAssignment):
    counts: dict[CampaignAssignmentStatus | Literal["finished"], int]
