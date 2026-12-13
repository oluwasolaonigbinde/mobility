"""S10/D118 removes editable profiles; keep formula, holds, stale sources and RBAC.

Expected fixed-default arithmetic is independent of the implementation.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_driver_profile,
    create_test_organization,
    create_test_trip_analytics,
    create_test_trip_session,
    create_test_user,
    create_test_vehicle,
    fetch_impression_estimates,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from starlette import status as http_status

from app.models.campaign import CampaignStatus
from app.models.campaign_assignment import CampaignAssignmentStatus
from app.models.driver import DriverOnboardingStatus
from app.models.impression import ImpressionEstimate
from app.models.trip import TripSessionStatus
from app.models.trip_analytics import FraudFlag, FraudFlagStatus, TripAnalytics
from app.models.user import UserRole
from app.models.vehicle import VehicleStatus

PASSWORD = "long-secure-password"
BASE_TIME = datetime(2026, 5, 31, 12, 0, tzinfo=UTC)
PAST = datetime(2020, 1, 1, tzinfo=UTC)
FUTURE = datetime(2099, 1, 1, tzinfo=UTC)


def admin_headers(client):
    return auth_headers(client, "admin@example.com", PASSWORD)


def create_estimation_graph(
    db_sessionmaker,
    *,
    trip_status: TripSessionStatus = TripSessionStatus.ENDED,
    analytics_status: str = "computed",
    started_at: datetime = BASE_TIME,
    ended_at: datetime | None = BASE_TIME + timedelta(minutes=30),
    quality_score=Decimal("0.5"),
    admin_email: str = "admin@example.com",
    advertiser_email: str = "advertiser@example.com",
    driver_email: str = "driver@example.com",
    plate_number: str = "IMP-123",
):
    admin = create_test_user(db_sessionmaker, email=admin_email, password=PASSWORD)
    advertiser = create_test_user(
        db_sessionmaker,
        email=advertiser_email,
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=advertiser.id)
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status=CampaignStatus.ACTIVE,
        start_at=PAST,
        end_at=FUTURE,
    )
    driver = create_test_user(
        db_sessionmaker,
        email=driver_email,
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    profile = create_test_driver_profile(
        db_sessionmaker,
        user_id=driver.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
    )
    vehicle = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number=plate_number,
        vehicle_status=VehicleStatus.ACTIVE,
    )
    assignment = create_test_campaign_assignment(
        db_sessionmaker,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        assigned_by_user_id=admin.id,
        assignment_status=CampaignAssignmentStatus.ACTIVE,
        activated_at=started_at,
    )
    trip = create_test_trip_session(
        db_sessionmaker,
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        started_by_user_id=driver.id,
        trip_status=trip_status,
        started_at=started_at,
        ended_at=ended_at,
    )
    analytics = create_test_trip_analytics(
        db_sessionmaker,
        trip_session_id=trip.id,
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        status=analytics_status,
        started_at=started_at,
        ended_at=ended_at,
        first_ping_at=started_at,
        last_ping_at=ended_at,
        distance_m=Decimal("10000"),
        stationary_seconds=600,
        target_zone_distance_m=Decimal("1000"),
        bonus_zone_distance_m=Decimal("2000"),
        exclusion_zone_distance_m=Decimal("1000"),
        quality_score=quality_score,
    )
    return admin, advertiser, driver, campaign, profile, vehicle, assignment, trip, analytics


def add_fraud_flag(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    trip,
    analytics,
    severity: str,
    flag_type: str,
    flag_status: str = FraudFlagStatus.OPEN.value,
    reviewed_by_user_id=None,
) -> None:
    async def create() -> None:
        async with db_sessionmaker() as session:
            session.add(
                FraudFlag(
                    trip_session_id=trip.id,
                    trip_analytics_id=analytics.id,
                    assignment_id=trip.assignment_id,
                    campaign_id=trip.campaign_id,
                    driver_profile_id=trip.driver_profile_id,
                    vehicle_id=trip.vehicle_id,
                    flag_type=flag_type,
                    severity=severity,
                    status=flag_status,
                    description=f"{severity} test flag",
                    evidence={},
                    detected_at=datetime.now(UTC),
                    reviewed_by_user_id=(
                        None if flag_status == FraudFlagStatus.OPEN.value else reviewed_by_user_id
                    ),
                    reviewed_at=(
                        None if flag_status == FraudFlagStatus.OPEN.value else datetime.now(UTC)
                    ),
                    resolution_note=(
                        "Test review resolution."
                        if flag_status
                        in {
                            FraudFlagStatus.CONFIRMED.value,
                            FraudFlagStatus.DISMISSED.value,
                        }
                        else None
                    ),
                )
            )
            await session.commit()

    asyncio.run(create())


def test_admin_estimate_uses_formula_components_and_is_idempotent(
    db_client,
    db_sessionmaker,
) -> None:
    _, _, _, campaign, profile, vehicle, assignment, trip, analytics = create_estimation_graph(
        db_sessionmaker
    )

    first = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={"metadata": {"run": 1}},
    )
    second = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={"metadata": {"run": 2}},
    )

    assert first.status_code == http_status.HTTP_200_OK
    data = first.json()
    assert data["status"] == "estimated"
    assert data["formula_version"] == "impressions_v2"
    assert data["base_distance_impressions"] == "600.00"
    assert data["target_zone_impressions"] == "60.00"
    assert data["bonus_zone_impressions"] == "150.00"
    assert data["dwell_impressions"] == "15.00"
    assert data["exclusion_zone_adjustment"] == "0.00"
    assert data["estimated_impressions"] == "825.00"
    assert data["quality_multiplier"] == "0.5000"
    assert data["fraud_adjustment_multiplier"] == "1.0000"
    assert data["confidence_score"] == "0.5000"
    assert data["metadata"]["time_bucket"] == "midday"
    assert data["metadata"]["request_metadata"] == {"run": 1}
    assert data["trip_analytics_id"] == str(analytics.id)
    assert data["assignment_id"] == str(assignment.id)
    assert data["campaign_id"] == str(campaign.id)
    assert data["driver_profile_id"] == str(profile.id)
    assert data["vehicle_id"] == str(vehicle.id)
    assert second.status_code == http_status.HTTP_200_OK
    assert second.json()["id"] == data["id"]
    assert second.json()["metadata"]["request_metadata"] == {"run": 2}
    assert len(fetch_impression_estimates(db_sessionmaker)) == 1


def test_estimate_uses_fixed_default_factors_without_setup(
    db_client,
    db_sessionmaker,
) -> None:
    _, _, _, _, _, _, _, trip, _ = create_estimation_graph(
        db_sessionmaker,
        advertiser_email="adv-default@example.com",
        driver_email="driver-default@example.com",
        plate_number="DEF-123",
    )

    response = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={},
    )

    assert response.status_code == http_status.HTTP_200_OK
    assert "traffic_density_profile_id" not in response.json()
    assert Decimal(
        response.json()["metadata"]["traffic_density_profile"]["traffic_density_per_km"]
    ) == Decimal("120")


def test_insufficient_data_produces_low_confidence_zero_estimate(
    db_client,
    db_sessionmaker,
) -> None:
    _, _, _, _, _, _, _, trip, _ = create_estimation_graph(
        db_sessionmaker,
        analytics_status="insufficient_data",
        quality_score=Decimal("0"),
        advertiser_email="adv-insufficient@example.com",
        driver_email="driver-insufficient@example.com",
        plate_number="INS-123",
    )

    response = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={},
    )

    assert response.status_code == http_status.HTTP_200_OK
    assert response.json()["status"] == "insufficient_data"
    assert response.json()["estimated_impressions"] == "0.00"
    assert response.json()["confidence_score"] == "0.1000"


def test_blocked_analytics_produces_excluded_zero_estimate(
    db_client,
    db_sessionmaker,
) -> None:
    _, _, _, _, _, _, _, trip, _ = create_estimation_graph(
        db_sessionmaker,
        analytics_status="blocked",
        quality_score=Decimal("0.75"),
        advertiser_email="adv-blocked@example.com",
        driver_email="driver-blocked@example.com",
        plate_number="BLK-123",
    )

    response = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={"metadata": {"run": 1}},
    )

    assert response.status_code == http_status.HTTP_200_OK
    data = response.json()
    assert data["status"] == "excluded"
    assert data["estimated_impressions"] == "0.00"
    assert data["base_distance_impressions"] == "0.00"
    assert data["dwell_impressions"] == "0.00"
    assert data["target_zone_impressions"] == "0.00"
    assert data["bonus_zone_impressions"] == "0.00"
    assert data["exclusion_zone_adjustment"] == "0.00"
    assert data["quality_multiplier"] == "0.7500"
    assert data["fraud_adjustment_multiplier"] == "1.0000"
    assert data["confidence_score"] == "0.0000"
    assert data["metadata"]["components"]["reason"] == "blocked_analytics"
    assert data["metadata"]["request_metadata"] == {"run": 1}


def test_open_fraud_flags_apply_deterministic_severity_multipliers(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    cases = [
        ("high", "impossible_speed", "0.2500", "206.25"),
        ("medium", "stationary_trip", "0.7000", "577.50"),
        ("low", "excessive_ping_gap", "0.9000", "742.50"),
    ]
    for index, (severity, flag_type, multiplier, expected) in enumerate(cases):
        _, _, _, _, _, _, _, trip, analytics = create_estimation_graph(
            db_sessionmaker,
            admin_email=f"admin-fraud-{index}@example.com",
            advertiser_email=f"adv-fraud-{index}@example.com",
            driver_email=f"driver-fraud-{index}@example.com",
            plate_number=f"FRD-{index}",
        )
        add_fraud_flag(
            db_sessionmaker,
            trip=trip,
            analytics=analytics,
            severity=severity,
            flag_type=flag_type,
        )

        response = db_client.post(
            f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
            headers=admin_headers(db_client),
            json={},
        )

        assert response.status_code == http_status.HTTP_200_OK
        assert response.json()["fraud_adjustment_multiplier"] == multiplier
        assert response.json()["estimated_impressions"] == expected


@pytest.mark.parametrize(
    ("flag_status", "expected_multiplier", "expected_impressions"),
    [
        (FraudFlagStatus.OPEN.value, "0.2500", "206.25"),
        (FraudFlagStatus.CONFIRMED.value, "0.2500", "206.25"),
        (FraudFlagStatus.DISMISSED.value, "1.0000", "825.00"),
    ],
)
def test_impressions_use_shared_active_hold_statuses(
    db_client,
    db_sessionmaker,
    flag_status: str,
    expected_multiplier: str,
    expected_impressions: str,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    reviewer, _, _, _, _, _, _, trip, analytics = create_estimation_graph(
        db_sessionmaker,
        admin_email=f"admin-hold-{flag_status}@example.com",
        advertiser_email=f"adv-hold-{flag_status}@example.com",
        driver_email=f"driver-hold-{flag_status}@example.com",
        plate_number=f"HLD-{flag_status[:3].upper()}",
    )
    add_fraud_flag(
        db_sessionmaker,
        trip=trip,
        analytics=analytics,
        severity="high",
        flag_type="impossible_speed",
        flag_status=flag_status,
        reviewed_by_user_id=reviewer.id,
    )

    response = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={},
    )

    assert response.status_code == http_status.HTTP_200_OK
    assert response.json()["fraud_adjustment_multiplier"] == expected_multiplier
    assert response.json()["estimated_impressions"] == expected_impressions


def test_estimate_rejects_missing_analytics_active_trip_and_removed_profile_selector(
    db_client,
    db_sessionmaker,
) -> None:
    _, _, _, campaign, profile, vehicle, assignment, active_trip, _ = create_estimation_graph(
        db_sessionmaker,
        admin_email="admin@example.com",
        trip_status=TripSessionStatus.ACTIVE,
        ended_at=None,
        advertiser_email="adv-active@example.com",
        driver_email="driver-active@example.com",
        plate_number="ACT-123",
    )
    ended_trip = create_test_trip_session(
        db_sessionmaker,
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        started_by_user_id=active_trip.started_by_user_id,
        trip_status=TripSessionStatus.ENDED,
        started_at=BASE_TIME,
        ended_at=BASE_TIME + timedelta(minutes=1),
    )
    _, _, _, _, _, _, _, inactive_trip, _ = create_estimation_graph(
        db_sessionmaker,
        admin_email="admin-inactive-profile@example.com",
        advertiser_email="adv-inactive-profile@example.com",
        driver_email="driver-inactive-profile@example.com",
        plate_number="IAC-123",
    )

    active_response = db_client.post(
        f"/api/v1/admin/trips/{active_trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={},
    )
    missing_analytics = db_client.post(
        f"/api/v1/admin/trips/{ended_trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={},
    )
    inactive_response = db_client.post(
        f"/api/v1/admin/trips/{inactive_trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={"traffic_density_profile_id": "00000000-0000-0000-0000-000000000000"},
    )

    assert active_response.status_code == http_status.HTTP_400_BAD_REQUEST
    assert active_response.json()["error"]["code"] == "TRIP_NOT_ENDED"
    assert missing_analytics.status_code == http_status.HTTP_404_NOT_FOUND
    assert missing_analytics.json()["error"]["code"] == "ANALYTICS_NOT_FOUND"
    assert inactive_response.status_code == http_status.HTTP_422_UNPROCESSABLE_CONTENT


def test_admin_can_list_and_filter_impression_estimates(db_client, db_sessionmaker) -> None:
    _, _, _, campaign, _, _, _, trip, _ = create_estimation_graph(
        db_sessionmaker,
        advertiser_email="adv-list@example.com",
        driver_email="driver-list@example.com",
        plate_number="LST-123",
    )
    estimate = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=admin_headers(db_client),
        json={},
    )
    assert estimate.status_code == http_status.HTTP_200_OK

    response = db_client.get(
        f"/api/v1/admin/impression-estimates?campaign_id={campaign.id}&status=estimated",
        headers=admin_headers(db_client),
    )

    assert response.status_code == http_status.HTTP_200_OK
    assert response.json()["total"] == 1
    assert response.json()["items"][0]["campaign_id"] == str(campaign.id)


def test_stale_authoritative_estimate_is_excluded_until_recomputed(
    db_client,
    db_sessionmaker,
) -> None:
    _, advertiser, _, campaign, _, _, _, trip, analytics = create_estimation_graph(
        db_sessionmaker,
        advertiser_email="adv-authority-stale@example.com",
        driver_email="driver-authority-stale@example.com",
        plate_number="AUTH-STALE",
    )
    headers = admin_headers(db_client)
    estimated = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=headers,
        json={},
    )
    assert estimated.status_code == http_status.HTTP_200_OK

    async def stale_analytics() -> None:
        async with db_sessionmaker() as session:
            row = await session.scalar(
                select(TripAnalytics).where(TripAnalytics.id == analytics.id)
            )
            assert row is not None
            row.distance_m = Decimal("12000")
            await session.commit()

    asyncio.run(stale_analytics())

    async def current():
        from app.core.config import Settings
        from app.services.impressions import current_authoritative_estimates

        async with db_sessionmaker() as session:
            rows = list(
                await session.scalars(
                    select(ImpressionEstimate).where(ImpressionEstimate.trip_session_id == trip.id)
                )
            )
            return await current_authoritative_estimates(
                session, rows, settings=Settings(environment="test")
            )

    assert asyncio.run(current()) == []
    recomputed = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
        headers=headers,
        json={},
    )
    assert recomputed.status_code == http_status.HTTP_200_OK
    assert recomputed.json()["id"] == estimated.json()["id"]
    assert recomputed.json()["is_authoritative"] is True
    assert len(asyncio.run(current())) == 1


def test_impression_endpoints_enforce_roles(db_client, db_sessionmaker) -> None:
    _, advertiser, driver, campaign, _, _, _, trip, _ = create_estimation_graph(
        db_sessionmaker,
        advertiser_email="adv-rbac@example.com",
        driver_email="driver-rbac@example.com",
        plate_number="RBC-123",
    )
    advertiser_headers = auth_headers(db_client, advertiser.email, PASSWORD)
    driver_headers = auth_headers(db_client, driver.email, PASSWORD)

    for headers in [advertiser_headers, driver_headers]:
        response = db_client.post(
            f"/api/v1/admin/trips/{trip.id}/estimate-impressions",
            headers=headers,
            json={},
        )
        assert response.status_code == http_status.HTTP_403_FORBIDDEN
    assert (
        db_client.post(f"/api/v1/admin/trips/{trip.id}/estimate-impressions").status_code
        == http_status.HTTP_401_UNAUTHORIZED
    )


@pytest.mark.parametrize(
    "started_at, bucket, weight",
    [
        (datetime(2026, 5, 31, 4, 30, tzinfo=UTC), "morning", Decimal("1.0")),
        (datetime(2026, 5, 31, 20, 30, tzinfo=UTC), "night", Decimal("0.7")),
        (datetime(2026, 5, 31, 19, 30, tzinfo=UTC), "evening", Decimal("1.0")),
        (datetime(2026, 5, 31, 3, 59, tzinfo=UTC), "night", Decimal("0.7")),
    ],
)
def test_time_of_day_uses_the_nigeria_hour(started_at, bucket, weight) -> None:
    """REQ-390 R-3 (D213): 05:30 in Lagos is morning, 21:30 in Lagos is night."""
    from types import SimpleNamespace

    from app.services.impressions import FIXED_ESTIMATE_FACTORS, time_bucket_and_weight

    analytics = SimpleNamespace(started_at=started_at, first_ping_at=None)
    assert time_bucket_and_weight(analytics, FIXED_ESTIMATE_FACTORS) == (bucket, weight)
