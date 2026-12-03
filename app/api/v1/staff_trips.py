"""Staff trip lists (REQ-346 round 2): the trips the tracking alert opens."""

from typing import Annotated, Literal

from fastapi import APIRouter, Query

from app.api.v1.dependencies import SessionDependency, SettingsDependency, staff
from app.core import clock
from app.core.staff_access import Capability
from app.models.user import User
from app.schemas.trips import AdminTripAttentionListRead
from app.services.business_health import list_trips_not_reporting

router = APIRouter(prefix="/admin/trips", tags=["Admin Trips"])


@router.get("", response_model=AdminTripAttentionListRead, summary="List trips needing attention")
async def admin_list_attention_trips(
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    settings: SettingsDependency,
    attention: Literal["not_reporting"],
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AdminTripAttentionListRead:
    items, total = await list_trips_not_reporting(
        session, now=clock.now(), settings=settings, limit=limit, offset=offset
    )
    return AdminTripAttentionListRead.model_validate(
        {"items": items, "total": total, "limit": limit, "offset": offset}
    )
