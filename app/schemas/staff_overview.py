"""Super Admin overview summary (REQ-346). Every figure is nullable: null means
the figure could not be read and is shown as "Unavailable", never 0."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

from app.core.staff_access import StaffDepartment


class OverviewFigures(BaseModel):
    active_campaigns: int | None
    cars_drove_today: int | None
    cars_on_jobs: int | None
    received_this_month: str | None
    paid_to_drivers_this_month: str | None
    owed_by_advertisers: str | None
    owed_to_drivers: str | None
    owed_to_drivers_on_hold: str | None


class OverviewSource(BaseModel):
    id: str
    department: StaffDepartment
    count: int
    oldest_at: datetime | None


class OverviewAttention(BaseModel):
    kind: Literal[
        "suspicious_trips_past_review",
        "failed_driver_payments",
        "expired_car_approvals",
        "inactive_cars",
        "system_health_alerts",
    ]
    count: int
    since: datetime | None


class CampaignPipeline(BaseModel):
    in_review: int
    approved: int
    active: int
    paused: int
    ended: int


class DriverPipeline(BaseModel):
    applied: int
    approved: int
    available: int
    on_a_job: int


class OverviewPipelines(BaseModel):
    campaigns: CampaignPipeline | None
    drivers: DriverPipeline | None


class OverviewSummaryRead(BaseModel):
    currency: Literal["NGN"]
    figures: OverviewFigures
    sources: list[OverviewSource]
    attention: list[OverviewAttention]
    pipelines: OverviewPipelines


class OperationsFigures(BaseModel):
    active_campaigns: int | None
    cars_drove_today: int | None
    cars_on_jobs: int | None
    drivers_available: int | None
    offers_waiting: int | None


class FinanceFigures(BaseModel):
    received_this_month: str | None
    owed_by_advertisers: str | None
    paid_to_drivers_this_month: str | None
    owed_to_drivers: str | None
    owed_to_drivers_on_hold: str | None


class FinanceSummaryRead(BaseModel):
    """Finance's Dashboard figures: the Overview's definitions (null = unavailable)."""

    figures: FinanceFigures


class OperationsSummaryRead(BaseModel):
    """Operations' Today figures: the Overview's definitions (null = unavailable)."""

    figures: OperationsFigures
