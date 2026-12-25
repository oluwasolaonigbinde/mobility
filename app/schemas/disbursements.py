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


Money = Annotated[Decimal, PlainSerializer(str, return_type=str)]
FleetName = Annotated[
    str | None, Field(description="The fleet the money goes to; null when it goes to the driver")
]


class OverpaidRead(BaseModel):
    """What one payee was sent above what the driver's trips are worth now. It comes off
    later pay to that payee for this driver's jobs (D235)."""

    paid_to: FleetName
    amount: Money


class DriverMoneyBalanceRead(BaseModel):
    driver_profile_id: UUID
    currency: str
    earned_net: Decimal
    reserved: Decimal
    in_flight: Decimal
    cash_paid: Decimal
    batch_payable: Decimal
    overpaid: list[OverpaidRead]

    @field_serializer(
        "earned_net",
        "reserved",
        "in_flight",
        "cash_paid",
        "batch_payable",
    )
    def serialize_balance(self, value: Decimal) -> str:
        return str(value)


TO_PAY_REASON_CODES = Literal[
    "automatic_paused",
    "bank_refused",
    "new_bank_account",
    "released_earlier",
    "flagged",
    "adjusted",
    "not_weekly_pay",
    "not_naira",
    "weekly_amounts_differ",
    "no_weekly_amount",
    "over_weekly_limit",
    "bank_details_checking",
    "bank_details_needed",
]


class TransferTripRead(BaseModel):
    trip_session_id: UUID
    day: date
    campaign_name: str
    seconds: int = Field(description="Paid time in the campaign area")
    amount: Money = Field(description="The trip's part of the transfer")
    went_to_debt: Money = Field(
        description="The trip's pay that went to money the driver owed instead"
    )


class TransferWeekRead(BaseModel):
    """The trips of one transfer that belong to one pay week: the week they ended in."""

    week_start: date
    amount: Money = Field(description="The week's part of the transfer")
    trips: list[TransferTripRead]


class PayRowAmount(BaseModel):
    driver_profile_id: UUID
    amount: Money = Field(
        ge=0,
        max_digits=14,
        decimal_places=2,
        description="What Pay sends in one transfer, after money owed back",
    )


class PayRow(PayRowAmount):
    """One transfer: whose jobs, to whom, into which account and how much."""

    payee_id: UUID
    bank_account_version_id: UUID


class PayableDriverRead(PayRowAmount):
    payee_subject_id: UUID = Field(
        description="Who is paid, the driver or a fleet, also on a blocked row"
    )
    payee_id: UUID | None = Field(description="Null on a blocked row, like its account")
    bank_account_version_id: UUID | None
    driver_name: str
    fleet_name: FleetName
    currency: str
    trip_count: int
    weeks: list[TransferWeekRead]
    oldest_at: datetime
    reason: TO_PAY_REASON_CODES | None
    kind: Literal["to_pay", "automatic", "blocked"] = Field(
        description="Blocked: nothing can be sent until the payee's bank account is checked"
    )
    new_bank_account: bool = Field(
        description="Paying this row would be the first payment to its checked bank "
        "account, whatever the reason shows"
    )
    refused_account: bool = Field(
        description="The bank returned the last payment to the account this row pays"
    )


class PayableDriverListRead(BaseModel):
    items: list[PayableDriverRead]
    total: int
    limit: int
    offset: int


# The most transfers one Pay makes.
PAY_ROW_LIMIT = 200


class PayRowCreate(PayRow):
    model_config = ConfigDict(extra="forbid")


class PayoutPay(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: UUID
    rows: list[PayRowCreate] = Field(
        min_length=1,
        max_length=PAY_ROW_LIMIT,
        description="The To pay rows the person confirmed, exactly as they read them",
    )
    currency: str = Field(pattern=r"^[A-Z]{3}$")


class PayoutPaidRead(BaseModel):
    transfer_count: int
    total_amount: Money
    currency: str
    queued: bool


class PayoutLineRowRead(BaseModel):
    id: UUID
    driver_profile_id: UUID
    driver_name: str
    fleet_name: FleetName
    amount: Money
    currency: str
    status: Literal["paid", "sending", "failed"]
    trip_count: int
    weeks: list[TransferWeekRead]
    automatic: bool
    by_name: str | None
    sent_at: datetime | None
    paid_at: datetime | None
    failed_at: datetime | None
    failure_reason: str | None = Field(
        description="The bank's reason for a failed payment, when it gave one"
    )
    still_owed: Money | None = Field(
        description="How much of a failed payment is still owed and in no later payment"
    )
    newer_account: Literal["checking", "checked"] | None = Field(
        description="Set on a payment still owed once its payee has sent another bank "
        "account: whether that waits for Finance's check"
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
    in_flight: Money = Field(description="Handed to the provider and not yet confirmed.")
    cash_paid: Money = Field(description="Verified successful transfers, this campaign's part.")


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
