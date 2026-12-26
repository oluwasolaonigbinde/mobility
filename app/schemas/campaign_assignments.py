from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from app.core.districts import District
from app.models.assignment_activity import (
    AssignmentActivityFlagStatus,
    AssignmentActivityFlagType,
)
from app.models.campaign import CampaignStatus, CreativeType
from app.models.campaign_assignment import CampaignActivationEventType, CampaignAssignmentStatus
from app.models.driver import DriverOnboardingStatus
from app.models.vehicle import VehicleStatus, VehicleType
from app.schemas.campaign_lifecycle import AssignmentLifecycleReadMixin, CampaignLifecycleReadMixin
from app.schemas.drivers import normalize_optional_text

MatchingVersion = Literal["matching_v2"]
# What money keeps a campaign's cars from new trips, or its jobs from starting: part of the
# price is unpaid or no price is accepted, credit notes took the price to zero, no approval
# is in force, or the jobs need more driver pay than the limit.
HoldUp = Literal["payment", "no_price", "approval", "driver_pay"]


class CampaignAssignmentRecommendationContext(BaseModel):
    """The advisory candidate snapshot an admin explicitly selected."""

    model_config = ConfigDict(extra="forbid")

    vehicle_type: Literal["car"]
    matching_version: MatchingVersion
    fingerprint: str = Field(min_length=64, max_length=64, pattern=r"^[0-9a-f]{64}$")


class CampaignAssignmentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    campaign_id: UUID
    driver_profile_id: UUID
    vehicle_id: UUID
    creative_id: UUID
    expires_at: datetime
    notes: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    recommendation_context: CampaignAssignmentRecommendationContext | None = None

    @field_validator("notes")
    @classmethod
    def trim_notes(cls, value: str | None) -> str | None:
        return normalize_optional_text(value)


class CampaignAssignmentTransition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    metadata: dict[str, Any] = Field(default_factory=dict)


class CampaignAssignmentOfferTerms(BaseModel):
    # Preserve unknown historical keys without treating them as authoritative;
    # service-layer completeness checks still fail closed for activation.
    model_config = ConfigDict(extra="allow")

    # Legacy rows may contain a partial historical snapshot. New offers are
    # complete by service-layer validation; nullable read fields preserve the
    # ability to identify those rows without fabricating terms.
    offer_terms_version: str | None = None
    currency: str | None = None
    campaign_window_start_at: datetime | None = None
    campaign_window_end_at: datetime | None = None
    service_area: dict[str, Any] | None = None
    branding: dict[str, Any] | None = None
    creative: dict[str, Any] | None = None
    payout: dict[str, Any] | None = None
    zones: dict[str, Any] | None = None
    eligibility: dict[str, Any] | None = None


class CampaignAssignmentCancel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=1000)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        normalized = normalize_optional_text(value)
        if normalized is None:
            raise ValueError("reason must not be empty")
        return normalized


class DriverCampaignSummary(BaseModel):
    """The campaign as its driver sees it: never its status, which would say why trips are
    paused."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    start_at: datetime | None
    end_at: datetime | None


class AssignmentCampaignSummary(CampaignLifecycleReadMixin, DriverCampaignSummary):
    status: CampaignStatus | Literal["finished"]


class AssignmentDriverProfileSummary(BaseModel):
    full_name: str | None = None
    id: UUID
    user_id: UUID
    onboarding_status: DriverOnboardingStatus


class AssignmentReadinessRead(BaseModel):
    assignment_id: UUID
    ready: bool
    blocker_code: str | None = None
    message: str


class AssignmentFittingRead(BaseModel):
    """When the wrap is due on the car, and what the fitting waits for besides the money
    that `held_up_by` names. A car changing to a new design has no promised time."""

    model_config = ConfigDict(from_attributes=True)

    fit_by: datetime | None
    new_design: bool
    late: bool
    block: Literal["cancellation_window", "not_started", "photos_rejected"] | None


class DriverFittingRead(BaseModel):
    """The fitting as the driver sees it. `not_ready` says only that the campaign
    is not ready, never why; `fit_by` is there only while it is `waiting`."""

    state: Literal["waiting", "late", "not_ready"]
    fit_by: datetime | None


class AssignmentVehicleSummary(BaseModel):
    id: UUID
    plate_number: str
    plate_country_code: str
    vehicle_type: VehicleType
    status: VehicleStatus


class CampaignActivationEventRead(BaseModel):
    id: UUID
    assignment_id: UUID
    actor_user_id: UUID | None
    event_type: CampaignActivationEventType
    previous_status: str | None
    new_status: str
    occurred_at: datetime
    metadata: dict[str, Any] = Field(default_factory=dict)
    offer_terms_sha256: str | None = None


class DriverCampaignActivationEventRead(BaseModel):
    """A job event as the driver sees it: no staff actor or internal metadata."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    assignment_id: UUID
    event_type: CampaignActivationEventType
    previous_status: str | None
    new_status: str
    occurred_at: datetime
    offer_terms_sha256: str | None = None


class JobDesignRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    creative_type: CreativeType


class CampaignAssignmentRead(AssignmentLifecycleReadMixin, BaseModel):
    id: UUID
    campaign_id: UUID
    car_design: JobDesignRead | None = Field(description="The design on the car now")
    new_design: JobDesignRead | None = Field(description="The design replacing it, once printing")
    driver_profile_id: UUID
    vehicle_id: UUID
    assigned_by_user_id: UUID
    status: CampaignAssignmentStatus | Literal["finished"]
    offered_at: datetime
    expires_at: datetime | None
    accepted_at: datetime | None
    declined_at: datetime | None
    expired_at: datetime | None
    activated_at: datetime | None
    deactivated_at: datetime | None
    cancelled_at: datetime | None
    notes: str | None
    metadata: dict[str, Any] = Field(default_factory=dict)
    offer_terms: CampaignAssignmentOfferTerms | None = None
    offer_terms_sha256: str | None
    created_at: datetime
    updated_at: datetime
    campaign: AssignmentCampaignSummary | None = None
    driver_profile: AssignmentDriverProfileSummary | None = None
    vehicle: AssignmentVehicleSummary | None = None
    events: list[CampaignActivationEventRead] | None = None
    activity_flags: list["AssignmentActivityFlagRead"] | None = None
    readiness: AssignmentReadinessRead | None = None
    # The admin list only, while the job waits for its wrap.
    fitting: AssignmentFittingRead | None = None
    # `attention=jobs_to_start` only: when the job's newest approved photos
    # were approved (the order that list uses).
    photos_approved_at: datetime | None = None
    held_up_by: HoldUp | Literal["paused"] | None = Field(
        default=None,
        description="The admin list only: what stops this running job's trips, or this accepted "
        "job from starting",
    )
    # Only on `attention=car_approval_expired` rows: when the car's approval
    # ended (the value the expiry predicate reads).
    car_approval_valid_until: datetime | None = None
    ends_at: datetime | None = Field(
        default=None,
        description="When the job ends, never after its campaign. Null for an offer",
    )
    early_end: (
        Literal["stopped", "booked_elsewhere", "different_weekly_pay", "not_enough_driver_pay"]
        | None
    ) = Field(
        default=None,
        description="Why the job ends before its campaign. Null when it doesn't, or when "
        "nothing keeps it from carrying on any more",
    )


class DriverStopOption(BaseModel):
    """The earlier date a driver can still choose after their campaign was extended."""

    model_config = ConfigDict(from_attributes=True)

    stops_at: datetime | None = Field(description="Null when that date passed: the job ends now")
    until: datetime = Field(description="The last moment to choose it")


class DriverJobStop(BaseModel):
    """The date as the driver was shown it, so a changed one is refused."""

    model_config = ConfigDict(extra="forbid")

    stops_at: AwareDatetime | None


class DriverCampaignAssignmentRead(BaseModel):
    """A job as the driver sees it: no staff notes, metadata, assigner or activity flags."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    campaign_id: UUID
    car_design: JobDesignRead | None = Field(description="The design on the car now")
    new_design: JobDesignRead | None = Field(description="The design replacing it, once printing")
    driver_profile_id: UUID
    vehicle_id: UUID
    status: CampaignAssignmentStatus | Literal["finished"]
    offered_at: datetime
    expires_at: datetime | None
    accepted_at: datetime | None
    declined_at: datetime | None
    expired_at: datetime | None
    activated_at: datetime | None
    deactivated_at: datetime | None
    cancelled_at: datetime | None
    offer_terms: CampaignAssignmentOfferTerms | None = None
    offer_terms_sha256: str | None
    created_at: datetime
    updated_at: datetime
    campaign: DriverCampaignSummary | None = None
    driver_profile: AssignmentDriverProfileSummary | None = None
    vehicle: AssignmentVehicleSummary | None = None
    events: list[DriverCampaignActivationEventRead] | None = None
    # Only while the job waits for its wrap.
    fitting: DriverFittingRead | None = None
    paid_to: str | None = Field(
        default=None,
        description="The fleet paid for this job: an offer's is the fleet the driver is in "
        "now, a job's the one it was accepted in. Null when the driver is paid",
    )
    ends_at: datetime | None = Field(
        default=None,
        description="When the job ends, never after its campaign. Null for an offer",
    )
    stopped: bool = Field(default=False, description="The driver chose the earlier date")
    stop_option: DriverStopOption | None = None


class AssignmentActivityFlagRead(BaseModel):
    """Admin-only projection; no raw trip/analytics evidence is returned."""

    id: UUID
    assignment_id: UUID
    campaign_id: UUID
    driver_profile_id: UUID
    vehicle_id: UUID
    flag_type: AssignmentActivityFlagType
    status: AssignmentActivityFlagStatus
    window_start: datetime
    window_end: datetime
    threshold_seconds: int | None
    observed_seconds: int
    last_verified_activity_at: datetime | None
    first_detected_at: datetime
    last_evaluated_at: datetime
    closed_at: datetime | None
    eligible_trip_count: int
    evidence_event_count: int


class CampaignAssignmentListResponse(BaseModel):
    items: list[CampaignAssignmentRead]
    total: int
    limit: int
    offset: int


class CampaignAssignmentRecommendationComponents(BaseModel):
    vehicle_load: int
    driver_load: int
    active_tracking_seconds: int
    latest_computed_at: datetime | None


class CampaignAssignmentRecommendation(BaseModel):
    rank: int
    driver_profile_id: UUID
    driver_name: str
    vehicle_id: UUID
    vehicle_plate_number: str
    vehicle_make: str | None
    vehicle_model: str | None
    usual_areas: list[District]
    # The ones near this campaign: an approximate signal, never a condition for work.
    near_areas: list[District]
    vehicle_type: Literal["car"]
    matching_version: MatchingVersion
    fingerprint: str
    components: CampaignAssignmentRecommendationComponents


class CampaignAssignmentRecommendationListResponse(BaseModel):
    items: list[CampaignAssignmentRecommendation]
    total: int
    limit: int
    offset: int


class DriverCampaignAssignmentListResponse(BaseModel):
    items: list[DriverCampaignAssignmentRead]
    total: int
    limit: int
    offset: int


class DriverActiveCampaignAssignment(BaseModel):
    assignment: DriverCampaignAssignmentRead | None
    photo_status: Literal["ready", "installation_required", "unavailable"] = "unavailable"
    trips_paused: bool = Field(
        default=False, description="No new trip can start for now; never says why"
    )
