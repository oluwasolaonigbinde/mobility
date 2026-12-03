"""REQ-346 round 3 Finance reads: the money queues, the invoice and receipt
lists and the Dashboard figures agree with each other, and a part payment
recorded from the Money tab is confirmed, allocated and shows as part paid."""

import asyncio
from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

from conftest import auth_headers
from test_commercial_terms import _commercial_fixture
from test_invoices import _issuer
from test_receipt_allocations import _accepted_terms

from app.models.billing import IssuerVerificationStatus

REFERENCE = "SYNTHETIC-FINANCE-READS"


def _transfer(organization, terms_id, *, observed, expected, reference):
    return {
        "organization_id": str(organization.id),
        "commercial_terms_id": str(terms_id),
        "external_transaction_id": reference,
        "observed_amount": observed,
        "expected_amount": expected,
        "currency": "NGN",
        "payer_name": "Finance Reads Advertiser",
        "evidence_reference": f"{reference}-EVIDENCE",
        "observed_at": datetime.now(UTC).isoformat(),
    }


def test_issue_from_queue_then_part_payment_shows_part_paid_and_figures_agree(
    db_client, db_sessionmaker, settings
):
    admin, owner, organization, campaign = _commercial_fixture(db_sessionmaker)

    async def setup():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="FINANCE-READS",
                amount="100.00",
            )
            await _issuer(session, admin, IssuerVerificationStatus.SYNTHETIC, REFERENCE, settings)
            await session.commit()
            return terms.id

    terms_id = asyncio.run(setup())
    settings.invoice_issuer_external_input_reference = REFERENCE
    headers = auth_headers(db_client, admin.email)

    def queue(name, **params):
        response = db_client.get(
            "/api/v1/admin/money-queues", headers=headers, params={"queue": name, **params}
        )
        assert response.status_code == 200, response.text
        return response.json()

    to_invoice = queue("to_invoice", campaign_id=str(campaign.id))
    assert [row["campaign_id"] for row in to_invoice["items"]] == [str(campaign.id)]
    assert to_invoice["total"] == 1 and to_invoice["issuing_available"] is True
    assert queue("to_invoice", campaign_id=str(uuid4()))["total"] == 0
    assert queue("refunds_due", campaign_id=str(campaign.id))["total"] == 0

    issued = db_client.post(f"/api/v1/admin/campaigns/{campaign.id}/invoice", headers=headers)
    assert issued.status_code == 200, issued.text
    assert issued.json()["state"] == "owing"
    assert issued.json()["outstanding_amount"] == "100.00"
    assert queue("to_invoice", campaign_id=str(campaign.id))["total"] == 0
    again = db_client.post(f"/api/v1/admin/campaigns/{campaign.id}/invoice", headers=headers)
    assert again.status_code == 200 and again.json()["id"] == issued.json()["id"]

    # The Money tab's "Part payment": expected_amount is the amount received.
    part = db_client.post(
        "/api/v1/admin/billing/manual-transfers",
        headers=headers,
        json=_transfer(organization, terms_id, observed="40.00", expected="40.00", reference="P1"),
    )
    assert part.status_code == 200, part.text
    assert part.json()["matched"] is True
    assert part.json()["allocation"]["amount"] == "40.00"

    # Without "Part payment" the screen sends the balance; a smaller transfer
    # is recorded but neither confirmed nor allocated.
    short = db_client.post(
        "/api/v1/admin/billing/manual-transfers",
        headers=headers,
        json=_transfer(organization, terms_id, observed="30.00", expected="60.00", reference="P2"),
    )
    assert short.status_code == 200, short.text
    assert short.json()["matched"] is False and short.json()["allocation"] is None

    invoices = db_client.get(
        "/api/v1/admin/invoices", headers=headers, params={"campaign_id": str(campaign.id)}
    ).json()
    [row] = invoices["items"]
    assert (row["state"], row["paid_amount"], row["outstanding_amount"]) == (
        "part_paid",
        "40.00",
        "60.00",
    )
    owing = db_client.get("/api/v1/admin/invoices", headers=headers, params={"state": "owing"})
    assert [item["id"] for item in owing.json()["items"]] == [row["id"]]
    assert (
        db_client.get("/api/v1/admin/invoices", headers=headers, params={"state": "paid"}).json()[
            "total"
        ]
        == 0
    )

    receipts = db_client.get(
        "/api/v1/admin/receipts", headers=headers, params={"campaign_id": str(campaign.id)}
    ).json()
    # Only the allocated part payment is tied to the campaign.
    assert [(item["amount"], item["status"]) for item in receipts["items"]] == [
        ("40.00", "received")
    ]
    every = db_client.get(
        "/api/v1/admin/receipts", headers=headers, params={"organization_id": str(organization.id)}
    ).json()
    assert sorted((item["amount"], item["status"]) for item in every["items"]) == [
        ("30.00", "recorded"),
        ("40.00", "received"),
    ]
    received = db_client.get(
        "/api/v1/admin/receipts", headers=headers, params={"month": "this"}
    ).json()["items"]
    assert [item["amount"] for item in received] == ["40.00"]
    assert received[0]["campaigns"] == [{"id": str(campaign.id), "name": campaign.name}]
    assert received[0]["method"] == "manual_transfer"

    figures = db_client.get("/api/v1/admin/finance-summary", headers=headers).json()["figures"]
    assert Decimal(figures["owed_by_advertisers"]) == sum(
        Decimal(item["outstanding_amount"]) for item in owing.json()["items"]
    )
    assert Decimal(figures["received_this_month"]) == sum(
        Decimal(item["amount"]) for item in received
    )


def test_replacement_cash_after_a_reversal_and_a_lower_invoice_clears_to_fund(
    db_client, db_sessionmaker
):
    """Money review fix 3 (A13(8)): ₦100 approved with a ₦50 driver limit, the
    payment reversed, the invoice corrected down to ₦60 and ₦60 replacement
    cash recorded; approving it is compared with the allocations still active
    behind the old authority, so the row leaves Funding to record."""
    from sqlalchemy import select

    from app.models.billing import Invoice as InvoiceModel
    from app.models.billing import (
        InvoiceCorrectionType,
        ReceiptMethod,
        ReceiptReversalKind,
    )
    from app.services.billing.authority import record_prepaid_cash_authorization
    from app.services.billing.receipts import (
        allocate_payment_receipt,
        confirm_payment_receipt,
        record_payment_receipt,
        reverse_payment_receipt,
    )
    from app.services.billing.settlements import record_invoice_correction

    admin, owner, organization, campaign = _commercial_fixture(db_sessionmaker)

    async def pay(session, terms, amount, reference):
        receipt = await record_payment_receipt(
            session,
            organization_id=organization.id,
            actor_user_id=admin.id,
            method=ReceiptMethod.MANUAL_TRANSFER,
            provider="bank",
            external_transaction_id=reference,
            amount=amount,
            currency="NGN",
            payer_name="Advertiser",
            evidence_reference=f"{reference}-evidence",
            observed_at=datetime.now(UTC),
        )
        await confirm_payment_receipt(
            session,
            receipt_id=receipt.id,
            actor_user_id=admin.id,
            expected_amount=amount,
            expected_currency="NGN",
        )
        await allocate_payment_receipt(
            session,
            receipt_id=receipt.id,
            commercial_terms_id=terms.id,
            actor_user_id=admin.id,
            amount=amount,
        )
        return receipt

    async def first_funding():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="REPLACEMENT-CASH",
                amount="100.00",
                issued=True,
            )
            receipt = await pay(session, terms, "100.00", "REPLACE-1")
            await record_prepaid_cash_authorization(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                max_driver_liability="50.00",
                reason="Funded",
            )
            await reverse_payment_receipt(
                session,
                receipt_id=receipt.id,
                actor_user_id=admin.id,
                kind=ReceiptReversalKind.NOT_RECEIVED,
                reason="The transfer bounced",
            )
            invoice_id = await session.scalar(
                select(InvoiceModel.id).where(InvoiceModel.campaign_id == campaign.id)
            )
            await record_invoice_correction(
                session,
                invoice_id=invoice_id,
                actor_user_id=admin.id,
                correction_reference="REPLACE-CREDIT",
                correction_type=InvoiceCorrectionType.CREDIT_NOTE,
                net_amount="40.00",
                reason="Smaller campaign agreed",
            )
            await pay(session, terms, "60.00", "REPLACE-2")
            await session.commit()

    asyncio.run(first_funding())
    headers = auth_headers(db_client, admin.email)

    def to_fund() -> list[str]:
        response = db_client.get(
            "/api/v1/admin/money-queues",
            headers=headers,
            params={"queue": "to_fund", "campaign_id": str(campaign.id)},
        )
        assert response.status_code == 200, response.text
        return [row["campaign_id"] for row in response.json()["items"]]

    assert to_fund() == [str(campaign.id)]

    async def approve():
        async with db_sessionmaker() as session:
            authority = await record_prepaid_cash_authorization(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                max_driver_liability="50.00",
                reason="Replacement cash",
            )
            await session.commit()
            return authority.authorized_amount, authority.max_driver_liability

    assert asyncio.run(approve()) == (Decimal("60.00"), Decimal("50.00"))
    assert to_fund() == []


def test_a_rejected_campaign_is_not_due_an_invoice(db_client, db_sessionmaker, settings):
    """Controller ruling 9: `to_invoice` leaves out rejected campaigns as well
    as cancelled ones, and one-step Issue refuses them with the same rule."""
    from app.models.campaign import Campaign

    admin, owner, organization, campaign = _commercial_fixture(db_sessionmaker)

    async def setup():
        async with db_sessionmaker() as session:
            await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="FINANCE-REJECTED",
                amount="100.00",
            )
            await _issuer(session, admin, IssuerVerificationStatus.SYNTHETIC, REFERENCE, settings)
            (await session.get(Campaign, campaign.id)).status = "rejected"
            await session.commit()

    asyncio.run(setup())
    settings.invoice_issuer_external_input_reference = REFERENCE
    headers = auth_headers(db_client, admin.email)
    listed = db_client.get(
        "/api/v1/admin/money-queues",
        headers=headers,
        params={"queue": "to_invoice", "organization_id": str(organization.id)},
    )
    assert listed.status_code == 200 and listed.json()["total"] == 0
    refused = db_client.post(f"/api/v1/admin/campaigns/{campaign.id}/invoice", headers=headers)
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "INVOICE_NOT_DUE"
