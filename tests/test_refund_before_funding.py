"""Walk W1 (Q24): cash held for prepaid terms that never reached full funding
is refundable in full when the campaign is cancelled, because the refund window
never started and no production can have begun. W4: the Close-out read lists
each payment Record refund may use, with the most the refund write accepts.
W2/W6: payment events name their campaign in the activity tabs."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_campaign
from sqlalchemy import select
from test_billing_corrections import _cancel_for_refund, _fixture
from test_financial_authority import _funded_terms
from test_receipt_allocations import _accepted_terms
from test_req314_money_fixes import _pay
from test_req325_not_received import (
    NOT_RECEIVED,
    REFUND,
    _refund,
    _reverse,
    _split_funded_cancellation,
)

from app.core.errors import AppError
from app.models.billing import (
    Invoice,
    InvoiceCorrectionType,
    PaymentReceipt,
    ReceiptLifecycleEvent,
    ReceiptMethod,
)
from app.models.campaign import Campaign, CampaignStatus
from app.services.billing import authority as billing_authority
from app.services.billing.authority import record_production_start
from app.services.billing.invoices import invoice_payment_status, outstanding_invoice_totals
from app.services.billing.receipts import (
    allocate_payment_receipt,
    confirm_payment_receipt,
    record_payment_receipt,
)
from app.services.billing.settlements import record_invoice_correction
from app.services.payout_operations import campaign_money_position
from app.services.record_activity import list_record_activity


def _queue(client, headers, campaign_id) -> list[tuple[str, str | None]]:
    response = client.get(
        "/api/v1/admin/money-queues",
        headers=headers,
        params={"queue": "refunds_due", "campaign_id": str(campaign_id)},
    )
    assert response.status_code == 200, response.text
    return [(row["kind"], row["amount"]) for row in response.json()["items"]]


def _payments(client, headers, campaign_id) -> list[tuple[str, str]]:
    response = client.get(
        f"/api/v1/admin/payout-batches/campaigns/{campaign_id}/position", headers=headers
    )
    assert response.status_code == 200, response.text
    return [
        (row["receipt_id"], row["refund_due"])
        for row in response.json()["cancellation"]["payments"]
    ]


def _activity(client, headers, record_type, record_id) -> list[dict]:
    response = client.get(
        "/api/v1/admin/activity",
        headers=headers,
        params={"record_type": record_type, "record_id": str(record_id), "limit": 100},
    )
    assert response.status_code == 200, response.text
    return response.json()["items"]


def test_part_paid_campaign_cancelled_before_funding_refunds_the_cash_held(
    db_client, db_sessionmaker
):
    """₦500 confirmed against a ₦1,000 invoice, no funding approved, no
    production: the cancellation is a refund due for the ₦500, the invoice is
    closed, Finance sees the refund, takes no more payment, and recording the
    refund (reversal first, as the dialog does) clears the row."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "w1-unfunded")

    async def arrange():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="W1-UNFUNDED",
                amount="1000.00",
                issued=True,
            )
            allocation = await _pay(
                session,
                organization=organization,
                admin=admin,
                terms=terms,
                reference="W1-HALF",
                amount="500.00",
                observed_at=datetime.now(UTC),
            )
            (await session.get(Campaign, campaign.id)).status = CampaignStatus.APPROVED.value
            await session.commit()
            return terms, allocation.receipt_id

    terms, receipt_id = asyncio.run(arrange())
    headers = auth_headers(db_client, admin.email)
    cancelled = db_client.post(
        f"/api/v1/admin/campaigns/{campaign.id}/cancel",
        headers=headers,
        json={"client_request_id": "6d0f3c1e-1b1c-4d5e-9a6f-2a4b5c6d7e8f", "reason": "Withdrawn"},
    )
    assert cancelled.status_code == 201, cancelled.text
    assert cancelled.json()["disposition"] == "cash_refund_due"
    assert cancelled.json()["refundable_amount"] == "500.00"
    assert cancelled.json()["funding_authorized_at"] is None
    assert cancelled.json()["refund_eligibility_ends_at"] is None

    async def invoice_facts():
        async with db_sessionmaker() as session:
            invoice = await session.scalar(
                select(Invoice).where(Invoice.commercial_terms_id == terms.id)
            )
            status, funded = await invoice_payment_status(session, invoice)
            owed = (await outstanding_invoice_totals(session, [organization.id]))[organization.id]
            return status, funded, owed

    # Nothing more is owed on the invoice and no more payment is taken (D164).
    assert asyncio.run(invoice_facts()) == ("cancelled", Decimal("500.00"), [])
    assert _queue(db_client, headers, campaign.id) == [("refund", "500.00")]
    assert _payments(db_client, headers, campaign.id) == [(str(receipt_id), "500.00")]

    async def more_payment():
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as refused:
                await _pay(
                    session,
                    organization=organization,
                    admin=admin,
                    terms=terms,
                    reference="W1-LATE",
                    amount="100.00",
                    observed_at=datetime.now(UTC),
                )
            assert refused.value.code == "CAMPAIGN_CANCELLED_NO_PAYMENT"

    asyncio.run(more_payment())

    # The Record refund dialog's two calls, in order.
    reversed_ = db_client.post(
        f"/api/v1/admin/receipts/{receipt_id}/reverse",
        headers=headers,
        json={"kind": "refund", "reason": "Return the payment after the cancellation"},
    )
    assert reversed_.status_code == 200, reversed_.text
    refunded = db_client.post(
        "/api/v1/admin/refunds",
        headers=headers,
        json={
            "commercial_terms_id": str(terms.id),
            "receipt_id": str(receipt_id),
            "amount": "500.00",
            "settlement_provider": "bank_transfer",
            "external_reference": "W1-REFUND",
            "reason": "Returned the payment",
        },
    )
    assert refunded.status_code == 200, refunded.text
    assert _queue(db_client, headers, campaign.id) == []
    assert _payments(db_client, headers, campaign.id) == []

    # W2: the payment's events name the campaign on the company's activity and
    # are on the campaign's own; W6: the internal confirmation check is not.
    payment_actions = [
        "billing.receipt.observed",
        "billing.receipt.reversed",
        "billing.refund.recorded",
    ]
    for record_type, record_id in (("company", organization.id), ("campaign", campaign.id)):
        rows = _activity(db_client, headers, record_type, record_id)
        actions = {row["action"] for row in rows}
        assert set(payment_actions) <= actions, (record_type, actions)
        assert "billing.receipt.confirmation_checked" not in actions
        assert {row["campaign"]["id"] for row in rows if row["action"] in payment_actions} == {
            str(campaign.id)
        }, record_type


def test_funded_campaign_cancelled_after_the_window_is_still_not_due(db_sessionmaker, monkeypatch):
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "w1-closed")

    async def scenario():
        async with db_sessionmaker() as session:
            await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="W1-CLOSED",
            )
            cancellation = await _cancel_for_refund(
                session,
                campaign=campaign,
                admin=admin,
                cutoff=datetime.now(UTC) + timedelta(hours=25),
                monkeypatch=monkeypatch,
                reason="cancelled after the standard wait",
            )
            assert cancellation.disposition == "cash_refund_not_due"
            assert cancellation.refundable_amount == Decimal("0.00")
            assert cancellation.funding_authorized_at is not None
            position = await campaign_money_position(session, campaign_id=campaign.id)
            assert position["cancellation"]["payments"] == []

    asyncio.run(scenario())


def test_refundable_payments_follow_partial_refunds_and_payments_not_received(
    db_sessionmaker, monkeypatch
):
    """R1 = 60 partly refunded (20), R2 = 40 not received: only R1 is listed,
    with 40; the list adds up to refund_still_due, and the refund write accepts
    exactly that and nothing more."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "w4-payments")

    async def scenario():
        async with db_sessionmaker() as session:
            terms, r1, r2, cancellation = await _split_funded_cancellation(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                monkeypatch=monkeypatch,
            )
            position = await campaign_money_position(session, campaign_id=campaign.id)
            assert sorted(
                (row["receipt_id"], row["refund_due"])
                for row in position["cancellation"]["payments"]
            ) == sorted([(r1.receipt_id, Decimal("60.00")), (r2.receipt_id, Decimal("40.00"))])

            await _reverse(session, admin, r1.receipt_id, REFUND)
            await _refund(session, admin, terms, r1.receipt_id, "20.00", "W4-R1-PART")
            await _reverse(session, admin, r2.receipt_id, NOT_RECEIVED, "R2 bounced")
            rows, _ = await list_record_activity(
                session, record_type="campaign", record_id=campaign.id, limit=100, offset=0
            )
            assert [
                row.campaign["id"] for row in rows if row.action == "billing.receipt.reversed"
            ] == [campaign.id, campaign.id]  # the refund and the not-received reversals
            position = await campaign_money_position(session, campaign_id=campaign.id)
            payments = position["cancellation"]["payments"]
            assert [(row["receipt_id"], row["refund_due"]) for row in payments] == [
                (r1.receipt_id, Decimal("40.00"))
            ]
            assert position["cancellation"]["refund_still_due"] == Decimal("40.00")
            assert sum(row["refund_due"] for row in payments) == Decimal("40.00")

            with pytest.raises(AppError):
                await _refund(session, admin, terms, r1.receipt_id, "40.01", "W4-R1-OVER")
            await _refund(session, admin, terms, r1.receipt_id, "40.00", "W4-R1-REST")
            position = await campaign_money_position(session, campaign_id=campaign.id)
            assert position["cancellation"]["payments"] == []
            assert position["cancellation"]["refund_still_due"] == Decimal("0.00")

    asyncio.run(scenario())


async def _debit_note(session, admin, terms, reference: str) -> None:
    invoice = await session.scalar(select(Invoice).where(Invoice.commercial_terms_id == terms.id))
    await record_invoice_correction(
        session,
        invoice_id=invoice.id,
        actor_user_id=admin.id,
        correction_reference=reference,
        correction_type=InvoiceCorrectionType.DEBIT_NOTE,
        net_amount="40.00",
        reason="extra work",
    )


def test_a_debit_note_after_the_window_closed_does_not_reopen_it(db_sessionmaker, monkeypatch):
    """(a) Paid in full, the 24 hours pass, then a debit note raises the
    invoice: the window opened and closed, so nothing is refunded and the
    balance is still owed."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "window-debit-late")

    async def scenario():
        async with db_sessionmaker() as session:
            terms, _, _ = await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="WINDOW-LATE",
            )
            await _debit_note(session, admin, terms, "window-late-debit")
            cancellation = await _cancel_for_refund(
                session,
                campaign=campaign,
                admin=admin,
                cutoff=datetime.now(UTC) + timedelta(hours=25),
                monkeypatch=monkeypatch,
                reason="cancelled after the window",
            )
            assert cancellation.disposition == "cash_refund_not_due"
            assert cancellation.refundable_amount == Decimal("0.00")
            assert cancellation.funding_authorized_at is not None
            invoice = await session.scalar(
                select(Invoice).where(Invoice.commercial_terms_id == terms.id)
            )
            assert await invoice_payment_status(session, invoice) == (
                "partially_paid",
                Decimal("100.00"),
            )
            position = await campaign_money_position(session, campaign_id=campaign.id)
            assert position["cancellation"]["payments"] == []

    asyncio.run(scenario())


def test_a_debit_note_inside_the_window_keeps_the_refund_due(db_sessionmaker, monkeypatch):
    """(b) Paid in full, a debit note and the cancellation both inside the 24
    hours: the window is open, so the cash held is refunded, with the funding
    time and eligibility end both set."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "window-debit-inside")

    async def scenario():
        async with db_sessionmaker() as session:
            terms, allocation, _ = await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="WINDOW-INSIDE",
            )
            await _debit_note(session, admin, terms, "window-inside-debit")
            cancellation = await _cancel_for_refund(
                session,
                campaign=campaign,
                admin=admin,
                cutoff=datetime.now(UTC) + timedelta(hours=1),
                monkeypatch=monkeypatch,
                reason="cancelled inside the window",
            )
            assert cancellation.disposition == "cash_refund_due"
            assert cancellation.refundable_amount == Decimal("100.00")
            assert cancellation.funding_authorized_at is not None
            assert cancellation.refund_eligibility_ends_at is not None
            position = await campaign_money_position(session, campaign_id=campaign.id)
            assert [
                (row["receipt_id"], row["refund_due"], row["split"])
                for row in position["cancellation"]["payments"]
            ] == [(allocation.receipt_id, Decimal("100.00"), False)]

    asyncio.run(scenario())


def test_a_payment_split_over_two_campaigns_is_marked_split_until_reversed(
    db_sessionmaker, monkeypatch
):
    """R1 = 110 funds campaign A (60) and campaign B (50); R2 = 40 funds A
    only. A is cancelled with a refund due: R1 is split, R2 is not; once R1 is
    reversed it is no longer split."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "split-payment")
    other = create_test_campaign(
        db_sessionmaker, organization_id=organization.id, created_by_user_id=admin.id
    )

    async def scenario():
        async with db_sessionmaker() as session:
            terms_a = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="SPLIT-A",
                amount="100.00",
                issued=True,
            )
            terms_b = await _accepted_terms(
                session,
                campaign=other,
                admin=admin,
                owner=owner,
                reference="SPLIT-B",
                amount="50.00",
                issued=True,
            )
            shared = await record_payment_receipt(
                session,
                organization_id=organization.id,
                actor_user_id=admin.id,
                method=ReceiptMethod.MANUAL_TRANSFER,
                provider="bank-transfer",
                external_transaction_id="SPLIT-R1",
                amount="110.00",
                currency="NGN",
                payer_name="Advertiser",
                evidence_reference="SPLIT-R1-EVIDENCE",
                observed_at=datetime.now(UTC),
            )
            await confirm_payment_receipt(
                session,
                receipt_id=shared.id,
                actor_user_id=admin.id,
                expected_amount="110.00",
                expected_currency="NGN",
            )
            for terms, amount in ((terms_a, "60.00"), (terms_b, "50.00")):
                await allocate_payment_receipt(
                    session,
                    receipt_id=shared.id,
                    commercial_terms_id=terms.id,
                    actor_user_id=admin.id,
                    amount=amount,
                )
            own = await _pay(
                session,
                organization=organization,
                admin=admin,
                terms=terms_a,
                reference="SPLIT-R2",
                amount="40.00",
                observed_at=datetime.now(UTC),
            )
            cancellation = await _cancel_for_refund(
                session,
                campaign=campaign,
                admin=admin,
                cutoff=datetime.now(UTC) + timedelta(hours=1),
                monkeypatch=monkeypatch,
                reason="cancel campaign A",
            )
            assert cancellation.disposition == "cash_refund_due"

            async def rows():
                position = await campaign_money_position(session, campaign_id=campaign.id)
                return {
                    row["receipt_id"]: row["split"] for row in position["cancellation"]["payments"]
                }

            assert await rows() == {shared.id: True, own.receipt_id: False}
            await _reverse(session, admin, shared.id, REFUND)
            assert await rows() == {shared.id: False, own.receipt_id: False}

    asyncio.run(scenario())


# --- REQ-389 (D206): a campaign cancelled before any payment closes its invoice ---


def _cancel_by_route(client, headers, campaign_id):
    response = client.post(
        f"/api/v1/admin/campaigns/{campaign_id}/cancel",
        headers=headers,
        json={"client_request_id": str(uuid4()), "reason": "Withdrawn before paying"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _invoice_row(db_sessionmaker, terms_id):
    async def read():
        async with db_sessionmaker() as session:
            invoice = await session.scalar(
                select(Invoice).where(Invoice.commercial_terms_id == terms_id)
            )
            status, funded = await invoice_payment_status(session, invoice)
            owed = (await outstanding_invoice_totals(session, [invoice.organization_id]))[
                invoice.organization_id
            ]
            row = (
                invoice.status,
                invoice.gross_amount,
                invoice.net_amount,
                invoice.tax_amount,
                invoice.issued_at,
            )
            return row, (status, funded, owed)

    return asyncio.run(read())


def test_unpaid_campaign_cancelled_closes_its_invoice(db_client, db_sessionmaker):
    """An approved campaign with an issued ₦1,000 invoice and no payment is
    cancelled: nothing is owed, the invoice reads cancelled, no payment is taken
    (online or by transfer, nothing half-saved), nothing is listed as a refund,
    and the invoice row itself is untouched."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "r389-a1-unpaid")

    async def arrange():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="R389-A1-UNPAID",
                amount="1000.00",
                issued=True,
            )
            (await session.get(Campaign, campaign.id)).status = CampaignStatus.APPROVED.value
            await session.commit()
            return terms

    terms = asyncio.run(arrange())
    before, _ = _invoice_row(db_sessionmaker, terms.id)
    headers = auth_headers(db_client, admin.email)
    cancelled = _cancel_by_route(db_client, headers, campaign.id)
    assert cancelled["disposition"] == "no_settlement"
    assert cancelled["refundable_amount"] == "0.00"

    after, facts = _invoice_row(db_sessionmaker, terms.id)
    assert after == before
    assert facts == ("cancelled", Decimal("0.00"), [])
    assert _queue(db_client, headers, campaign.id) == []

    async def more_payment():
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as refused:
                await _pay(
                    session,
                    organization=organization,
                    admin=admin,
                    terms=terms,
                    reference="R389-A1-LATE",
                    amount="1000.00",
                    observed_at=datetime.now(UTC),
                )
            assert refused.value.code == "CAMPAIGN_CANCELLED_NO_PAYMENT"

    asyncio.run(more_payment())

    # A Record payment page left open across the cancellation is refused whole.
    transfer = db_client.post(
        "/api/v1/admin/billing/manual-transfers",
        headers=headers,
        json={
            "organization_id": str(organization.id),
            "commercial_terms_id": str(terms.id),
            "external_transaction_id": "R389-A1-TRANSFER",
            "observed_amount": "1000.00",
            "expected_amount": "1000.00",
            "currency": "NGN",
            "payer_name": "Advertiser",
            "evidence_reference": "R389-A1-TRANSFER-EVIDENCE",
            "observed_at": datetime.now(UTC).isoformat(),
        },
    )
    assert transfer.status_code == 409, transfer.text
    assert transfer.json()["error"]["code"] == "CAMPAIGN_CANCELLED_NO_PAYMENT"

    async def receipts():
        async with db_sessionmaker() as session:
            ids = list(
                await session.scalars(
                    select(PaymentReceipt.id).where(
                        PaymentReceipt.organization_id == organization.id
                    )
                )
            )
            lifecycle = list(
                await session.scalars(
                    select(ReceiptLifecycleEvent.id).where(
                        ReceiptLifecycleEvent.receipt_id.in_(ids)
                    )
                )
            )
            return ids, lifecycle

    assert asyncio.run(receipts()) == ([], [])


def test_reversed_payment_then_cancelled_closes_the_invoice(db_client, db_sessionmaker):
    """₦500 paid, then reversed as never received, then cancelled before any
    production: nothing is held and no work began, so the invoice closes."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "r389-a1-reversed")

    async def arrange():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="R389-A1-REVERSED",
                amount="1000.00",
                issued=True,
            )
            allocation = await _pay(
                session,
                organization=organization,
                admin=admin,
                terms=terms,
                reference="R389-A1-HALF",
                amount="500.00",
                observed_at=datetime.now(UTC),
            )
            await _reverse(session, admin, allocation.receipt_id, NOT_RECEIVED, "bounced")
            (await session.get(Campaign, campaign.id)).status = CampaignStatus.APPROVED.value
            await session.commit()
            return terms

    terms = asyncio.run(arrange())
    before, _ = _invoice_row(db_sessionmaker, terms.id)
    headers = auth_headers(db_client, admin.email)
    cancelled = _cancel_by_route(db_client, headers, campaign.id)
    assert cancelled["disposition"] == "no_settlement"
    assert cancelled["refundable_amount"] == "0.00"
    after, facts = _invoice_row(db_sessionmaker, terms.id)
    assert after == before
    assert facts == ("cancelled", Decimal("0.00"), [])
    assert _queue(db_client, headers, campaign.id) == []


def test_cancel_after_production_with_reversed_payment_still_owes(db_sessionmaker, monkeypatch):
    """Production started, then the only payment was reversed: work was done,
    so the cancellation stays "no cash refund due" and the invoice stays owing."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "r389-a1-produced")

    async def scenario():
        async with db_sessionmaker() as session:
            terms, allocation, _ = await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="R389-A1-PRODUCED",
            )

            async def after_standard_wait(_session):
                return allocation.allocated_at + timedelta(hours=24)

            monkeypatch.setattr(billing_authority, "database_clock", after_standard_wait)
            await record_production_start(session, campaign_id=campaign.id, actor_user_id=admin.id)
            await _reverse(session, admin, allocation.receipt_id, NOT_RECEIVED, "bounced")
            cancellation = await _cancel_for_refund(
                session,
                campaign=campaign,
                admin=admin,
                cutoff=allocation.allocated_at + timedelta(hours=26),
                monkeypatch=monkeypatch,
                reason="cancel after production with the payment reversed",
            )
            assert cancellation.disposition == "cash_refund_not_due"
            invoice = await session.scalar(
                select(Invoice).where(Invoice.commercial_terms_id == terms.id)
            )
            assert await invoice_payment_status(session, invoice) == ("unpaid", Decimal("0.00"))

    asyncio.run(scenario())


def test_unpaid_invoice_credited_to_zero_then_cancelled_reads_cancelled(db_client, db_sessionmaker):
    """Finance credits an unpaid ₦1,000 invoice down to nothing, then the campaign
    is cancelled with no settlement: the invoice reads cancelled, not paid."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "r389-a1-credited")

    async def arrange():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="R389-A1-CREDITED",
                amount="1000.00",
                issued=True,
            )
            invoice = await session.scalar(
                select(Invoice).where(Invoice.commercial_terms_id == terms.id)
            )
            await record_invoice_correction(
                session,
                invoice_id=invoice.id,
                actor_user_id=admin.id,
                correction_reference="r389-a1-credit-all",
                correction_type=InvoiceCorrectionType.CREDIT_NOTE,
                net_amount="1000.00",
                reason="nothing will be charged",
            )
            (await session.get(Campaign, campaign.id)).status = CampaignStatus.APPROVED.value
            await session.commit()
            return terms

    terms = asyncio.run(arrange())
    headers = auth_headers(db_client, admin.email)
    assert _cancel_by_route(db_client, headers, campaign.id)["disposition"] == "no_settlement"
    _, facts = _invoice_row(db_sessionmaker, terms.id)
    assert facts == ("cancelled", Decimal("0.00"), [])
