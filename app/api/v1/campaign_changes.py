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
    request_campaign_change,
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
    from app.services.admin_worklist_reads import staff_names
    from app.services.work_sources import changes_funding_clause, changes_waiting_clause

    # The `changes` and `changes_funding` work predicates: open campaigns only.
    query = select(CampaignChangeRequest).where(
        changes_waiting_clause()
        if status == "pending_admin"
        else changes_funding_clause()
        if status == "pending_funding"
        else or_(changes_waiting_clause(), changes_funding_clause())
    )
    if campaign_id is not None:
        query = query.where(CampaignChangeRequest.campaign_id == campaign_id)
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    items = list(
        (
            await session.scalars(
                # Oldest wait first: funding waits from the approval, the rest from the request.
                query.order_by(
                    func.coalesce(
                        CampaignChangeRequest.reviewed_at, CampaignChangeRequest.created_at
                    )
                    if status == "pending_funding"
                    else CampaignChangeRequest.created_at,
                    CampaignChangeRequest.id,
                )
                .limit(limit)
                .offset(offset)
            )
        ).all()
    )
    _, names = await staff_names(session, set(), {row.campaign_id for row in items})
    from app.models.campaign import Campaign

    dates = {
        row.id: (row.start_at, row.end_at)
        for row in await session.execute(
            select(Campaign.id, Campaign.start_at, Campaign.end_at).where(
                Campaign.id.in_({item.campaign_id for item in items})
            )
        )
    }
    return CampaignChangeList(
        items=[
            CampaignChangeRead.model_validate(item).model_copy(
                update={
                    "campaign_name": names.get(item.campaign_id),
                    "campaign_start_at": dates[item.campaign_id][0],
                    "campaign_end_at": dates[item.campaign_id][1],
                }
            )
            for item in items
        ],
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
