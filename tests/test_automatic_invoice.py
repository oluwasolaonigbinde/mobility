"""Owner, 3 Dec 2026: Cardvert issues the invoice in the transaction that
accepts the terms. When it cannot (Terrax's invoice details missing) the
acceptance still succeeds, nothing of the invoice is kept, and the campaign
waits in `to_invoice` for Finance's one-step Issue."""

import asyncio
from datetime import UTC, datetime, timedelta

from conftest import auth_headers, quotation_request
from sqlalchemy import func, select
from test_commercial_terms import _commercial_fixture
from test_finance_reads import _transfer
from test_invoices import _issuer

from app.models.audit import AuditEvent
from app.models.billing import (
    AcceptanceMethod,
    CommercialTerms,
    Invoice,
    IssuerVerificationStatus,
    QuoteRequestSource,
)
from app.services.billing.quotes import (
    accept_quotation_revision,
    record_external_quote_request,
    record_quotation_revision,
)

REFERENCE = "SYNTHETIC-AUTOMATIC-INVOICE"
INVOICE_ACTIONS = ("billing.invoice_draft.created", "billing.invoice.issued")


async def _quoted(session, *, campaign, admin, owner, source=QuoteRequestSource.IN_PLATFORM):
    if source == QuoteRequestSource.IN_PLATFORM:
        request = await quotation_request(session, campaign_id=campaign.id, actor_user_id=owner.id)
    else:
        request = await record_external_quote_request(
            session, campaign_id=campaign.id, actor_user_id=admin.id, request_details={}
        )
    return await record_quotation_revision(
        session,
        quote_request_id=request.id,
        actor_user_id=admin.id,
        quote_reference=f"AUTO-{source.value}",
        currency="NGN",
        line_items=[{"code": "MEDIA", "description": "Media", "kind": "media", "amount": "100.00"}],
        production_scope={"wrap": "full"},
        tax_rate="0",
    )


def _invoice_facts(db_sessionmaker, campaign_id):
    async def read():
        async with db_sessionmaker() as session:
            invoices = (
                await session.scalars(select(Invoice).where(Invoice.campaign_id == campaign_id))
            ).all()
            events = (
                await session.execute(
                    select(AuditEvent.action, AuditEvent.actor_user_id, AuditEvent.event_metadata)
                    .where(AuditEvent.action.in_(INVOICE_ACTIONS))
                    .where(AuditEvent.entity_id.in_([str(invoice.id) for invoice in invoices]))
                    .order_by(AuditEvent.action)
                )
            ).all()
            return invoices, events

    return asyncio.run(read())


def test_acceptance_issues_the_invoice_and_a_payment_can_be_recorded_at_once(
    db_client, db_sessionmaker, settings
):
    admin, owner, organization, campaign = _commercial_fixture(db_sessionmaker)

    async def setup():
        async with db_sessionmaker() as session:
            revision = await _quoted(session, campaign=campaign, admin=admin, owner=owner)
            await _issuer(session, admin, IssuerVerificationStatus.SYNTHETIC, REFERENCE, settings)
            await session.commit()
            return revision.id

    revision_id = asyncio.run(setup())
    settings.invoice_issuer_external_input_reference = REFERENCE
    accept_url = f"/api/v1/advertiser/quotations/{revision_id}/accept"
    owner_headers = auth_headers(db_client, owner.email)
    accepted = db_client.post(accept_url, headers=owner_headers, json={})
    assert accepted.status_code == 200, accepted.text
    terms_id = accepted.json()["id"]

    [invoice], events = _invoice_facts(db_sessionmaker, campaign.id)
    assert invoice.status == "issued" and invoice.invoice_number.startswith("CV-")
    # Cardvert issued it, not the advertiser who accepted and not a staff member.
    assert (invoice.created_by_user_id, invoice.issued_by_user_id) == (None, None)
    assert sorted((action, actor) for action, actor, _ in events) == [
        ("billing.invoice.issued", None),
        ("billing.invoice_draft.created", None),
    ]
    assert all(metadata["issued_automatically"] is True for _, _, metadata in events)

    headers = auth_headers(db_client, admin.email)
    queue = db_client.get(
        "/api/v1/admin/money-queues",
        headers=headers,
        params={"queue": "to_invoice", "campaign_id": str(campaign.id)},
    )
    assert queue.status_code == 200 and queue.json()["total"] == 0
    activity = db_client.get(
        "/api/v1/admin/activity",
        headers=headers,
        params={"record_type": "campaign", "record_id": str(campaign.id)},
    ).json()["items"]
    issued_rows = [row for row in activity if row["action"] == "billing.invoice.issued"]
    assert [row["actor"] for row in issued_rows] == [{"kind": "system", "name": "Cardvert"}]

    # A payment is recorded against the invoice straight away.
    paid = db_client.post(
        "/api/v1/admin/billing/manual-transfers",
        headers=headers,
        json=_transfer(organization, terms_id, observed="40.00", expected="40.00", reference="A1"),
    )
    assert paid.status_code == 200, paid.text
    assert paid.json()["matched"] is True
    assert paid.json()["allocation"]["amount"] == "40.00"

    # Replaying the acceptance returns the same terms and issues nothing more.
    replay = db_client.post(accept_url, headers=owner_headers, json={})
    assert replay.status_code == 200, replay.text
    assert replay.json()["id"] == terms_id
    invoices_after, events_after = _invoice_facts(db_sessionmaker, campaign.id)
    assert [row.id for row in invoices_after] == [invoice.id]
    assert events_after == events


def test_missing_invoice_details_leave_the_campaign_to_invoice_and_issue_works_later(
    db_client, db_sessionmaker, settings
):
    admin, owner, _, campaign = _commercial_fixture(db_sessionmaker)

    async def setup():
        async with db_sessionmaker() as session:
            revision = await _quoted(session, campaign=campaign, admin=admin, owner=owner)
            await session.commit()
            return revision.id

    revision_id = asyncio.run(setup())
    settings.invoice_issuer_external_input_reference = ""
    accepted = db_client.post(
        f"/api/v1/advertiser/quotations/{revision_id}/accept",
        headers=auth_headers(db_client, owner.email),
        json={},
    )
    assert accepted.status_code == 200, accepted.text
    # The acceptance stands; nothing of the invoice was kept.
    assert _invoice_facts(db_sessionmaker, campaign.id) == ([], [])

    async def stored_terms():
        async with db_sessionmaker() as session:
            return await session.scalar(
                select(func.count(CommercialTerms.id)).where(
                    CommercialTerms.campaign_id == campaign.id
                )
            )

    assert asyncio.run(stored_terms()) == 1
    headers = auth_headers(db_client, admin.email)

    def to_invoice():
        response = db_client.get(
            "/api/v1/admin/money-queues",
            headers=headers,
            params={"queue": "to_invoice", "campaign_id": str(campaign.id)},
        )
        assert response.status_code == 200, response.text
        return response.json()

    waiting = to_invoice()
    assert waiting["total"] == 1 and waiting["issuing_available"] is False

    async def add_details():
        async with db_sessionmaker() as session:
            await _issuer(session, admin, IssuerVerificationStatus.SYNTHETIC, REFERENCE, settings)
            await session.commit()

    asyncio.run(add_details())
    settings.invoice_issuer_external_input_reference = REFERENCE
    terms_id = waiting["items"][0]["commercial_terms_id"]
    issued = db_client.post(f"/api/v1/admin/commercial-terms/{terms_id}/invoice", headers=headers)
    assert issued.status_code == 200, issued.text
    assert issued.json()["state"] == "owing"
    assert to_invoice()["total"] == 0
    [invoice], events = _invoice_facts(db_sessionmaker, campaign.id)
    assert invoice.issued_by_user_id == admin.id
    assert [actor for _, actor, _ in events] == [admin.id, admin.id]
    assert all("issued_automatically" not in metadata for _, _, metadata in events)


def test_staff_recorded_acceptance_issues_the_invoice_too(db_sessionmaker, settings):
    admin, owner, _, campaign = _commercial_fixture(db_sessionmaker)

    async def scenario():
        async with db_sessionmaker() as session:
            revision = await _quoted(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                source=QuoteRequestSource.EXTERNAL_RECORDED,
            )
            await _issuer(session, admin, IssuerVerificationStatus.SYNTHETIC, REFERENCE, settings)
            settings.invoice_issuer_external_input_reference = REFERENCE
            accept = {
                "quotation_revision_id": revision.id,
                "actor_user_id": admin.id,
                "acceptance_method": AcceptanceMethod.EXTERNAL_RECORDED,
                "external_accepted_at": datetime.now(UTC) - timedelta(hours=1),
                "external_acceptance_reference": "SIGNED-QUOTE-1",
                "settings": settings,
            }
            terms = await accept_quotation_revision(session, **accept)
            await session.commit()
            again = await accept_quotation_revision(session, **accept)
            await session.commit()
            assert again.id == terms.id

    asyncio.run(scenario())
    [invoice], events = _invoice_facts(db_sessionmaker, campaign.id)
    assert invoice.status == "issued"
    assert (invoice.created_by_user_id, invoice.issued_by_user_id) == (None, None)
    assert [actor for _, actor, _ in events] == [None, None]
