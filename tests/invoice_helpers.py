"""Take accepted terms the way every campaign goes: invoice, full payment, funding
approval, the advertiser's waiver of the 24 hours, production."""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import select

from app.core.config import Settings
from app.models.billing import (
    Invoice,
    InvoiceStatus,
    IssuerVerificationStatus,
    PaymentReceipt,
    ReceiptMethod,
)
from app.services.billing.authority import (
    record_expedited_production_waiver,
    record_prepaid_cash_authorization,
    record_production_start,
)
from app.services.billing.common import (
    EXPEDITED_WAIVER_WORDING,
    EXPEDITED_WAIVER_WORDING_HASH,
    EXPEDITED_WAIVER_WORDING_VERSION,
)
from app.services.billing.invoices import (
    create_invoice_draft,
    issue_invoice,
    record_invoice_issuer_profile,
)
from app.services.billing.receipts import (
    allocate_payment_receipt,
    confirm_payment_receipt,
    record_payment_receipt,
)


def _test_settings() -> Settings:
    return Settings(
        environment="test",
        database_url=None,
        redis_url=None,
        jwt_secret_key="test-secret-key-at-least-32-bytes",
    )


async def issue_test_invoice(session, *, terms, admin, settings: Settings | None = None) -> Invoice:
    """Issue the invoice for accepted terms through the real services (idempotent).

    Reuses an existing draft or issued invoice for the terms, so funding helpers may call it
    whether or not the test already created one.
    """
    settings = settings or _test_settings()
    existing = await session.scalar(select(Invoice).where(Invoice.commercial_terms_id == terms.id))
    if existing is not None and existing.status == InvoiceStatus.ISSUED:
        return existing
    issuer = await record_invoice_issuer_profile(
        session,
        actor_user_id=admin.id,
        legal_name="Terrax Media",
        tax_identification_number="TEST-TIN-ONLY",
        registered_address="Test fixture address, Abuja",
        country_code="NG",
        invoice_wording="VAT-inclusive test fixture invoice",
        numbering_prefix="TST",
        verification_status=IssuerVerificationStatus.SYNTHETIC,
        external_input_reference="SYNTHETIC-TEST-INVOICE-HELPER",
        settings=settings,
    )
    draft = existing or await create_invoice_draft(
        session, commercial_terms_id=terms.id, actor_user_id=admin.id
    )
    return await issue_invoice(
        session,
        invoice_id=draft.id,
        issuer_profile_id=issuer.id,
        actor_user_id=admin.id,
        settings=settings,
    )


async def pay(session, *, terms, admin, amount=None, reference=None) -> PaymentReceipt:
    """A confirmed bank transfer towards the terms' invoice: the whole price unless told."""
    amount = str(amount or terms.gross_amount)
    reference = reference or f"PAY-{uuid4().hex[:12]}"
    receipt = await record_payment_receipt(
        session,
        organization_id=terms.organization_id,
        actor_user_id=admin.id,
        method=ReceiptMethod.MANUAL_TRANSFER,
        provider="synthetic-test-bank",
        external_transaction_id=reference,
        amount=amount,
        currency=terms.currency,
        payer_name="Synthetic Advertiser",
        evidence_reference=f"synthetic:{reference}",
        observed_at=datetime.now(UTC),
    )
    await confirm_payment_receipt(
        session,
        receipt_id=receipt.id,
        actor_user_id=admin.id,
        expected_amount=amount,
        expected_currency=terms.currency,
    )
    await issue_test_invoice(session, terms=terms, admin=admin)
    await allocate_payment_receipt(
        session,
        receipt_id=receipt.id,
        commercial_terms_id=terms.id,
        actor_user_id=admin.id,
        amount=amount,
    )
    return receipt


async def approve_funding(session, *, campaign_id, admin, limit):
    """Finance's approval, with the most the campaign's drivers may earn."""
    return await record_prepaid_cash_authorization(
        session,
        campaign_id=campaign_id,
        actor_user_id=admin.id,
        max_driver_liability=str(limit),
        reason="synthetic funding approval",
    )


async def waive_wait(session, *, campaign_id, owner_id):
    return await record_expedited_production_waiver(
        session,
        campaign_id=campaign_id,
        actor_user_id=owner_id,
        wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
        accepted_wording=EXPEDITED_WAIVER_WORDING,
        accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
    )


async def pay_and_start(session, *, terms, admin, owner_id, limit=None):
    """Every step at once, for a test about something else."""
    campaign_id = terms.campaign_id
    await pay(session, terms=terms, admin=admin)
    await approve_funding(
        session, campaign_id=campaign_id, admin=admin, limit=limit or terms.gross_amount
    )
    waiver = await waive_wait(session, campaign_id=campaign_id, owner_id=owner_id)
    return await record_production_start(
        session, campaign_id=campaign_id, actor_user_id=admin.id, waiver_id=waiver.id
    )
