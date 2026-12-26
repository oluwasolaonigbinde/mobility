from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request, status
from sqlalchemy import select

from app.adapters.payments import PaymentGatewayAdapter, PaymentGatewayUnavailableError
from app.adapters.payments.paystack import (
    PaystackNotFinalError,
    PaystackNotFoundError,
    PaystackOutcomeUnknownError,
    build_payment_gateway_adapter,
)
from app.api.v1.dependencies import (
    AdvertiserUserDependency,
    PaymentEventEnqueuerDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core import clock
from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.core.webhook_body import read_webhook_body
from app.models.billing import (
    CommercialQuotationRevision,
    CommercialQuoteRequest,
    CommercialTerms,
    ExpeditedProductionWaiver,
    Invoice,
    InvoiceCorrection,
    PaymentCheckoutStatus,
    ProductionStart,
    QuoteRequestSource,
    RefundSettlement,
)
from app.models.campaign import Campaign, CampaignStatus
from app.models.user import User
from app.schemas.billing import (
    AdminCampaignCommercialRead,
    AdvertiserCampaignCommercialRead,
    AdvertiserQuoteRequestRead,
    BillingHistoryEntry,
    BudgetCheckRead,
    BudgetResumeCreate,
    BudgetTransitionRead,
    CampaignCommercialRead,
    CancellationRefundRead,
    CommercialTermsRead,
    CompanyProfileRead,
    CompanyProfileUpdate,
    FinancialAuthorityCreate,
    FinancialAuthorityRead,
    InvoiceCorrectionCreate,
    InvoiceCorrectionRead,
    InvoiceListPage,
    InvoiceListRow,
    InvoiceRead,
    IssuerProfileCreate,
    IssuerProfileRead,
    ManualTransferCreate,
    ManualTransferResult,
    MoneyQueuePage,
    OpenQuoteRequestPage,
    OpenQuoteRequestRead,
    PaymentCheckoutRead,
    PaymentWebhookReceipt,
    ProductionStartCreate,
    ProductionStartRead,
    QuoteAccept,
    QuoteRequestCreate,
    QuoteRequestRead,
    QuoteRevisionCreate,
    QuoteRevisionRead,
    ReceiptListPage,
    ReceiptNonReceiptRead,
    ReceiptNotReceivedCreate,
    ReceiptRead,
    ReceiptReverse,
    RefundCreate,
    SettlementRead,
    UnappliedReceiptRead,
    WaiverCopyRead,
    WaiverCreate,
    WaiverRead,
)
from app.schemas.campaign_assignments import TripStop
from app.services.admin_authorization import require_active_admin
from app.services.billing.authority import (
    _latest_financial_authorization,
    driver_pay_needed,
    early_start_available,
    effective_financial_authorization,
    funding_change_outcome,
    printing_from,
    production_can_start,
    record_expedited_production_waiver,
    record_prepaid_cash_authorization,
    record_production_start,
    trips_stopped_by,
)
from app.services.billing.budget import (
    campaign_budget_check,
    resume_campaign_after_budget_pause,
)
from app.services.billing.checkout import (
    checkout_reference_lock,
    close_abandoned_checkout,
    get_advertiser_payment_checkout,
    initialize_invoice_payment_checkout,
    prepare_invoice_payment_checkout,
)
from app.services.billing.common import (
    EXPEDITED_WAIVER_WORDING,
    EXPEDITED_WAIVER_WORDING_HASH,
    EXPEDITED_WAIVER_WORDING_VERSION,
)
from app.services.billing.gateway import (
    ingest_payment_gateway_webhook,
    ingest_verified_payment_event,
)
from app.services.billing.invoices import (
    configured_invoice_issuer,
    invoice_payment_status,
    issue_terms_invoice,
    record_invoice_issuer_profile,
)
from app.services.billing.queries import (
    adjusted_invoice_obligation,
    amount_owed,
    billing_history,
    cancellation_refund,
    cancellation_refuses_payment,
    unapplied_gateway_receipts,
)
from app.services.billing.quotes import (
    accept_quotation_revision,
    guaranteed_days_fit,
    list_open_quote_requests,
    record_quotation_revision,
    request_custom_quote,
)
from app.services.billing.receipts import (
    process_manual_bank_transfer,
    record_receipt_not_received,
    reverse_payment_receipt,
)
from app.services.billing.settlements import (
    record_invoice_correction,
    record_refund_settlement,
    refund_window,
)
from app.services.campaign_lifecycle import campaign_display_status
from app.services.design_changes import design_wont_print
from app.services.finance_reads import (
    invoice_row,
    invoice_rows,
    invoice_state,
    money_queue_rows,
    receipt_rows,
)
from app.services.organizations import (
    get_advertiser_organization_for_user,
    get_company_profile,
    update_company_profile,
)
from app.services.payout_rule_serialization import database_clock

router = APIRouter(tags=["Commercial billing"])


def get_payment_gateway_adapter(settings: SettingsDependency) -> PaymentGatewayAdapter:
    return build_payment_gateway_adapter(settings)


PaymentGatewayDependency = Annotated[PaymentGatewayAdapter, Depends(get_payment_gateway_adapter)]


async def _invoice_read(
    session: SessionDependency, invoice: Invoice, settings: Settings
) -> InvoiceRead:
    adapter = build_payment_gateway_adapter(settings)
    payment_status, funded_amount = await invoice_payment_status(session, invoice)
    corrections = list(
        await session.scalars(
            select(InvoiceCorrection)
            .where(InvoiceCorrection.invoice_id == invoice.id)
            .order_by(InvoiceCorrection.sequence_number)
        )
    )
    design_change_id = await session.scalar(
        select(CommercialTerms.design_change_id).where(
            CommercialTerms.id == invoice.commercial_terms_id
        )
    )
    return InvoiceRead.model_validate(invoice).model_copy(
        update={
            "design_change_id": design_change_id,
            "design_wont_print": await design_wont_print(session, design_change_id),
            "online_payment_available": bool(
                adapter.provider_name != "disabled"
                and settings.paystack_checkout_return_url.strip()
            ),
            "effective_obligation_amount": await adjusted_invoice_obligation(session, invoice.id),
            "funded_amount": funded_amount,
            "payment_status": payment_status,
            "state": invoice_state(invoice.status, payment_status),
            "corrections": [
                InvoiceCorrectionRead.model_validate(correction) for correction in corrections
            ],
        }
    )


async def _campaign_commercial_state(
    session: SessionDependency,
    *,
    campaign: Campaign,
    settings: Settings,
) -> CampaignCommercialRead:
    campaign_id = campaign.id
    quote_request = await session.scalar(
        select(CommercialQuoteRequest).where(
            CommercialQuoteRequest.campaign_id == campaign_id,
            CommercialQuoteRequest.design_change_id.is_(None),
        )
    )
    revisions = (
        list(
            await session.scalars(
                select(CommercialQuotationRevision)
                .where(CommercialQuotationRevision.quote_request_id == quote_request.id)
                .order_by(CommercialQuotationRevision.revision_number)
            )
        )
        if quote_request is not None
        else []
    )
    terms = await session.scalar(
        select(CommercialTerms).where(
            CommercialTerms.campaign_id == campaign_id, CommercialTerms.design_change_id.is_(None)
        )
    )
    invoices = list(
        await session.scalars(
            select(Invoice).where(Invoice.campaign_id == campaign_id).order_by(Invoice.created_at)
        )
    )
    financial_authority = await _latest_financial_authorization(session, campaign_id)
    waiver = await session.scalar(
        select(ExpeditedProductionWaiver).where(
            ExpeditedProductionWaiver.campaign_id == campaign_id
        )
    )
    production_start = await session.scalar(
        select(ProductionStart).where(ProductionStart.campaign_id == campaign_id)
    )
    settlements = list(
        await session.scalars(
            select(RefundSettlement)
            .where(RefundSettlement.campaign_id == campaign_id)
            .order_by(RefundSettlement.recorded_at)
        )
    )
    budget_check = await campaign_budget_check(session, campaign=campaign)
    wait_ends, refund_until = (
        await _printing_wait(session, terms) if terms is not None else (None, None)
    )
    return CampaignCommercialRead(
        quote_request=quote_request,
        revisions=revisions,
        terms=terms,
        invoices=[await _invoice_read(session, invoice, settings) for invoice in invoices],
        financial_authority=financial_authority,
        expedited_waiver_copy=WaiverCopyRead(
            wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
            accepted_wording=EXPEDITED_WAIVER_WORDING,
            accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
        ),
        waiver=waiver,
        production_start=production_start,
        settlements=settlements,
        budget_check=BudgetCheckRead.model_validate(budget_check) if budget_check else None,
        accepts_payments=await cancellation_refuses_payment(session, campaign_id) is None,
        amount_owed=await amount_owed(session, terms) if terms is not None else None,
        printing_from=wait_ends,
        refund_until=refund_until,
        early_start_available=terms is not None and await early_start_available(session, terms),
        refund=await _refund_read(session, campaign_id),
        guarantee_fits=terms is not None
        or not revisions
        or guaranteed_days_fit(
            revisions[-1].production_scope.get("guarantee"),
            campaign,
            now=await database_clock(session),
        ),
    )


async def _printing_wait(
    session: SessionDependency, terms: CommercialTerms
) -> tuple[datetime | None, datetime | None]:
    """When printing may start by itself and until when cancelling gives a refund, while the
    advertiser waits for the first; none otherwise."""
    if not await early_start_available(session, terms):
        return None, None
    wait_ends = await printing_from(session, terms)
    if wait_ends is None:
        return None, None
    _, refund_until, _ = await refund_window(session, terms)
    still_open = refund_until is not None and refund_until > await database_clock(session)
    return wait_ends, refund_until if still_open else None


async def _refund_read(
    session: SessionDependency, campaign_id: UUID
) -> CancellationRefundRead | None:
    refund = await cancellation_refund(session, campaign_id)
    return CancellationRefundRead(still_due=refund[0], returned=refund[1]) if refund else None


async def _trips_stop(session: SessionDependency, campaign: Campaign) -> TripStop | None:
    """Only a running campaign has trips to stop."""
    running = campaign_display_status(campaign.status, campaign.end_at) == CampaignStatus.ACTIVE
    return await trips_stopped_by(session, campaign_id=campaign.id) if running else None


@router.get("/advertiser/company", response_model=CompanyProfileRead)
async def advertiser_company(
    user: AdvertiserUserDependency, session: SessionDependency
) -> CompanyProfileRead:
    return CompanyProfileRead.model_validate(
        await get_company_profile(session, actor_user_id=user.id)
    )


@router.patch("/advertiser/company", response_model=CompanyProfileRead)
async def advertiser_update_company(
    payload: CompanyProfileUpdate,
    user: AdvertiserUserDependency,
    session: SessionDependency,
) -> CompanyProfileRead:
    company = await update_company_profile(
        session,
        actor_user_id=user.id,
        organization_id=None,
        changes=payload.model_dump(exclude_unset=True),
    )
    await session.commit()
    return CompanyProfileRead.model_validate(company)


@router.get(
    "/admin/advertiser-organizations/{organization_id}/company",
    response_model=CompanyProfileRead,
)
async def admin_company(
    organization_id: UUID,
    user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> CompanyProfileRead:
    return CompanyProfileRead.model_validate(
        await get_company_profile(session, actor_user_id=user.id, organization_id=organization_id)
    )


_COMPANY_BILLING_FIELDS = frozenset(
    {
        "billing_email",
        "billing_contact_name",
        "billing_contact_phone",
        "address_line_1",
        "address_line_2",
        "address_city",
        "address_region",
        "address_postal_code",
        "address_country_code",
        "country_code",
        "currency",
    }
)


def company_update_capabilities(changes: dict[str, object]) -> list[Capability]:
    needed: list[Capability] = []
    if set(changes) & _COMPANY_BILLING_FIELDS:
        needed.append(Capability.ADVERTISERS_BILLING_DETAILS)
    if set(changes) - _COMPANY_BILLING_FIELDS - {"status"} or not changes:
        needed.append(Capability.ADVERTISERS_MANAGE)
    if "status" in changes:
        needed.append(Capability.STAFF_MANAGE)
    return needed


@router.patch(
    "/admin/advertiser-organizations/{organization_id}/company",
    response_model=CompanyProfileRead,
)
async def admin_update_company(
    organization_id: UUID,
    payload: CompanyProfileUpdate,
    user: Annotated[
        User,
        staff(
            Capability.ADVERTISERS_BILLING_DETAILS,
            Capability.ADVERTISERS_MANAGE,
            Capability.STAFF_MANAGE,
        ),
    ],
    session: SessionDependency,
) -> CompanyProfileRead:
    changes = payload.model_dump(exclude_unset=True)
    # REQ-346 M7: a patch needs every capability its fields implicate.
    for capability in company_update_capabilities(changes):
        await require_active_admin(session, user.id, capability=capability)
    company = await update_company_profile(
        session,
        actor_user_id=user.id,
        organization_id=organization_id,
        changes=changes,
    )
    await session.commit()
    return CompanyProfileRead.model_validate(company)


@router.post(
    "/advertiser/campaigns/{campaign_id}/quote-request",
    response_model=AdvertiserQuoteRequestRead,
    status_code=status.HTTP_201_CREATED,
)
async def advertiser_request_quote(
    campaign_id: UUID,
    payload: QuoteRequestCreate,
    user: AdvertiserUserDependency,
    session: SessionDependency,
) -> AdvertiserQuoteRequestRead:
    result = await request_custom_quote(
        session,
        campaign_id=campaign_id,
        actor_user_id=user.id,
        source=QuoteRequestSource.IN_PLATFORM,
        request_details=payload.request_details | {"guarantee": payload.guarantee},
    )
    await session.commit()
    return AdvertiserQuoteRequestRead.model_validate(result)


@router.post(
    "/admin/campaigns/{campaign_id}/quote-request",
    response_model=QuoteRequestRead,
    status_code=status.HTTP_201_CREATED,
)
async def admin_record_external_quote_request(
    campaign_id: UUID,
    payload: QuoteRequestCreate,
    user: Annotated[User, staff(Capability.QUOTES_MANAGE)],
    session: SessionDependency,
) -> QuoteRequestRead:
    result = await request_custom_quote(
        session,
        campaign_id=campaign_id,
        actor_user_id=user.id,
        source=QuoteRequestSource.EXTERNAL_RECORDED,
        request_details=payload.request_details | {"guarantee": payload.guarantee},
    )
    await session.commit()
    return QuoteRequestRead.model_validate(result)


@router.get("/admin/quote-requests/open", response_model=OpenQuoteRequestPage)
async def admin_open_quote_requests(
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    oldest_first: bool = False,
) -> OpenQuoteRequestPage:
    """D167: quote requests staff haven't answered yet, for the Work queue."""
    rows, total = await list_open_quote_requests(
        session, limit=limit, offset=offset, oldest_first=oldest_first
    )
    return OpenQuoteRequestPage(
        items=[OpenQuoteRequestRead.model_validate(row) for row in rows], total=total
    )


@router.post(
    "/admin/quote-requests/{quote_request_id}/revisions",
    response_model=QuoteRevisionRead,
    status_code=status.HTTP_201_CREATED,
)
async def admin_record_quote_revision(
    quote_request_id: UUID,
    payload: QuoteRevisionCreate,
    user: Annotated[User, staff(Capability.QUOTES_MANAGE)],
    session: SessionDependency,
) -> QuoteRevisionRead:
    result = await record_quotation_revision(
        session,
        quote_request_id=quote_request_id,
        actor_user_id=user.id,
        **payload.model_dump(),
    )
    await session.commit()
    return QuoteRevisionRead.model_validate(result)


@router.post(
    "/advertiser/quotations/{revision_id}/accept",
    response_model=CommercialTermsRead,
)
async def advertiser_accept_quote(
    revision_id: UUID,
    payload: QuoteAccept,
    user: AdvertiserUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> CommercialTermsRead:
    if payload.acceptance_method.value != "in_platform":
        raise AppError(
            "ADVERTISER_ACCEPTANCE_METHOD_REQUIRED",
            "Advertisers can accept only in-platform quotations",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    result = await accept_quotation_revision(
        session,
        quotation_revision_id=revision_id,
        actor_user_id=user.id,
        acceptance_method=payload.acceptance_method,
        settings=settings,
    )
    await session.commit()
    return CommercialTermsRead.model_validate(result)


@router.post(
    "/admin/quotations/{revision_id}/accept-external",
    response_model=CommercialTermsRead,
)
async def admin_record_external_quote_acceptance(
    revision_id: UUID,
    payload: QuoteAccept,
    user: Annotated[User, staff(Capability.QUOTES_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> CommercialTermsRead:
    if payload.acceptance_method.value != "external_recorded":
        raise AppError(
            "EXTERNAL_ACCEPTANCE_METHOD_REQUIRED",
            "Admin-recorded acceptance requires external evidence",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    result = await accept_quotation_revision(
        session,
        quotation_revision_id=revision_id,
        actor_user_id=user.id,
        acceptance_method=payload.acceptance_method,
        external_accepted_at=payload.external_accepted_at,
        external_acceptance_reference=payload.external_acceptance_reference,
        settings=settings,
    )
    await session.commit()
    return CommercialTermsRead.model_validate(result)


@router.get(
    "/advertiser/campaigns/{campaign_id}/commercial",
    response_model=AdvertiserCampaignCommercialRead,
)
async def advertiser_campaign_commercial(
    campaign_id: UUID,
    user: AdvertiserUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdvertiserCampaignCommercialRead:
    context = await get_advertiser_organization_for_user(session, user.id)
    campaign = await session.get(Campaign, campaign_id)
    if context is None or campaign is None or campaign.organization_id != context[0].id:
        raise AppError("CAMPAIGN_NOT_FOUND", "Campaign was not found", status_code=404)
    state = await _campaign_commercial_state(session, campaign=campaign, settings=settings)
    return AdvertiserCampaignCommercialRead(
        **state.model_dump(), trips_stopped=await _trips_stop(session, campaign) is not None
    )


@router.get(
    "/admin/campaigns/{campaign_id}/commercial",
    response_model=AdminCampaignCommercialRead,
)
async def admin_campaign_commercial(
    campaign_id: UUID,
    _: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdminCampaignCommercialRead:
    campaign = await session.get(Campaign, campaign_id)
    if campaign is None:
        raise AppError("CAMPAIGN_NOT_FOUND", "Campaign was not found", status_code=404)
    state = await _campaign_commercial_state(session, campaign=campaign, settings=settings)
    return AdminCampaignCommercialRead(
        **state.model_dump(),
        issuing_available=await configured_invoice_issuer(session, settings) is not None,
        funding_approved=await effective_financial_authorization(session, campaign_id=campaign_id)
        is not None,
        trips_stopped_by=await _trips_stop(session, campaign),
        driver_pay_needed=await driver_pay_needed(session, campaign_id=campaign_id),
        production_can_start=await production_can_start(session, campaign_id=campaign_id),
        unapplied_receipts=[
            UnappliedReceiptRead.model_validate(item)
            for item in await unapplied_gateway_receipts(session, campaign_id=campaign_id)
        ],
    )


@router.get("/advertiser/billing", response_model=list[BillingHistoryEntry])
async def advertiser_billing_history(
    user: AdvertiserUserDependency, session: SessionDependency
) -> list[BillingHistoryEntry]:
    return [
        BillingHistoryEntry.model_validate(row)
        for row in await billing_history(session, actor_user_id=user.id)
    ]


@router.post(
    "/advertiser/invoices/{invoice_id}/checkout",
    response_model=PaymentCheckoutRead,
    status_code=status.HTTP_201_CREATED,
)
async def advertiser_create_invoice_checkout(
    invoice_id: UUID,
    user: AdvertiserUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
    adapter: PaymentGatewayDependency,
    enqueuer: PaymentEventEnqueuerDependency,
) -> PaymentCheckoutRead:
    checkout = await prepare_invoice_payment_checkout(
        session,
        invoice_id=invoice_id,
        actor_user_id=user.id,
        adapter=adapter,
    )
    await session.commit()
    if checkout.status == PaymentCheckoutStatus.INITIALIZED.value:
        # D208: an earlier checkout reached Paystack; ask about it before replacing it.
        paid = await close_abandoned_checkout(
            session, checkout=checkout, adapter=adapter, actor_user_id=user.id
        )
        if paid is not None:
            await enqueuer.enqueue_payment_event(paid.id)
            raise AppError(
                "PAYMENT_CONFIRMATION_PROCESSING",
                "Your earlier payment went through and is being applied",
                status_code=status.HTTP_409_CONFLICT,
            )
        checkout = await prepare_invoice_payment_checkout(
            session,
            invoice_id=invoice_id,
            actor_user_id=user.id,
            adapter=adapter,
        )
        await session.commit()
    try:
        checkout, _ = await initialize_invoice_payment_checkout(
            session,
            checkout_id=checkout.id,
            adapter=adapter,
            return_url=settings.paystack_checkout_return_url,
            actor_user_id=user.id,
        )
        await session.commit()
    except AppError:
        await session.commit()
        raise
    return PaymentCheckoutRead.model_validate(checkout)


@router.post(
    "/advertiser/payment-checkouts/{reference}/verify",
    response_model=PaymentCheckoutRead,
)
async def advertiser_verify_payment_checkout(
    reference: str,
    user: AdvertiserUserDependency,
    session: SessionDependency,
    adapter: PaymentGatewayDependency,
    enqueuer: PaymentEventEnqueuerDependency,
) -> PaymentCheckoutRead:
    actor_user_id = user.id
    checkout = await get_advertiser_payment_checkout(
        session, reference=reference, actor_user_id=actor_user_id
    )
    if checkout.status == "confirmed":
        return PaymentCheckoutRead.model_validate(checkout)
    checkout_id = checkout.id
    await session.rollback()
    async with checkout_reference_lock(session, checkout_id) as session:
        checkout = await get_advertiser_payment_checkout(
            session, reference=reference, actor_user_id=actor_user_id
        )
        if checkout.status == "confirmed":
            return PaymentCheckoutRead.model_validate(checkout)
        try:
            verified = await adapter.verify_transaction(reference)
        except PaymentGatewayUnavailableError as exc:
            raise AppError(
                "PAYMENT_PROVIDER_NOT_CONFIGURED",
                "Online payment is not configured",
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            ) from exc
        except (PaystackNotFoundError, PaystackNotFinalError) as exc:
            raise AppError(
                "PAYMENT_NOT_FINAL",
                "Paystack has not confirmed this payment yet",
                status_code=status.HTTP_409_CONFLICT,
            ) from exc
        except PaystackOutcomeUnknownError as exc:
            raise AppError(
                "PAYMENT_VERIFICATION_UNAVAILABLE",
                "Paystack could not confirm the payment yet. Please try again.",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from exc
        except ValueError as exc:
            raise AppError(
                "PAYMENT_VERIFICATION_FAILED",
                "Paystack returned payment evidence Cardvert could not verify",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from exc
        event, _ = await ingest_verified_payment_event(session, adapter=adapter, verified=verified)
        await session.commit()
        await enqueuer.enqueue_payment_event(event.id)
        checkout = await get_advertiser_payment_checkout(
            session, reference=reference, actor_user_id=actor_user_id
        )
        return PaymentCheckoutRead.model_validate(checkout)


@router.get("/admin/billing", response_model=list[BillingHistoryEntry])
async def admin_billing_history(
    user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    organization_id: Annotated[UUID, Query()],
) -> list[BillingHistoryEntry]:
    rows = await billing_history(session, actor_user_id=user.id, organization_id=organization_id)
    return [BillingHistoryEntry.model_validate(row) for row in rows]


@router.post("/admin/billing/manual-transfers", response_model=ManualTransferResult)
async def admin_record_manual_transfer(
    payload: ManualTransferCreate,
    user: Annotated[User, staff(Capability.RECEIPTS_MANAGE)],
    session: SessionDependency,
) -> ManualTransferResult:
    receipt, matched, allocation = await process_manual_bank_transfer(
        session, actor_user_id=user.id, **payload.model_dump()
    )
    await session.commit()
    return ManualTransferResult(
        receipt=ReceiptRead.model_validate(receipt),
        matched=matched,
        allocation=allocation,
    )


@router.post("/admin/invoice-issuer-profiles", response_model=IssuerProfileRead)
async def admin_record_issuer_profile(
    payload: IssuerProfileCreate,
    user: Annotated[User, staff(Capability.INVOICES_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> IssuerProfileRead:
    profile = await record_invoice_issuer_profile(
        session, actor_user_id=user.id, settings=settings, **payload.model_dump()
    )
    await session.commit()
    return IssuerProfileRead.model_validate(profile)


@router.post("/admin/commercial-terms/{terms_id}/invoice", response_model=InvoiceListRow)
async def admin_issue_terms_invoice(
    terms_id: UUID,
    user: Annotated[User, staff(Capability.INVOICES_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> InvoiceListRow:
    invoice = await issue_terms_invoice(
        session, terms_id=terms_id, actor_user_id=user.id, settings=settings
    )
    await session.commit()
    return InvoiceListRow.model_validate(await invoice_row(session, invoice))


@router.get("/admin/invoices", response_model=InvoiceListPage)
async def admin_list_invoices(
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    state: Annotated[
        Literal["owing", "paid", "cancelled", "design_not_printed"] | None, Query()
    ] = None,
    organization_id: Annotated[UUID | None, Query()] = None,
    campaign_id: Annotated[UUID | None, Query()] = None,
    currency: Annotated[str | None, Query(pattern="^[A-Z]{3}$")] = None,
    q: Annotated[str, Query(max_length=200)] = "",
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> InvoiceListPage:
    return InvoiceListPage.model_validate(
        await invoice_rows(
            session,
            state=state,
            organization_id=organization_id,
            campaign_id=campaign_id,
            currency=currency,
            search=q,
            limit=limit,
            offset=offset,
        )
    )


@router.get("/admin/receipts", response_model=ReceiptListPage)
async def admin_list_receipts(
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    month: Annotated[Literal["this", "last"] | None, Query()] = None,
    organization_id: Annotated[UUID | None, Query()] = None,
    campaign_id: Annotated[UUID | None, Query()] = None,
    receipt_id: Annotated[UUID | None, Query()] = None,
    q: Annotated[str, Query(max_length=200)] = "",
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> ReceiptListPage:
    """`receipt_id` with `campaign_id` reads one payment only when it is
    allocated to that campaign (the Money tab's marked payment)."""
    return ReceiptListPage.model_validate(
        await receipt_rows(
            session,
            month=month,
            organization_id=organization_id,
            campaign_id=campaign_id,
            receipt_id=receipt_id,
            search=q,
            limit=limit,
            offset=offset,
            now=clock.now(),
        )
    )


@router.get("/admin/money-queues", response_model=MoneyQueuePage)
async def admin_money_queue(
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    settings: SettingsDependency,
    queue: Annotated[Literal["to_invoice", "to_fund", "refunds_due"], Query()],
    organization_id: Annotated[UUID | None, Query()] = None,
    campaign_id: Annotated[UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> MoneyQueuePage:
    return MoneyQueuePage.model_validate(
        await money_queue_rows(
            session,
            queue=queue,
            settings=settings,
            organization_id=organization_id,
            campaign_id=campaign_id,
            limit=limit,
            offset=offset,
        )
    )


@router.post(
    "/admin/campaigns/{campaign_id}/financial-authority",
    response_model=FinancialAuthorityRead,
)
async def admin_record_financial_authority(
    campaign_id: UUID,
    payload: FinancialAuthorityCreate,
    user: Annotated[User, staff(Capability.FUNDING_APPROVE)],
    session: SessionDependency,
) -> FinancialAuthorityRead:
    authority = await record_prepaid_cash_authorization(
        session, campaign_id=campaign_id, actor_user_id=user.id, **payload.model_dump()
    )
    applied, rejected = funding_change_outcome(session, authority)
    await session.commit()
    return FinancialAuthorityRead.model_validate(authority).model_copy(
        update={"applied_change_ids": applied, "rejected_change_ids": rejected}
    )


@router.post(
    "/advertiser/campaigns/{campaign_id}/expedited-waiver",
    response_model=WaiverRead,
)
async def advertiser_accept_expedited_waiver(
    campaign_id: UUID,
    payload: WaiverCreate,
    user: AdvertiserUserDependency,
    session: SessionDependency,
) -> WaiverRead:
    waiver = await record_expedited_production_waiver(
        session, campaign_id=campaign_id, actor_user_id=user.id, **payload.model_dump()
    )
    await session.commit()
    return WaiverRead.model_validate(waiver)


@router.post(
    "/admin/campaigns/{campaign_id}/production-start",
    response_model=ProductionStartRead,
)
async def admin_record_production_start(
    campaign_id: UUID,
    payload: ProductionStartCreate,
    user: Annotated[User, staff(Capability.CAMPAIGNS_OPERATE)],
    session: SessionDependency,
) -> ProductionStartRead:
    production = await record_production_start(
        session,
        campaign_id=campaign_id,
        actor_user_id=user.id,
        waiver_id=payload.waiver_id,
    )
    await session.commit()
    return ProductionStartRead.model_validate(production)


@router.post("/admin/receipts/{receipt_id}/reverse", response_model=ReceiptRead)
async def admin_reverse_receipt(
    receipt_id: UUID,
    payload: ReceiptReverse,
    user: Annotated[User, staff(Capability.RECEIPTS_MANAGE)],
    session: SessionDependency,
) -> ReceiptRead:
    receipt = await reverse_payment_receipt(
        session,
        receipt_id=receipt_id,
        actor_user_id=user.id,
        kind=payload.kind,
        reason=payload.reason,
    )
    await session.commit()
    return ReceiptRead.model_validate(receipt)


@router.post(
    "/admin/receipts/{receipt_id}/not-received",
    response_model=ReceiptNonReceiptRead,
)
async def admin_record_receipt_not_received(
    receipt_id: UUID,
    payload: ReceiptNotReceivedCreate,
    user: Annotated[User, staff(Capability.RECEIPTS_MANAGE)],
    session: SessionDependency,
) -> ReceiptNonReceiptRead:
    non_receipt = await record_receipt_not_received(
        session, receipt_id=receipt_id, actor_user_id=user.id, reason=payload.reason
    )
    await session.commit()
    return ReceiptNonReceiptRead.model_validate(non_receipt)


@router.post(
    "/admin/invoices/{invoice_id}/corrections",
    response_model=InvoiceCorrectionRead,
)
async def admin_record_invoice_correction(
    invoice_id: UUID,
    payload: InvoiceCorrectionCreate,
    user: Annotated[User, staff(Capability.INVOICES_MANAGE)],
    session: SessionDependency,
) -> InvoiceCorrectionRead:
    correction = await record_invoice_correction(
        session, invoice_id=invoice_id, actor_user_id=user.id, **payload.model_dump()
    )
    await session.commit()
    return InvoiceCorrectionRead.model_validate(correction)


@router.post("/admin/refunds", response_model=SettlementRead)
async def admin_record_refund(
    payload: RefundCreate,
    user: Annotated[User, staff(Capability.SETTLEMENTS_RECORD)],
    session: SessionDependency,
) -> SettlementRead:
    settlement = await record_refund_settlement(
        session, actor_user_id=user.id, **payload.model_dump()
    )
    await session.commit()
    return SettlementRead.model_validate(settlement)


@router.post(
    "/admin/campaigns/{campaign_id}/budget-policy-resume",
    response_model=BudgetTransitionRead,
)
async def admin_resume_budget_paused_campaign(
    campaign_id: UUID,
    payload: BudgetResumeCreate,
    user: Annotated[User, staff(Capability.BUDGET_RESUME)],
    session: SessionDependency,
) -> BudgetTransitionRead:
    transition = await resume_campaign_after_budget_pause(
        session,
        campaign_id=campaign_id,
        actor_user_id=user.id,
        reason=payload.reason,
    )
    await session.commit()
    return BudgetTransitionRead.model_validate(transition)


@router.post("/webhooks/payments", response_model=PaymentWebhookReceipt)
async def payment_webhook(
    request: Request,
    session: SessionDependency,
    adapter: PaymentGatewayDependency,
    enqueuer: PaymentEventEnqueuerDependency,
    signature: str | None = Header(default=None, alias="X-Payment-Signature"),
) -> PaymentWebhookReceipt:
    event, created = await ingest_payment_gateway_webhook(
        session,
        adapter=adapter,
        payload=await read_webhook_body(request),
        signature=signature,
    )
    await session.commit()
    await enqueuer.enqueue_payment_event(event.id)
    return PaymentWebhookReceipt(event_id=event.id, accepted=True, duplicate=not created)
