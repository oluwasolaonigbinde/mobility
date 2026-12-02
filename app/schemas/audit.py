from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel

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
