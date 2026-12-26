from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from app.api.v1.dependencies import (
    AdvertiserUserDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core.staff_access import Capability
from app.models.user import User
from app.schemas.campaign_changes import (
    AdvertiserCampaignChangeList,
    AdvertiserCampaignChangePreviewRead,
    AdvertiserCampaignChangeRead,
    CampaignChangeCreate,
    CampaignChangeDecision,
    CampaignChangeList,
    CampaignChangePreviewCreate,
    CampaignChangePreviewRead,
    CampaignChangeRead,
    FreeExtensionCreate,
)
from app.services.campaign_changes import (
    decide_campaign_change,
    give_free_extension,
    list_advertiser_campaign_changes,
    preview_campaign_change,
    read_campaign_changes,
    request_campaign_change,
    waiting_order,
)

router = APIRouter()


@router.post(
    "/advertiser/campaigns/{campaign_id}/change-preview",
    response_model=AdvertiserCampaignChangePreviewRead,
)
async def advertiser_preview_campaign_change(
    campaign_id: UUID,
    payload: CampaignChangePreviewCreate,
    user: AdvertiserUserDependency,
    session: SessionDependency,
) -> CampaignChangePreviewRead:
    return await preview_campaign_change(
        session, actor_user_id=user.id, campaign_id=campaign_id, payload=payload
    )


@router.post(
    "/advertiser/campaigns/{campaign_id}/change-requests",
    response_model=AdvertiserCampaignChangeRead,
    status_code=201,
)
async def advertiser_request_campaign_change(
    campaign_id: UUID,
    payload: CampaignChangeCreate,
    user: AdvertiserUserDependency,
    session: SessionDependency,
) -> CampaignChangeRead:
    request = await request_campaign_change(
        session, actor_user_id=user.id, campaign_id=campaign_id, payload=payload
    )
    await session.commit()
    return CampaignChangeRead.model_validate(request)


@router.get(
    "/advertiser/campaigns/{campaign_id}/change-requests",
    response_model=AdvertiserCampaignChangeList,
)
async def advertiser_list_campaign_change_requests(
    campaign_id: UUID,
    user: AdvertiserUserDependency,
    session: SessionDependency,
) -> AdvertiserCampaignChangeList:
    return AdvertiserCampaignChangeList(
        items=await list_advertiser_campaign_changes(
            session, actor_user_id=user.id, campaign_id=campaign_id
        )
    )


@router.post(
    "/admin/campaigns/{campaign_id}/free-extension",
    response_model=CampaignChangeRead,
    status_code=201,
    summary="Give free extra time",
    description=(
        "Make up a guarantee's missing car-days with a later end, at no charge. It applies at "
        "once, or waits until Finance raises the driver pay limit."
    ),
)
async def admin_give_free_extension(
    campaign_id: UUID,
    payload: FreeExtensionCreate,
    user: Annotated[User, staff(Capability.CAMPAIGNS_OPERATE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> CampaignChangeRead:
    request = await give_free_extension(
        session,
        actor_user_id=user.id,
        campaign_id=campaign_id,
        payload=payload,
        settings=settings,
    )
    await session.commit()
    return CampaignChangeRead.model_validate(request)


@router.get("/admin/campaign-change-requests/pending", response_model=CampaignChangeList)
async def admin_list_pending_campaign_change_requests(
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    status: str | None = Query(default=None, pattern="^(pending_admin|pending_funding)$"),
    campaign_id: UUID | None = None,
) -> CampaignChangeList:
    from sqlalchemy import func, or_, select

    from app.models.campaign_change import CampaignChangeRequest
    from app.services.work_sources import changes_funding_clause, changes_waiting_clause

    # The `changes` and `changes_funding` work predicates: open campaigns only.
    waiting = {
        "pending_admin": changes_waiting_clause(),
        "pending_funding": changes_funding_clause(),
    }
    query = select(CampaignChangeRequest)
    if campaign_id is not None:
        query = query.where(CampaignChangeRequest.campaign_id == campaign_id)
    if status is not None:
        query = query.where(waiting[status])
    elif campaign_id is not None:
        # The campaign's own page also shows the ones its end left behind.
        query = query.where(CampaignChangeRequest.status.in_(waiting))
    else:
        query = query.where(or_(*waiting.values()))
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    items = list(
        (
            await session.scalars(
                # Within one campaign, the order funding tries them in. Across campaigns,
                # the oldest wait first: funding waits from the approval.
                query.order_by(
                    *(
                        waiting_order()
                        if campaign_id is not None
                        else (
                            func.coalesce(
                                CampaignChangeRequest.reviewed_at, CampaignChangeRequest.created_at
                            )
                            if status == "pending_funding"
                            else CampaignChangeRequest.created_at,
                            CampaignChangeRequest.id,
                        )
                    )
                )
                .limit(limit)
                .offset(offset)
            )
        ).all()
    )
    return CampaignChangeList(
        items=await read_campaign_changes(session, items, effects=status != "pending_admin"),
        total=total,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/admin/campaign-change-requests/{request_id}/approve",
    response_model=CampaignChangeRead,
)
async def admin_approve_campaign_change_request(
    request_id: UUID,
    payload: CampaignChangeDecision,
    user: Annotated[User, staff(Capability.CAMPAIGNS_OPERATE)],
    session: SessionDependency,
) -> CampaignChangeRead:
    request = await decide_campaign_change(
        session,
        actor_user_id=user.id,
        request_id=request_id,
        approve=True,
        reason=payload.reason,
    )
    await session.commit()
    return CampaignChangeRead.model_validate(request)


@router.post(
    "/admin/campaign-change-requests/{request_id}/reject",
    response_model=CampaignChangeRead,
)
async def admin_reject_campaign_change_request(
    request_id: UUID,
    payload: CampaignChangeDecision,
    user: Annotated[User, staff(Capability.CAMPAIGNS_OPERATE)],
    session: SessionDependency,
) -> CampaignChangeRead:
    request = await decide_campaign_change(
        session,
        actor_user_id=user.id,
        request_id=request_id,
        approve=False,
        reason=payload.reason,
    )
    await session.commit()
    return CampaignChangeRead.model_validate(request)
