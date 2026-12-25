from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.core.staff_access import StaffDepartment


class AuditEventRead(BaseModel):
    id: UUID
    actor_user_id: UUID | None
    actor_email: str | None
    actor_name: str | None
    action: str
    entity_type: str
    entity_id: str | None
    metadata: dict[str, Any]
    created_at: datetime
    # REQ-346: the actor's staff departments when the event was written.
    actor_departments: list[StaffDepartment] | None = None


class AuditEventListResponse(BaseModel):
    items: list[AuditEventRead]
    total: int
    limit: int
    offset: int


class RecordActivityActor(BaseModel):
    kind: Literal["staff", "driver", "advertiser", "fleet", "system"]
    name: str | None


class RecordActivityDetails(BaseModel):
    """Typed fields from the record activity allowlist; never free text."""

    status_before: str | None = None
    status_after: str | None = None
    reason_code: str | None = None
    decision: str | None = None
    document_count: int | None = None
    valid_until: datetime | None = None


class RecordActivityCampaign(BaseModel):
    id: UUID
    name: str


class RecordActivityRead(BaseModel):
    id: UUID
    occurred_at: datetime
    action: str
    actor: RecordActivityActor
    details: RecordActivityDetails
    campaign: RecordActivityCampaign | None = Field(
        default=None, description="The campaign the event is about, from the audited record"
    )


class RecordActivityListResponse(BaseModel):
    items: list[RecordActivityRead]
    total: int
    limit: int
    offset: int
