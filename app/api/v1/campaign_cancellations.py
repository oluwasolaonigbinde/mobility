from typing import Annotated
from uuid import UUID

from fastapi import APIRouter

from app.api.v1.dependencies import SessionDependency, staff
from app.core.staff_access import Capability
from app.models.user import User
from app.schemas.campaign_cancellations import (
    CampaignCancellationCreate,
    CampaignCancellationRead,
)
from app.services.campaign_cancellations import request_campaign_cancellation

router = APIRouter(tags=["Campaign cancellation"])


@router.post(
    "/admin/campaigns/{campaign_id}/cancel",
    response_model=CampaignCancellationRead,
    status_code=201,
)
async def admin_cancel_campaign(
    campaign_id: UUID,
    payload: CampaignCancellationCreate,
    user: Annotated[User, staff(Capability.CAMPAIGNS_CANCEL)],
    session: SessionDependency,
) -> CampaignCancellationRead:
    result = await request_campaign_cancellation(
        session,
        actor_user_id=user.id,
        actor_session_version=user.session_version,
        campaign_id=campaign_id,
        payload=payload,
    )
    await session.commit()
    return CampaignCancellationRead.model_validate(result)
