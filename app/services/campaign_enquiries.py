from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.campaign_enquiry import CampaignEnquiry
from app.schemas.campaign_enquiries import CampaignEnquiryCreate, StaffCampaignEnquiryRead
from app.schemas.organizations import AdminOrganizationCreate
from app.services.admin_authorization import require_active_admin
from app.services.advertiser_invites import create_company_with_invite
from app.services.audit import create_audit_event
from app.services.payout_rule_serialization import database_clock


def enquiry_read(row: CampaignEnquiry) -> StaffCampaignEnquiryRead:
    return StaffCampaignEnquiryRead(
        **{key: getattr(row, key) for key in CampaignEnquiryCreate.model_fields},
        id=row.id,
        created_at=row.created_at,
        organization_id=row.organization_id,
        converted_at=row.converted_at,
        closed_at=row.closed_at,
        status="added" if row.organization_id else "closed" if row.closed_at else "new",
    )


async def save_campaign_enquiry(session: AsyncSession, enquiry: CampaignEnquiryCreate) -> None:
    row = CampaignEnquiry(**enquiry.model_dump())
    session.add(row)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=None,
        action="campaign_enquiry.received",
        entity_type="campaign_enquiry",
        entity_id=str(row.id),
        metadata={},
    )


async def staff_enquiries(
    session, *, actor_user_id, status, q, limit, offset, oldest_first: bool = False
):
    await require_active_admin(session, actor_user_id, capability=Capability.STAFF_READ)
    from app.services.work_sources import enquiry_waiting_clause

    filters: list[ColumnElement[bool]] = [
        {
            "new": enquiry_waiting_clause(),
            "added": CampaignEnquiry.organization_id.is_not(None),
            "closed": CampaignEnquiry.closed_at.is_not(None),
        }[status]
    ]
    if q and q.strip():
        needle = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        filters.append(
            or_(
                *(
                    column.ilike(needle, escape="\\")
                    for column in (
                        CampaignEnquiry.company,
                        CampaignEnquiry.contact_name,
                        CampaignEnquiry.email,
                    )
                )
            )
        )
    total = await session.scalar(select(func.count()).select_from(CampaignEnquiry).where(*filters))
    # Added or closed enquiries by when each was added or closed (the Inbox's
    # Closed list); new ones by when they came in.
    at = CampaignEnquiry.created_at
    order = at.asc() if oldest_first else at.desc()
    if status != "new":
        finished = func.coalesce(CampaignEnquiry.converted_at, CampaignEnquiry.closed_at)
        order = (finished.asc() if oldest_first else finished.desc()).nulls_last()
    rows = await session.scalars(
        select(CampaignEnquiry)
        .where(*filters)
        .order_by(
            order,
            CampaignEnquiry.id.desc(),
        )
        .limit(limit)
        .offset(offset)
    )
    return [enquiry_read(row) for row in rows], int(total or 0)


async def staff_enquiry(
    session,
    *,
    actor_user_id: UUID,
    enquiry_id: UUID,
    lock=False,
    capability: Capability = Capability.STAFF_READ,
):
    await require_active_admin(session, actor_user_id, capability=capability)
    query = select(CampaignEnquiry).where(CampaignEnquiry.id == enquiry_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise AppError("ENQUIRY_NOT_FOUND", "Enquiry was not found", status_code=404)
    return row


async def convert_enquiry(
    session, *, actor_user_id, enquiry_id, settings: Settings, email: str | None = None
):
    """Add the company with its invited login and send the login link, as Add
    company does (REQ-346 round 3 ruling 13). A converted enquiry returns its
    company again; a closed one is refused."""
    row = await staff_enquiry(
        session,
        actor_user_id=actor_user_id,
        enquiry_id=enquiry_id,
        lock=True,
        capability=Capability.ADVERTISERS_MANAGE,
    )
    if row.organization_id is not None:
        return row.organization_id
    if row.closed_at is not None:
        raise AppError("CAMPAIGN_ENQUIRY_CLOSED", "This enquiry was closed", status_code=409)
    try:
        payload = AdminOrganizationCreate(name=row.company, email=email or row.email)
    except ValidationError:
        raise AppError("INVALID_EMAIL", "Enter a valid email address.", status_code=400) from None
    organization = await create_company_with_invite(
        session, payload=payload, actor_user_id=actor_user_id, settings=settings
    )
    converted_at = await database_clock(session)
    organization.billing_email = row.email
    row.organization_id = organization.id
    row.converted_by_user_id = actor_user_id
    row.converted_at = converted_at
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="campaign_enquiry.converted",
        entity_type="campaign_enquiry",
        entity_id=str(row.id),
        metadata={"organization_id": str(organization.id)},
    )
    await session.flush()
    return organization.id


async def login_invite_sent(session, organization_id: UUID) -> bool:
    """Whether the company's login invite was sent (a login link exists); a
    company added while email was not connected has none (W7)."""
    from app.models.contact import PasswordResetToken

    return (
        await session.scalar(
            select(PasswordResetToken.id)
            .where(
                PasswordResetToken.organization_id == organization_id,
                PasswordResetToken.purpose == "advertiser_invite",
            )
            .limit(1)
        )
        is not None
    )


async def close_enquiry(session, *, actor_user_id: UUID, enquiry_id: UUID, reason: str):
    """Customer Service closes an enquiry it will not add (REQ-346 round 3 F12)."""
    row = await staff_enquiry(
        session,
        actor_user_id=actor_user_id,
        enquiry_id=enquiry_id,
        lock=True,
        capability=Capability.ADVERTISERS_MANAGE,
    )
    if row.organization_id is not None:
        raise AppError(
            "CAMPAIGN_ENQUIRY_CONVERTED", "This enquiry was added as a company", status_code=409
        )
    if row.closed_at is not None:
        return row
    text = reason.strip()
    if not 3 <= len(text) <= 500:
        raise AppError(
            "CAMPAIGN_ENQUIRY_REASON_INVALID",
            "Give a reason of 3 to 500 characters",
            status_code=422,
        )
    row.closed_at = await database_clock(session)
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action="admin.campaign_enquiry.closed",
        entity_type="campaign_enquiry",
        entity_id=str(row.id),
        metadata={"reason": text},
    )
    return row
