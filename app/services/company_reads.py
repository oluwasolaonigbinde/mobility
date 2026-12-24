"""Staff reads of advertiser companies: login state and the company record
(REQ-346 round 3). Every figure comes from the clause its queue counts with."""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.billing import CommercialQuoteRequest, CommercialTerms
from app.models.campaign import Campaign
from app.models.complaint import Complaint
from app.models.contact import PasswordResetToken
from app.models.organization import AdvertiserOrganization, OrganizationMembership
from app.models.user import User

CAMPAIGN_STATES = (
    "draft",
    "in_review",
    "approved",
    "active",
    "paused",
    "ended",
    "cancelled",
    "rejected",
)
_STATE_NAMES = {"pending_review": "in_review", "finished": "ended"}


async def company_logins(
    session: AsyncSession, organization_ids: list[UUID]
) -> dict[UUID, dict[str, Any]]:
    """`{status, company_status, email, invite_expires_at}` per company:
    `status` is the login's own state (`company_login_expression`), which the
    record's login actions read; `company_status` is the one status word staff
    see (`company_status_expression`), which the list filter uses."""
    from app.services.work_sources import company_login_expression, company_status_expression

    if not organization_ids:
        return {}
    rows = (
        await session.execute(
            select(
                AdvertiserOrganization.id,
                company_login_expression(),
                company_status_expression(),
            ).where(AdvertiserOrganization.id.in_(organization_ids))
        )
    ).tuples()
    states, words = {}, {}
    for identity, state, word in rows:
        states[identity], words[identity] = state, word
    members = (
        await session.execute(
            select(
                OrganizationMembership.organization_id,
                OrganizationMembership.status,
                User.email,
            )
            .join(User, User.id == OrganizationMembership.user_id)
            .where(
                OrganizationMembership.organization_id.in_(organization_ids),
                OrganizationMembership.status.in_(("active", "invited")),
            )
            .order_by(OrganizationMembership.created_at, OrganizationMembership.user_id)
        )
    ).all()
    expiries = dict(
        (
            await session.execute(
                select(PasswordResetToken.organization_id, func.max(PasswordResetToken.expires_at))
                .where(
                    PasswordResetToken.organization_id.in_(organization_ids),
                    PasswordResetToken.purpose == "advertiser_invite",
                    PasswordResetToken.used_at.is_(None),
                )
                .group_by(PasswordResetToken.organization_id)
            )
        )
        .tuples()
        .all()
    )
    logins: dict[UUID, dict[str, Any]] = {}
    for organization_id in organization_ids:
        state = states.get(organization_id, "none")
        wanted = "active" if state in {"active", "suspended"} else "invited"
        email = next(
            (
                row.email
                for row in members
                if row.organization_id == organization_id and row.status == wanted
            ),
            None,
        )
        expires: datetime | None = (
            expiries.get(organization_id) if state in {"invited", "expired"} else None
        )
        logins[organization_id] = {
            "status": state,
            "company_status": words.get(organization_id, state),
            "email": email if state != "none" else None,
            "invite_expires_at": expires,
        }
    return logins


def login_filter(login: str) -> Any:
    """`needs_invite` is the `invites` source's own clause; any other value is
    a company status word (`company_status_expression`)."""
    from app.services.work_sources import company_status_expression, invite_needed_clause

    if login == "needs_invite":
        return invite_needed_clause()
    return company_status_expression() == login


async def company_record(session: AsyncSession, organization_id: UUID) -> dict[str, Any]:
    from app.services.advertiser_registrations import SELF_REGISTRATION
    from app.services.billing.invoices import outstanding_invoice_totals
    from app.services.billing.quotes import open_quote_request_clause
    from app.services.campaign_lifecycle import campaign_status_expression
    from app.services.finance_reads import refunds_due_rows
    from app.services.work_sources import (
        cancellation_request_clause,
        complaint_needs_reply_clause,
        invite_needed_clause,
        to_fund_clause,
        to_invoice_clause,
    )

    organization = await session.get(AdvertiserOrganization, organization_id)
    if organization is None:
        raise AppError("ORGANIZATION_NOT_FOUND", "Company was not found.", status_code=404)
    registered_online = await session.scalar(
        select(AuditEvent.id)
        .where(
            AuditEvent.entity_type == "advertiser_organization",
            AuditEvent.entity_id == str(organization_id),
            AuditEvent.action == "advertiser_organization.created",
            AuditEvent.event_metadata["source"].as_string() == SELF_REGISTRATION,
        )
        .limit(1)
    )
    state = campaign_status_expression()
    counts = dict(
        (
            await session.execute(
                select(state, func.count())
                .where(Campaign.organization_id == organization_id)
                .group_by(state)
            )
        )
        .tuples()
        .all()
    )
    campaigns = dict.fromkeys(CAMPAIGN_STATES, 0)
    for raw, count in counts.items():
        name = _STATE_NAMES.get(raw, raw)
        if name in campaigns:
            campaigns[name] += int(count)
    open_conversations = int(
        await session.scalar(
            select(func.count())
            .select_from(Complaint)
            .where(
                Complaint.advertiser_organization_id == organization_id,
                Complaint.status != "resolved",
            )
        )
        or 0
    )

    async def holds(model: Any, column: Any, clause: Any) -> bool:
        found = await session.scalar(
            select(model.id).where(column == organization_id, clause).limit(1)
        )
        return found is not None

    queues = [
        source
        for source, held in (
            (
                "to_invoice",
                await holds(CommercialTerms, CommercialTerms.organization_id, to_invoice_clause()),
            ),
            (
                "to_fund",
                await holds(CommercialTerms, CommercialTerms.organization_id, to_fund_clause()),
            ),
            (
                "refunds_due",
                any(
                    row["organization_id"] == organization_id
                    for row in await refunds_due_rows(session)
                ),
            ),
            (
                "quotes",
                await holds(
                    CommercialQuoteRequest,
                    CommercialQuoteRequest.organization_id,
                    open_quote_request_clause(),
                ),
            ),
            (
                "complaints",
                await holds(
                    Complaint, Complaint.advertiser_organization_id, complaint_needs_reply_clause()
                ),
            ),
            (
                "cancellation_requests",
                await holds(
                    Complaint, Complaint.advertiser_organization_id, cancellation_request_clause()
                ),
            ),
            (
                "invites",
                await holds(
                    AdvertiserOrganization, AdvertiserOrganization.id, invite_needed_clause()
                ),
            ),
        )
        if held
    ]
    return {
        "id": organization.id,
        "name": organization.name,
        "status": organization.status,
        "created_at": organization.created_at,
        "joined": "registered_online" if registered_online else "added_by_staff",
        "login": (await company_logins(session, [organization_id]))[organization_id],
        "campaigns": campaigns,
        "owing": (await outstanding_invoice_totals(session, [organization_id]))[organization_id],
        "open_conversations": open_conversations,
        "queues": queues,
    }
