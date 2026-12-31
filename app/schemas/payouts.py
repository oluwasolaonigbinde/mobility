from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
)

from app.models.payout import (
    CampaignPayoutRuleStatus,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
    PayoutCalculationStatus,
    PayoutCorrectionOrderStatus,
)
from app.schemas.campaigns import ensure_timezone_aware
from app.schemas.disbursements import FleetName, Money, TransferWeekRead


class DecimalStringMixin(BaseModel):
    @field_serializer(
        "ledger_net_total",
        "gross_payout",
        "final_payout",
        "amount",
        "to_deduct",
        "pending_amount",
        "available_amount",
        "paid_amount",
        "voided_amount",
        "lifetime_earned_amount",
        "final_payout_total",
        "gross_payout_total",
        "weekly_amount_naira",
        check_fields=False,
    )
    def serialize_decimal(self, value: Decimal | None) -> str | None:
        if value is None:
            return None
        return str(value)


def normalize_currency(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip().upper()
    if len(normalized) != 3 or not normalized.isascii() or not normalized.isalpha():
        raise ValueError("Currency must be a 3-letter code")
    return normalized


class CampaignPayoutRuleRead(DecimalStringMixin):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    created_by_user_id: UUID
    updated_by_user_id: UUID | None
    formula_version: str
    status: CampaignPayoutRuleStatus
    currency: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class CampaignPayoutRuleListResponse(BaseModel):
    items: list[CampaignPayoutRuleRead]
    total: int
    limit: int
    offset: int


class CampaignPayoutRevisionCreate(BaseModel):
    """The weekly amount for 40 hours in the campaign area, from a start date (D230)."""

    model_config = ConfigDict(extra="forbid")

    effective_from: datetime | Literal["now"]
    weekly_amount_naira: Decimal = Field(gt=Decimal("0"), max_digits=14, decimal_places=2)
    reason: str

    @field_validator("effective_from")
    @classmethod
    def validate_effective_from(cls, value: datetime | Literal["now"]) -> datetime | Literal["now"]:
        if value == "now":
            return value
        if value.tzinfo is None or value.tzinfo.utcoffset(value) is None:
            raise ValueError("Datetime must include timezone information")
        return value

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("reason must not be empty")
        return trimmed


class CampaignPayoutRuleRevisionRead(DecimalStringMixin):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    payout_rule_id: UUID
    revision_number: int
    effective_from: datetime
    weekly_amount_naira: Decimal
    currency: str
    eligibility_params: dict[str, Any]
    formula_version: str
    reason: str
    created_by_user_id: UUID
    created_at: datetime


class CampaignPayoutRuleRevisionListResponse(BaseModel):
    items: list[CampaignPayoutRuleRevisionRead]
    total: int
    limit: int
    offset: int


class CalculatePayoutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payout_rule_id: UUID | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class PayoutLedgerEntrySummary(DecimalStringMixin):
    id: UUID
    status: EarningsLedgerEntryStatus
    amount: Decimal
    currency: str


class EarningsWorkDayRead(DecimalStringMixin):
    day: date
    amount: Decimal


class _EarningsLedgerEntryFields(PayoutLedgerEntrySummary):
    payout_calculation_id: UUID | None
    driver_profile_id: UUID
    campaign_id: UUID
    trip_session_id: UUID | None
    vehicle_id: UUID | None
    entry_type: EarningsLedgerEntryType
    description: str | None
    occurred_at: datetime
    created_at: datetime


class EarningsLedgerEntryRead(_EarningsLedgerEntryFields):
    """Staff view: includes the audit metadata (actor, reason)."""

    metadata: dict[str, Any] = Field(default_factory=dict)


class DriverEarningsLedgerEntryRead(_EarningsLedgerEntryFields):
    """Driver view: no staff metadata; the work days and payment state instead."""

    work_days: list[EarningsWorkDayRead] = Field(default_factory=list)
    paid_at: datetime | None = None
    being_sent: bool = False
    payment_returned: bool = False


class DriverMoneyMixin(BaseModel):
    @field_serializer(
        "amount",
        "to_deduct",
        "today",
        "this_week",
        "total",
        "on_hold",
        check_fields=False,
    )
    def serialize_money(self, value: Decimal) -> str:
        return str(value.quantize(Decimal("0.01")))


class DriverEarningsPartRead(DriverMoneyMixin):
    """The part of a day's money that is in one state. The `fleet_` states are a fleet's
    pay, where who owes or checks the bank details is the fleet and not the driver."""

    status: Literal[
        "paid",
        "went_to_debt",
        "fleet_went_to_debt",
        "being_sent",
        "ready",
        "being_checked",
        "returned",
        "fleet_returned",
        "on_hold",
    ]
    amount: Decimal
    paid_at: datetime | None


class DriverEarningsDayRead(DriverMoneyMixin):
    day: date
    currency: str
    amount: Decimal
    parts: list[DriverEarningsPartRead]
    trip_ids: list[UUID]
    to_deduct: Decimal


class DriverEarningsTotalsRead(DriverMoneyMixin):
    currency: str
    today: Decimal
    this_week: Decimal
    total: Decimal
    on_hold: Decimal


class DriverOwedRead(DriverMoneyMixin):
    """What one payee was overpaid. It comes off later pay to that payee only (D235)."""

    paid_to: FleetName
    amount: Decimal
    currency: str


class DriverPaymentRead(DriverMoneyMixin):
    """One bank transfer for the driver's jobs, with its trips by the week they are paid
    for."""

    id: UUID
    paid_to: FleetName
    status: Literal["being_sent", "paid", "returned"]
    amount: Decimal
    currency: str
    paid_at: datetime | None
    returned_at: datetime | None
    weeks: list[TransferWeekRead]


class DriverAreaDayRead(BaseModel):
    """Verified time in the campaign area on one Lagos day and its trips, also where
    they earned nothing."""

    day: date
    seconds: int
    trip_ids: list[UUID]


class DriverEarningsDaysRead(BaseModel):
    """REQ-208: the driver's daily earnings and headline totals in one read, with
    the time in the campaign area behind them (D230)."""

    totals: list[DriverEarningsTotalsRead]
    days: list[DriverEarningsDayRead]
    payments: list[DriverPaymentRead]
    owed: list[DriverOwedRead]
    payees: list[FleetName] = Field(
        description="Everyone the driver's pay still to come, and from new jobs, goes to; "
        "the driver, as null, comes last"
    )
    own_pay_waits: Literal["bank_details_checking", "bank_details_needed"] | None = Field(
        description="Why pay to the driver themselves can't be sent yet, when it is their "
        "bank account"
    )
    area_days: list[DriverAreaDayRead]
    week_area_seconds: int = Field(description="Time in the area this Monday-to-Sunday week")
    full_week_seconds: int = Field(description="The time that earns the whole weekly amount")


class PayoutCalculationRead(DecimalStringMixin):
    id: UUID
    trip_session_id: UUID
    trip_analytics_id: UUID
    impression_estimate_id: UUID
    payout_rule_id: UUID
    assignment_id: UUID
    campaign_id: UUID
    driver_profile_id: UUID
    vehicle_id: UUID
    formula_version: str
    status: PayoutCalculationStatus
    currency: str
    gross_payout: Decimal
    final_payout: Decimal
    eligible_seconds: int | None
    excluded_seconds_by_reason: dict[str, int] | None
    inputs_fingerprint: str | None
    calculated_at: datetime
    metadata: dict[str, Any] = Field(default_factory=dict)
    ledger_entry: PayoutLedgerEntrySummary | None = None
    created_at: datetime
    updated_at: datetime


class AdminPayoutCalculationRead(PayoutCalculationRead):
    trip_started_at: datetime
    campaign_name: str
    deducted: Money = Field(description="What staff took off this trip's pay, all together")


class PayoutCalculationListResponse(BaseModel):
    items: list[AdminPayoutCalculationRead]
    total: int
    limit: int
    offset: int


class EarningsLedgerEntryListResponse(BaseModel):
    items: list[DriverEarningsLedgerEntryRead]
    total: int
    limit: int
    offset: int


class DriverEarningsCurrencySummary(DecimalStringMixin):
    currency: str
    pending_amount: Decimal
    available_amount: Decimal
    paid_amount: Decimal
    voided_amount: Decimal
    lifetime_earned_amount: Decimal
    ledger_entry_count: int


class DriverEarningsSummary(BaseModel):
    driver_profile_id: UUID
    totals_by_currency: list[DriverEarningsCurrencySummary]


class PayoutCorrectionOrderCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    driver_profile_id: UUID
    lagos_week_start: date = Field(description="The Monday the pay week starts on")
    reason: str

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("reason must not be empty")
        return trimmed


class PayoutCorrectionOrderApproveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=3, max_length=500)

    @field_validator("reason", mode="before")
    @classmethod
    def strip_reason(cls, value):
        return value.strip() if isinstance(value, str) else value

    # Q22: positive deltas post as pending with their OWN release date — no
    # default is invented, so executing an order with positive deltas without
    # release_at fails with 400.
    release_at: datetime | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("release_at")
    @classmethod
    def validate_release_at(cls, value: datetime | None) -> datetime | None:
        return ensure_timezone_aware(value)


class PayoutCorrectionOrderRead(BaseModel):
    driver_name: str | None = None
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    driver_profile_id: UUID
    lagos_week_start: date
    status: PayoutCorrectionOrderStatus
    created_by_user_id: UUID
    approved_by_user_id: UUID | None
    executed_by_user_id: UUID | None
    reason: str
    projected_delta: dict[str, Any] | None
    projection_fingerprint: str | None
    projected_at: datetime | None
    decided_at: datetime | None
    executed_at: datetime | None
    execution_result: dict[str, Any] | None
    created_at: datetime


class PayoutCorrectionOrderListResponse(BaseModel):
    items: list[PayoutCorrectionOrderRead]
    total: int
    limit: int
    offset: int


class PayoutWeekProjection(BaseModel):
    driver_profile_id: UUID
    lagos_week_start: date
    projected_delta: dict[str, Any]
    projection_fingerprint: str


class DriverTripDay(DecimalStringMixin):
    """One Nigeria-time day of a trip: time and metres in the campaign area, and
    the pay this trip added to the driver's week."""

    lagos_day: date
    seconds: int
    distance_m: int
    amount: Decimal


class DriverTripEarningsBreakdown(DecimalStringMixin):
    trip_session_id: UUID
    formula_version: str
    currency: str
    amount: Decimal
    eligible_seconds: int | None
    excluded_seconds_by_reason: dict[str, int] | None
    superseded_by_recompute: bool
    entries: list[DriverEarningsLedgerEntryRead]
    days: list[DriverTripDay] | None = None
    parts: list[DriverEarningsPartRead] = Field(
        description="Where the trip's money stands, as its days on Earnings show it"
    )
    to_deduct: Decimal = Decimal("0.00")
