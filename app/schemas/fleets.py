from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from app.models.driver import DriverOnboardingStatus
from app.models.fleet import FleetStatus
from app.schemas.banks import BankAccountNumber
from app.schemas.disbursements import Money
from app.schemas.payees import BankAccountPayoutVerificationCreate

BankState = Literal["not_sent", "waiting", "checked", "refused"]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)]


class FleetNameRead(BaseModel):
    """What a joining link shows before anyone applies."""

    name: str


class FleetDriverRead(BaseModel):
    """All a fleet owner reads of a driver: never papers, reasons, trips or routes (D235)."""

    driver_profile_id: UUID
    full_name: str
    status: DriverOnboardingStatus
    car: str | None
    plate: str | None


class FleetRead(BaseModel):
    name: str
    status: FleetStatus
    bank_account: BankState
    payment_returned: bool = Field(
        description="The bank returned the last payment to the current account"
    )
    agreement_accepted: bool
    # Only an active fleet has a joining link.
    join_code: str | None
    drivers: list[FleetDriverRead]


class FleetTransferRead(BaseModel):
    """A week's part of one bank transfer to the fleet for one driver."""

    status: Literal["being_sent", "paid"]
    amount: Money
    transfer_amount: Money = Field(
        description="The whole transfer, more than `amount` when it also pays other weeks"
    )
    paid_at: datetime | None


class FleetDriverWeekRead(BaseModel):
    """What one driver's jobs for the fleet earned it in one pay week, and where it is."""

    week_start: date
    driver_profile_id: UUID
    full_name: str
    seconds: int = Field(
        description="Time in the campaign area, also beyond the hours a week pays for"
    )
    currency: str
    transfers: list[FleetTransferRead]
    returned: Money = Field(description="Pay the bank returned and nothing has sent since")
    not_sent: Money = Field(description="Pay not sent yet, without the returned part")
    went_to_overpaid: Money = Field(
        description="Pay kept back against money the fleet was overpaid for this driver"
    )


class FleetOverpaidRead(BaseModel):
    driver_profile_id: UUID
    full_name: str
    amount: Money
    currency: str


class FleetPayRead(BaseModel):
    """The fleet's money, only from jobs its drivers accepted while in it (D235). It never
    says why pay waits, and names no trip, campaign or member of staff."""

    weeks: list[FleetDriverWeekRead] = Field(description="Newest week first, then by driver")
    overpaid: list[FleetOverpaidRead] = Field(
        description="Comes off the fleet's later pay for the same driver"
    )


class FleetBankAccountCreate(BankAccountNumber):
    account_name: SecretStr = Field(repr=False)
    account_name_confirmed: bool = False
    bank_check_receipt: SecretStr = Field(repr=False)
    # Sent with the first bank details.
    agreement_version: str | None = Field(default=None, max_length=32)


class AdminFleetRead(BaseModel):
    id: UUID
    name: str
    status: FleetStatus
    contact_name: str
    contact_email: str
    contact_phone: str | None
    bank_account: BankState
    bank_account_version_id: UUID | None
    bank_account_sent_at: datetime | None


class AdminFleetListResponse(BaseModel):
    items: list[AdminFleetRead]
    total: int
    limit: int
    offset: int


class FleetBankAccountConfirm(BankAccountPayoutVerificationCreate):
    bank_account_version_id: UUID


class FleetBankAccountRefuse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    bank_account_version_id: UUID


class FleetStatusChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason


class DriverFleetChange(FleetStatusChange):
    # None takes the driver out of their fleet.
    fleet_id: UUID | None
