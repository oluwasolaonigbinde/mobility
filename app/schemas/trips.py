from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.trip import TripSessionStatus
from app.schemas.campaigns import ensure_timezone_aware
from app.schemas.drivers import normalize_optional_text
from app.schemas.vehicles import normalize_required_text


class TripStartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    assignment_id: UUID
    evidence_protocol_version: int | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class TripEvidenceManifestEntryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    batch_sequence: int = Field(ge=0)
    idempotency_key: str = Field(min_length=1)
    payload_hash_version: Literal[2] = 2
    payload_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    submitted_count: int = Field(ge=0)

    @field_validator("idempotency_key")
    @classmethod
    def trim_manifest_idempotency_key(cls, value: str) -> str:
        return normalize_required_text(value)


class TripEvidenceManifestCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[2] = 2
    root_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    ping_count: int = Field(ge=0)
    complete: bool
    entries: list[TripEvidenceManifestEntryCreate]


class TripEndRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    end_reason: str | None = None
    evidence_manifest: TripEvidenceManifestCreate | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("end_reason")
    @classmethod
    def trim_end_reason(cls, value: str | None) -> str | None:
        return normalize_optional_text(value)


class LocationPingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    recorded_at: datetime
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    accuracy_m: float | None = Field(default=None, ge=0)
    speed_mps: float | None = Field(default=None, ge=0)
    heading_degrees: float | None = Field(default=None, ge=0, lt=360)
    altitude_m: float | None = Field(default=None, ge=-500, le=10000)
    sequence_number: int | None = Field(default=None, ge=0)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("recorded_at")
    @classmethod
    def recorded_at_must_be_aware(cls, value: datetime) -> datetime:
        return ensure_timezone_aware(value)


class LocationPingBatchCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    idempotency_key: str = Field(min_length=1)
    batch_sequence: int | None = Field(default=None, ge=0)
    pings: list[LocationPingCreate] = Field(min_length=1)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("idempotency_key")
    @classmethod
    def trim_idempotency_key(cls, value: str) -> str:
        return normalize_required_text(value)


class TripRead(BaseModel):
    id: UUID
    assignment_id: UUID
    campaign_id: UUID
    driver_profile_id: UUID
    vehicle_id: UUID
    status: TripSessionStatus
    started_at: datetime
    ended_at: datetime | None
    end_reason: str | None = None
    evidence_protocol_version: int
    evidence_manifest_root_sha256: str | None = None
    evidence_manifest_complete: bool = False
    evidence_manifest_verified_at: datetime | None = None
    sealed_at: datetime | None = None
    seal_reason: str | None = None
    ping_count: int
    first_ping_at: datetime | None
    last_ping_at: datetime | None
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class CurrentTripResponse(BaseModel):
    trip: TripRead | None


class PingSampleResult(BaseModel):
    """One sample's disposition, in request order (OFF-005)."""

    index: int = Field(ge=0)
    sequence_number: int | None = None
    status: Literal["accepted", "rejected"]
    rejection_code: (
        Literal[
            "INVALID_RECORDED_AT",
            "INVALID_ASSIGNMENT_AUTHORITY",
            "INVALID_ACCURACY",
            "INVALID_SPEED",
            "PAY_ALREADY_CALCULATED",
        ]
        | None
    ) = None


class LocationPingBatchResponse(BaseModel):
    batch_id: UUID
    trip_id: UUID
    accepted_count: int
    submitted_count: int
    rejected_count: int = 0
    batch_sequence: int | None = None
    payload_hash_version: int
    payload_hash: str
    outcome: str | None = None
    receipt_format_version: int | None = None
    receipt_key_version: int | None = None
    receipt_signature: str | None = None
    duplicate: bool
    evidence_scope: Literal["manifest", "late", "late_dropped"]
    sample_results: list[PingSampleResult] = Field(default_factory=list)


class TripEvidenceBatchRead(LocationPingBatchResponse):
    """A server-held batch receipt, replayed so another device can declare it."""

    idempotency_key: str


class TripEvidenceBatchesResponse(BaseModel):
    """Signed receipts the server holds for a trip's manifest evidence.

    Lets a device with no local record of the trip (cleared site data, new
    phone) continue its batch numbering and declare these batches when it
    ends the trip. Carries hashes and counts only, never locations.
    """

    trip_id: UUID
    status: TripSessionStatus
    batches: list[TripEvidenceBatchRead]


class TripEvidenceReconcileResponse(BaseModel):
    trip_id: UUID
    status: TripSessionStatus
    manifest_root_sha256: str
    manifest_complete: bool
    # Set only when the manifest was verified complete and the trip sealed.
    manifest_verified_at: datetime | None = None
    # OFF-006: set instead of `manifest_verified_at` when the server finally
    # adjudicated a trip whose declared evidence can no longer arrive. The trip
    # stays `ended` and unauthenticated, so no money is opened.
    adjudication_outcome: Literal["incomplete_grace_expired"] | None = None
    adjudicated_at: datetime | None = None
    # The signed receipt for whichever outcome above is set: the manifest
    # receipt when verified, the adjudication receipt when adjudicated.
    receipt_format_version: int
    receipt_key_version: int
    receipt_signature: str
    duplicate: bool


class AdminTripAttentionRead(BaseModel):
    """A trip on the Operations "Trips not reporting" list (REQ-346 round 2)."""

    id: UUID
    status: TripSessionStatus
    driver_profile_id: UUID
    driver_name: str
    campaign_id: UUID
    campaign_name: str
    vehicle_id: UUID
    vehicle_plate: str
    started_at: datetime
    ended_at: datetime | None
    last_location_at: datetime | None


class AdminTripAttentionListRead(BaseModel):
    items: list[AdminTripAttentionRead]
    total: int
    limit: int
    offset: int
