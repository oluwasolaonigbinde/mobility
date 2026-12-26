from typing import Annotated
from uuid import UUID

from fastapi import APIRouter

from app.api.v1.dependencies import (
    AdvertiserUserDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core.staff_access import Capability
from app.models.user import User
from app.schemas.campaign_guarantees import CampaignGuaranteeRead, StaffCampaignGuaranteeRead
from app.services.campaign_guarantees import advertiser_guarantee, staff_guarantee

router = APIRouter()


@router.get(
    "/advertiser/campaigns/{campaign_id}/guarantee",
    response_model=CampaignGuaranteeRead,
    summary="Read the campaign's guaranteed car-days",
)
async def advertiser_get_guarantee(
    campaign_id: UUID,
    user: AdvertiserUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> CampaignGuaranteeRead:
    return await advertiser_guarantee(
        session, user_id=user.id, campaign_id=campaign_id, settings=settings
    )


@router.get(
    "/admin/campaigns/{campaign_id}/guarantee",
    response_model=StaffCampaignGuaranteeRead,
    summary="Read a campaign's guaranteed and delivered car-days",
)
async def admin_get_guarantee(
    campaign_id: UUID,
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> StaffCampaignGuaranteeRead:
    return await staff_guarantee(session, campaign_id=campaign_id, settings=settings)
