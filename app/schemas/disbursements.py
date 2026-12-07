from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    field_serializer,
    field_validator,
)


class PayoutActionReason(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=3, max_length=500)

    @field_validator("reason", mode="before")
    @classmethod
    def strip_reason(cls, value):
        return value.strip() if isinstance(value, str) else value


class PayoutNegativeAdjustment(PayoutActionReason):
    request_id: UUID
    amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    lagos_day: date | None = None


class DriverMoneyBalanceRead(BaseModel):
    driver_profile_id: UUID
    currency: str
    earned_net: Decimal
    released_available: Decimal
    reserved: Decimal
    in_flight: Decimal
    terminal_failed: Decimal
    cash_paid: Decimal
    batch_payable: Decimal

    @field_serializer(
        "earned_net",
        "released_available",
        "reserved",
        "in_flight",
        "terminal_failed",
        "cash_paid",
        "batch_payable",
    )
    def serialize_balance(self, value: Decimal) -> str:
        return str(value)


Money = Annotated[Decimal, PlainSerializer(str, return_type=str)]


class CurrencyAmountRead(BaseModel):
    currency: str
    amount: Money


TO_PAY_REASON_CODES = Literal[
    "automatic_paused",
    "new_bank_account",
    "released_earlier",
    "flagged",
    "open_dispute",
    "adjusted",
    "not_daily_rate",
    "not_naira",
    "rates_differ",
    "other_pay_type",
    "no_day_rate",
    "over_daily_limit",
]


class PayableDriverRead(BaseModel):
    driver_profile_id: UUID
    driver_name: str
    ledger_entry_ids: list[UUID]
    amount: Money = Field(description="Net amount Pay sends for these entries")
    payment_count: int = Field(
        description="Payments Pay sends for these entries: one for each entry with "
        "cash left after money owed back"
    )
    currency: str
    day_count: int
    oldest_at: datetime
    reason: TO_PAY_REASON_CODES | None
    kind: Literal["to_pay", "automatic"]
    new_bank_account: bool = Field(
        description="Paying this row would be the first payment to the driver's current "
        "checked bank account, whatever the reason shows"
    )


class PayableDriverListRead(BaseModel):
    items: list[PayableDriverRead]
    total: int
    limit: int
    offset: int


# The most pay entries one Pay takes; a driver row never carries more.
PAY_ENTRY_LIMIT = 200


class PayoutPay(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: UUID
    ledger_entry_ids: list[UUID] = Field(min_length=1, max_length=PAY_ENTRY_LIMIT)
    expected_total: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    currency: str = Field(pattern=r"^[A-Z]{3}$")


class PayoutPaidRead(BaseModel):
    line_count: int
    driver_count: int = Field(description="Distinct drivers the payments go to")
    total_amount: Money
    currency: str
    queued: bool


class PayoutLineRowRead(BaseModel):
    id: UUID
    driver_profile_id: UUID
    driver_name: str
    amount: Money
    currency: str
    status: Literal["paid", "sending", "failed"]
    campaign_name: str
    trip_day: date
    automatic: bool
    by_name: str | None
    sent_at: datetime | None
    paid_at: datetime | None
    failed_at: datetime | None
    failure_reason: str | None = Field(
        description="The bank's reason for a failed payment, when it gave one"
    )
    retry_destination: Literal["same", "new"] | None
    retry_amount: Money | None = Field(
        description="What Retry would send now (the trip's unpaid pay, capped at this "
        "payment); null when Retry is not available"
    )
    retry_blocked_by: Literal["trip_held", "pay_rechecking", "no_checked_account"] | None = Field(
        description="Why Retry is not offered on a payment waiting for it, from Retry's own "
        "checks, the first that applies: a fraud hold on the trip, the trip's pay check not "
        "current, no checked bank account; null when Retry is offered or the payment is not "
        "waiting"
    )
    check_available: bool


class PayoutLineRowListRead(BaseModel):
    items: list[PayoutLineRowRead]
    total: int
    limit: int
    offset: int


class CampaignDriverMoneyRead(BaseModel):
    driver_profile_id: UUID
    driver_name: str
    currency: str
    unpaid_amount: Money = Field(
        description="Not yet paid: pay earned less cash paid and recovery offsets, never negative"
    )
    earned_net: Money
    not_released: Money
    unbatched_available: Money
    reserved: Money = Field(
        description="Active reserved payout instructions, independent of ledger payment status."
    )
    in_flight: Money = Field(
        description=(
            "Unresolved provider exposure across scoped payout-line chains, "
            "including replacements of paid credits."
        )
    )
    terminal_failed: Money
    cash_paid: Money = Field(description="Actual verified successful payout-line amounts.")
    provider_verified_paid: Money = Field(
        description=(
            "Total amount of verified successful payout lines, "
            "including duplicate transfers in a replacement chain."
        )
    )


class CancellationPaymentRead(BaseModel):
    receipt_id: UUID
    refund_due: Money = Field(
        description=(
            "The most a refund recorded against this payment would accept now: its "
            "amount counted in the cancellation less refunds already recorded against it, "
            "bounded by the campaign's refund still due."
        )
    )
    split: bool = Field(
        description=(
            "True when the payment is not yet reversed and also funds another campaign's "
            "terms: recording a refund reverses the whole payment, so it is left out of the "
            "one-step Record refund."
        )
    )


class CancellationPositionRead(BaseModel):
    cutoff_at: datetime
    disposition: str
    currency: str
    refundable_amount: Money
    refund_still_due: Money | None = Field(
        description=(
            "Frozen refund less not-received counted cash and refunds of received cash; "
            "null when the cancellation snapshot predates its counted allocations."
        )
    )
    owed_back: Money | None = Field(
        description=(
            "Refunds under this cancellation paid against payments not received; "
            "null when the cancellation snapshot predates its counted allocations."
        )
    )
    payments: list[CancellationPaymentRead] = Field(
        default_factory=list,
        description=(
            "Every payment the cancellation counted that can still be refunded, with the "
            "most its refund may be; empty when no refund is due."
        ),
    )


class RecordedSettlementRead(BaseModel):
    id: UUID
    disposition: str
    currency: str
    amount: Money
    recorded_at: datetime


class CampaignMoneyPositionRead(BaseModel):
    campaign_id: UUID
    campaign_name: str
    unpaid_amount: Money = Field(
        description="Not yet paid for the whole campaign (every driver), in its currency"
    )
    items: list[CampaignDriverMoneyRead]
    total: int
    limit: int
    offset: int
    cancellation: CancellationPositionRead | None
    settlements: list[RecordedSettlementRead]
    settlements_total: int
    external_blockers: list[str]
