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


def test_lists_filter_search_and_follow_a_cancelled_part_paid_campaign(
    db_sessionmaker, monkeypatch
):
    """₦40 paid on a ₦100 invoice, then the campaign is cancelled: the invoice
    reads cancelled with nothing outstanding and the ₦40 is a refund due for
    that company only. The lists filter by company, search names and numbers
    (wildcards are literal), read last month's payments, and show a payment
    marked not received. Bad pages and queues are refused."""
    from datetime import timedelta

    import pytest
    from test_billing_corrections import _cancel_for_refund, _fixture
    from test_req314_money_fixes import _pay
    from test_req325_not_received import NOT_RECEIVED, _reverse

    from app.core.config import get_settings
    from app.core.errors import AppError
    from app.services.finance_reads import invoice_rows, money_queue_rows, receipt_rows
    from app.services.payout_operations import campaign_money_position
    from app.services.payouts.common import lagos_day_for

    admin, owner, organization, campaign = _fixture(db_sessionmaker, "finance-lists")

    async def exercise():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="FINANCE-LISTS",
                amount="100.00",
                issued=True,
            )
            allocation = await _pay(
                session,
                organization=organization,
                admin=admin,
                terms=terms,
                reference="FINANCE-LISTS-P1",
                amount="40.00",
                observed_at=datetime.now(UTC),
            )
            cancellation = await _cancel_for_refund(
                session,
                campaign=campaign,
                admin=admin,
                cutoff=datetime.now(UTC) + timedelta(hours=1),
                monkeypatch=monkeypatch,
                reason="cancelled part paid",
            )
            assert cancellation.disposition == "cash_refund_due"

            mine = await invoice_rows(session, organization_id=organization.id)
            [invoice] = mine["items"]
            assert (invoice["state"], invoice["paid_amount"], invoice["outstanding_amount"]) == (
                "cancelled",
                Decimal("40.00"),
                Decimal("0.00"),
            )
            for term in (invoice["invoice_number"][-4:], campaign.name.upper()):
                found = await invoice_rows(session, search=term)
                assert invoice["id"] in [row["id"] for row in found["items"]], term
            assert (await invoice_rows(session, search="%_"))["total"] == 0

            settings = get_settings()
            refunds = await money_queue_rows(
                session, queue="refunds_due", settings=settings, organization_id=organization.id
            )
            assert [(row["kind"], row["amount"]) for row in refunds["items"]] == [
                ("refund", Decimal("40.00"))
            ]
            other = await money_queue_rows(
                session, queue="refunds_due", settings=settings, organization_id=uuid4()
            )
            assert other["total"] == 0

            # Next month, this payment is "last month"'s; this month it is not.
            today = lagos_day_for(datetime.now(UTC))
            next_month = (today.replace(day=28) + timedelta(days=4)).replace(day=1)
            later = datetime(next_month.year, next_month.month, 2, 12, tzinfo=UTC)
            last = await receipt_rows(session, month="last", now=later)
            assert allocation.receipt_id in [row["id"] for row in last["items"]]
            assert (await receipt_rows(session, month="last"))["total"] == 0
            named = await receipt_rows(session, search=organization.name[:6])
            assert [row["id"] for row in named["items"]] == [allocation.receipt_id]
            assert (await receipt_rows(session, search="no such company"))["total"] == 0

            await _reverse(session, admin, allocation.receipt_id, NOT_RECEIVED)
            [row] = (await receipt_rows(session, organization_id=organization.id))["items"]
            assert row["status"] == "not_received"
            # A payment that never arrived is not offered for a refund.
            position = await campaign_money_position(session, campaign_id=campaign.id)
            assert position["cancellation"]["payments"] == []

            for call in (
                lambda: invoice_rows(session, limit=0),
                lambda: receipt_rows(session, offset=-1),
                lambda: money_queue_rows(session, queue="to_fund", settings=settings, limit=101),
            ):
                with pytest.raises(AppError) as refused:
                    await call()
                assert refused.value.code == "PAGE_INVALID"
            with pytest.raises(AppError) as refused:
                await money_queue_rows(session, queue="overpaid", settings=settings)
            assert refused.value.code == "MONEY_QUEUE_INVALID"

    asyncio.run(exercise())


def test_cancelled_filter_holds_void_and_cancelled_invoices_and_not_a_paid_one(
    db_sessionmaker, monkeypatch
):
    """REQ-358 A9: Invoices > Cancelled returns exactly the rows whose state reads
    Cancelled (a cancelled campaign's unpaid balance, and void invoices), before
    paging. An invoice paid in full whose campaign was then cancelled stays Paid."""
    from datetime import timedelta

    from sqlalchemy import update
    from test_billing_corrections import _cancel_for_refund, _fixture
    from test_req314_money_fixes import _pay

    from app.models.billing import Invoice, InvoiceStatus
    from app.services.finance_reads import invoice_rows, invoice_state

    owing = _fixture(db_sessionmaker, "a9-owing")
    paid = _fixture(db_sessionmaker, "a9-paid")

    async def exercise():
        async with db_sessionmaker() as session:
            for (admin, owner, organization, campaign), amount, tag in (
                (owing, "40.00", "A9-OWING"),
                (paid, "100.00", "A9-PAID"),
            ):
                terms = await _accepted_terms(
                    session,
                    campaign=campaign,
                    admin=admin,
                    owner=owner,
                    reference=tag,
                    amount="100.00",
                    issued=True,
                )
                await _pay(
                    session,
                    organization=organization,
                    admin=admin,
                    terms=terms,
                    reference=f"{tag}-P1",
                    amount=amount,
                    observed_at=datetime.now(UTC),
                )
                await _cancel_for_refund(
                    session,
                    campaign=campaign,
                    admin=admin,
                    cutoff=datetime.now(UTC) + timedelta(hours=1),
                    monkeypatch=monkeypatch,
                    reason="cancelled",
                )

            async def listed(state, organization):
                page = await invoice_rows(session, state=state, organization_id=organization.id)
                return {row["state"] for row in page["items"]}, page["total"]

            # Cancelled with money unpaid: Cancelled, never Owing.
            assert await listed("cancelled", owing[2]) == ({"cancelled"}, 1)
            assert await listed("owing", owing[2]) == (set(), 0)
            # Paid in full, then cancelled: Paid, and not in the Cancelled filter.
            assert await listed("paid", paid[2]) == ({"paid"}, 1)
            assert await listed("cancelled", paid[2]) == (set(), 0)
            # A void invoice is in the Cancelled filter too.
            await session.execute(
                update(Invoice)
                .where(Invoice.organization_id == paid[2].id)
                .values(status=InvoiceStatus.VOID.value)
            )
            await session.flush()
            assert await listed("cancelled", paid[2]) == ({"void"}, 1)
            # One mapping for the list and the invoice read the Money tab chip uses.
            assert invoice_state("void", "unpaid") == "void"
            assert invoice_state("issued", "cancelled") == "cancelled"

    asyncio.run(exercise())
