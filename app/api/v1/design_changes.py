from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, status

from app.api.v1.dependencies import AdvertiserUserDependency, SessionDependency, staff
from app.core.staff_access import Capability
from app.models.user import User
from app.schemas.design_changes import (
    AdminDesignChangeList,
    AdminDesignChangeRead,
    DesignChangeClose,
    DesignChangeCreate,
    DesignChangeList,
    DesignChangeRead,
)
from app.services import design_changes

router = APIRouter(tags=["Design Changes"])
OperationsDependency = Annotated[User, staff(Capability.CAMPAIGNS_OPERATE)]


@router.post(
    "/advertiser/campaigns/{campaign_id}/design-changes",
    response_model=DesignChangeRead,
    status_code=status.HTTP_201_CREATED,
    summary="Ask for a new design on a running campaign",
)
async def advertiser_request_design_change(
    campaign_id: UUID,
    payload: DesignChangeCreate,
    current_user: AdvertiserUserDependency,
    session: SessionDependency,
) -> DesignChangeRead:
    change = await design_changes.request_design_change(
        session, user_id=current_user.id, campaign_id=campaign_id, payload=payload
    )
    await session.commit()
    return DesignChangeRead.model_validate(
        await design_changes.design_change_facts(session, change)
    )


@router.get(
    "/advertiser/campaigns/{campaign_id}/design-changes",
    response_model=DesignChangeList,
    summary="List a campaign's new designs and the designs that can be replaced now",
)
async def advertiser_list_design_changes(
    campaign_id: UUID, current_user: AdvertiserUserDependency, session: SessionDependency
) -> DesignChangeList:
    changes, replaceable = await design_changes.advertiser_design_changes(
        session, user_id=current_user.id, campaign_id=campaign_id
    )
    return DesignChangeList(
        items=[DesignChangeRead.model_validate(change) for change in changes],
        replaceable_creative_ids=replaceable,
    )


@router.post(
    "/advertiser/design-changes/{change_id}/withdraw",
    response_model=DesignChangeRead,
    summary="Withdraw a new design before its price is accepted",
)
async def advertiser_withdraw_design_change(
    change_id: UUID, current_user: AdvertiserUserDependency, session: SessionDependency
) -> DesignChangeRead:
    change = await design_changes.withdraw_design_change(
        session, user_id=current_user.id, change_id=change_id
    )
    await session.commit()
    return DesignChangeRead.model_validate(
        await design_changes.design_change_facts(session, change)
    )


@router.get(
    "/admin/campaigns/{campaign_id}/design-changes",
    response_model=AdminDesignChangeList,
    summary="List a campaign's new designs",
)
async def admin_list_design_changes(
    campaign_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> AdminDesignChangeList:
    del current_user
    return AdminDesignChangeList.model_validate(
        {"items": await design_changes.admin_design_changes(session, campaign_id)}
    )


@router.post(
    "/admin/design-changes/{change_id}/close",
    response_model=AdminDesignChangeRead,
    summary="Close a request for a new design",
)
async def admin_close_design_change(
    change_id: UUID,
    payload: DesignChangeClose,
    current_user: OperationsDependency,
    session: SessionDependency,
) -> AdminDesignChangeRead:
    change = await design_changes.close_design_change(
        session, actor_user_id=current_user.id, change_id=change_id, reason=payload.reason
    )
    await session.commit()
    return AdminDesignChangeRead.model_validate(
        await design_changes.design_change_facts(session, change)
    )


@router.post(
    "/admin/design-changes/{change_id}/start-printing",
    response_model=AdminDesignChangeRead,
    summary="Start printing a new design that is paid in full",
)
async def admin_start_design_printing(
    change_id: UUID, current_user: OperationsDependency, session: SessionDependency
) -> AdminDesignChangeRead:
    change = await design_changes.start_design_printing(
        session, actor_user_id=current_user.id, change_id=change_id
    )
    await session.commit()
    return AdminDesignChangeRead.model_validate(
        await design_changes.design_change_facts(session, change)
    )


@router.post(
    "/admin/design-changes/{change_id}/finish",
    response_model=AdminDesignChangeRead,
    summary="Finish a design change once no car or offer is left on the replaced design",
)
async def admin_finish_design_change(
    change_id: UUID, current_user: OperationsDependency, session: SessionDependency
) -> AdminDesignChangeRead:
    change = await design_changes.finish_design_change(
        session, actor_user_id=current_user.id, change_id=change_id
    )
    await session.commit()
    return AdminDesignChangeRead.model_validate(
        await design_changes.design_change_facts(session, change)
    )
