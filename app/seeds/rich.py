"""Append-only F7 demo data layered on top of the frozen slice-12 seed.

Every F7 trip has a stable date-based key. Existing trips, pings, analytics,
impressions, payouts, and ledger entries are never rewritten: a same-day rerun
is a no-op, while a later rerun only appends missing rolling-window dates that
still fit the campaign's stored lifecycle window.
"""

import hashlib
import os
import random
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any, cast
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import func, select
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.core.security import hash_password
from app.core.staff_access import StaffDepartment
from app.models.audit import AuditEvent
from app.models.campaign import (
    Campaign,
    CampaignCreative,
    CampaignStatus,
    CreativePlacement,
    CreativeStatus,
    CreativeType,
)
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.campaign_zone import CampaignZone, CampaignZoneType
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.organization import AdvertiserOrganization
from app.models.payout import CampaignPayoutRule, CampaignPayoutRuleStatus
from app.models.trip import (
    LocationPing,
    LocationPingBatch,
    TripEvidenceManifestEntry,
    TripSealReason,
    TripSession,
    TripSessionStatus,
)
from app.models.trip_analytics import TripAnalytics
from app.models.user import User, UserRole, UserStatus
from app.models.vehicle import Vehicle, VehicleStatus, VehicleType
from app.schemas.trips import (
    LocationPingBatchCreate,
    LocationPingCreate,
    TripEvidenceManifestEntryCreate,
)
from app.services.audit import actor_departments_for
from app.services.campaign_zones import geometry_expression, validate_geometry_with_postgis
from app.services.impressions import estimate_trip_impressions
from app.services.payout_eligibility import PAYOUT_V5
from app.services.payouts.engine import calculate_trip_payout
from app.services.trip_analytics import recompute_trip_analytics
from app.services.trip_evidence import (
    batch_payload_hash,
    manifest_root,
    sign_batch_receipt,
    sign_manifest_receipt,
)
from app.services.trips import point_value
from app.services.users import normalize_email, validate_password_length
from app.services.vehicles import normalize_plate_number

F7_SEED_VERSION = "f7_rich_v1"
F7_DRIVER_PASSWORDS = {
    f"driver{index:02d}@demo.mobility.local": f"DemoDriver{index:02d}Pass!"
    for index in range(1, 10)
}

DRIVER_NAMES = (
    "Amina Bello",
    "Chinedu Okafor",
    "Tunde Adebayo",
    "Ngozi Eze",
    "Bola Adeyemi",
    "Ifeanyi Nwosu",
    "Kemi Balogun",
    "Seyi Ogunleye",
    "Zainab Musa",
)
DRIVER_AREAS = (
    "Wuse",
    "Garki",
    "Utako",
    "Lugbe",
    "Maitama",
    "Jabi",
    "Kubwa",
    "Gwarinpa",
    "Asokoro",
)
VEHICLE_DETAILS = (
    ("Toyota", "Corolla", "White", VehicleType.CAR),
    ("Honda", "Accord", "Silver", VehicleType.CAR),
    ("Toyota", "Yaris", "Blue", VehicleType.CAR),
    ("Hyundai", "Elantra", "Black", VehicleType.CAR),
    ("Kia", "Rio", "Red", VehicleType.CAR),
    ("Nissan", "Sentra", "White", VehicleType.CAR),
    ("Toyota", "Camry", "Grey", VehicleType.CAR),
    ("Honda", "Civic", "Blue", VehicleType.CAR),
    ("Suzuki", "Swift", "Silver", VehicleType.CAR),
)
# Abuja (FCT) area-council plate codes: the demo is set in Abuja, not Lagos.
RICH_DRIVER_PLATES = (
    "ABJ-219-XY",
    "KUJ-637-BD",
    "GWA-824-CN",
    "BWR-315-HG",
    "ABC-926-KL",
    "KWL-458-PQ",
    "ABJ-763-RS",
    "GWA-592-TV",
    "BWR-681-WZ",
)

CAMPAIGN_BUDGET = Decimal("4800000.00")
CAMPAIGN_SPECS = (
    ("Aster Vale Foods — Garki Deliveries", CampaignStatus.ACTIVE, "rolling"),
    ("Cedar Bay Furnishings — Jabi Showroom", CampaignStatus.PAUSED, "paused"),
    ("Oriole Books — Maitama Reading Week", CampaignStatus.ACTIVE, "completed"),
    ("Sable Ridge Travel — Airport Arrivals", CampaignStatus.DRAFT, "draft"),
)

# (latitude, longitude); the final corridor is reserved for the exclusion anomaly.
CORRIDORS = (
    ((9.1416, 7.4303), (9.1278, 7.4438), (9.1128, 7.4598), (9.0978, 7.4758)),
    ((9.0642, 7.4580), (9.0498, 7.4678), (9.0348, 7.4798), (9.0188, 7.4928)),
    ((9.0457, 7.4219), (9.0328, 7.4348), (9.0198, 7.4478), (9.0058, 7.4608)),
    ((8.9939, 7.4735), (8.9848, 7.4868), (8.9768, 7.5018), (8.9688, 7.5188)),
    ((9.0096, 7.6640), (8.9958, 7.6488), (8.9828, 7.6318), (8.9718, 7.6148)),
    ((9.0878, 7.5348), (9.0888, 7.5378), (9.0908, 7.5418), (9.0928, 7.5458)),
)
# Fixed anomaly and late-upload points, (latitude, longitude), on the same Abuja routes.
STATIONARY_POINT = (9.0642, 7.4580)
LOOP_ROUTE = (
    (9.0498, 7.4488),
    (9.0598, 7.4588),
    (9.0698, 7.4688),
    (9.0598, 7.4788),
    (9.0498, 7.4888),
    (9.0398, 7.4788),
    (9.0298, 7.4688),
    (9.0398, 7.4588),
    (9.0498, 7.4488),
)
LATE_UPLOAD_POINT = (9.0498, 7.4678)


@dataclass(frozen=True)
class DriverAsset:
    index: int
    user: User
    profile: DriverProfile
    vehicle: Vehicle


@dataclass(frozen=True)
class RichSeedResult:
    drivers: list[DriverAsset]
    campaigns: list[Campaign]
    assignments: list[CampaignAssignment]
    new_trips: list[TripSession]
    existing_trip_count: int
    audit_event_count: int


def utc_now() -> datetime:
    return datetime.now(UTC)


def f7_metadata(**extra: Any) -> dict[str, Any]:
    return {"demo": True, "seed_version": F7_SEED_VERSION, **extra}


def max_trips_per_day() -> int:
    raw = os.getenv("F7_SEED_MAX_TRIPS_PER_DAY", "2")
    try:
        value = int(raw)
    except ValueError as exc:
        raise AppError("INVALID_F7_SEED_DENSITY", "F7 seed density must be an integer") from exc
    if value < 0:
        raise AppError("INVALID_F7_SEED_DENSITY", "F7 seed density must not be negative")
    return value


def _set_known_credential_flag(user: User) -> None:
    # F7 credentials are intentionally documented demo credentials. This getattr
    # guard keeps the seed importable both before and after the auth migration lands.
    if hasattr(User, "must_change_password"):
        user.must_change_password = False


async def _upsert_driver(session: AsyncSession, *, index: int, settings: Settings) -> DriverAsset:
    from app.seeds.demo import DEMO_DRIVER_PHONE_NUMBERS

    email = f"driver{index:02d}@demo.mobility.local"
    password = F7_DRIVER_PASSWORDS[email]
    validate_password_length(password, settings)
    user = await session.scalar(select(User).where(User.email == normalize_email(email)))
    if user is None:
        user = User(
            email=normalize_email(email),
            password_hash=hash_password(password),
            full_name=DRIVER_NAMES[index - 1],
            role=UserRole.DRIVER.value,
            status=UserStatus.ACTIVE.value,
        )
        _set_known_credential_flag(user)
        session.add(user)
    else:
        if user.role != UserRole.DRIVER.value:
            raise AppError("F7_SEED_USER_CONFLICT", f"{email} is not a driver")
        user.full_name = DRIVER_NAMES[index - 1]
        user.status = UserStatus.ACTIVE.value
        _set_known_credential_flag(user)
    user.phone = DEMO_DRIVER_PHONE_NUMBERS[email]
    await session.flush()
    if "demo_seed_user_ids" in session.info:
        session.info["demo_seed_user_ids"].add(user.id)

    profile = await session.scalar(select(DriverProfile).where(DriverProfile.user_id == user.id))
    if profile is None:
        onboarding_status = (
            DriverOnboardingStatus.ACTIVE if index <= 7 else DriverOnboardingStatus.SUSPENDED
        )
        profile = DriverProfile(
            user_id=user.id,
            onboarding_status=onboarding_status.value,
            license_number=f"ABJ-2024-{58300 + index}",
            usual_areas=[DRIVER_AREAS[index - 1].lower()],
            country_code="NG",
            profile_metadata=f7_metadata(),
        )
        session.add(profile)
        await session.flush()

    plate = RICH_DRIVER_PLATES[index - 1]
    normalized_plate = normalize_plate_number(plate)
    vehicle = await session.scalar(
        select(Vehicle).where(
            Vehicle.plate_country_code == "NG",
            Vehicle.plate_number_normalized == normalized_plate,
        )
    )
    if vehicle is None:
        make, model, color, vehicle_type = VEHICLE_DETAILS[index - 1]
        vehicle = Vehicle(
            driver_profile_id=profile.id,
            plate_number=plate,
            plate_number_normalized=normalized_plate,
            plate_country_code="NG",
            vehicle_type=vehicle_type.value,
            make=make,
            model=model,
            year=2018 + (index % 6),
            color=color,
            status=(VehicleStatus.ACTIVE.value if index <= 8 else VehicleStatus.INACTIVE.value),
            vehicle_metadata=f7_metadata(fleet_index=index, wrap_ready=index % 3 != 0),
        )
        session.add(vehicle)
        await session.flush()
    elif vehicle.driver_profile_id != profile.id:
        raise AppError("F7_SEED_VEHICLE_CONFLICT", f"{plate} belongs to another driver")
    return DriverAsset(index=index, user=user, profile=profile, vehicle=vehicle)


def _initial_campaign_window(kind: str, now: datetime) -> tuple[datetime, datetime]:
    midnight = datetime.combine(now.date(), time.min, tzinfo=UTC)
    if kind == "rolling":
        # 12 whole weeks touch 13 pay weeks on any weekday: what the budget reserves for.
        return midnight - timedelta(days=40), midnight + timedelta(days=44)
    if kind == "paused":
        return midnight - timedelta(days=45), midnight + timedelta(days=45)
    if kind == "completed":
        return midnight - timedelta(days=70), midnight - timedelta(days=43)
    return midnight + timedelta(days=7), midnight + timedelta(days=67)


async def _upsert_campaign(
    session: AsyncSession,
    *,
    organization: AdvertiserOrganization,
    advertiser: User,
    name: str,
    status_value: CampaignStatus,
    kind: str,
    now: datetime,
) -> Campaign:
    campaign = await session.scalar(
        select(Campaign).where(
            Campaign.organization_id == organization.id,
            Campaign.name == name,
        )
    )
    if campaign is None:
        start_at, end_at = _initial_campaign_window(kind, now)
        campaign = Campaign(
            organization_id=organization.id,
            created_by_user_id=advertiser.id,
            name=name,
            description=(
                "Delivery visibility around Abuja offices."
                if kind == "rolling"
                else "Visibility around shops and offices in Abuja."
            ),
            status=status_value.value,
            start_at=start_at,
            end_at=end_at,
            budget_amount=CAMPAIGN_BUDGET,
            daily_budget_amount=Decimal("180000.00"),
            currency="NGN",
            campaign_metadata=f7_metadata(
                generation_class=kind,
                planned_cars={"rolling": 5, "paused": 2, "completed": 3, "draft": 2}[kind],
            ),
        )
        session.add(campaign)
        await session.flush()
    # Lifecycle windows are deliberately immutable after first creation.
    return campaign


async def _ensure_creative(
    session: AsyncSession, *, campaign: Campaign, index: int, advertiser: User, settings: Settings
) -> None:
    business_name = campaign.name.split(" — ")[0]
    name = business_name + " door panel"
    creative = await session.scalar(
        select(CampaignCreative).where(
            CampaignCreative.campaign_id == campaign.id,
            CampaignCreative.name == name,
        )
    )
    if creative is None:
        creative = CampaignCreative(
            campaign_id=campaign.id,
            name=name,
            creative_type=CreativeType.IMAGE.value,
            placement=CreativePlacement.VEHICLE_EXTERIOR.value,
            asset_url=None,
            mime_type="image/png",
            width_px=1600,
            height_px=900,
            checksum=None,
            status=CreativeStatus.DRAFT.value,
            creative_metadata=f7_metadata(campaign_index=index),
        )
        session.add(creative)
        await session.flush()
    # Draft campaigns have no offers to attach their artwork.
    if campaign.status == CampaignStatus.DRAFT.value and creative.stored_file_id is None:
        from app.models.stored_file import FilePurpose
        from app.seeds.demo_authority import managed_seed_image

        stored = await managed_seed_image(
            session,
            settings=settings,
            subject=advertiser,
            label=business_name.lower().replace(" ", "-"),
            identity=str(creative.id),
            purpose=FilePurpose.CREATIVE.value,
            organization_id=campaign.organization_id,
            at=creative.created_at,
        )
        creative.stored_file_id = stored.id
        creative.checksum = stored.checksum_sha256


def _zone_geometry(campaign_index: int, zone_type: CampaignZoneType) -> dict[str, Any]:
    if zone_type == CampaignZoneType.EXCLUSION:
        return {
            "type": "Polygon",
            "coordinates": [
                [
                    [7.5328, 9.0858],
                    [7.5478, 9.0858],
                    [7.5478, 9.0958],
                    [7.5328, 9.0958],
                    [7.5328, 9.0858],
                ]
            ],
        }
    west = 7.3988 + campaign_index * 0.025
    south = 8.9398 + campaign_index * 0.02
    return {
        "type": "Polygon",
        "coordinates": [
            [
                [west, south],
                [west + 0.20, south],
                [west + 0.20, south + 0.20],
                [west, south + 0.20],
                [west, south],
            ]
        ],
    }


def portal_zone_geometry(state: str) -> dict[str, Any]:
    """Target area for a portal campaign: Utako for a draft, central Wuse otherwise."""
    west, south, east, north = (
        (7.4388, 9.0198, 7.4788, 9.0698) if state == "draft" else (7.43, 9.02, 7.51, 9.11)
    )
    return {
        "type": "Polygon",
        "coordinates": [
            [[west, south], [east, south], [east, north], [west, north], [west, south]]
        ],
    }


async def _ensure_zones(
    session: AsyncSession,
    *,
    campaign: Campaign,
    campaign_index: int,
    advertiser: User,
    settings: Settings,
) -> None:
    zone_types = [CampaignZoneType.TARGET]
    if campaign_index == 1:
        zone_types.append(CampaignZoneType.EXCLUSION)
    for zone_type in zone_types:
        name = (
            "Three Arms Zone"
            if zone_type == CampaignZoneType.EXCLUSION
            else ("Garki", "Jabi and Utako", "Maitama", "Airport Road")[campaign_index - 1]
        )
        existing = await session.scalar(
            select(CampaignZone).where(
                CampaignZone.campaign_id == campaign.id,
                CampaignZone.name == name,
            )
        )
        if existing is not None:
            continue
        geometry = _zone_geometry(campaign_index, zone_type)
        validated = await validate_geometry_with_postgis(session, geometry, settings)
        session.add(
            CampaignZone(
                campaign_id=campaign.id,
                created_by_user_id=advertiser.id,
                name=name,
                description=(
                    "Security checkpoints and restricted roads; avoid during campaigns."
                    if zone_type == CampaignZoneType.EXCLUSION
                    else (
                        "Reach shops and offices along the Garki and Area 11 routes.",
                        "Reach furniture shoppers along Obafemi Awolowo Way and Jabi Lake.",
                        "Promote the reading week around Maitama bookshops.",
                        "Reach travellers along Airport Road to Nnamdi Azikiwe Airport.",
                    )[campaign_index - 1]
                ),
                zone_type=zone_type.value,
                geom=geometry_expression(validated.geojson_text),
                zone_metadata=f7_metadata(area_sq_m=str(validated.area_sq_m)),
            )
        )
        await session.flush()


async def _ensure_payout_rule(
    session: AsyncSession, *, campaign: Campaign, admin: User
) -> CampaignPayoutRule:
    rule = await session.scalar(
        select(CampaignPayoutRule).where(
            CampaignPayoutRule.campaign_id == campaign.id,
            CampaignPayoutRule.rule_metadata["seed_version"].as_string() == F7_SEED_VERSION,
        )
    )
    if rule is None:
        rule = CampaignPayoutRule(
            campaign_id=campaign.id,
            created_by_user_id=admin.id,
            updated_by_user_id=admin.id,
            formula_version=PAYOUT_V5,
            status=CampaignPayoutRuleStatus.ACTIVE.value,
            currency="NGN",
            rule_metadata=f7_metadata(),
        )
        session.add(rule)
        await session.flush()
    return rule


async def _ensure_assignment(
    session: AsyncSession,
    *,
    campaign: Campaign,
    asset: DriverAsset,
    admin: User,
    status_value: CampaignAssignmentStatus,
    advertiser: User,
    settings: Settings,
) -> CampaignAssignment:
    assignment = await session.scalar(
        select(CampaignAssignment).where(
            CampaignAssignment.campaign_id == campaign.id,
            CampaignAssignment.vehicle_id == asset.vehicle.id,
            CampaignAssignment.driver_profile_id == asset.profile.id,
        )
    )
    if assignment is not None:
        return assignment
    now = utc_now()
    # Lifecycle timestamps must never sit in the future: a draft campaign's
    # start_at (offers) or a paused campaign's end_at (completions) can both
    # postdate the seed run.
    offered_at = min(campaign.start_at or now, now)
    is_offered = status_value == CampaignAssignmentStatus.OFFERED
    from app.seeds.demo_authority import prepare_weekly_offer

    terms, digest = await prepare_weekly_offer(
        session,
        campaign=campaign,
        profile=asset.profile,
        admin=admin,
        advertiser=advertiser,
        settings=settings,
        offered_at=offered_at,
    )
    assignment = CampaignAssignment(
        offer_terms=terms,
        offer_terms_sha256=digest,
        campaign_id=campaign.id,
        driver_profile_id=asset.profile.id,
        vehicle_id=asset.vehicle.id,
        assigned_by_user_id=admin.id,
        status=status_value.value,
        offered_at=offered_at,
        expires_at=min(now + timedelta(days=45), cast(datetime, campaign.end_at))
        if is_offered
        else None,
        accepted_at=None if is_offered else offered_at + timedelta(minutes=10),
        activated_at=None if is_offered else offered_at + timedelta(minutes=20),
        notes="Collect the door panels at the Wuse office.",
        assignment_metadata=f7_metadata(driver_index=asset.index),
    )
    session.add(assignment)
    await session.flush()
    return assignment


def _date_range(start: date, end: date) -> list[date]:
    if start > end:
        return []
    return [start + timedelta(days=offset) for offset in range((end - start).days + 1)]


def _candidate_dates(campaign: Campaign, kind: str, now: datetime) -> list[date]:
    assert campaign.start_at is not None and campaign.end_at is not None
    first = campaign.start_at.astimezone(UTC).date()
    last = (campaign.end_at.astimezone(UTC) - timedelta(microseconds=1)).date()
    if kind == "rolling":
        yesterday = now.astimezone(UTC).date() - timedelta(days=1)
        return _date_range(max(first, yesterday - timedelta(days=27)), min(last, yesterday))
    if kind == "paused":
        return _date_range(first + timedelta(days=2), min(first + timedelta(days=6), last))
    if kind == "completed":
        return _date_range(first, last)[::2]
    return []


def _interpolate_corridor(
    corridor: tuple[tuple[float, float], ...], count: int
) -> list[tuple[float, float]]:
    points: list[tuple[float, float]] = []
    segment_count = len(corridor) - 1
    for index in range(count):
        position = index * segment_count / (count - 1)
        segment = min(int(position), segment_count - 1)
        fraction = position - segment
        start, end = corridor[segment], corridor[segment + 1]
        points.append(
            (
                start[0] + (end[0] - start[0]) * fraction,
                start[1] + (end[1] - start[1]) * fraction,
            )
        )
    return points


def _anomaly_for(driver_index: int, day_offset: int, trip_index: int) -> str | None:
    if driver_index == 5 and day_offset == 0 and trip_index == 0:
        return "exclusion"
    if trip_index != 0 or day_offset > 2:
        return None
    anomaly_index = (driver_index - 1) * 3 + day_offset
    if anomaly_index >= 12:
        return None
    return ("stationary", "teleport", "gap", "loop", "poor_accuracy", "exclusion")[
        anomaly_index % 6
    ]


def _ping_specs(
    *,
    trip_key: str,
    driver_index: int,
    day_offset: int,
    trip_index: int,
    include_anomalies: bool = True,
    common_corridor: bool = False,
) -> tuple[list[tuple[float, float]], list[int], list[float], str | None]:
    rng = random.Random(f"{F7_SEED_VERSION}:{trip_key}")
    anomaly = _anomaly_for(driver_index, day_offset, trip_index) if include_anomalies else None
    count = 12 + rng.randrange(0, 7)
    corridor = CORRIDORS[
        1 if common_corridor or trip_index == 1 else (driver_index + trip_index) % 5
    ]
    coordinates = _interpolate_corridor(corridor, count)
    intervals = [60 + rng.randrange(0, 31) for _ in range(count - 1)]
    accuracy = [8.0 + rng.random() * 8.0 for _ in range(count)]
    if anomaly == "stationary":
        coordinates = [STATIONARY_POINT] * count
    elif anomaly == "teleport":
        point = count // 2
        before, after = coordinates[point - 1], coordinates[point + 1]
        coordinates[point] = ((before[0] + after[0]) / 2 + 0.040, (before[1] + after[1]) / 2)
        intervals[point - 1 : point + 1] = [65, 65]
    elif anomaly == "gap":
        intervals[count // 2] = 1200
    elif anomaly == "loop":
        coordinates = list(LOOP_ROUTE)
        intervals = [90] * (len(coordinates) - 1)
        accuracy = [10.0] * len(coordinates)
    elif anomaly == "poor_accuracy":
        accuracy = [180.0] * count
    elif anomaly == "exclusion":
        coordinates = _interpolate_corridor(CORRIDORS[5], count)
    else:
        coordinates = [
            (lat + rng.uniform(-0.00015, 0.00015), lon + rng.uniform(-0.00015, 0.00015))
            for lat, lon in coordinates
        ]
    return coordinates, intervals, accuracy, anomaly


def _assert_trip_lifecycle(
    trip: TripSession, campaign: Campaign, assignment: CampaignAssignment, kind: str
) -> None:
    if campaign.start_at is None or campaign.end_at is None or trip.ended_at is None:
        raise AppError("F7_SEED_INVALID_LIFECYCLE", "Campaign and trip windows must be complete")
    if not campaign.start_at <= trip.started_at <= trip.ended_at <= campaign.end_at:
        raise AppError("F7_SEED_INVALID_LIFECYCLE", "Trip falls outside its campaign window")
    allowed_campaign_statuses = {
        "rolling": {CampaignStatus.ACTIVE.value},
        "paused": {CampaignStatus.PAUSED.value},
        "completed": {CampaignStatus.ACTIVE.value},
    }
    if campaign.status not in allowed_campaign_statuses[kind]:
        raise AppError("F7_SEED_INVALID_LIFECYCLE", "Campaign status cannot own this trip class")
    if assignment.status not in {
        CampaignAssignmentStatus.ACTIVE.value,
        CampaignAssignmentStatus.ACTIVE.value,
    }:
        raise AppError("F7_SEED_INVALID_LIFECYCLE", "Assignment status cannot own trips")


async def _existing_trip_keys(session: AsyncSession, assignment_id) -> set[str]:
    result = await session.execute(
        select(TripSession).where(TripSession.assignment_id == assignment_id)
    )
    return {
        str(trip.trip_metadata["seed_trip_key"])
        for trip in result.scalars().all()
        if trip.trip_metadata.get("seed_version") == F7_SEED_VERSION
        and trip.trip_metadata.get("seed_trip_key")
    }


async def _create_trip(
    session: AsyncSession,
    *,
    campaign: Campaign,
    assignment: CampaignAssignment,
    asset: DriverAsset,
    kind: str,
    trip_day: date,
    day_offset: int,
    trip_index: int,
    existing_keys: set[str],
    settings: Settings,
) -> TripSession | None:
    trip_key = f"f7:{asset.index}:{trip_day.isoformat()}:{trip_index}"
    if trip_key in existing_keys:
        return None
    coordinates, intervals, accuracy, anomaly = _ping_specs(
        trip_key=trip_key,
        driver_index=asset.index,
        day_offset=day_offset,
        trip_index=trip_index,
        include_anomalies=kind != "completed",
        common_corridor=kind == "completed",
    )
    hour = 7 + ((asset.index + trip_index * 6) % 12)
    started_at = datetime.combine(trip_day, time(hour=hour, minute=15), tzinfo=UTC)
    offsets = [0]
    for interval in intervals:
        offsets.append(offsets[-1] + interval)
    ended_at = started_at + timedelta(seconds=offsets[-1] + 60)
    trip = TripSession(
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=asset.profile.id,
        vehicle_id=asset.vehicle.id,
        started_by_user_id=asset.user.id,
        status=TripSessionStatus.ENDED.value,
        started_at=started_at,
        ended_at=ended_at,
        end_reason="driver_finished",
        evidence_protocol_version=2,
        trip_metadata=f7_metadata(seed_trip_key=trip_key, anomaly=anomaly),
    )
    _assert_trip_lifecycle(trip, campaign, assignment, kind)
    session.add(trip)
    await session.flush()

    pings = [
        LocationPingCreate(
            recorded_at=started_at + timedelta(seconds=offsets[index]),
            lat=lat,
            lon=lon,
            accuracy_m=accuracy[index],
            speed_mps=7.0,
            heading_degrees=80.0,
            altitude_m=25.0,
            sequence_number=index,
            metadata=f7_metadata(sequence=index, anomaly=anomaly),
        )
        for index, (lat, lon) in enumerate(coordinates)
    ]
    payload = LocationPingBatchCreate(
        idempotency_key=f"{F7_SEED_VERSION}:{trip_key}:pings",
        batch_sequence=0,
        pings=pings,
        metadata=f7_metadata(seed_trip_key=trip_key),
    )
    digest = batch_payload_hash(payload)
    batch = LocationPingBatch(
        trip_session_id=trip.id,
        idempotency_key=payload.idempotency_key,
        batch_sequence=0,
        payload_hash_version=2,
        payload_hash=digest,
        pings_submitted=len(pings),
        pings_accepted=len(pings),
        pings_rejected=0,
        evidence_scope="manifest",
        received_at=ended_at,
        batch_metadata=payload.metadata,
    )
    session.add(batch)
    await session.flush()
    for ping in pings:
        session.add(
            LocationPing(
                trip_session_id=trip.id,
                batch_id=batch.id,
                recorded_at=ping.recorded_at,
                received_at=ended_at,
                sequence_number=ping.sequence_number,
                latitude=ping.lat,
                longitude=ping.lon,
                accuracy_m=ping.accuracy_m,
                speed_mps=ping.speed_mps,
                heading_degrees=ping.heading_degrees,
                altitude_m=ping.altitude_m,
                geom=point_value(session, lon=ping.lon, lat=ping.lat),
                ping_metadata=ping.metadata,
            )
        )
    await session.flush()
    sign_batch_receipt(batch, settings)
    await session.flush()

    entry_payload = TripEvidenceManifestEntryCreate(
        batch_sequence=0,
        idempotency_key=payload.idempotency_key,
        payload_hash_version=2,
        payload_hash=digest,
        submitted_count=len(pings),
    )
    session.add(
        TripEvidenceManifestEntry(
            trip_session_id=trip.id,
            **entry_payload.model_dump(),
        )
    )
    await session.flush()
    trip.evidence_manifest_version = 2
    trip.evidence_manifest_root_sha256 = manifest_root(
        trip_id=trip.id,
        entries=[entry_payload],
        ping_count=len(pings),
    )
    trip.evidence_manifest_batch_count = 1
    trip.evidence_manifest_ping_count = len(pings)
    trip.evidence_manifest_committed_at = ended_at
    trip.evidence_manifest_complete = True
    trip.evidence_manifest_verified_at = ended_at
    sign_manifest_receipt(trip, settings)
    trip.status = TripSessionStatus.SEALED.value
    trip.sealed_at = ended_at
    trip.seal_reason = TripSealReason.CLIENT_COMPLETE.value
    await session.flush()
    existing_keys.add(trip_key)
    return trip


async def _ensure_audit_backlog(
    session: AsyncSession,
    *,
    admin: User,
    campaigns: list[Campaign],
    assignments: list[CampaignAssignment],
) -> int:
    namespace = uuid5(NAMESPACE_URL, F7_SEED_VERSION)
    anchors: list[tuple[str, str, str]] = []
    for campaign in campaigns:
        anchors.extend(
            [
                ("campaign.created", "campaign", str(campaign.id)),
                ("campaign.updated", "campaign", str(campaign.id)),
            ]
        )
    for assignment in assignments:
        anchors.append(("campaign_assignment.created", "campaign_assignment", str(assignment.id)))
    admin_departments = await actor_departments_for(session, admin.id)
    for index, (action, entity_type, entity_id) in enumerate(anchors):
        event_id = uuid5(namespace, f"audit:{index}")
        if await session.get(AuditEvent, event_id) is not None:
            continue
        session.add(
            AuditEvent(
                id=event_id,
                actor_user_id=admin.id,
                actor_departments=admin_departments,
                action=action,
                entity_type=entity_type,
                entity_id=entity_id,
                event_metadata=f7_metadata(backlog_index=index, historical=True),
                created_at=utc_now() - timedelta(days=len(anchors) - index),
            )
        )
    await session.flush()
    return len(anchors)


async def _ensure_assignment_authority(
    session, *, campaign, assignment, asset, admin, advertiser, settings, kind
):
    from app.seeds.demo_authority import (
        SeedStartAuthorityGraph,
        ensure_demo_start_authority,
        ensure_weekly_terms,
    )

    if kind == "draft":
        await ensure_weekly_terms(
            session,
            campaign=campaign,
            assignment=assignment,
            profile=asset.profile,
            admin=admin,
            advertiser=advertiser,
            settings=settings,
        )
    else:
        await ensure_demo_start_authority(
            session,
            graph=SeedStartAuthorityGraph(
                driver=asset.user,
                admin=admin,
                advertiser=advertiser,
                driver_profile=asset.profile,
                assignment=assignment,
                campaign=campaign,
                vehicle=asset.vehicle,
            ),
            settings=settings,
        )


async def build_rich_seed(
    session: AsyncSession,
    *,
    settings: Settings,
    admin: User,
    advertiser: User,
    organization: AdvertiserOrganization,
) -> RichSeedResult:
    now = utc_now()
    density = max_trips_per_day()
    drivers = [
        await _upsert_driver(session, index=index, settings=settings) for index in range(1, 10)
    ]
    campaigns: list[Campaign] = []
    for campaign_index, (name, status_value, kind) in enumerate(CAMPAIGN_SPECS, start=1):
        organization, advertiser = await business_owner(session, name)
        campaign = await _upsert_campaign(
            session,
            organization=organization,
            advertiser=advertiser,
            name=name,
            status_value=status_value,
            kind=kind,
            now=now,
        )
        await _ensure_creative(
            session,
            campaign=campaign,
            index=campaign_index,
            advertiser=advertiser,
            settings=settings,
        )
        await _ensure_zones(
            session,
            campaign=campaign,
            campaign_index=campaign_index,
            advertiser=advertiser,
            settings=settings,
        )
        await _ensure_payout_rule(session, campaign=campaign, admin=admin)
        campaigns.append(campaign)

    assignment_specs = (
        (0, range(0, 5), CampaignAssignmentStatus.ACTIVE),
        # Disjoint from campaign 0: both campaigns are still running, and a
        # driver may hold only one live assignment.
        (1, range(5, 7), CampaignAssignmentStatus.ACTIVE),
        (2, range(0, 3), CampaignAssignmentStatus.ACTIVE),
    )
    assignments: list[CampaignAssignment] = []
    trip_inputs: list[tuple[Campaign, CampaignAssignment, DriverAsset, str]] = []
    for campaign_index, driver_indexes, assignment_status in assignment_specs:
        campaign = campaigns[campaign_index]
        kind = CAMPAIGN_SPECS[campaign_index][2]
        from app.seeds.demo_authority import require_seed_value

        advertiser = require_seed_value(
            await session.get(User, campaign.created_by_user_id), "campaign advertiser"
        )
        for driver_index in driver_indexes:
            asset = drivers[driver_index]
            assignment = await _ensure_assignment(
                session,
                campaign=campaign,
                asset=asset,
                admin=admin,
                status_value=assignment_status,
                advertiser=advertiser,
                settings=settings,
            )
            await _ensure_assignment_authority(
                session,
                campaign=campaign,
                assignment=assignment,
                asset=asset,
                admin=admin,
                advertiser=advertiser,
                settings=settings,
                kind=kind,
            )
            assignments.append(assignment)
            if kind != "draft":
                trip_inputs.append((campaign, assignment, asset, kind))

    existing_trip_count = int(
        await session.scalar(
            select(func.count(TripSession.id)).where(
                TripSession.trip_metadata["seed_version"].as_string() == F7_SEED_VERSION
            )
        )
        or 0
    )
    new_trips: list[TripSession] = []
    # A driver's trips are priced in the order they were driven.
    for campaign, assignment, asset, kind in sorted(
        trip_inputs, key=lambda item: item[0].start_at or now
    ):
        dates = _candidate_dates(campaign, kind, now)
        trips_per_day = density if kind == "rolling" else 2 if kind == "completed" else 1
        existing_keys = await _existing_trip_keys(session, assignment.id)
        for day_offset, trip_day in enumerate(reversed(dates)):
            for trip_index in range(trips_per_day):
                trip = await _create_trip(
                    session,
                    campaign=campaign,
                    assignment=assignment,
                    asset=asset,
                    kind=kind,
                    trip_day=trip_day,
                    day_offset=day_offset,
                    trip_index=trip_index,
                    existing_keys=existing_keys,
                    settings=settings,
                )
                if trip is None:
                    continue
                analytics_result = await recompute_trip_analytics(
                    session,
                    trip_id=trip.id,
                    metadata=f7_metadata(seed_step="analytics"),
                    settings=settings,
                )
                analytics_result.analytics.analytics_metadata = f7_metadata(
                    **analytics_result.analytics.analytics_metadata
                )
                for flag in analytics_result.fraud_flags:
                    flag.evidence = f7_metadata(**flag.evidence)
                estimate = await estimate_trip_impressions(
                    session,
                    trip_id=trip.id,
                    metadata=f7_metadata(seed_step="impressions"),
                    settings=settings,
                )
                estimate.estimate_metadata = f7_metadata(**estimate.estimate_metadata)
                calculation, ledger, _ = await calculate_trip_payout(
                    session,
                    trip_id=trip.id,
                    payout_rule_id=None,
                    metadata=f7_metadata(seed_step="payout"),
                    settings=settings,
                    metadata_prefix=f7_metadata(),
                )
                await session.flush()
                new_trips.append(trip)
    audit_event_count = await _ensure_audit_backlog(
        session,
        admin=admin,
        campaigns=campaigns,
        assignments=assignments,
    )
    return RichSeedResult(
        drivers=drivers,
        campaigns=campaigns,
        assignments=assignments,
        new_trips=new_trips,
        existing_trip_count=existing_trip_count,
        audit_event_count=audit_event_count,
    )


STAFF_SPECS = (
    ("Hauwa Sani", "hauwa.sani@terraxmedia.com", "active", StaffDepartment.FINANCE),
    (
        "Chiamaka Obi",
        "chiamaka.obi@terraxmedia.com",
        "active",
        StaffDepartment.CUSTOMER_SERVICE,
    ),
    ("Olumide Fashola", "olumide.fashola@terraxmedia.com", "active", StaffDepartment.COMPLIANCE),
    ("Ibrahim Danjuma", "ibrahim.danjuma@terraxmedia.com", "active", StaffDepartment.OPERATIONS),
    ("Efe Okoro", "efe.okoro@terraxmedia.com", "active", StaffDepartment.SUPER_ADMIN),
    ("Temitope Ojo", "temitope.ojo@terraxmedia.com", "invited", StaffDepartment.SUPER_ADMIN),
    ("Aisha Garba", "aisha.garba@terraxmedia.com", "suspended", StaffDepartment.OPERATIONS),
)
COMPLAINT_TEXT = (
    (
        "advertiser",
        "billing_or_invoice",
        "open",
        "Could you send the invoice with our Wuse office address?",
        None,
    ),
    (
        "advertiser",
        "campaign_or_job",
        "answered",
        "Can the cars cover Aminu Kano Crescent before lunch?",
        "Yes, the morning route includes Aminu Kano Crescent.",
    ),
    (
        "advertiser",
        "other",
        "resolved",
        "The lunch menu on the back panel needs the new phone number.",
        "The corrected panel is fitted and the photos are attached.",
    ),
    (
        "driver",
        "pay_or_payout",
        "open",
        "My Tuesday trip ended near Garki but the earnings are still pending.",
        None,
    ),
    (
        "driver",
        "campaign_or_job",
        "answered",
        "The rear sticker is lifting at the left corner.",
        "Please visit the Wuse office tomorrow morning for a replacement.",
    ),
    (
        "driver",
        "trip_or_tracking",
        "resolved",
        "The app stopped recording after I left the fuel station.",
        "Your route has been checked and the missing section has been corrected.",
    ),
)


async def ensure_staff(session, *, settings):
    from app.seeds.demo import upsert_user

    staff = []
    for name, email, state, department in STAFF_SPECS:
        person = await upsert_user(
            session,
            email=email,
            password="TerraxRoutes2026!",
            full_name=name,
            role=UserRole.ADMIN,
            settings=settings,
            status_value=state,
            staff_departments=(department,),
        )
        staff.append(person)
    await session.flush()
    return staff


async def ensure_portal_people(session, *, graph, settings):
    from app.models.complaint import Complaint, ComplaintMessage
    from app.models.driver_application import DriverApplication
    from app.seeds.demo import upsert_user

    staff = await ensure_staff(session, settings=settings)
    await _ensure_advertiser_directory(session, settings=settings)
    for name, email, stage in (
        ("Abdulrahman Yusuf", "abdulrahman.yusuf@demo.mobility.local", "not_submitted"),
        ("Nneka Umeh", "nneka.umeh@demo.mobility.local", "pending_review"),
        ("Ayodele Bakare", "ayodele.bakare@demo.mobility.local", "approved"),
        ("Suleiman Idris", "suleiman.idris@demo.mobility.local", "rejected"),
    ):
        existing_person = await session.scalar(select(User).where(User.email == email))
        person = await upsert_user(
            session,
            email=email,
            password="LagosRoutes2026!",
            full_name=name,
            role=UserRole.DRIVER,
            settings=settings,
            status_value=(
                existing_person.status
                if stage == "rejected" and existing_person is not None
                else "invited"
            ),
        )
        profile = await session.scalar(
            select(DriverProfile).where(DriverProfile.user_id == person.id)
        )
        if profile is None:
            profile = DriverProfile(
                user_id=person.id,
                onboarding_status="pending",
                usual_areas=["jabi", "utako"],
                country_code="NG",
            )
            session.add(profile)
            await session.flush()
        application = await session.scalar(
            select(DriverApplication).where(DriverApplication.user_id == person.id)
        )
        if application is None:
            application = DriverApplication(
                user_id=person.id,
                driver_profile_id=profile.id,
                status="pending",
                status_reference_sha256=hashlib.sha256(email.encode()).hexdigest(),
                email=email,
                full_name=name,
                country_code="NG",
            )
            session.add(application)
            await session.flush()
        from app.seeds.demo_authority import ensure_applicant_review

        await ensure_applicant_review(
            session,
            application=application,
            person=person,
            stage=stage,
            staff=staff,
            settings=settings,
        )
        if application.status == "rejected":
            person.status = "disabled"
            profile.onboarding_status = "rejected"
    now = utc_now()
    for i, (party, category, state, message, reply) in enumerate(COMPLAINT_TEXT):
        key = uuid5(NAMESPACE_URL, f"cardvert-preview:complaint:{i}")
        if await session.get(Complaint, key):
            continue
        owner = graph.advertiser if party == "advertiser" else graph.driver
        opened_at = now - timedelta(days=1 + i * 3, hours=i * 2)
        answered_at = opened_at + timedelta(hours=4 + i)
        complaint = Complaint(
            id=key,
            party=party,
            raised_by_user_id=owner.id,
            driver_profile_id=graph.driver_profile.id if party == "driver" else None,
            advertiser_organization_id=graph.organization.id if party == "advertiser" else None,
            category=category,
            status=state,
            client_request_id=key,
            last_message_at=answered_at if reply else opened_at,
            resolved_at=answered_at if state == "resolved" else None,
            created_at=opened_at,
            updated_at=answered_at if reply else opened_at,
            resolved_by_user_id=staff[1].id if state == "resolved" else None,
        )
        session.add(complaint)
        await session.flush()
        session.add(
            ComplaintMessage(
                complaint_id=key,
                author_user_id=owner.id,
                author_side="complainant",
                body=message,
                created_at=opened_at,
                status_after="open",
                client_request_id=key,
            )
        )
        if reply:
            session.add(
                ComplaintMessage(
                    complaint_id=key,
                    author_user_id=staff[1].id,
                    author_side="staff",
                    body=reply,
                    created_at=answered_at,
                    status_after=state,
                    client_request_id=uuid5(key, "reply"),
                )
            )
    await session.flush()
    await _ensure_contact_work(session, graph=graph, staff=staff, settings=settings)
    return staff


BUSINESS_CONTACTS = (
    ("Copper Finch Bakery", "Adesola Aderemi", "adesola.aderemi@copperfinch.ng"),
    ("Juniper Court Pharmacy", "Ijeoma Nwachukwu", "ijeoma.nwachukwu@junipercourt.ng"),
    ("Mango Grove Interiors", "Kabir Usman", "kabir.usman@mangogrove.ng"),
    ("Dove Crescent Laundry", "Ejiro Oghene", "ejiro.oghene@dovecrescent.ng"),
    ("Aster Vale Foods", "Yetunde Akinyemi", "yetunde.akinyemi@astervale.ng"),
    ("Cedar Bay Furnishings", "Uche Nnaji", "uche.nnaji@cedarbay.ng"),
    ("Oriole Books", "Halima Mohammed", "halima.mohammed@oriolebooks.ng"),
    ("Sable Ridge Travel", "Osahon Igbinosa", "osahon.igbinosa@sableridge.ng"),
    ("Linden Harbour Clothing", "Funmilayo Ajayi", "funmilayo.ajayi@lindenharbour.ng"),
    ("Beryl Lane Grocers", "Tamuno Briggs", "tamuno.briggs@beryllane.ng"),
)


async def _ensure_advertiser_directory(session, *, settings):
    from app.models.organization import MembershipRole
    from app.seeds.demo import upsert_membership, upsert_user

    for company, name, email in BUSINESS_CONTACTS:
        person = await upsert_user(
            session,
            email=email,
            password="AbujaBusiness2026!",
            full_name=name,
            role=UserRole.ADVERTISER,
            settings=settings,
        )
        organization = await session.scalar(
            select(AdvertiserOrganization).where(AdvertiserOrganization.name == company)
        )
        if organization is None:
            organization = AdvertiserOrganization(
                name=company,
                billing_email=email,
                country_code="NG",
                status="active",
                operational_contact_name=name,
                operational_contact_email=email,
                billing_contact_name=name,
            )
            session.add(organization)
            await session.flush()
        await upsert_membership(
            session,
            organization=organization,
            user=person,
            role=MembershipRole.ADVERTISER,
        )
    await session.flush()


async def business_owner(session, campaign_name):
    company = campaign_name.split(" — ")[0]
    organization = await session.scalar(
        select(AdvertiserOrganization).where(AdvertiserOrganization.name == company)
    )
    from app.models.organization import OrganizationMembership

    person = await session.scalar(
        select(User)
        .join(OrganizationMembership)
        .where(
            OrganizationMembership.organization_id == organization.id,
            OrganizationMembership.role == "advertiser",
            OrganizationMembership.status == "active",
        )
    )
    if person is None:
        raise ValueError(f"Missing business contact for {company}")
    return organization, person


async def _ensure_contact_work(session, *, graph, staff, settings):
    from app.models.contact import DriverPhoneVersion, ManualDriverContactTask, WhatsappConsent
    from app.services.contacts import mask_phone, phone_fingerprint

    people = [graph.driver_profile, graph.rich.drivers[0].profile, graph.rich.drivers[1].profile]
    notes = (
        None,
        "Amina can visit the Wuse office on Thursday.",
        "Chinedu was driving; call again after six.",
    )
    for index, (profile, note) in enumerate(zip(people, notes, strict=True)):
        key = uuid5(NAMESPACE_URL, f"cardvert-preview:contact:{profile.id}")
        if await session.get(ManualDriverContactTask, key):
            continue
        now = utc_now() - timedelta(days=3 - index)
        # The driver's own number, as saving it in the app records it, so the
        # open task can show staff the number to call (D193).
        number = (await session.get(User, profile.user_id)).phone
        phone = DriverPhoneVersion(
            driver_profile_id=profile.id,
            version=1,
            phone_fingerprint=phone_fingerprint(number, settings),
            masked_phone=mask_phone(number),
            recorded_by_user_id=profile.user_id,
            recorded_at=now,
            verified_at=now,
        )
        session.add(phone)
        await session.flush()
        consent = WhatsappConsent(
            driver_profile_id=profile.id,
            phone_version_id=phone.id,
            version=1,
            purpose="Arrange an installation visit",
            notice_version="contact-v1",
            granted_by_user_id=profile.user_id,
            granted_at=now,
        )
        session.add(consent)
        await session.flush()
        session.add(
            ManualDriverContactTask(
                id=key,
                driver_profile_id=profile.id,
                phone_version_id=phone.id,
                consent_id=consent.id,
                event_key=str(key),
                purpose="Arrange an installation visit",
                status="completed" if note else "open",
                created_at=now,
                completed_by_user_id=staff[1].id if note else None,
                completed_at=now + timedelta(hours=2) if note else None,
                completion_outcome=("reached" if index == 1 else "attempted") if note else None,
                completion_note=note,
            )
        )
    await session.flush()


async def ensure_golden_contributors(session, *, graph, settings):
    from app.seeds.demo import (
        trip_specs,
        upsert_assignment,
        upsert_payout_rule,
        upsert_trips_and_pings,
        upsert_user,
    )

    people = (
        ("Yewande Afolabi", "yewande.afolabi@demo.mobility.local", "ABJ-347-JM"),
        ("Obinna Onyekachi", "obinna.onyekachi@demo.mobility.local", "BWR-528-HP"),
        ("Fatima Adamu", "fatima.adamu@demo.mobility.local", "KUJ-916-NB"),
        ("Chukwudi Agu", "chukwudi.agu@demo.mobility.local", "GWA-204-NP"),
    )
    for person_index, (name, email, plate) in enumerate(people, start=1):
        driver = await upsert_user(
            session,
            email=email,
            password="LagosRoutes2026!",
            full_name=name,
            role=UserRole.DRIVER,
            settings=settings,
        )
        profile = await session.scalar(
            select(DriverProfile).where(DriverProfile.user_id == driver.id)
        )
        if profile is None:
            profile = DriverProfile(
                user_id=driver.id,
                onboarding_status="active",
                usual_areas=["garki", "wuse"],
                country_code="NG",
            )
            session.add(profile)
            await session.flush()
        vehicle = await session.scalar(
            select(Vehicle).where(Vehicle.driver_profile_id == profile.id)
        )
        if vehicle is None:
            vehicle = Vehicle(
                driver_profile_id=profile.id,
                plate_number=plate,
                plate_number_normalized=normalize_plate_number(plate),
                plate_country_code="NG",
                vehicle_type="car",
                make="Toyota",
                model="Corolla",
                color="White",
                year=2020,
                status="active",
            )
            session.add(vehicle)
            await session.flush()
        assignment = await upsert_assignment(
            session,
            campaign=graph.campaign,
            profile=profile,
            vehicle=vehicle,
            admin=graph.admin,
            driver=driver,
            settings=settings,
        )
        trips = await upsert_trips_and_pings(
            session,
            assignment=assignment,
            campaign=graph.campaign,
            profile=profile,
            vehicle=vehicle,
            driver=driver,
            settings=settings,
            # Match the primary driver's full workdays so frozen report and
            # map contributions satisfy the existing disclosure share limit.
            full_workday=True,
            route_offset=person_index * 0.00009,
            specs=[
                (
                    key,
                    at + timedelta(minutes=person_index * 9),
                    [
                        (lat + person_index * 0.00009, lon - person_index * 0.00009)
                        for lat, lon in coordinates
                    ],
                )
                for key, at, coordinates in trip_specs(utc_now())
            ],
        )
        await upsert_payout_rule(session, campaign=graph.campaign, admin=graph.admin)
        for trip in trips:
            if await session.scalar(
                select(TripAnalytics.id).where(TripAnalytics.trip_session_id == trip.id)
            ):
                continue
            await recompute_trip_analytics(
                session, trip_id=trip.id, metadata=f7_metadata(), settings=settings
            )
            await estimate_trip_impressions(
                session,
                trip_id=trip.id,
                metadata=f7_metadata(),
                settings=settings,
            )
            await calculate_trip_payout(
                session,
                trip_id=trip.id,
                payout_rule_id=None,
                metadata=f7_metadata(),
                settings=settings,
            )


async def _seed_cancelled_campaign(session, *, graph, staff, campaign, state):
    if state != "cancelled":
        return
    name = campaign.name
    from app.models.billing import (
        CommercialTerms,
        PaymentReceipt,
        ReceiptAllocation,
        ReceiptReversalKind,
    )
    from app.models.complaint import ComplaintReferenceType
    from app.models.user import User
    from app.schemas.campaign_cancellations import CampaignCancellationCreate
    from app.schemas.complaints import ComplaintCategory
    from app.services.billing.receipts import reverse_payment_receipt
    from app.services.billing.settlements import record_refund_settlement
    from app.services.campaign_cancellations import request_campaign_cancellation
    from app.services.complaints import advertiser_owner, raise_complaint

    reason = (
        "Please cancel the collection campaign; the van delivery has been delayed."
        if "Home" in name
        else "Please cancel the Asokoro launch until the new branch is ready."
    )
    # D7: the advertiser asks Terrax, then Operations cancels; cancelling
    # answers and resolves the open request (REQ-346 round 3 A7).
    advertiser = await session.get(User, campaign.created_by_user_id)
    await raise_complaint(
        session,
        owner=await advertiser_owner(session, advertiser),
        category=ComplaintCategory.CAMPAIGN_CANCELLATION,
        message=reason,
        reference_type=ComplaintReferenceType.CAMPAIGN,
        reference_id=campaign.id,
        client_request_id=uuid5(campaign.id, "cancellation-request"),
    )
    cancellation = await request_campaign_cancellation(
        session,
        actor_user_id=staff[3].id,
        actor_session_version=staff[3].session_version,
        campaign_id=campaign.id,
        payload=CampaignCancellationCreate(
            client_request_id=uuid5(campaign.id, "cancellation"), reason=reason
        ),
    )
    assert cancellation.disposition == "cash_refund_due"
    if "Lugbe" in name:
        return  # Finance's one refund still due (REQ-346 round 3 refunds_due).
    terms = await session.scalar(
        select(CommercialTerms).where(CommercialTerms.campaign_id == campaign.id)
    )
    receipt = await session.scalar(
        select(PaymentReceipt)
        .join(ReceiptAllocation, ReceiptAllocation.receipt_id == PaymentReceipt.id)
        .where(ReceiptAllocation.commercial_terms_id == terms.id)
    )
    await reverse_payment_receipt(
        session,
        receipt_id=receipt.id,
        actor_user_id=staff[0].id,
        kind=ReceiptReversalKind.REFUND,
        reason="Return the campaign payment after the advertiser's cancellation.",
    )
    await record_refund_settlement(
        session,
        commercial_terms_id=terms.id,
        receipt_id=receipt.id,
        actor_user_id=staff[0].id,
        amount=cancellation.refundable_amount,
        settlement_provider="bank_transfer",
        external_reference=f"RF-{campaign.id.hex[:12].upper()}",
        reason="Returned the full payment before printing began.",
    )


async def ensure_portal_campaigns(session, *, graph, staff, settings):
    from app.models.notification import NotificationType
    from app.seeds.demo import demo_metadata, upsert_creative, upsert_zones
    from app.services.notifications import create_notification

    names = (
        (
            "Oriole Books — Utako Book Fair",
            "draft",
            "Invite readers to the weekend book fair around Utako.",
        ),
        (
            "Juniper Court Pharmacy — Garki Opening",
            "pending_review",
            "Visibility around Garki offices before the shop opens.",
        ),
        (
            "Copper Finch Bakery — Weekend Orders",
            "approved",
            "Promote weekend bread orders around Wuse II.",
        ),
        (
            "Marula Kitchens — Garki Office Lunch",
            "approved",
            "Bring weekday lunch deliveries to offices around Garki.",
        ),
        (
            "Mango Grove Interiors — Maitama Collection",
            "rejected",
            "Introduce the new furniture collection around Maitama.",
        ),
        (
            "Dove Crescent Laundry — Home Collection",
            "cancelled",
            "Reach households along the Lugbe collection route.",
        ),
        (
            "Dove Crescent Laundry — Asokoro Collection",
            "cancelled",
            "Introduce doorstep laundry collection around Asokoro.",
        ),
    )
    names += (
        (
            "Marula Kitchens — Gwarinpa Weekend Lunch",
            "draft",
            "Offer weekend lunch deliveries around Gwarinpa homes.",
        ),
        (
            "Marula Kitchens — Maitama Office Lunch",
            "pending_review",
            "Bring weekday lunches to offices around Maitama.",
        ),
        (
            "Marula Kitchens — Wuse Weekend Catering",
            "approved",
            "Promote weekend catering orders around Wuse II.",
        ),
        (
            "Marula Kitchens — Lugbe Lunch Collection",
            "cancelled",
            "Introduce a lunch collection point for Lugbe residents.",
        ),
    )
    now = utc_now()
    for name, state, description in names:
        organization, advertiser = await business_owner(session, name)
        key = uuid5(NAMESPACE_URL, f"cardvert-preview:campaign:{name}")
        campaign = await session.get(Campaign, key)
        if campaign is None:
            # Q16: Wuse Weekend Catering's accepting drivers' cars run Abuja Lunch
            # Routes, so it starts the day after that ends.
            start_at = max(
                now + timedelta(days=7),
                graph.campaign.end_at + timedelta(days=1)
                if "Wuse Weekend Catering" in name
                else now,
            )
            campaign = Campaign(
                id=key,
                organization_id=organization.id,
                created_by_user_id=advertiser.id,
                name=name,
                description=description,
                # Every status is reached through the production review services below.
                status="draft",
                start_at=start_at,
                end_at=start_at + timedelta(days=38),
                budget_amount=Decimal("1000000.00"),
                daily_budget_amount=Decimal("50000.00"),
                currency="NGN",
                campaign_metadata=demo_metadata(
                    planned_cars=5 if "Wuse Weekend Catering" in name else 1,
                ),
            )
            session.add(campaign)
            await session.flush()
            creative = await upsert_creative(session, campaign=campaign)
            from app.models.campaign import CreativeStatus
            from app.models.stored_file import FilePurpose
            from app.seeds.demo_authority import managed_seed_image, seed_campaign_financials
            from app.services.campaigns import decide_creative_review, submit_creative_for_review

            stored = await managed_seed_image(
                session,
                settings=settings,
                subject=advertiser,
                label=name.split(" — ")[0].lower().replace(" ", "-"),
                identity=str(creative.id),
                purpose=FilePurpose.CREATIVE.value,
                organization_id=campaign.organization_id,
                at=campaign.created_at + timedelta(minutes=90),
            )
            creative.stored_file_id = stored.id
            creative.asset_url = None
            creative.checksum = stored.checksum_sha256
            creative.status = "draft"
            await session.flush()
            # A campaign needs its target area before it can be submitted for review.
            await upsert_zones(
                session,
                campaign=campaign,
                advertiser=advertiser,
                settings=settings,
                zone_specs=[
                    (
                        "Garki offices"
                        if "Garki Office Lunch" in name
                        else {
                            "draft": "Utako bookshops",
                            "pending_review": "Garki offices",
                            "approved": "Wuse II shops",
                            "rejected": "Maitama homes",
                        }[state],
                        "target",
                        portal_zone_geometry(state),
                    )
                ]
                if state != "cancelled"
                else None,
            )
            from app.seeds.history import initial_action_history
            from app.services.campaigns import (
                decide_campaign_review,
                submit_campaign_for_review,
            )

            with initial_action_history(session, campaign.created_at + timedelta(hours=2)) as clock:
                if state != "draft":
                    await submit_creative_for_review(
                        session,
                        user_id=advertiser.id,
                        campaign_id=campaign.id,
                        creative_id=creative.id,
                    )
                    await submit_campaign_for_review(
                        session, user_id=advertiser.id, campaign_id=campaign.id
                    )
                if state in {"approved", "rejected", "cancelled"}:
                    clock[0] += timedelta(hours=1)
                    await decide_creative_review(
                        session,
                        admin_user_id=staff[2].id,
                        creative_id=creative.id,
                        target_status=CreativeStatus.APPROVED
                        if state == "cancelled"
                        else CreativeStatus(state),
                        rejection_reason="Please enlarge the phone number before printing."
                        if state == "rejected"
                        else None,
                    )
                    await decide_campaign_review(
                        session,
                        admin_user_id=staff[3].id,
                        campaign_id=campaign.id,
                        target_status=CampaignStatus.REJECTED
                        if state == "rejected"
                        else CampaignStatus.APPROVED,
                        rejection_reason="Please choose areas that match the furniture showroom."
                        if state == "rejected"
                        else None,
                    )
            # D220: only an approved (or later) campaign takes a quotation and money.
            if "Copper Finch" in name:
                from app.models.billing import QuoteRequestSource
                from app.services.billing.quotes import request_custom_quote

                await request_custom_quote(
                    session,
                    actor_user_id=advertiser.id,
                    campaign_id=campaign.id,
                    source=QuoteRequestSource.IN_PLATFORM,
                    request_details={
                        "notes": "Please quote for weekend bread orders around Wuse II."
                    },
                )
            elif state in {"approved", "cancelled"} and "Garki Office Lunch" not in name:
                await seed_campaign_financials(
                    session,
                    campaign=campaign,
                    admin=staff[0],
                    advertiser=advertiser,
                    production=False,
                    funding_fraction=Decimal("1") if state == "cancelled" else Decimal("0.5"),
                    financial_at=now - timedelta(hours=12)
                    if state == "cancelled"
                    else campaign.created_at + timedelta(hours=6),
                )
            await _seed_cancelled_campaign(
                session, graph=graph, staff=staff, campaign=campaign, state=state
            )
    from app.seeds.demo_authority import seed_campaign_financials

    # An approved campaign whose quotation waits for the advertiser to accept it.
    unaccepted = await session.scalar(
        select(Campaign).where(Campaign.name == "Marula Kitchens — Garki Office Lunch")
    )
    advertiser = await session.get(User, unaccepted.created_by_user_id)
    await seed_campaign_financials(
        session,
        campaign=unaccepted,
        admin=staff[0],
        advertiser=advertiser,
        production=False,
        accept_terms=False,
        financial_at=now - timedelta(hours=12),
    )
    from contextlib import nullcontext

    from app.models.billing import CampaignFinancialAuthorization, CommercialQuotationRevision
    from app.seeds.history import initial_action_history

    notice_times = {
        NotificationType.QUOTATION_READY: await session.scalar(
            select(func.min(CommercialQuotationRevision.created_at)).where(
                CommercialQuotationRevision.campaign_id == graph.campaign.id
            )
        ),
        NotificationType.FUNDING_CONFIRMED: await session.scalar(
            select(func.min(CampaignFinancialAuthorization.effective_from)).where(
                CampaignFinancialAuthorization.campaign_id == graph.campaign.id
            )
        ),
    }
    for i, person in ((1, graph.advertiser), (2, graph.driver)):
        for j, kind in enumerate(
            (
                NotificationType.COMPLAINT_REPLIED,
                NotificationType.PAYOUT_RELEASED,
            )
            if person.role == UserRole.DRIVER
            else (
                NotificationType.QUOTATION_READY,
                NotificationType.COMPLAINT_REPLIED,
                NotificationType.FUNDING_CONFIRMED,
            )
        ):
            moment = notice_times.get(kind)
            with initial_action_history(session, moment) if moment else nullcontext():
                await create_notification(
                    session,
                    recipient_user_id=person.id,
                    type_key=kind,
                    payload={
                        "campaign_id": str(graph.campaign.id),
                        "campaign_name": graph.campaign.name,
                    },
                    dedupe_key=f"cardvert-preview:notice:{i}:{j}",
                )
    await ensure_budget_pauses(session)
    await session.flush()


async def ensure_budget_pauses(session: AsyncSession) -> None:
    """Every pause is a budget pause (REQ-346 round 2): record what budget
    enforcement records, so Finance's budget restart can lift it once the
    budget or funding changes."""
    from app.models.billing import BudgetCampaignTransition
    from app.services.audit import create_audit_event
    from app.services.billing.budget import campaign_budget_check

    for paused in await session.scalars(select(Campaign).where(Campaign.status == "paused")):
        key = uuid5(NAMESPACE_URL, f"cardvert-preview:budget-pause:{paused.id}")
        if await session.get(BudgetCampaignTransition, key):
            continue
        check = await campaign_budget_check(session, campaign=paused)
        if check is None:
            raise RuntimeError(f"Seeded paused campaign {paused.name} needs a budget")
        session.add(
            BudgetCampaignTransition(
                id=key,
                campaign_id=paused.id,
                action="pause",
                prior_status="active",
                new_status="paused",
                actor_user_id=None,
                reason="Booked charges exceed the total budget and accepted price",
                budget_amount=check.campaign_budget_amount,
                funding_fingerprint=check.funding_fingerprint,
                created_at=check.evaluated_at,
            )
        )
        await session.flush()
        await create_audit_event(
            session,
            actor_user_id=None,
            action="billing.budget.paused",
            entity_type="budget_campaign_transition",
            entity_id=str(key),
            metadata={
                "campaign_id": str(paused.id),
                "booked": str(check.billing_spend_amount),
                "budget": str(check.campaign_budget_amount),
            },
        )


async def ensure_offer_review_work(session, *, graph, staff, settings):
    from app.models.installation_evidence import InstallationEvidenceSubmission
    from app.models.stored_file import FilePurpose
    from app.schemas.campaign_assignments import (
        CampaignAssignmentCreate,
        CampaignAssignmentTransition,
    )
    from app.schemas.installation_evidence import (
        InstallationEvidenceCreate,
        InstallationPhotoCreate,
    )
    from app.seeds.demo_authority import managed_seed_image, prepare_weekly_offer
    from app.services.campaign_assignments import (
        accept_driver_assignment,
        create_campaign_assignment,
    )
    from app.services.installation_evidence import (
        INSTALLATION_EVIDENCE_VIEWS,
        submit_installation_evidence,
    )

    campaign = await session.scalar(
        select(Campaign).where(Campaign.name == "Marula Kitchens — Wuse Weekend Catering")
    )
    for email, accept in (
        ("driver@demo.mobility.local", False),
        ("driver01@demo.mobility.local", False),
        ("driver02@demo.mobility.local", False),
        ("yewande.afolabi@demo.mobility.local", True),
        ("obinna.onyekachi@demo.mobility.local", True),
    ):
        person = await session.scalar(select(User).where(User.email == email))
        profile = await session.scalar(
            select(DriverProfile).where(DriverProfile.user_id == person.id)
        )
        vehicle = await session.scalar(
            select(Vehicle).where(Vehicle.driver_profile_id == profile.id)
        )
        assignment = await session.scalar(
            select(CampaignAssignment).where(
                CampaignAssignment.campaign_id == campaign.id,
                CampaignAssignment.driver_profile_id == profile.id,
            )
        )
        if assignment is None:
            offered_at = datetime.now(UTC)
            await prepare_weekly_offer(
                session,
                campaign=campaign,
                profile=profile,
                admin=staff[3],
                advertiser=await session.get(User, campaign.created_by_user_id),
                settings=settings,
                offered_at=offered_at,
            )
            creative = await session.scalar(
                select(CampaignCreative).where(CampaignCreative.campaign_id == campaign.id)
            )
            assignment = await create_campaign_assignment(
                session,
                admin_user_id=staff[3].id,
                settings=settings,
                payload=CampaignAssignmentCreate(
                    campaign_id=campaign.id,
                    driver_profile_id=profile.id,
                    vehicle_id=vehicle.id,
                    creative_id=creative.id,
                    expires_at=min(offered_at + timedelta(days=45), campaign.end_at),
                    notes="Collect the catering panels at the Wuse office on Friday.",
                ),
            )
            if accept:
                await accept_driver_assignment(
                    session,
                    user_id=person.id,
                    assignment_id=assignment.id,
                    settings=settings,
                    payload=CampaignAssignmentTransition(),
                )
        if not accept or await session.scalar(
            select(InstallationEvidenceSubmission.id).where(
                InstallationEvidenceSubmission.assignment_id == assignment.id
            )
        ):
            continue
        captured_at = datetime.now(UTC)
        photos = []
        for view in INSTALLATION_EVIDENCE_VIEWS:
            stored = await managed_seed_image(
                session,
                settings=settings,
                subject=person,
                label=view,
                purpose=FilePurpose.INSTALLATION_EVIDENCE.value,
                identity=str(assignment.id),
            )
            photos.append(InstallationPhotoCreate(view=view, stored_file_id=stored.id))
        await submit_installation_evidence(
            session,
            actor_user_id=person.id,
            actor_role="driver",
            assignment_id=assignment.id,
            settings=settings,
            payload=InstallationEvidenceCreate(
                client_request_id=uuid5(assignment.id, "installation"),
                device_id=uuid5(assignment.id, "phone"),
                captured_at=captured_at,
                photos=photos,
            ),
        )

    from app.models.campaign_change import CampaignChangeRequest
    from app.schemas.campaign_changes import CampaignChangeCreate, CampaignChangePreviewCreate
    from app.services.campaign_changes import preview_campaign_change, request_campaign_change

    for subject, reason in (
        (graph.campaign, "Please extend the lunch deliveries for another week."),
        (graph.rich.campaigns[0], "Please cover the next week of office deliveries."),
    ):
        key = uuid5(subject.id, "extra-week")
        if await session.scalar(
            select(CampaignChangeRequest.id).where(CampaignChangeRequest.client_request_id == key)
        ):
            continue
        proposal = CampaignChangePreviewCreate(
            end_at=subject.end_at + timedelta(days=7), reason=reason
        )
        preview = await preview_campaign_change(
            session,
            actor_user_id=subject.created_by_user_id,
            campaign_id=subject.id,
            payload=proposal,
        )
        assert preview.outcome == "await_review"
        await request_campaign_change(
            session,
            actor_user_id=subject.created_by_user_id,
            campaign_id=subject.id,
            payload=CampaignChangeCreate(
                **proposal.model_dump(exclude_unset=True),
                client_request_id=key,
                source_sha256=preview.source_sha256,
                preview_sha256=preview.preview_sha256,
            ),
        )


async def ensure_completed_report_contributors(session, *, graph, settings):
    from app.seeds.demo import demo_metadata, upsert_trips_and_pings

    campaigns = await session.scalars(
        select(Campaign).where(
            Campaign.campaign_metadata["driver_story"].as_boolean() == True,  # noqa: E712
            # S23 maps former completed campaigns to stored active. Keep the
            # original active/finished cohort; paused campaigns were excluded.
            Campaign.status == "active",
        )
    )
    for campaign in campaigns:
        advertiser = await session.get(User, campaign.created_by_user_id)
        originals = list(
            await session.scalars(
                select(TripSession)
                .where(
                    TripSession.campaign_id == campaign.id,
                    TripSession.driver_profile_id == graph.driver_profile.id,
                )
                .order_by(TripSession.started_at)
            )
        )
        routes = []
        for trip in originals:
            points = list(
                await session.execute(
                    select(func.ST_Y(LocationPing.geom), func.ST_X(LocationPing.geom))
                    .where(
                        LocationPing.trip_session_id == trip.id,
                    )
                    .order_by(LocationPing.recorded_at)
                )
            )
            routes.append((trip, [(lat, lon) for lat, lon in points]))
        for asset in graph.rich.drivers[:2]:
            assignment = await _ensure_assignment(
                session,
                campaign=campaign,
                asset=asset,
                admin=graph.admin,
                advertiser=advertiser,
                settings=settings,
                status_value=CampaignAssignmentStatus.ACTIVE,
            )
            await _ensure_assignment_authority(
                session,
                campaign=campaign,
                assignment=assignment,
                asset=asset,
                admin=graph.admin,
                advertiser=advertiser,
                settings=settings,
                kind="completed",
            )
            # One lap of the original route on the car's own nearby path: a whole
            # workday squeezed into 42 minutes is impossible speed, copied GPS is replay.
            offset = (asset.index + 6) * 0.00009
            specs = [
                (
                    f"report-route:{trip.id}:{asset.index}:{leg}",
                    trip.started_at.replace(hour=6 if leg == 0 else 20, minute=asset.index * 10),
                    [(lat + offset, lon - offset) for lat, lon in points[:61]],
                )
                for trip, points in routes
                for leg in range(2)
            ]
            trips = await upsert_trips_and_pings(
                session,
                campaign=campaign,
                assignment=assignment,
                profile=asset.profile,
                vehicle=asset.vehicle,
                driver=asset.user,
                specs=specs,
                settings=settings,
            )
            for trip in trips:
                await recompute_trip_analytics(
                    session,
                    trip_id=trip.id,
                    metadata=demo_metadata(driver_story=True),
                    settings=settings,
                )
                await estimate_trip_impressions(
                    session,
                    trip_id=trip.id,
                    metadata=demo_metadata(driver_story=True),
                    settings=settings,
                )
                await calculate_trip_payout(
                    session,
                    trip_id=trip.id,
                    payout_rule_id=None,
                    metadata=demo_metadata(driver_story=True),
                    settings=settings,
                )
            if campaign.end_at is not None and campaign.end_at > utc_now():
                # As for the primary driver, a contributor to a campaign that is
                # still running finished earlier; it must not stay a second live job.
                assignment.status = CampaignAssignmentStatus.CANCELLED.value
                assignment.cancelled_at = max(
                    (trip.ended_at for trip in trips if trip.ended_at is not None),
                    default=assignment.activated_at,
                )
        await session.flush()


async def ensure_portal_reports(session, *, graph, settings):
    campaigns = list(
        await session.scalars(
            select(Campaign).where(
                Campaign.end_at <= utc_now(), Campaign.status.in_(("active", "paused"))
            )
        )
    )
    campaigns += [graph.campaign, graph.rich.campaigns[0]]
    campaigns += list(
        await session.scalars(
            select(Campaign).where(Campaign.name == "Marula Kitchens — Wuse Lunch Rush")
        )
    )
    for campaign in campaigns:
        if not await session.scalar(
            select(TripSession.id).where(TripSession.campaign_id == campaign.id).limit(1)
        ):
            continue
        from app.adapters.storage import build_storage_provider
        from app.services.campaign_reports import create_report
        from app.services.disclosure import _canonical_hash, after_day, midnight
        from app.services.report_scheduling import WEEK, latest_due_window

        now = utc_now()
        end = after_day(campaign.end_at)
        due = latest_due_window(campaign.start_at, end, midnight(now))
        if due is None:
            continue
        end, kind = due
        start = end - WEEK if kind == "weekly" else midnight(campaign.start_at)
        key = uuid5(NAMESPACE_URL, f"cardvert-preview:report:{campaign.id}")
        await create_report(
            session,
            actor_user_id=graph.admin.id,
            campaigns=[campaign],
            request_id=key,
            request_fingerprint=_canonical_hash(str(key)),
            start=start,
            end=end,
            kind=kind,
            settings=settings,
            storage=build_storage_provider(settings),
            now=utc_now(),
        )


async def _prepare_portal_earnings(session, entries, settings):
    from app.services.earnings_release import release_pending_earnings_for_trip
    from app.services.trip_processing import process_ended_trip

    payable = []
    for entry in entries:
        await process_ended_trip(session, trip_id=entry.trip_session_id, settings=settings)
        released = await release_pending_earnings_for_trip(
            session, trip_id=entry.trip_session_id, settings=settings
        )
        if (
            released.assessment_current
            and not released.hold_active
            and entry.status in ("available", "paid")
        ):
            payable.append(entry)
    await session.flush()
    return payable


async def _review_seed_fraud_flags(session, *, campaign_id, actor_user_id):
    from app.models.trip_analytics import FraudFlag
    from app.services.fraud_holds import resolve_fraud_flag

    flags = list(
        (
            await session.scalars(
                select(FraudFlag)
                .where(
                    FraudFlag.campaign_id == campaign_id,
                    FraudFlag.flag_type != "physical_spot_check_failed",
                )
                .order_by(FraudFlag.vehicle_id, FraudFlag.flag_type, FraudFlag.trip_session_id)
            )
        ).all()
    )
    by_vehicle = {}
    for flag in flags:
        by_vehicle.setdefault(flag.vehicle_id, []).append(flag)
    review_groups = [items[:3] for items in by_vehicle.values() if len(items) >= 3][:2]
    assert len(review_groups) == 2
    for vehicle_flags in review_groups:
        for flag, outcome, note in zip(
            vehicle_flags,
            ("open", "confirmed", "dismissed"),
            (
                None,
                "The car remained at the depot during the recorded trip.",
                "The driver was waiting at the market entrance; the route checks out.",
            ),
            strict=True,
        ):
            if flag.status != "open":
                continue
            if outcome != "open":
                if note is None:
                    raise ValueError("Expected demo fraud resolution note is missing")
                await resolve_fraud_flag(
                    session,
                    flag_id=flag.id,
                    actor_user_id=actor_user_id,
                    outcome=outcome,
                    resolution_note=note,
                )


async def ensure_trip_review_work(session, *, graph, staff, settings):
    from app.services.evidence_verification import (
        record_physical_spot_check,
    )

    if max_trips_per_day() > 0:
        await _review_seed_fraud_flags(
            session, campaign_id=graph.rich.campaigns[0].id, actor_user_id=staff[2].id
        )
    trips = list(
        (
            await session.scalars(
                select(TripSession)
                .where(TripSession.campaign_id == graph.rich.campaigns[0].id)
                .order_by(TripSession.started_at, TripSession.id)
                .limit(7)
            )
        ).all()
    )
    for _index, (trip, outcome, note) in enumerate(
        zip(
            trips[:4],
            ("passed", "passed", "passed", "failed"),
            (
                "The inspector checked the rear panel at the Wuse office; it was secure.",
                "The inspector saw all panels in place after the morning route.",
                "All panels are secure and the phone number is readable.",
                "The rear panel is peeling; arrange a replacement before the next route.",
            ),
            strict=False,
        )
    ):
        await record_physical_spot_check(
            session,
            actor_user_id=staff[2].id,
            assignment_id=trip.assignment_id,
            trip_session_id=trip.id,
            client_request_id=uuid5(trip.id, "spot-check"),
            note=note,
            outcome=outcome,
            now=trip.ended_at + timedelta(hours=1),
        )


async def ensure_portal_payouts(session, *, graph, staff, settings):
    from app.models.disbursement import (
        PayoutBatch,
        PayoutLineReconciliationEvent,
    )
    from app.models.payee import Payee, PayeeBankAccount, PayeeBankAccountVersion, PayeeVersion
    from app.models.payout import EarningsLedgerEntry
    from app.services.disbursements import build_frozen_payout_line, freeze_batch_instruction_set

    # Keep Finance's reserved/blocked examples off the settled driver walkthrough.
    payout_profile = graph.rich.drivers[0].profile
    payout_campaign = graph.rich.campaigns[0]
    entries = list(
        (
            await session.scalars(
                select(EarningsLedgerEntry)
                .where(
                    EarningsLedgerEntry.driver_profile_id == payout_profile.id,
                    EarningsLedgerEntry.campaign_id == payout_campaign.id,
                    EarningsLedgerEntry.amount > 0,
                )
                .order_by(EarningsLedgerEntry.occurred_at)
            )
        ).all()
    )
    if not entries and max_trips_per_day() == 0:
        # A zero-density fixture deliberately omits this driver's work history.
        await _ensure_payout_review_history(session, graph=graph, staff=staff, settings=settings)
        return ()
    entries = await _prepare_portal_earnings(session, entries, settings)
    if len(entries) < 3:
        raise ValueError("The Finance demo driver needs three released trips")
    payee = await session.scalar(select(Payee).where(Payee.subject_id == payout_profile.id))
    version = await session.scalar(select(PayeeVersion).where(PayeeVersion.payee_id == payee.id))
    account = await session.scalar(
        select(PayeeBankAccountVersion)
        .join(PayeeBankAccount)
        .where(PayeeBankAccount.payee_id == payee.id)
    )
    now = datetime.now(UTC)
    # One paid payment and one the bank returned (Finance's failed_payments
    # row, REQ-346 round 3); the returned pay stays available for Retry.
    for index, state in ((0, "completed"), (2, "failed")):
        key = uuid5(NAMESPACE_URL, f"cardvert-preview:payout:{index}")
        if await session.get(PayoutBatch, key):
            continue
        entry = entries[index]
        if entry.status != "available":
            raise ValueError("The lunch-route payment must pass the release checks")
        batch = PayoutBatch(
            id=key,
            status=state,
            currency="NGN",
            total_amount=entry.amount,
            created_by_user_id=staff[0].id,
            approved_by_user_id=staff[0].id,
            approved_at=now,
            created_at=now,
            submitted_at=now,
            approval_mode="manual",
        )
        line = build_frozen_payout_line(
            batch_id=key, entry=entry, payee_version=version, account_version=account
        )
        line.created_at = now
        line.status = "succeeded" if state == "completed" else "failed"
        line.reservation_active = False
        line.provider_transfer_reference = f"TRF-{key.hex[:12].upper()}"
        line.reconciled_by_user_id = staff[0].id
        line.reconciled_at = now
        line.last_provider_evidence_at = line.reconciled_at
        entry.status = "paid" if state == "completed" else "available"
        freeze_batch_instruction_set(batch, [line])
        session.add(batch)
        await session.flush()
        session.add(line)
        await session.flush()
        session.add(
            PayoutLineReconciliationEvent(
                line_id=line.id,
                provider_event_id=f"TRX-{key.hex[:12].upper()}",
                source="poll",
                outcome=line.status,
                evidence_fingerprint=hashlib.sha256(key.bytes).hexdigest(),
                provider_occurred_at=line.reconciled_at,
                created_at=line.reconciled_at,
                applied=True,
                reconciled_by_user_id=staff[0].id,
            )
        )
    await session.flush()

    await _ensure_payout_review_history(session, graph=graph, staff=staff, settings=settings)
    return tuple(entry.id for entry in entries[:3])


async def _ensure_payout_review_history(session, *, graph, staff, settings):
    from app.services.automatic_payouts import set_automatic_payouts_paused

    recorded = await session.scalar(
        select(AuditEvent.id)
        .where(
            AuditEvent.action == "admin.payout_automatic.resumed",
            AuditEvent.actor_user_id == staff[4].id,
        )
        .limit(1)
    )
    if not recorded:
        await set_automatic_payouts_paused(
            session,
            paused=True,
            reason="Hold transfers while Finance checks today's bank advice.",
            actor_user_id=staff[0].id,
        )
        await set_automatic_payouts_paused(
            session,
            paused=False,
            reason="Finance has checked the bank advice; transfers can continue.",
            actor_user_id=staff[4].id,
        )


async def settle_seed_driver_notifications(
    session: AsyncSession, *, driver_user_ids: list[UUID]
) -> int:
    """Mark generated driver notices read, keeping the curated recent notices unread.

    Seeding replays weeks of trips, payouts and reviews in one run, and each event
    leaves an in-app notice. A real driver would have read most of them, so only the
    curated preview notices stay unread. Nothing is deleted.
    """
    from sqlalchemy import or_, update

    from app.models.notification import Notification, NotificationChannel, NotificationType

    result = await session.execute(
        update(Notification)
        .where(
            Notification.recipient_user_id.in_(driver_user_ids),
            Notification.channel == NotificationChannel.IN_APP.value,
            Notification.read_at.is_(None),
            or_(
                Notification.dedupe_key.startswith("payout:released:v1:"),
                Notification.type_key == NotificationType.FRAUD_HOLD_RAISED,
            ),
        )
        .values(read_at=func.statement_timestamp())
        .execution_options(synchronize_session=False)
    )
    return int(cast(CursorResult[Any], result).rowcount or 0)


async def ensure_reporting_live_car(
    session, *, campaign, assignment, settings, path_offset, now=None
):
    """Live fixture on an unbound reporting assignment; auto-end cannot earn money.

    REQ-312: the trip gets 40 minutes of staggered history, one batch per
    five-minute slot, each received at its slot's end. Every batch becomes
    visible through the 15-minute delay before the previous one leaves the
    30-minute window, so the car shows from the moment of seeding; the worker's
    demo refresher (app.seeds.live_car) then keeps it moving. The seed writes
    these history batches directly because ingest stamps ``received_at =
    utc_now()`` (app/services/trips.py:1126), which would hide the history until
    T0+15. An active trip under the 12-hour cap counts as present. Reseeding
    after auto-end starts a fresh trip. The worker normally seals capped trips
    before starting a fresh one. ``path_offset`` gives each campaign's car its own lane.
    """
    from app.seeds.live_car import (
        LIVE_CAR_CAP,
        LIVE_CAR_HISTORY,
        LIVE_CAR_SLOT,
        LIVE_CAR_VERSION,
        end_capped_live_car,
        live_car_batch,
        live_car_slot,
    )
    from app.services.campaign_lifecycle import campaign_display_status

    now = (now or utc_now()).replace(microsecond=0)
    if (
        campaign_display_status(campaign.status, campaign.end_at, now=now) != "active"
        or (campaign.start_at and campaign.start_at > now)
        or assignment.status != "active"
    ):
        return
    existing = await session.scalar(
        select(TripSession).where(
            TripSession.assignment_id == assignment.id,
            TripSession.trip_metadata["seed_version"].as_string() == LIVE_CAR_VERSION,
            TripSession.status == "active",
        )
    )
    if existing is not None:
        if now < existing.started_at + LIVE_CAR_CAP:
            return
        await end_capped_live_car(session, trip=existing, settings=settings)
    started = live_car_slot(now) - LIVE_CAR_HISTORY
    profile = await session.get(DriverProfile, assignment.driver_profile_id)
    trip = TripSession(
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=assignment.vehicle_id,
        started_by_user_id=profile.user_id,
        status="active",
        started_at=started,
        evidence_protocol_version=2,
        trip_metadata={"seed_version": LIVE_CAR_VERSION, "path_offset": path_offset},
    )
    session.add(trip)
    await session.flush()
    slot, sequence = started, 0
    while slot + LIVE_CAR_SLOT <= now:
        payload = live_car_batch(
            trip_id=trip.id,
            started_at=started,
            path_offset=path_offset,
            slot=slot,
            batch_sequence=sequence,
        )
        batch = LocationPingBatch(
            trip_session_id=trip.id,
            idempotency_key=payload.idempotency_key,
            batch_sequence=sequence,
            payload_hash_version=2,
            payload_hash=batch_payload_hash(payload),
            pings_submitted=len(payload.pings),
            pings_accepted=len(payload.pings),
            pings_rejected=0,
            evidence_scope="manifest",
            received_at=slot + LIVE_CAR_SLOT,
            batch_metadata=dict(payload.metadata),
        )
        session.add(batch)
        await session.flush()
        sign_batch_receipt(batch, settings)
        for ping in payload.pings:
            session.add(
                LocationPing(
                    trip_session_id=trip.id,
                    batch_id=batch.id,
                    recorded_at=ping.recorded_at,
                    received_at=batch.received_at,
                    sequence_number=ping.sequence_number,
                    latitude=ping.lat,
                    longitude=ping.lon,
                    accuracy_m=ping.accuracy_m,
                    speed_mps=ping.speed_mps,
                    geom=point_value(session, lon=ping.lon, lat=ping.lat),
                    ping_metadata=ping.metadata,
                )
            )
        slot, sequence = slot + LIVE_CAR_SLOT, sequence + 1
    await session.flush()


async def ensure_reporting_contributors(
    session, *, graph, settings, campaign_name, namespace, plate_prefix, balance_paid_workdays
):
    """Three dedicated, unbound cars: reports and live positions without payable trips."""
    from app.seeds.demo import (
        REPORTING_PING_MINUTES,
        reporting_trip_specs,
        upsert_assignment,
        upsert_trips_and_pings,
        upsert_user,
    )

    campaign = await session.scalar(
        select(Campaign).where(
            Campaign.organization_id == graph.organization.id,
            Campaign.name == campaign_name,
        )
    )
    for index in range(3):
        email = f"{namespace}.reporting.{index + 1}@demo.mobility.local"
        driver = await upsert_user(
            session,
            email=email,
            password="DemoReporting12345!",
            full_name={
                "abuja": ("Amina Yusuf", "Chidi Okeke", "Bisi Adewale"),
                "wuse": ("Maryam Salisu", "Ebuka Ibe", "Tomi Adekunle"),
            }[namespace][index],
            role=UserRole.DRIVER,
            settings=settings,
        )
        profile = await session.scalar(
            select(DriverProfile).where(DriverProfile.user_id == driver.id)
        )
        if profile is None:
            profile = DriverProfile(
                user_id=driver.id,
                onboarding_status="active",
                usual_areas=["garki", "wuse"],
                country_code="NG",
            )
            session.add(profile)
            await session.flush()
        vehicle = await session.scalar(
            select(Vehicle).where(Vehicle.driver_profile_id == profile.id)
        )
        if vehicle is None:
            plate = f"{plate_prefix}{index}-RP"
            vehicle = Vehicle(
                driver_profile_id=profile.id,
                plate_number=plate,
                plate_number_normalized=normalize_plate_number(plate),
                plate_country_code="NG",
                vehicle_type="car",
                make="Toyota",
                model="Corolla",
                color="White",
                year=2021,
                status="active",
            )
            session.add(vehicle)
            await session.flush()
        assignment = await upsert_assignment(
            session,
            campaign=campaign,
            profile=profile,
            vehicle=vehicle,
            admin=graph.admin,
            driver=driver,
            settings=settings,
        )
        # Distinct nearby routes, rather than copied GPS across different cars.
        coordinate_offset = (index + 1 + (3 if namespace == "abuja" else 0)) * 0.00009
        trips = await upsert_trips_and_pings(
            session,
            assignment=assignment,
            campaign=campaign,
            profile=profile,
            vehicle=vehicle,
            driver=driver,
            settings=settings,
            reporting_only=True,
            specs=[
                (
                    key,
                    at + timedelta(minutes=index * 5),
                    [
                        (lat + coordinate_offset, lon - coordinate_offset)
                        for lat, lon in coordinates
                    ],
                )
                for key, at, coordinates in reporting_trip_specs(
                    utc_now(), balance_paid_workdays=balance_paid_workdays
                )
                if campaign.start_at <= at
                and at
                + timedelta(minutes=index * 5 + (len(coordinates) - 1) * REPORTING_PING_MINUTES)
                <= campaign.end_at
            ],
        )
        for trip in trips:
            if await session.scalar(
                select(TripAnalytics.id).where(TripAnalytics.trip_session_id == trip.id)
            ):
                continue
            await recompute_trip_analytics(
                session, trip_id=trip.id, metadata=f7_metadata(), settings=settings
            )
            await estimate_trip_impressions(
                session, trip_id=trip.id, metadata=f7_metadata(), settings=settings
            )
        if index == 0:
            await ensure_reporting_live_car(
                session,
                campaign=campaign,
                assignment=assignment,
                settings=settings,
                path_offset=("abuja", "wuse").index(namespace),
            )


async def ensure_seed_enquiry(session):
    from app.models.campaign_enquiry import CampaignEnquiry
    from app.schemas.campaign_enquiries import CampaignEnquiryCreate
    from app.services.campaign_enquiries import save_campaign_enquiry

    email = "marketing@maplecourtyard.example"
    if not await session.scalar(select(CampaignEnquiry.id).where(CampaignEnquiry.email == email)):
        await save_campaign_enquiry(
            session,
            CampaignEnquiryCreate(
                company="Maple Courtyard Bakery",
                contact_name="Ifeoma Obi",
                email=email,
                phone="+2340000000301",
                brief="We would like to advertise our new bakery on cars around Wuse.",
            ),
        )


async def ensure_round3_queue_work(session, *, graph, staff, settings):
    """REQ-346 round 3: an open cancellation request for Operations and a
    company whose login link has expired for Customer Service. The other new
    queues get their rows where their records are seeded."""
    from app.models.campaign_cancellation import CampaignCancellation
    from app.models.complaint import ComplaintReferenceType
    from app.models.contact import PasswordResetToken
    from app.models.user import User
    from app.schemas.complaints import ComplaintCategory
    from app.schemas.organizations import AdvertiserOrganizationCreate
    from app.services.advertiser_invites import send_login_invite
    from app.services.complaints import advertiser_owner, raise_complaint
    from app.services.organizations import create_advertiser_organization

    now = utc_now()
    campaign = await session.scalar(
        select(Campaign)
        .where(
            Campaign.status == "active",
            Campaign.end_at > now,
            Campaign.id != graph.campaign.id,
            Campaign.campaign_metadata["demo"].as_boolean().is_(True),
            ~select(CampaignCancellation.id)
            .where(CampaignCancellation.campaign_id == Campaign.id)
            .exists(),
        )
        .order_by(Campaign.name, Campaign.id)
        .limit(1)
    )
    if campaign is None:
        raise ValueError("The cancellation request needs a running demo campaign")
    advertiser = await session.get(User, campaign.created_by_user_id)
    await raise_complaint(
        session,
        owner=await advertiser_owner(session, advertiser),
        category=ComplaintCategory.CAMPAIGN_CANCELLATION,
        message="Please cancel this campaign; our shop refit starts next week.",
        reference_type=ComplaintReferenceType.CAMPAIGN,
        reference_id=campaign.id,
        client_request_id=uuid5(campaign.id, "round3-cancellation-request"),
    )

    name = "Wren Hill Stationers"
    if not await session.scalar(
        select(AdvertiserOrganization.id).where(AdvertiserOrganization.name == name)
    ):
        # The login is created without sending a link, whatever mail the
        # environment has; the link it would have had is then expired.
        organization, _ = await create_advertiser_organization(
            session, AdvertiserOrganizationCreate(name=name), settings
        )
        await send_login_invite(
            session,
            organization_id=organization.id,
            actor_user_id=staff[1].id,
            email="accounts@wrenhill.example",
            settings=settings,
            create_only=True,
        )
        for token in await session.scalars(
            select(PasswordResetToken).where(PasswordResetToken.organization_id == organization.id)
        ):
            token.expires_at = now - timedelta(days=2)
    await session.flush()
