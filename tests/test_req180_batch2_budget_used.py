"""REQ-193/194 and D103/D104 edge cases: booked amount, cancellation requests, staff cancel."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

from conftest import auth_headers, create_test_campaign, create_test_organization, create_test_user
from sqlalchemy import func, select, update
from test_budget_enforcement_w2_01e import (
    HALF_QUOTE,
    accepted_terms,
    correct,
    fund,
    in_production,
    raised_budget_in_production,
)

from app.models.billing import (
    BudgetCampaignTransition,
    PaymentReceipt,
    ReceiptAllocation,
    ReceiptReversalKind,
)
from app.models.complaint import Complaint, ComplaintReferenceType
from app.models.notification import Notification
from app.models.organization import AdvertiserOrganization, OrganizationMembership
from app.models.user import User, UserRole
from app.schemas.campaign_cancellations import CampaignCancellationCreate
from app.schemas.complaints import ComplaintCategory
from app.services import complaints
from app.services.billing import budget
from app.services.billing.receipts import reverse_payment_receipt
from app.services.campaign_cancellations import request_campaign_cancellation

BUDGET_NOTICE_TYPES = ("budget_alert", "budget_urgent_alert", "campaign_budget_paused")


def _actors(maker, tag, *, status="active", budget_amount="1000.00", currency="NGN"):
    admin = create_test_user(maker, email=f"{tag}-admin@example.com")
    owner = create_test_user(maker, email=f"{tag}-owner@example.com", role=UserRole.ADVERTISER)
    organization, _ = create_test_organization(maker, owner_user_id=owner.id)
    campaign = create_test_campaign(
        maker,
        organization_id=organization.id,
        created_by_user_id=owner.id,
        campaign_status=status,
        budget_amount=budget_amount,
        currency=currency,
    )
    return admin, owner, organization, campaign


def _detail(client, headers, campaign):
    response = client.get(f"/api/v1/advertiser/campaigns/{campaign.id}", headers=headers)
    assert response.status_code == 200, response.text
    assert "budget_used" not in response.json()
    return response.json()


async def _staff_cancel(session, *, admin, campaign, reason="Advertiser asked Terrax to stop"):
    return await request_campaign_cancellation(
        session,
        actor_user_id=admin.id,
        actor_session_version=admin.session_version,
        campaign_id=campaign.id,
        payload=CampaignCancellationCreate(client_request_id=uuid4(), reason=reason),
    )


def test_budget_used_is_absent_from_every_advertiser_response(db_client, db_sessionmaker, settings):
    admin, owner, organization, funded = _actors(db_sessionmaker, "used-read")
    usd = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=owner.id,
        budget_amount="500.00",
        currency="USD",
        name="Dollar draft",
    )
    produced = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=owner.id,
        campaign_status="active",
        budget_amount="1000.00",
        daily_budget_amount="50.00",
        name="In production",
    )
    stranger = create_test_user(
        db_sessionmaker, email="used-read-stranger@example.com", role=UserRole.ADVERTISER
    )
    create_test_organization(db_sessionmaker, owner_user_id=stranger.id)
    headers = auth_headers(db_client, owner.email)

    empty = _detail(db_client, headers, funded)
    assert empty["budget_amount"] == "1000.00"
    assert empty["currency"] == "NGN"

    async def book():
        async with db_sessionmaker() as session:
            terms = await accepted_terms(
                session, campaign=funded, admin=admin, owner=owner, line_items=HALF_QUOTE
            )
            await fund(
                session,
                terms=terms,
                organization=organization,
                admin=admin,
                reference="USED-DEPOSIT",
                amount="250.00",
            )
            produced_terms = await accepted_terms(
                session,
                campaign=produced,
                admin=admin,
                owner=owner,
                line_items=HALF_QUOTE,
                quote_reference="USED-Q2",
            )
            invoice = await in_production(
                session,
                campaign=produced,
                terms=produced_terms,
                organization=organization,
                admin=admin,
                owner=owner,
                settings=settings,
            )
            # An extra charge takes the booked amount above the budget.
            await correct(
                session, invoice=invoice, admin=admin, reference="USED-X", amount="600.00"
            )
            evaluation = await budget.enforce_campaign_budget(session, campaign_id=produced.id)
            locked = [
                await budget._campaign_billing_spend(session, campaign_id=row.id)
                for row in (funded, produced)
            ]
            await session.commit()
            return evaluation, locked

    evaluation, locked = asyncio.run(book())
    assert locked[0][0] == Decimal("250.00")
    assert locked[1][0] == evaluation.billing_spend_amount == Decimal("1100.00")
    assert _detail(db_client, headers, funded)["budget_amount"] == "1000.00"
    assert _detail(db_client, headers, produced)["pause_kind"] == "budget"
    listing = db_client.get("/api/v1/advertiser/campaigns", headers=headers).json()["items"]
    assert all("budget_used" not in item and "pause_kind" in item for item in listing)
    patched = db_client.patch(
        f"/api/v1/advertiser/campaigns/{usd.id}", headers=headers, json={"name": "Dollar plan"}
    )
    assert patched.status_code == 200 and "budget_used" not in patched.json()
    created = db_client.post(
        "/api/v1/advertiser/campaigns", headers=headers, json={"name": "No budget yet"}
    )
    assert created.status_code == 201 and "budget_used" not in created.json()
    foreign = db_client.get(
        f"/api/v1/advertiser/campaigns/{funded.id}", headers=auth_headers(db_client, stranger.email)
    )
    assert foreign.status_code == 404


def test_cancelled_campaigns_keep_a_truthful_booked_amount_and_no_repeat_notices(
    db_client, db_sessionmaker, settings
):
    admin, owner, organization, running = _actors(db_sessionmaker, "used-cancel")
    early = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=owner.id,
        campaign_status="active",
        budget_amount="500.00",
        name="Cancelled before production",
    )
    headers = auth_headers(db_client, owner.email)

    async def exercise():
        async with db_sessionmaker() as session:
            _terms, invoice = await raised_budget_in_production(
                session,
                campaign=running,
                admin=admin,
                owner=owner,
                organization=organization,
                settings=settings,
            )
            await correct(session, invoice=invoice, admin=admin, reference="CXL-X", amount="350.00")
            alert = await budget.enforce_campaign_budget(session, campaign_id=running.id)
            assert alert.state == "alert_threshold"
            notices = await session.scalar(
                select(func.count())
                .select_from(Notification)
                .where(Notification.type_key.in_(BUDGET_NOTICE_TYPES))
            )
            await _staff_cancel(session, admin=admin, campaign=running)
            # The sweep works in its own transactions: save the set-up first.
            await session.commit()
            for _ in range(2):
                await budget.sweep_campaign_budgets(db_sessionmaker)
            assert (
                await session.scalar(
                    select(func.count())
                    .select_from(Notification)
                    .where(Notification.type_key.in_(BUDGET_NOTICE_TYPES))
                )
                == notices
            )
            assert (
                await session.scalar(select(func.count()).select_from(BudgetCampaignTransition))
                == 0
            )
            settled = (await budget._campaign_billing_spend(session, campaign_id=running.id))[0]

            early_terms = await accepted_terms(
                session,
                campaign=early,
                admin=admin,
                owner=owner,
                line_items=HALF_QUOTE,
                quote_reference="CXL-Q2",
            )
            await fund(
                session,
                terms=early_terms,
                organization=organization,
                admin=admin,
                reference="CXL-EARLY",
                amount="500.00",
            )
            cancellation = await _staff_cancel(session, admin=admin, campaign=early)
            assert cancellation.disposition == "cash_refund_due"
            receipt = await session.scalar(
                select(PaymentReceipt)
                .join(ReceiptAllocation, ReceiptAllocation.receipt_id == PaymentReceipt.id)
                .where(ReceiptAllocation.commercial_terms_id == early_terms.id)
            )
            await reverse_payment_receipt(
                session,
                receipt_id=receipt.id,
                actor_user_id=admin.id,
                kind=ReceiptReversalKind.REFUND,
                reason="refund",
            )
            await session.commit()
            return settled

    settled = asyncio.run(exercise())
    assert settled == Decimal("850.00")
    assert _detail(db_client, headers, running)["status"] == "cancelled"
    assert _detail(db_client, headers, early)["status"] == "cancelled"
    # Staff cannot cancel a campaign that already ended.
    completed = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=owner.id,
        campaign_status="active",
        start_at=datetime.now(UTC) - timedelta(days=2),
        end_at=datetime.now(UTC) - timedelta(days=1),
        budget_amount="100.00",
        name="Already finished",
    )
    refused = db_client.post(
        f"/api/v1/admin/campaigns/{completed.id}/cancel",
        headers=auth_headers(db_client, admin.email),
        json={"client_request_id": str(uuid4()), "reason": "Too late"},
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "CAMPAIGN_FINISHED"


def test_pending_cancellation_read_is_tenant_scoped_and_survives_the_list_limit(
    db_client, db_sessionmaker
):
    _, owner, _, campaign = _actors(db_sessionmaker, "pending-read")
    _, stranger, _, other_campaign = _actors(db_sessionmaker, "pending-other")

    async def raise_many():
        async with db_sessionmaker() as session:
            user = await session.get(User, owner.id)
            complaint_owner = await complaints.advertiser_owner(session, user)
            request = await complaints.raise_complaint(
                session,
                owner=complaint_owner,
                category=ComplaintCategory.CAMPAIGN_CANCELLATION,
                message="Please cancel this campaign.",
                reference_type=ComplaintReferenceType.CAMPAIGN,
                reference_id=campaign.id,
                client_request_id=uuid4(),
            )
            for index in range(complaints.COMPLAINANT_LIST_LIMIT):
                await complaints.raise_complaint(
                    session,
                    owner=complaint_owner,
                    category=ComplaintCategory.OTHER,
                    message=f"Question {index}",
                    reference_type=None,
                    reference_id=None,
                    client_request_id=uuid4(),
                )
            # The request is older than the 100 most recent threads.
            await session.execute(
                update(Complaint)
                .where(Complaint.id == request.complaint.id)
                .values(last_message_at=datetime.now(UTC) - timedelta(days=30))
            )
            await session.commit()
            return request.complaint.id

    request_id = asyncio.run(raise_many())
    headers = auth_headers(db_client, owner.email)
    unfiltered = db_client.get("/api/v1/advertiser/complaints", headers=headers).json()["items"]
    assert len(unfiltered) == 100 and all(
        item["category"] != "campaign_cancellation" for item in unfiltered
    )
    filtered = db_client.get(
        "/api/v1/advertiser/complaints", headers=headers, params={"campaign_id": str(campaign.id)}
    ).json()["items"]
    assert [(item["id"], item["category"], item["status"]) for item in filtered] == [
        (str(request_id), "campaign_cancellation", "open")
    ]
    stranger_headers = auth_headers(db_client, stranger.email)
    for target in (campaign.id, uuid4()):
        assert (
            db_client.get(
                "/api/v1/advertiser/complaints",
                headers=stranger_headers,
                params={"campaign_id": str(target)},
            ).json()["items"]
            == []
        )
    assert (
        db_client.get(
            "/api/v1/advertiser/complaints",
            headers=headers,
            params={"campaign_id": str(other_campaign.id)},
        ).json()["items"]
        == []
    )


def test_converting_an_enquiry_never_links_an_existing_user_by_email(
    db_client, db_sessionmaker, settings
):
    from unittest.mock import AsyncMock

    from app.api.v1.campaign_enquiries import get_enquiry_limiter
    from app.core.config import get_settings
    from app.core.rate_limit import RateLimitDecision

    enabled = settings.model_copy(update={"email_provider": ""})
    db_client.app.dependency_overrides[get_settings] = lambda: enabled
    limiter = AsyncMock()
    limiter.reserve.return_value = RateLimitDecision(allowed=True)
    db_client.app.dependency_overrides[get_enquiry_limiter] = lambda: limiter
    admin = create_test_user(db_sessionmaker, email="enquiry-existing-admin@example.test")
    existing = create_test_user(
        db_sessionmaker, email="already-here@example.test", role=UserRole.ADVERTISER
    )
    sent = db_client.post(
        "/api/v1/campaign-enquiries",
        json={
            "company": "Existing person brand",
            "contact_name": "Someone",
            "email": "  Already-Here@Example.test ",
            "phone": "",
            "brief": "A quote please.",
        },
    )
    assert sent.status_code == 200, sent.text
    headers = auth_headers(db_client, admin.email)
    identity = db_client.get("/api/v1/admin/campaign-enquiries", headers=headers).json()["items"][
        0
    ]["id"]
    # REQ-346 round 3: the enquiry's email already has a login, so converting
    # with it is refused and nothing is added; staff convert it with another
    # email instead.
    refused = db_client.post(
        f"/api/v1/admin/campaign-enquiries/{identity}/create-advertiser",
        headers=headers,
        json={},
    )
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "ADVERTISER_LOGIN_EXISTS"

    async def companies():
        async with db_sessionmaker() as session:
            return await session.scalar(
                select(func.count())
                .select_from(AdvertiserOrganization)
                .where(AdvertiserOrganization.name == "Existing person brand")
            )

    assert asyncio.run(companies()) == 0
    invalid = db_client.post(
        f"/api/v1/admin/campaign-enquiries/{identity}/create-advertiser",
        headers=headers,
        json={"email": "not-an-email"},
    )
    assert invalid.status_code == 400, invalid.text
    assert invalid.json()["error"]["code"] == "INVALID_EMAIL"
    converted = db_client.post(
        f"/api/v1/admin/campaign-enquiries/{identity}/create-advertiser",
        headers=headers,
        json={"email": "new-login@example.test"},
    )
    assert converted.status_code == 200, converted.text
    organization_id = UUID(converted.json()["organization_id"])

    async def verify():
        async with db_sessionmaker() as session:
            user = await session.get(User, existing.id)
            memberships = await session.scalar(
                select(func.count())
                .select_from(OrganizationMembership)
                .where(OrganizationMembership.user_id == existing.id)
            )
            invited = await session.scalar(
                select(User.email)
                .join(OrganizationMembership, OrganizationMembership.user_id == User.id)
                .where(OrganizationMembership.organization_id == organization_id)
            )
            return user, memberships, invited

    user, memberships, invited = asyncio.run(verify())
    assert memberships == 0
    assert invited == "new-login@example.test"
    assert asyncio.run(companies()) == 1
    assert (user.role, user.status, user.email) == (
        existing.role,
        existing.status,
        existing.email,
    )
