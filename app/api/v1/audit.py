from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from app.api.v1.dependencies import SessionDependency, staff
from app.core.staff_access import Capability, StaffDepartment
from app.models.user import User
from app.schemas.audit import (
    AuditEventListResponse,
    AuditEventRead,
    RecordActivityActor,
    RecordActivityCampaign,
    RecordActivityDetails,
    RecordActivityListResponse,
    RecordActivityRead,
)
from app.services.audit import list_audit_events
from app.services.record_activity import RecordType, list_record_activity

router = APIRouter(prefix="/admin/audit-events", tags=["Admin Audit"])


@router.get("", response_model=AuditEventListResponse, summary="List audit events")
async def admin_list_audit_events(
    current_user: Annotated[User, staff(Capability.AUDIT_READ_ALL)],
    session: SessionDependency,
    action: str | None = None,
    entity_type: str | None = None,
    entity_id: str | None = None,
    actor_user_id: UUID | None = None,
    campaign_id: UUID | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    department: StaffDepartment | None = None,
) -> AuditEventListResponse:
    del current_user
    rows, total = await list_audit_events(
        session,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        actor_user_id=actor_user_id,
        campaign_id=campaign_id,
        created_from=created_from,
        created_to=created_to,
        limit=limit,
        offset=offset,
        department=department.value if department is not None else None,
    )
    return AuditEventListResponse(
        items=[
            AuditEventRead(
                id=event.id,
                actor_user_id=event.actor_user_id,
                actor_email=email,
                actor_name=name,
                action=event.action,
                entity_type=event.entity_type,
                entity_id=event.entity_id,
                metadata=event.event_metadata,
                created_at=event.created_at,
                actor_departments=(
                    None
                    if event.actor_departments is None
                    else [StaffDepartment(value) for value in event.actor_departments]
                ),
            )
            for event, email, name in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


activity_router = APIRouter(prefix="/admin/activity", tags=["Admin Audit"])


@activity_router.get(
    "", response_model=RecordActivityListResponse, summary="List one record's activity"
)
async def admin_list_record_activity(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    record_type: RecordType,
    record_id: UUID,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> RecordActivityListResponse:
    # REQ-346 round 2 (R1): every department reads a driver's, campaign's or
    # company's typed activity; the full log above stays Super Admin only.
    del current_user
    rows, total = await list_record_activity(
        session, record_type=record_type, record_id=record_id, limit=limit, offset=offset
    )
    return RecordActivityListResponse(
        items=[
            RecordActivityRead(
                id=row.id,
                occurred_at=row.occurred_at,
                action=row.action,
                actor=RecordActivityActor(kind=row.actor_kind, name=row.actor_name),
                details=RecordActivityDetails(**row.details),
                campaign=RecordActivityCampaign(**row.campaign) if row.campaign else None,
            )
            for row in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )
