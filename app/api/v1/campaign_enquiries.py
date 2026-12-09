import json
from collections.abc import AsyncIterator
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import ValidationError

from app.api.v1.dependencies import SessionDependency, SettingsDependency, staff
from app.core.campaign_enquiry_rate_limit import EnquiryRateLimiter, open_submit_limiter
from app.core.errors import AppError
from app.core.rate_limit import login_client_ip
from app.core.staff_access import Capability
from app.models.user import User
from app.schemas.campaign_enquiries import (
    CampaignEnquiryClose,
    CampaignEnquiryConversion,
    CampaignEnquiryConverted,
    CampaignEnquiryCreate,
    CampaignEnquiryRead,
    StaffCampaignEnquiryList,
    StaffCampaignEnquiryRead,
)
from app.services.campaign_enquiries import (
    close_enquiry,
    convert_enquiry,
    enquiry_read,
    login_invite_sent,
    save_campaign_enquiry,
    staff_enquiries,
    staff_enquiry,
)

router = APIRouter(tags=["Campaign enquiries"])
MAX_BODY_BYTES = 8192


async def get_enquiry_limiter(settings: SettingsDependency) -> AsyncIterator[EnquiryRateLimiter]:
    async with open_submit_limiter(settings) as limiter:
        yield limiter


async def read_enquiry(request: Request) -> CampaignEnquiryCreate:
    if request.headers.get("content-type", "").split(";", 1)[0].strip() != "application/json":
        raise AppError("unsupported_media_type", "Use JSON for this request.", status_code=415)
    chunks = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise AppError("request_too_large", "Enquiry is too large.", status_code=413)
        chunks.append(chunk)
    try:
        return CampaignEnquiryCreate.model_validate(json.loads(b"".join(chunks)))
    except (ValidationError, ValueError, UnicodeError, RecursionError):
        raise AppError("validation_error", "Check your enquiry details.", status_code=422) from None


@router.post(
    "/campaign-enquiries",
    response_model=CampaignEnquiryRead,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": CampaignEnquiryCreate.model_json_schema()}},
        }
    },
)
async def submit_campaign_enquiry(
    request: Request,
    settings: SettingsDependency,
    limiter: Annotated[EnquiryRateLimiter, Depends(get_enquiry_limiter)],
    session: SessionDependency,
) -> CampaignEnquiryRead:
    enquiry = await read_enquiry(request)
    decision = await limiter.reserve(login_client_ip(request, settings))
    if not decision.storage_available:
        raise AppError(
            "campaign_enquiry_unavailable", "Please contact Terrax by email.", status_code=503
        )
    if not decision.allowed:
        raise AppError(
            "campaign_enquiry_rate_limited",
            "Please wait before sending another enquiry.",
            status_code=429,
            headers={"Retry-After": str(decision.retry_after_seconds)},
        )
    await save_campaign_enquiry(session, enquiry)
    await session.commit()
    return CampaignEnquiryRead()


@router.get("/admin/campaign-enquiries", response_model=StaffCampaignEnquiryList)
async def list_staff_enquiries(
    user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    status: Literal["new", "added", "closed"] = "new",
    q: str | None = Query(default=None, max_length=128),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    oldest_first: bool = False,
) -> StaffCampaignEnquiryList:
    items, total = await staff_enquiries(
        session,
        actor_user_id=user.id,
        status=status,
        q=q,
        limit=limit,
        offset=offset,
        oldest_first=oldest_first,
    )
    return StaffCampaignEnquiryList(items=items, total=total, limit=limit, offset=offset)


@router.get("/admin/campaign-enquiries/{enquiry_id}", response_model=StaffCampaignEnquiryRead)
async def read_staff_enquiry(
    enquiry_id: UUID,
    user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
):
    return enquiry_read(await staff_enquiry(session, actor_user_id=user.id, enquiry_id=enquiry_id))


@router.post(
    "/admin/campaign-enquiries/{enquiry_id}/create-advertiser",
    response_model=CampaignEnquiryConverted,
)
async def convert_staff_enquiry(
    enquiry_id: UUID,
    payload: CampaignEnquiryConversion,
    user: Annotated[User, staff(Capability.ADVERTISERS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> CampaignEnquiryConverted:
    organization_id = await convert_enquiry(
        session,
        actor_user_id=user.id,
        enquiry_id=enquiry_id,
        settings=settings,
        email=payload.email,
    )
    sent = await login_invite_sent(session, organization_id)
    await session.commit()
    return CampaignEnquiryConverted(organization_id=organization_id, login_invite_sent=sent)


@router.post(
    "/admin/campaign-enquiries/{enquiry_id}/close", response_model=StaffCampaignEnquiryRead
)
async def close_staff_enquiry(
    enquiry_id: UUID,
    payload: CampaignEnquiryClose,
    user: Annotated[User, staff(Capability.ADVERTISERS_MANAGE)],
    session: SessionDependency,
) -> StaffCampaignEnquiryRead:
    row = await close_enquiry(
        session, actor_user_id=user.id, enquiry_id=enquiry_id, reason=payload.reason
    )
    await session.commit()
    return enquiry_read(row)
