"""D220 (REQ-394): a quotation is requested, recorded and accepted only once
staff have approved the campaign, and only while it is approved, active or
paused and not finished. An invoice exists only for accepted terms, so nothing
is invoiced or paid before approval, and every campaign that takes money can
still be cancelled and refunded."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_zone,
    create_test_organization,
    create_test_user,
)
from sqlalchemy import func, select
from test_invoices import _issuer
from test_req325_not_received import _gateway_payload

from app.adapters.payments import FakePaymentGatewayAdapter
from app.core.errors import AppError
from app.models.billing import (
    AcceptanceMethod,
    CommercialQuotationRevision,
    CommercialQuoteRequest,
    CommercialTerms,
    Invoice,
    IssuerVerificationStatus,
    PaymentClass,
    QuoteRequestSource,
)
from app.models.campaign import Campaign, CampaignStatus
from app.models.user import UserRole
from app.services.billing.gateway import (
    ingest_payment_gateway_webhook,
    process_payment_gateway_event,
)
from app.services.billing.quotes import (
    accept_quotation_revision,
    record_quotation_revision,
    request_custom_quote,
)

NOT_OPEN = "CAMPAIGN_NOT_OPEN_FOR_QUOTATION"
QUOTE = {
    "quote_reference": "D220-Q",
    "currency": "NGN",
    "line_items": [{"code": "MEDIA", "description": "Media", "kind": "media", "amount": "100.00"}],
    "production_scope": {"vehicle_count": 1},
    "payment_class": "standard_prepaid",
    "payment_terms": {},
    "tax_rate": "0",
}


def _people(db_sessionmaker, suffix: str):
    admin = create_test_user(db_sessionmaker, email=f"d220-admin-{suffix}@example.com")
    owner = create_test_user(
        db_sessionmaker, email=f"d220-owner-{suffix}@example.com", role=UserRole.ADVERTISER
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=owner.id)
    return admin, owner, organization


def _campaign(db_sessionmaker, admin, organization, status: CampaignStatus, **values):
    now = datetime.now(UTC)
    return create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
        campaign_status=status,
        start_at=values.get("start_at", now - timedelta(hours=1)),
        end_at=values.get("end_at", now + timedelta(days=2)),
        budget_amount="1000.00",
    )


def _set(db_sessionmaker, campaign_id, **values) -> None:
    async def write() -> None:
        async with db_sessionmaker() as session:
            row = await session.get(Campaign, campaign_id)
            for key, value in values.items():
                setattr(row, key, value)
            await session.commit()

    asyncio.run(write())


def _counts(db_sessionmaker, campaign_id) -> tuple[int, int, int, int]:
    async def read():
        async with db_sessionmaker() as session:
            return tuple(
                [
                    int(
                        await session.scalar(
                            select(func.count()).select_from(model).where(column == campaign_id)
                        )
                        or 0
                    )
                    for model, column in (
                        (CommercialQuoteRequest, CommercialQuoteRequest.campaign_id),
                        (CommercialQuotationRevision, CommercialQuotationRevision.campaign_id),
                        (CommercialTerms, CommercialTerms.campaign_id),
                        (Invoice, Invoice.campaign_id),
                    )
                ]
            )

    return asyncio.run(read())


@pytest.mark.parametrize(
    "status",
    [CampaignStatus.DRAFT, CampaignStatus.PENDING_REVIEW, CampaignStatus.REJECTED],
)
def test_no_quotation_is_requested_before_approval(db_client, db_sessionmaker, status):
    """T1: neither the advertiser nor staff acting for the company can ask for a
    quotation on a campaign staff have not approved; nothing is saved."""
    admin, owner, organization = _people(db_sessionmaker, status.value)
    campaign = _campaign(db_sessionmaker, admin, organization, status)
    body = {"request_details": {"vehicle_count": 1}}
    for path, email in (
        (f"/api/v1/advertiser/campaigns/{campaign.id}/quote-request", owner.email),
        (f"/api/v1/admin/campaigns/{campaign.id}/quote-request", admin.email),
    ):
        refused = db_client.post(path, headers=auth_headers(db_client, email), json=body)
        assert refused.status_code == 409, (path, refused.text)
        assert refused.json()["error"]["code"] == NOT_OPEN
    assert _counts(db_sessionmaker, campaign.id) == (0, 0, 0, 0)


@pytest.mark.parametrize("closed_by", ["cancelled", "finished"])
def test_a_cancelled_or_finished_campaign_takes_no_quotation_step(
    db_sessionmaker, settings, closed_by
):
    """T2: a request made while approved cannot be answered once the campaign is
    cancelled or past its end, and a quotation already sent cannot be accepted:
    no terms and no invoice."""
    admin, owner, organization = _people(db_sessionmaker, f"closed-{closed_by}")
    answered = _campaign(db_sessionmaker, admin, organization, CampaignStatus.APPROVED)
    waiting = _campaign(db_sessionmaker, admin, organization, CampaignStatus.APPROVED)

    async def requested():
        async with db_sessionmaker() as session:
            await _issuer(
                session, admin, IssuerVerificationStatus.SYNTHETIC, "D220-ISSUER", settings
            )
            requests = {}
            for campaign in (answered, waiting):
                requests[campaign.id] = await request_custom_quote(
                    session,
                    campaign_id=campaign.id,
                    actor_user_id=owner.id,
                    source=QuoteRequestSource.IN_PLATFORM,
                    request_details={},
                )
            revision = await record_quotation_revision(
                session,
                quote_request_id=requests[answered.id].id,
                actor_user_id=admin.id,
                **{**QUOTE, "payment_class": PaymentClass.STANDARD_PREPAID},
            )
            await session.commit()
            return requests[waiting.id].id, revision.id

    waiting_request_id, revision_id = asyncio.run(requested())
    settings.invoice_issuer_external_input_reference = "D220-ISSUER"
    for campaign in (answered, waiting):
        if closed_by == "cancelled":
            _set(db_sessionmaker, campaign.id, status=CampaignStatus.CANCELLED.value)
        else:
            _set(db_sessionmaker, campaign.id, end_at=datetime.now(UTC) - timedelta(minutes=1))

    async def attempt():
        codes = []
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as recorded:
                await record_quotation_revision(
                    session,
                    quote_request_id=waiting_request_id,
                    actor_user_id=admin.id,
                    **{**QUOTE, "payment_class": PaymentClass.STANDARD_PREPAID},
                )
            codes.append(recorded.value.code)
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as accepted:
                await accept_quotation_revision(
                    session,
                    quotation_revision_id=revision_id,
                    actor_user_id=owner.id,
                    acceptance_method=AcceptanceMethod.IN_PLATFORM,
                    settings=settings,
                )
            codes.append(accepted.value.code)
        return codes

    assert asyncio.run(attempt()) == [NOT_OPEN, NOT_OPEN]
    assert _counts(db_sessionmaker, answered.id) == (1, 1, 0, 0)
    assert _counts(db_sessionmaker, waiting.id) == (1, 0, 0, 0)


def test_an_accepted_quotation_replays_after_the_campaign_closes(db_sessionmaker, settings):
    """A replay of an acceptance already stored still returns the stored terms."""
    admin, owner, organization = _people(db_sessionmaker, "replay")
    campaign = _campaign(db_sessionmaker, admin, organization, CampaignStatus.APPROVED)

    async def accepted():
        async with db_sessionmaker() as session:
            request = await request_custom_quote(
                session,
                campaign_id=campaign.id,
                actor_user_id=owner.id,
                source=QuoteRequestSource.IN_PLATFORM,
                request_details={},
            )
            revision = await record_quotation_revision(
                session,
                quote_request_id=request.id,
                actor_user_id=admin.id,
                **{**QUOTE, "payment_class": PaymentClass.STANDARD_PREPAID},
            )
            terms = await accept_quotation_revision(
                session,
                quotation_revision_id=revision.id,
                actor_user_id=owner.id,
                acceptance_method=AcceptanceMethod.IN_PLATFORM,
                settings=settings,
            )
            await session.commit()
            return revision.id, terms.id

    revision_id, terms_id = asyncio.run(accepted())
    _set(db_sessionmaker, campaign.id, end_at=datetime.now(UTC) - timedelta(minutes=1))

    async def replay():
        async with db_sessionmaker() as session:
            terms = await accept_quotation_revision(
                session,
                quotation_revision_id=revision_id,
                actor_user_id=owner.id,
                acceptance_method=AcceptanceMethod.IN_PLATFORM,
                settings=settings,
            )
            return terms.id

    assert asyncio.run(replay()) == terms_id


def test_journey_approval_then_quotation_payment_and_refund(db_client, db_sessionmaker, settings):
    """T3: submit, approve, request, quote, accept (the invoice is issued),
    a confirmed online payment, then cancellation: the refund is due and is
    recorded."""
    admin, owner, organization = _people(db_sessionmaker, "journey")
    campaign = _campaign(db_sessionmaker, admin, organization, CampaignStatus.DRAFT)
    create_test_campaign_zone(db_sessionmaker, campaign_id=campaign.id, created_by_user_id=admin.id)
    owner_headers = auth_headers(db_client, owner.email)
    admin_headers = auth_headers(db_client, admin.email)

    def post(path, headers, expected=200, **body):
        response = db_client.post(f"/api/v1{path}", headers=headers, json=body)
        assert response.status_code == expected, (path, response.text)
        return response.json()

    async def issuer():
        async with db_sessionmaker() as session:
            await _issuer(
                session, admin, IssuerVerificationStatus.SYNTHETIC, "D220-JOURNEY", settings
            )
            await session.commit()

    asyncio.run(issuer())
    settings.invoice_issuer_external_input_reference = "D220-JOURNEY"

    own = f"/advertiser/campaigns/{campaign.id}"
    post(f"{own}/submit", owner_headers)
    early = db_client.post(
        f"/api/v1{own}/quote-request", headers=owner_headers, json={"request_details": {}}
    )
    assert early.json()["error"]["code"] == NOT_OPEN
    post(f"/admin/campaigns/{campaign.id}/approve", admin_headers)
    request = post(f"{own}/quote-request", owner_headers, 201, request_details={})
    quoted = post(f"/admin/quote-requests/{request['id']}/revisions", admin_headers, 201, **QUOTE)
    terms = post(f"/advertiser/quotations/{quoted['id']}/accept", owner_headers)
    assert _counts(db_sessionmaker, campaign.id) == (1, 1, 1, 1)

    fake = FakePaymentGatewayAdapter()

    async def paid_online():
        async with db_sessionmaker() as session:
            body = _gateway_payload(terms["id"], organization.id, event_id="d220-journey")
            event, _ = await ingest_payment_gateway_webhook(
                session, adapter=fake, payload=body, signature=fake.sign_webhook(body)
            )
            attempt = await process_payment_gateway_event(session, event_id=event.id)
            await session.commit()
            return attempt

    attempt = asyncio.run(paid_online())
    assert attempt.outcome == "confirmed" and attempt.allocation_id is not None

    cancelled = post(
        f"/admin/campaigns/{campaign.id}/cancel",
        admin_headers,
        201,
        client_request_id=str(uuid4()),
        reason="Withdrawn",
    )
    # The online payment was ₦25 of the ₦100 invoice; all of it comes back.
    assert (cancelled["disposition"], cancelled["refundable_amount"]) == (
        "cash_refund_due",
        "25.00",
    )
    post(
        f"/admin/receipts/{attempt.receipt_id}/reverse",
        admin_headers,
        kind="refund",
        reason="Returned to the advertiser",
    )
    refund = post(
        "/admin/refunds",
        admin_headers,
        commercial_terms_id=terms["id"],
        receipt_id=str(attempt.receipt_id),
        amount="25.00",
        settlement_provider="bank",
        external_reference="D220-RF",
        reason="returned in full",
    )
    assert refund["cancellation_id"] == cancelled["id"]


@pytest.mark.parametrize(
    "path,actor",
    [
        ("/advertiser/campaigns/{id}", "owner"),
        ("/advertiser/campaigns/{id}/submit", "owner"),
        ("/admin/campaigns/{id}/reject", "admin"),
    ],
)
def test_an_approved_campaign_never_goes_back_to_draft_or_review(
    db_client, db_sessionmaker, path, actor
):
    """T4: the rule rests on approval being one-way: an approved campaign can't
    be edited, re-submitted or rejected."""
    admin, owner, organization = _people(db_sessionmaker, f"one-way-{actor}-{len(path)}")
    campaign = _campaign(db_sessionmaker, admin, organization, CampaignStatus.APPROVED)
    email = owner.email if actor == "owner" else admin.email
    url = f"/api/v1{path.format(id=campaign.id)}"
    headers = auth_headers(db_client, email)
    if path.endswith("{id}"):
        response = db_client.patch(url, headers=headers, json={"name": "Changed"})
    elif path.endswith("reject"):
        response = db_client.post(url, headers=headers, json={"reason": "Late"})
    else:
        response = db_client.post(url, headers=headers)
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "CAMPAIGN_REVIEW_STATE_CONFLICT"


def test_finance_quote_queue_lists_only_requests_on_open_campaigns(db_client, db_sessionmaker):
    """T6 and the addendum: Finance's "Quotations to send" and its Work count
    take a request only while its campaign is open; a request left on a draft
    from the old flow, a cancelled campaign or a finished one is not listed."""
    admin, owner, organization = _people(db_sessionmaker, "queue")
    open_campaign = _campaign(db_sessionmaker, admin, organization, CampaignStatus.APPROVED)
    cancelled = _campaign(db_sessionmaker, admin, organization, CampaignStatus.APPROVED)
    finished = _campaign(db_sessionmaker, admin, organization, CampaignStatus.APPROVED)
    old_draft = _campaign(db_sessionmaker, admin, organization, CampaignStatus.DRAFT)

    async def requests():
        async with db_sessionmaker() as session:
            ids = {}
            for campaign in (open_campaign, cancelled, finished):
                ids[campaign.id] = (
                    await request_custom_quote(
                        session,
                        campaign_id=campaign.id,
                        actor_user_id=owner.id,
                        source=QuoteRequestSource.IN_PLATFORM,
                        request_details={},
                    )
                ).id
            # A development record made before D220, written straight to the table.
            session.add(
                CommercialQuoteRequest(
                    campaign_id=old_draft.id,
                    organization_id=organization.id,
                    source=QuoteRequestSource.IN_PLATFORM,
                    request_details={},
                    requested_by_user_id=owner.id,
                )
            )
            await session.commit()
            return ids[open_campaign.id]

    open_request_id = asyncio.run(requests())
    headers = auth_headers(db_client, admin.email)

    def listed_and_counted():
        listed = db_client.get(
            "/api/v1/admin/quote-requests/open", headers=headers, params={"limit": 10}
        )
        assert listed.status_code == 200, listed.text
        badges = db_client.get("/api/v1/admin/badge-summary", headers=headers)
        assert badges.status_code == 200, badges.text
        return (
            [row["id"] for row in listed.json()["items"]],
            listed.json()["total"],
            badges.json()["source_counts"]["quotes"],
        )

    _set(db_sessionmaker, cancelled.id, status=CampaignStatus.CANCELLED.value)
    _set(db_sessionmaker, finished.id, end_at=datetime.now(UTC) - timedelta(minutes=1))
    assert listed_and_counted() == ([str(open_request_id)], 1, 1)
    _set(db_sessionmaker, open_campaign.id, status=CampaignStatus.PAUSED.value)
    assert listed_and_counted() == ([str(open_request_id)], 1, 1)
    _set(db_sessionmaker, open_campaign.id, status=CampaignStatus.CANCELLED.value)
    assert listed_and_counted() == ([], 0, 0)


def test_the_approval_email_names_the_next_step():
    """D220: approval is when the advertiser can ask for the quotation."""
    from app.models.notification import NotificationType
    from app.services.email_templates import render_email_template

    email = render_email_template(NotificationType.CAMPAIGN_APPROVED.value, "v1", {})
    assert email.text_body.startswith(
        "Your campaign has been approved. Sign in to request your quotation."
    )


async def _cancel_held_open(maker, campaign_id):
    """A cancellation in progress: the campaign's terms lock and row lock are held
    and the campaign reads cancelled, not yet committed."""
    from app.services.payout_rule_serialization import acquire_campaign_terms_lock

    session = maker()
    await acquire_campaign_terms_lock(session, campaign_id)
    row = (
        await session.execute(select(Campaign).where(Campaign.id == campaign_id).with_for_update())
    ).scalar_one()
    row.status = CampaignStatus.CANCELLED.value
    await session.flush()
    return session


def test_a_quotation_request_waits_for_a_cancellation_in_progress(postgis_db_sessionmaker):
    """Review fix: the request locks the campaign like cancellation does, so a
    cancellation committing during the request leaves no request behind."""
    maker = postgis_db_sessionmaker
    admin, owner, organization = _people(maker, "request-race")
    campaign = _campaign(maker, admin, organization, CampaignStatus.APPROVED)

    async def race():
        cancelling = await _cancel_held_open(maker, campaign.id)

        async def request():
            async with maker() as session:
                try:
                    await request_custom_quote(
                        session,
                        campaign_id=campaign.id,
                        actor_user_id=owner.id,
                        source=QuoteRequestSource.IN_PLATFORM,
                        request_details={},
                    )
                    await session.commit()
                    return "requested"
                except AppError as exc:
                    return exc.code

        task = asyncio.create_task(request())
        await asyncio.sleep(1)
        waited = not task.done()
        await cancelling.commit()
        await cancelling.close()
        return waited, await task

    assert asyncio.run(race()) == (True, NOT_OPEN)
    assert _counts(maker, campaign.id) == (0, 0, 0, 0)


def test_finance_invoice_issue_waits_for_a_cancellation_in_progress(
    postgis_db_sessionmaker, settings
):
    """Review fix: Finance's one-step Issue takes the campaign's terms lock first,
    so it issues nothing on a campaign whose cancellation commits meanwhile."""
    from test_receipt_allocations import _accepted_terms

    from app.services.billing.invoices import issue_terms_invoice

    maker = postgis_db_sessionmaker
    admin, owner, organization = _people(maker, "issue-race")
    campaign = _campaign(maker, admin, organization, CampaignStatus.APPROVED)

    async def accepted():
        async with maker() as session:
            terms = await _accepted_terms(
                session, campaign=campaign, admin=admin, owner=owner, reference="D220-ISSUE"
            )
            await _issuer(
                session, admin, IssuerVerificationStatus.SYNTHETIC, "D220-ISSUE-RACE", settings
            )
            await session.commit()
            return terms.id

    terms_id = asyncio.run(accepted())
    settings.invoice_issuer_external_input_reference = "D220-ISSUE-RACE"
    assert _counts(maker, campaign.id)[3] == 0

    async def race():
        cancelling = await _cancel_held_open(maker, campaign.id)

        async def issue():
            async with maker() as session:
                try:
                    await issue_terms_invoice(
                        session, terms_id=terms_id, actor_user_id=admin.id, settings=settings
                    )
                    await session.commit()
                    return "issued"
                except AppError as exc:
                    return exc.code

        task = asyncio.create_task(issue())
        await asyncio.sleep(1)
        waited = not task.done()
        await cancelling.commit()
        await cancelling.close()
        return waited, await task

    assert asyncio.run(race()) == (True, "INVOICE_NOT_DUE")
    assert _counts(maker, campaign.id)[3] == 0
