from datetime import datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.billing import (
    AcceptanceMethod,
    InvoiceCorrectionType,
    IssuerVerificationStatus,
    ReceiptReversalKind,
)
from app.schemas.campaign_assignments import TripStop


class ORMRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class CompanyProfileRead(ORMRead):
    id: UUID
    name: str
    billing_email: str | None
    address_line_1: str | None
    address_line_2: str | None
    address_city: str | None
    address_region: str | None
    address_postal_code: str | None
    address_country_code: str | None
    industry: str | None
    operational_contact_name: str | None
    operational_contact_email: str | None
    operational_contact_phone: str | None
    billing_contact_name: str | None
    billing_contact_phone: str | None
    profile_notes: str | None
    country_code: str | None
    currency: str
    status: str


class CompanyProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    billing_email: str | None = None
    address_line_1: str | None = None
    address_line_2: str | None = None
    address_city: str | None = None
    address_region: str | None = None
    address_postal_code: str | None = None
    address_country_code: str | None = None
    industry: str | None = None
    operational_contact_name: str | None = None
    operational_contact_email: str | None = None
    operational_contact_phone: str | None = None
    billing_contact_name: str | None = None
    billing_contact_phone: str | None = None
    profile_notes: str | None = None
    country_code: str | None = None
    currency: str | None = None
    status: str | None = None


class QuoteRequestCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_details: dict[str, Any] = Field(default_factory=dict)
    guarantee: bool = Field(
        default=False, description="Guarantee the number of cars and days, at double the price"
    )


class AdvertiserQuoteRequestRead(ORMRead):
    # Advertisers see no staff user id (D199): staff can record the request.
    id: UUID
    campaign_id: UUID
    organization_id: UUID
    source: str
    request_details: dict[str, Any]
    requested_at: datetime


class QuoteRequestRead(AdvertiserQuoteRequestRead):
    requested_by_user_id: UUID


class OpenQuoteRequestRead(BaseModel):
    id: UUID
    campaign_id: UUID
    campaign_name: str
    design_change_id: UUID | None = Field(description="Set when the price is for a new design")
    organization_name: str
    requested_at: datetime


class OpenQuoteRequestPage(BaseModel):
    items: list[OpenQuoteRequestRead]
    total: int


class QuotationGuarantee(BaseModel):
    """The cars and days a quotation promises. The advertiser can never be shown a day when
    fewer than three cars drove, so no smaller number can be promised."""

    model_config = ConfigDict(extra="forbid")
    cars: int = Field(ge=3)
    days: int = Field(ge=1)


class QuoteRevisionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quote_reference: str
    currency: str
    line_items: list[dict[str, Any]]
    production_scope: dict[str, Any]
    tax_rate: Decimal
    guarantee: QuotationGuarantee | None = Field(
        default=None, description="Doubles the price before VAT with one line of its own"
    )


class QuoteRevisionRead(ORMRead):
    id: UUID
    quote_request_id: UUID
    campaign_id: UUID
    organization_id: UUID
    revision_number: int
    quote_reference: str
    currency: str
    line_items: list[dict[str, Any]]
    production_scope: dict[str, Any]
    production_cost_amount: Decimal
    net_amount: Decimal
    tax_rate: Decimal
    tax_amount: Decimal
    gross_amount: Decimal
    created_at: datetime


class QuoteAccept(BaseModel):
    model_config = ConfigDict(extra="forbid")
    acceptance_method: AcceptanceMethod = AcceptanceMethod.IN_PLATFORM
    external_accepted_at: datetime | None = None
    external_acceptance_reference: str | None = None


class CommercialTermsRead(ORMRead):
    id: UUID
    campaign_id: UUID
    organization_id: UUID
    quotation_revision_id: UUID
    quote_reference: str
    quotation_revision_number: int
    currency: str
    line_items: list[dict[str, Any]]
    production_scope: dict[str, Any]
    production_cost_amount: Decimal
    standard_production_wait_hours: int
    net_amount: Decimal
    tax_rate: Decimal
    tax_amount: Decimal
    gross_amount: Decimal
    acceptance_method: str
    accepted_at: datetime


class ReceiptRead(ORMRead):
    id: UUID
    organization_id: UUID
    method: str
    provider: str
    external_transaction_id: str
    amount: Decimal
    currency: str
    payer_name: str
    evidence_reference: str
    observed_at: datetime


class ReceiptEventRead(ORMRead):
    id: UUID
    receipt_id: UUID
    sequence_number: int
    status: str
    reason: str | None
    occurred_at: datetime


class ReceiptAllocationRead(ORMRead):
    id: UUID
    receipt_id: UUID
    commercial_terms_id: UUID
    amount: Decimal
    currency: str
    allocated_at: datetime


class BillingHistoryEntry(BaseModel):
    receipt: ReceiptRead
    events: list[ReceiptEventRead]
    allocations: list[ReceiptAllocationRead]
    current_status: str | None
    not_received: bool = Field(
        description="Staff recorded that this payment never arrived or was taken back."
    )
    not_received_reason: str | None
    owed_back_amount: Decimal = Field(
        description=(
            "Refunds already paid against this receipt while its payment was not received, "
            "in the receipt currency."
        )
    )


class PaymentCheckoutRead(ORMRead):
    reference: str
    invoice_id: UUID
    amount: Decimal
    currency: str
    status: str
    checkout_url: str | None


class ManualTransferCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    organization_id: UUID
    commercial_terms_id: UUID
    external_transaction_id: str
    observed_amount: Decimal
    expected_amount: Decimal
    currency: str
    payer_name: str
    evidence_reference: str
    observed_at: datetime
    allocation_amount: Decimal | None = None


class ManualTransferResult(BaseModel):
    receipt: ReceiptRead
    matched: bool
    allocation: ReceiptAllocationRead | None


class IssuerProfileCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    legal_name: str
    tax_identification_number: str
    registered_address: str
    country_code: str
    invoice_wording: str
    numbering_prefix: str
    verification_status: IssuerVerificationStatus
    external_input_reference: str
    # Lengths match the current baseline; an over-long value is a 422, not a database error.
    company_registration_number: str | None = Field(default=None, max_length=128)
    contact_phone: str | None = Field(default=None, max_length=64)
    contact_email: str | None = Field(
        default=None, max_length=320, pattern=r"^\s*$|^[^@\s]+@[^@\s]+\.[^@\s]+$"
    )
    bank_name: str | None = Field(default=None, max_length=255)
    bank_account_name: str | None = Field(default=None, max_length=255)
    bank_account_number: str | None = Field(default=None, max_length=64)


class IssuerProfileRead(ORMRead):
    id: UUID
    legal_name: str
    tax_identification_number: str
    registered_address: str
    country_code: str
    invoice_wording: str
    numbering_prefix: str
    verification_status: str
    external_input_reference: str
    company_registration_number: str | None
    contact_phone: str | None
    contact_email: str | None
    bank_name: str | None
    bank_account_name: str | None
    bank_account_number: str | None
    recorded_at: datetime


class InvoiceCorrectionRead(ORMRead):
    id: UUID
    invoice_id: UUID
    sequence_number: int
    correction_number: str
    correction_reference: str
    correction_type: str
    currency: str
    net_amount: Decimal
    tax_amount: Decimal
    gross_amount: Decimal
    reason: str
    created_at: datetime


class InvoiceRead(ORMRead):
    id: UUID
    commercial_terms_id: UUID
    campaign_id: UUID
    design_change_id: UUID | None = Field(
        default=None, description="Set when the invoice is for a new design, not the campaign"
    )
    organization_id: UUID
    issuer_profile_id: UUID | None
    invoice_number: str | None
    status: str
    customer_snapshot: dict[str, Any]
    issuer_snapshot: dict[str, Any] | None
    line_items: list[dict[str, Any]]
    currency: str
    net_amount: Decimal
    tax_rate: Decimal
    tax_amount: Decimal
    gross_amount: Decimal
    effective_obligation_amount: Decimal = Decimal("0.00")
    funded_amount: Decimal = Decimal("0.00")
    payment_status: str = "unpaid"
    # The staff state the Invoices list shows for this invoice (finance_reads.invoice_state).
    state: str = "owing"
    online_payment_available: bool = False
    # The campaign ended before this new design was printed, so it can't be paid online.
    design_wont_print: bool = False
    corrections: list[InvoiceCorrectionRead] = Field(default_factory=list)
    created_at: datetime
    issued_at: datetime | None


class FinancialAuthorityCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    max_driver_liability: Decimal
    reason: str


class AdvertiserFinancialAuthorityRead(ORMRead):
    id: UUID
    campaign_id: UUID
    commercial_terms_id: UUID
    revision_number: int
    currency: str
    authorized_amount: Decimal
    funded_cash_amount: Decimal
    effective_from: datetime
    reason: str


class FinancialAuthorityRead(ORMRead):
    id: UUID
    campaign_id: UUID
    commercial_terms_id: UUID
    revision_number: int
    currency: str
    authorized_amount: Decimal
    funded_cash_amount: Decimal
    max_driver_liability: Decimal
    effective_from: datetime
    reason: str
    applied_change_ids: list[UUID] = Field(
        default_factory=list, description="Changes waiting for funding that this funding applied"
    )
    rejected_change_ids: list[UUID] = Field(
        default_factory=list,
        description="Changes waiting for funding rejected because the campaign changed",
    )


class MoneyQueueRow(BaseModel):
    campaign_id: UUID
    campaign_name: str
    organization_id: UUID
    organization_name: str
    since: datetime | None
    amount: Decimal
    currency: str
    commercial_terms_id: UUID | None = Field(
        default=None, description="The accepted price; none for a refund due"
    )
    design_change_id: UUID | None = Field(
        default=None, description="Set when the price is for a new design"
    )


class MoneyQueuePage(BaseModel):
    items: list[MoneyQueueRow]
    total: int
    limit: int
    offset: int
    issuing_available: bool | None = Field(
        default=None,
        description="to_invoice only: false when Terrax's invoice details are missing",
    )


class InvoiceListRow(BaseModel):
    id: UUID
    invoice_number: str | None
    organization_id: UUID
    organization_name: str
    campaign_id: UUID
    campaign_name: str
    design_change_id: UUID | None = Field(description="Set when the invoice is for a new design")
    currency: str
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    amount_after_notes: Decimal = Field(
        description="The issued total after credit and debit notes (REQ-359 K6)"
    )
    issued_at: datetime | None
    paid_amount: Decimal
    outstanding_amount: Decimal
    state: Literal["owing", "part_paid", "paid", "cancelled", "void"]


class InvoiceListPage(BaseModel):
    items: list[InvoiceListRow]
    total: int
    limit: int
    offset: int


class ReceiptCampaignRef(BaseModel):
    """What a payment went towards: a campaign's own price, or one of its new designs."""

    id: UUID
    name: str
    design_change_id: UUID | None = Field(description="The new design it paid for, if any")


class ReceiptListRow(BaseModel):
    id: UUID
    observed_at: datetime
    confirmed_at: datetime | None = Field(
        description="When the payment was counted: the time the month filter reads (REQ-359 K7)"
    )
    organization_id: UUID
    organization_name: str
    campaigns: list[ReceiptCampaignRef]
    method: Literal["manual_transfer", "online"]
    amount: Decimal
    currency: str
    status: Literal["received", "reversed", "not_received", "recorded"]


class ReceiptListPage(BaseModel):
    items: list[ReceiptListRow]
    total: int
    limit: int
    offset: int


class WaiverCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    wording_version: str
    accepted_wording: str
    accepted_wording_hash: str = Field(min_length=64, max_length=64)


class WaiverCopyRead(BaseModel):
    wording_version: str
    accepted_wording: str
    accepted_wording_hash: str


class WaiverRead(ORMRead):
    id: UUID
    campaign_id: UUID
    commercial_terms_id: UUID
    wording_version: str
    accepted_wording_hash: str
    accepted_at: datetime


class ProductionStartCreate(BaseModel):
    waiver_id: UUID | None = None


class ProductionStartRead(ORMRead):
    id: UUID
    campaign_id: UUID
    authorization_id: UUID
    authority_basis: str
    waiver_id: UUID | None
    fully_funded_at: datetime | None
    started_at: datetime


class ReceiptReverse(BaseModel):
    kind: ReceiptReversalKind
    reason: str = Field(max_length=1000)


class ReceiptNotReceivedCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(max_length=1000)


class ReceiptNonReceiptRead(ORMRead):
    id: UUID
    receipt_id: UUID
    reason: str
    actor_user_id: UUID
    recorded_at: datetime


class InvoiceCorrectionCreate(BaseModel):
    """Staff enter the net change only; the server derives its VAT (REQ-314)."""

    model_config = ConfigDict(extra="forbid")
    correction_reference: str = Field(min_length=8, max_length=128)
    correction_type: InvoiceCorrectionType
    net_amount: Decimal
    reason: str

    @field_validator("correction_reference")
    @classmethod
    def validate_correction_reference(cls, value: str) -> str:
        normalized = value.strip()
        if normalized.lower().startswith("legacy:"):
            raise ValueError("correction_reference uses a reserved namespace")
        return normalized


class RefundCreate(BaseModel):
    commercial_terms_id: UUID
    receipt_id: UUID
    amount: Decimal
    settlement_provider: str
    external_reference: str
    reason: str


class SettlementRead(ORMRead):
    id: UUID
    commercial_terms_id: UUID
    campaign_id: UUID
    receipt_id: UUID
    cancellation_id: UUID | None
    disposition: str
    amount: Decimal
    currency: str
    funding_authorized_at: datetime | None
    eligibility_ends_at: datetime | None
    eligibility_evaluated_at: datetime | None
    settlement_provider: str
    external_reference: str
    reason: str
    recorded_at: datetime


class BudgetCheckRead(ORMRead):
    state: str
    campaign_budget_amount: Decimal
    currency: str
    billing_spend_amount: Decimal
    resume_allowed: bool
    evaluated_at: datetime


class BudgetResumeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=1000)


class BudgetTransitionRead(ORMRead):
    id: UUID
    campaign_id: UUID
    pause_transition_id: UUID | None
    action: str
    prior_status: str
    new_status: str
    actor_user_id: UUID | None
    reason: str | None
    created_at: datetime


class CancellationRefundRead(BaseModel):
    still_due: Decimal
    returned: Decimal


class CampaignCommercialRead(BaseModel):
    quote_request: QuoteRequestRead | None
    revisions: list[QuoteRevisionRead]
    terms: CommercialTermsRead | None
    invoices: list[InvoiceRead]
    financial_authority: FinancialAuthorityRead | None
    expedited_waiver_copy: WaiverCopyRead
    waiver: WaiverRead | None
    production_start: ProductionStartRead | None
    settlements: list[SettlementRead]
    budget_check: BudgetCheckRead | None
    accepts_payments: bool = Field(
        description=(
            "False once a cancellation leaves nothing more to owe; a cancelled campaign "
            "with remaining debts still accepts payment."
        )
    )
    amount_owed: Decimal | None = Field(
        description=(
            "What is still to pay of the campaign's own price, never a new design's; null "
            "before the quotation is accepted."
        )
    )
    printing_from: datetime | None = Field(
        description=(
            "When printing may start by itself: only between the full payment and then, and "
            "null once printing started or the advertiser agreed to an earlier start."
        )
    )
    refund_until: datetime | None = Field(
        description="Until when cancelling still gives a refund, beside `printing_from`."
    )
    early_start_available: bool = Field(
        description="Whether the advertiser can agree to an earlier production start now."
    )
    refund: CancellationRefundRead | None = Field(
        description="A cancelled campaign's refund; null when the cancellation left none due."
    )
    guarantee_fits: bool = Field(
        description=(
            "False while the quotation to accept guarantees more days than the campaign has "
            "left: it can't be accepted, so staff send a new one."
        )
    )


class UnappliedReceiptRead(BaseModel):
    receipt_id: UUID
    amount: Decimal
    currency: str
    observed_at: datetime
    status: str = Field(description="Latest receipt status: confirmed, or reversed once returned.")
    partly_applied: bool = Field(
        description="The rest of the payment was applied, so the payment is not reversed"
    )


class AdminCampaignCommercialRead(CampaignCommercialRead):
    issuing_available: bool
    funding_approved: bool = Field(
        description=(
            "Whether `financial_authority`, the last approval, is in force: false once one of "
            "its payments is reversed, until Finance approves again."
        )
    )
    trips_stopped_by: TripStop | None = Field(
        description="Why the running campaign's cars can't start new trips"
    )
    driver_pay_needed: Decimal = Field(
        description=(
            "What the driver pay limit must cover: what the jobs hold, and what the accepted "
            "ones will hold once they start."
        )
    )
    production_can_start: bool = Field(
        description=(
            "True when starting production would succeed now, by the command's own rule. "
            "Send the waiver_id when one is recorded."
        )
    )
    unapplied_receipts: list[UnappliedReceiptRead] = Field(
        description=(
            "The part of each online payment for this campaign that went to no invoice: paid "
            "after a cancellation, or more than was owed. Staff return it outside Cardvert."
        )
    )


class PaymentWebhookReceipt(BaseModel):
    event_id: UUID
    accepted: bool
    duplicate: bool


class PaystackWebhookReceipt(BaseModel):
    event: str
    accepted: bool
    duplicate: bool


class AdvertiserCampaignCommercialRead(CampaignCommercialRead):
    trips_stopped: bool = Field(
        description=(
            "The running campaign's cars can't start new trips: until `amount_owed` is paid, "
            "or until Terrax Media approves the funding when nothing is owed."
        )
    )
    quote_request: AdvertiserQuoteRequestRead | None
    financial_authority: AdvertiserFinancialAuthorityRead | None
