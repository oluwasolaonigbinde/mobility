from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

from app.models.disbursement import PayoutAutomaticAlertKind

Money = Annotated[Decimal, PlainSerializer(str, return_type=str)]
Reason = Annotated[str, Field(min_length=3, max_length=500)]


class AutomaticPayoutReason(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: Reason


class AutomaticPayoutAlertResolve(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: Reason


class AutomaticPayoutRunRead(BaseModel):
    id: UUID
    lagos_week_start: date
    created_at: datetime
    line_count: int
    total_amount: Money


class AutomaticPayoutStatusRead(BaseModel):
    currency: str
    paused: bool
    pause_reason: str | None
    pause_changed_by_name: str | None
    pause_changed_at: datetime | None
    identity_ready: bool
    provider_ready: bool
    runnable: bool
    last_run: AutomaticPayoutRunRead | None
    open_alert_count: int
    unsent_count: int


class AutomaticPayoutReleaseRead(BaseModel):
    released_count: int
    released_amount: Money


class AlertTripRead(BaseModel):
    trip_session_id: UUID
    day: date
    campaign_name: str


class AutomaticPayoutAlertRead(BaseModel):
    id: UUID
    kind: PayoutAutomaticAlertKind
    created_at: datetime
    driver_name: str | None
    lagos_week_start: date | None
    amount: Money | None
    currency: str | None
    batch_id: UUID | None
    line_id: UUID | None
    trips: list[AlertTripRead] = Field(description="The trips the alert is about, when known")
    detail: dict[str, Any]
    resolved_at: datetime | None
    resolved_by_name: str | None
    resolution_note: str | None
    # REQ-346 round 2: the list a tracking alert opens and its live size.
    list: Literal["trips_not_reporting"] | None = None
    live_count: int | None = None


class AutomaticPayoutAlertListRead(BaseModel):
    items: list[AutomaticPayoutAlertRead]
    total: int
    limit: int
    offset: int
