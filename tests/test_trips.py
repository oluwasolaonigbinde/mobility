import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID

import pytest
from conftest import (
    auth_headers,
    create_test_activation_snapshot,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_driver_profile,
    create_test_installation_evidence,
    create_test_organization,
    create_test_user,
    create_test_vehicle,
    fetch_location_ping_batches,
    fetch_location_pings,
    fetch_trip_sessions,
)
from payout_fixtures import create_v4_revision, create_v4_rule
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from starlette import status as http_status

import app.services.trips as trips_service
from app.core.config import Settings
from app.models.audit import AuditEvent
from app.models.billing import AcceptanceMethod, PaymentClass, QuoteRequestSource
from app.models.campaign import Campaign, CampaignStatus
from app.models.campaign_assignment import (
    CampaignActivationEvent,
    CampaignAssignment,
    CampaignAssignmentStatus,
)
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.payout import AssignmentRuleBinding
from app.models.trip import LocationPingBatch, TripSession, TripSessionStatus
from app.models.user import UserRole
from app.models.vehicle import Vehicle, VehicleStatus
from app.schemas.trips import (
    LocationPingBatchCreate,
    TripEvidenceManifestEntryCreate,
)
from app.services.billing.authority import (
    record_approved_credit_authorization,
    record_production_start,
    reserve_assignment_liability,
)
from app.services.billing.quotes import (
    accept_quotation_revision,
    record_quotation_revision,
    request_custom_quote,
)
from app.services.campaign_assignments import resolved_eligibility_snapshot
from app.services.trip_evidence import batch_payload_hash, manifest_root

PASSWORD = "long-secure-password"
PAST = datetime(2020, 1, 1, tzinfo=UTC)
FUTURE = datetime(2099, 1, 1, tzinfo=UTC)


def create_trip_ready_graph(
    db_sessionmaker,
    *,
    campaign_status: CampaignStatus = CampaignStatus.ACTIVE,
    assignment_status: CampaignAssignmentStatus = CampaignAssignmentStatus.ACTIVE,
    driver_status: DriverOnboardingStatus = DriverOnboardingStatus.ACTIVE,
    vehicle_status: VehicleStatus = VehicleStatus.ACTIVE,
    start_at=PAST,
    end_at=FUTURE,
    admin_email: str = "admin@example.com",
    advertiser_email: str = "advertiser@example.com",
    driver_email: str = "driver@example.com",
    plate_number: str = "ABC-123",
    with_financial_authority: bool = True,
    with_installation_evidence: bool = True,
    eligibility_settings: Settings | None = None,
):
    admin = create_test_user(db_sessionmaker, email=admin_email, password=PASSWORD)
    advertiser = create_test_user(
        db_sessionmaker,
        email=advertiser_email,
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=advertiser.id)
    # D220: a finished campaign takes no quotation, so a campaign meant to have
    # ended gets its money terms while still open, then ends (below).
    ended = with_financial_authority and end_at is not None and end_at <= datetime.now(UTC)
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status=campaign_status,
        start_at=start_at,
        end_at=FUTURE if ended else end_at,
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
        onboarding_status=driver_status,
    )
    vehicle = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number=plate_number,
        vehicle_status=vehicle_status,
    )
    assignment = create_test_campaign_assignment(
        db_sessionmaker,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        assigned_by_user_id=admin.id,
        assignment_status=assignment_status,
        activated_at=datetime.now(UTC)
        if assignment_status == CampaignAssignmentStatus.ACTIVE
        else None,
    )
    if assignment_status == CampaignAssignmentStatus.ACTIVE and with_installation_evidence:
        create_test_installation_evidence(
            db_sessionmaker,
            assignment_id=assignment.id,
            reviewed_by_user_id=admin.id,
        )
    elif assignment_status == CampaignAssignmentStatus.ACTIVE:
        create_test_activation_snapshot(
            db_sessionmaker, assignment_id=assignment.id, actor_user_id=admin.id
        )

    async def add_financial_authority(payout_revision) -> None:
        async with db_sessionmaker() as session:
            empty_geometry_hash = hashlib.sha256(b"").hexdigest()
            session.add(
                AssignmentRuleBinding(
                    assignment_id=assignment.id,
                    revision_id=payout_revision.id,
                    daily_rate_naira=Decimal("1.00"),
                    daily_target_miles=Decimal("8.00"),
                    shortfall_strategy="proportional",
                    minimum_miles=Decimal("0"),
                    outside_area_weight=Decimal("0"),
                    currency="NGN",
                    eligibility_params={},
                    resolved_eligibility_params=resolved_eligibility_snapshot(
                        payout_revision.eligibility_params
                    )
                    if eligibility_settings is not None
                    else {},
                    formula_version="payout_v4",
                    premium_zone_ids=[],
                    premium_zone_geometry_hash=empty_geometry_hash,
                    premium_zone_geometry_wkts=[],
                    exclusion_zone_ids=[],
                    exclusion_zone_geometry_hash=empty_geometry_hash,
                    exclusion_zone_geometry_wkts=[],
                    stationary_policy_marker="d39-stop-5min-v1",
                    campaign_window_start_at=campaign.start_at or PAST,
                    campaign_window_end_at=end_at or FUTURE,
                    campaign_window_frozen=True,
                    bound_at=datetime.now(UTC),
                )
            )
            quote_request = await request_custom_quote(
                session,
                campaign_id=campaign.id,
                actor_user_id=advertiser.id,
                source=QuoteRequestSource.IN_PLATFORM,
                request_details={"test_authority": True},
            )
            quote_revision = await record_quotation_revision(
                session,
                quote_request_id=quote_request.id,
                actor_user_id=admin.id,
                quote_reference=f"TRIP-{campaign.id}",
                currency="NGN",
                line_items=[
                    {
                        "code": "TEST",
                        "description": "Synthetic trip authority",
                        "kind": "media",
                        "amount": "1000000.00",
                    }
                ],
                production_scope={"vehicle_count": 1},
                payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT,
                payment_terms={"test_only": True},
                tax_rate="0",
            )
            await accept_quotation_revision(
                session,
                quotation_revision_id=quote_revision.id,
                actor_user_id=advertiser.id,
                acceptance_method=AcceptanceMethod.IN_PLATFORM,
            )
            await record_approved_credit_authorization(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                credit_limit="1000000.00",
                max_driver_liability="1000000.00",
                due_at=datetime(2100, 1, 1, tzinfo=UTC),
                credit_terms={"test_only": True},
                reason="synthetic trip test authority",
            )
            await record_production_start(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
            )
            await reserve_assignment_liability(
                session,
                assignment_id=assignment.id,
                actor_user_id=admin.id,
            )
            await session.commit()

    if with_financial_authority:
        # Trip tests exercise the trip protocol, not a funding bypass. Give
        # their graph genuine synthetic commercial authority and a reserve so
        # the production fail-closed gate is identical in tests and runtime.
        rule = create_v4_rule(
            db_sessionmaker, campaign_id=campaign.id, admin_id=admin.id, rule_status="inactive"
        )
        payout_revision = create_v4_revision(
            db_sessionmaker,
            campaign_id=campaign.id,
            rule_id=rule.id,
            admin_id=admin.id,
            daily_rate_naira="1.00",
        )
        asyncio.run(add_financial_authority(payout_revision))
    if ended:

        async def end_campaign() -> None:
            async with db_sessionmaker() as session:
                stored = await session.get(Campaign, campaign.id)
                stored.end_at = end_at
                await session.commit()

        asyncio.run(end_campaign())
        campaign.end_at = end_at
    return admin, campaign, driver, profile, vehicle, assignment


def driver_headers(db_client, email: str = "driver@example.com"):
    return auth_headers(db_client, email, PASSWORD)


def ping_payload(recorded_at: datetime | None = None, **overrides):
    canonical_recorded_at = recorded_at or datetime.now(UTC)
    canonical_recorded_at = canonical_recorded_at.replace(
        microsecond=canonical_recorded_at.microsecond // 1000 * 1000
    )
    payload = {
        "idempotency_key": "batch-1",
        "batch_sequence": 0,
        "pings": [
            {
                "recorded_at": canonical_recorded_at.isoformat(),
                "lat": 6.45,
                "lon": 3.39,
                "accuracy_m": 12.5,
                "speed_mps": 8.3,
                "heading_degrees": 180.0,
                "altitude_m": 42.0,
                "sequence_number": 1,
                "metadata": {"source": "gps"},
            }
        ],
        "metadata": {"device": "phone"},
    }
    payload.update(overrides)
    return payload


def update_campaign_status(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    campaign_id,
    campaign_status: CampaignStatus,
) -> None:
    async def update() -> None:
        async with db_sessionmaker() as session:
            campaign = await session.get(Campaign, campaign_id)
            campaign.status = campaign_status
            await session.commit()

    asyncio.run(update())


def update_assignment_status(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    assignment_id,
    assignment_status: CampaignAssignmentStatus,
) -> None:
    async def update() -> None:
        async with db_sessionmaker() as session:
            assignment = await session.get(CampaignAssignment, assignment_id)
            assignment.status = assignment_status
            await session.commit()

    asyncio.run(update())


def update_driver_status(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    profile_id,
    driver_status: DriverOnboardingStatus,
) -> None:
    async def update() -> None:
        async with db_sessionmaker() as session:
            profile = await session.get(DriverProfile, profile_id)
            profile.onboarding_status = driver_status
            await session.commit()

    asyncio.run(update())


def update_vehicle_status(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    vehicle_id,
    vehicle_status: VehicleStatus,
) -> None:
    async def update() -> None:
        async with db_sessionmaker() as session:
            vehicle = await session.get(Vehicle, vehicle_id)
            vehicle.status = vehicle_status
            await session.commit()

    asyncio.run(update())


def start_trip(db_client, assignment_id, email: str = "driver@example.com"):
    return db_client.post(
        "/api/v1/driver/trips/start",
        headers=driver_headers(db_client, email),
        json={
            "assignment_id": str(assignment_id),
            "evidence_protocol_version": 2,
            "metadata": {"shift": "morning"},
        },
    )


@pytest.mark.parametrize("protocol_version", [None, 1, 3])
def test_trip_start_requires_supported_evidence_protocol_before_writing(
    db_client,
    db_sessionmaker,
    protocol_version,
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    payload = {"assignment_id": str(assignment.id), "metadata": {}}
    if protocol_version is not None:
        payload["evidence_protocol_version"] = protocol_version

    response = db_client.post(
        "/api/v1/driver/trips/start",
        headers=driver_headers(db_client),
        json=payload,
    )

    assert response.status_code == http_status.HTTP_409_CONFLICT
    assert response.json()["error"]["code"] == "TRIP_EVIDENCE_PROTOCOL_UPGRADE_REQUIRED"
    assert fetch_trip_sessions(db_sessionmaker) == []


def test_driver_can_start_get_current_read_and_end_trip(db_client, db_sessionmaker) -> None:
    _, campaign, driver, profile, vehicle, assignment = create_trip_ready_graph(db_sessionmaker)
    headers = driver_headers(db_client)

    no_current = db_client.get("/api/v1/driver/trips/current", headers=headers)
    create_response = start_trip(db_client, assignment.id)
    trip_id = create_response.json()["id"]
    current = db_client.get("/api/v1/driver/trips/current", headers=headers)
    read_response = db_client.get(f"/api/v1/driver/trips/{trip_id}", headers=headers)
    end_response = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers=headers,
        json={"end_reason": " driver_ended ", "metadata": {"ignored": True}},
    )
    end_again = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers=headers,
        json={"metadata": {}},
    )

    assert no_current.status_code == http_status.HTTP_200_OK
    assert no_current.json() == {"trip": None}
    assert create_response.status_code == http_status.HTTP_201_CREATED
    created = create_response.json()
    assert created["assignment_id"] == str(assignment.id)
    assert created["campaign_id"] == str(campaign.id)
    assert created["driver_profile_id"] == str(profile.id)
    assert created["vehicle_id"] == str(vehicle.id)
    assert "display_proof_id" not in created
    assert created["status"] == "active"
    assert created["ping_count"] == 0
    assert created["metadata"] == {"shift": "morning"}
    assert "password_hash" not in create_response.text
    assert current.status_code == http_status.HTTP_200_OK
    assert current.json()["trip"]["id"] == trip_id
    assert read_response.status_code == http_status.HTTP_200_OK
    assert read_response.json()["id"] == trip_id
    assert end_response.status_code == http_status.HTTP_200_OK
    assert end_response.json()["status"] == "ended"
    assert end_response.json()["ended_at"] is not None
    assert end_response.json()["end_reason"] == "driver_ended"
    assert end_again.status_code == http_status.HTTP_400_BAD_REQUEST
    assert end_again.json()["error"]["code"] == "TRIP_ALREADY_ENDED"

    trips = fetch_trip_sessions(db_sessionmaker)
    assert trips[0].started_by_user_id == driver.id
    assert trips[0].status == TripSessionStatus.ENDED.value


@pytest.mark.parametrize("offset_ms", [-1, 0, 1])
def test_shortened_campaign_end_closes_trip_start_without_rewriting_frozen_terms(
    db_client, db_sessionmaker, monkeypatch, offset_ms
) -> None:
    # S23 / D118: Finished closes the campaign at its end even when accepted
    # assignment terms retain a later immutable end.
    campaign_end = datetime.now(UTC).replace(microsecond=0) + timedelta(hours=1)
    frozen_end = campaign_end + timedelta(days=1)
    _, campaign, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker, end_at=frozen_end)

    async def shorten():
        async with db_sessionmaker() as session:
            current = await session.get(Campaign, campaign.id)
            current.end_at = campaign_end
            await session.commit()

    asyncio.run(shorten())

    async def at_boundary(_session):
        return campaign_end + timedelta(milliseconds=offset_ms)

    monkeypatch.setattr(trips_service, "database_clock", at_boundary)
    response = start_trip(db_client, assignment.id)
    accepted = offset_ms < 0
    assert response.status_code == (201 if accepted else 400), response.text
    if not accepted:
        assert response.json()["error"]["code"] == "CAMPAIGN_EXPIRED"

    async def inspect():
        async with db_sessionmaker() as session:
            assert await session.scalar(select(func.count(TripSession.id))) == int(accepted)
            assert await session.scalar(
                select(func.count(AuditEvent.id)).where(AuditEvent.action == "driver.trip.started")
            ) == int(accepted)
            binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == assignment.id
                )
            )
            assert binding.campaign_window_end_at == frozen_end

    asyncio.run(inspect())


def test_trip_start_rejects_at_frozen_assignment_window_after_campaign_extension(
    db_client,
    db_sessionmaker,
    monkeypatch,
) -> None:
    frozen_end = datetime(2030, 1, 1, tzinfo=UTC)
    _, campaign, _, _, _, assignment = create_trip_ready_graph(
        db_sessionmaker,
        end_at=frozen_end,
    )

    async def extend_campaign() -> tuple[int, int]:
        async with db_sessionmaker() as session:
            current_campaign = await session.get(Campaign, campaign.id)
            assert current_campaign is not None
            current_campaign.end_at = frozen_end + timedelta(days=1)
            await session.commit()
            return (
                int(await session.scalar(select(func.count(TripSession.id))) or 0),
                int(
                    await session.scalar(
                        select(func.count(AuditEvent.id)).where(
                            AuditEvent.action == "driver.trip.started"
                        )
                    )
                    or 0
                ),
            )

    before = asyncio.run(extend_campaign())

    async def at_frozen_end(_session) -> datetime:
        return frozen_end

    monkeypatch.setattr(trips_service, "database_clock", at_frozen_end)
    response = start_trip(db_client, assignment.id)

    assert response.status_code == http_status.HTTP_409_CONFLICT
    assert response.json()["error"]["code"] == "ASSIGNMENT_PAYOUT_WINDOW_EXPIRED"

    async def side_effect_counts() -> tuple[int, int]:
        async with db_sessionmaker() as session:
            return (
                int(await session.scalar(select(func.count(TripSession.id))) or 0),
                int(
                    await session.scalar(
                        select(func.count(AuditEvent.id)).where(
                            AuditEvent.action == "driver.trip.started"
                        )
                    )
                    or 0
                ),
            )

    assert asyncio.run(side_effect_counts()) == before


@pytest.mark.parametrize(
    ("binding_state", "expected_code"),
    [
        ("missing", "FROZEN_PAYOUT_BINDING_REQUIRED"),
        ("not_frozen", "FROZEN_PAYOUT_WINDOW_REQUIRED"),
        ("null_end", "FROZEN_PAYOUT_WINDOW_INVALID"),
        ("invalid_end", "FROZEN_PAYOUT_WINDOW_INVALID"),
    ],
)
def test_trip_start_fails_closed_on_unusable_frozen_payout_window_before_downstream_checks(
    db_client,
    db_sessionmaker,
    monkeypatch,
    binding_state,
    expected_code,
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(
        db_sessionmaker,
        admin_email=f"window-{binding_state}-admin@example.com",
        advertiser_email=f"window-{binding_state}-advertiser@example.com",
        driver_email=f"window-{binding_state}-driver@example.com",
        plate_number=f"WIN-{binding_state[:6].upper()}",
        with_financial_authority=binding_state != "missing",
    )

    async def make_binding_unusable() -> None:
        if binding_state == "missing":
            return
        async with db_sessionmaker() as session:
            binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == assignment.id
                )
            )
            assert binding is not None
            if binding_state == "not_frozen":
                binding.campaign_window_frozen = False
            elif binding_state == "null_end":
                binding.campaign_window_end_at = None
            else:
                binding.campaign_window_end_at = binding.campaign_window_start_at
            await session.commit()

    asyncio.run(make_binding_unusable())

    async def unexpected_downstream_check(*_args, **_kwargs):
        raise AssertionError("trip start reached a downstream evidence or cost check")

    for name in (
        "assert_new_work_authorized",
        "ensure_current_activation_snapshot",
        "ensure_no_active_trip_for_driver_or_vehicle",
        "ensure_current_approved_installation_evidence",
    ):
        monkeypatch.setattr(trips_service, name, unexpected_downstream_check)

    async def side_effect_counts() -> tuple[int, int]:
        async with db_sessionmaker() as session:
            return (
                int(await session.scalar(select(func.count(TripSession.id))) or 0),
                int(
                    await session.scalar(
                        select(func.count(AuditEvent.id)).where(
                            AuditEvent.action == "driver.trip.started"
                        )
                    )
                    or 0
                ),
            )

    before = asyncio.run(side_effect_counts())
    response = start_trip(
        db_client,
        assignment.id,
        email=f"window-{binding_state}-driver@example.com",
    )

    assert response.status_code == http_status.HTTP_409_CONFLICT
    assert response.json()["error"]["code"] == expected_code
    assert asyncio.run(side_effect_counts()) == before


def test_trip_start_fails_closed_without_immutable_activation_snapshot(
    db_client,
    db_sessionmaker,
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)

    async def remove_snapshot() -> None:
        async with db_sessionmaker() as session:
            await session.execute(
                delete(CampaignActivationEvent).where(
                    CampaignActivationEvent.assignment_id == assignment.id,
                    CampaignActivationEvent.event_type == "activated",
                )
            )
            await session.commit()

    asyncio.run(remove_snapshot())
    response = start_trip(db_client, assignment.id)
    assert response.status_code == http_status.HTTP_409_CONFLICT
    assert response.json()["error"]["code"] == "VALID_ACTIVATION_SNAPSHOT_REQUIRED"


def test_trip_start_validates_assignment_campaign_driver_vehicle_and_uniqueness(
    db_client,
    db_sessionmaker,
) -> None:
    _, _, _, profile, vehicle, assignment = create_trip_ready_graph(db_sessionmaker)
    duplicate = start_trip(db_client, assignment.id)
    duplicate_again = start_trip(db_client, assignment.id)

    assert duplicate.status_code == http_status.HTTP_201_CREATED
    assert duplicate_again.status_code == http_status.HTTP_409_CONFLICT
    assert duplicate_again.json()["error"]["code"] == "ACTIVE_TRIP_EXISTS_FOR_DRIVER"

    other_driver = create_test_user(
        db_sessionmaker,
        email="other-start@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    create_test_driver_profile(
        db_sessionmaker,
        user_id=other_driver.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
    )
    other_assignment = start_trip(
        db_client,
        assignment.id,
        email="other-start@example.com",
    )
    assert other_assignment.status_code == http_status.HTTP_404_NOT_FOUND
    assert other_assignment.json()["error"]["code"] == "CAMPAIGN_ASSIGNMENT_NOT_FOUND"
    assert str(assignment.id) not in other_assignment.text

    cases = [
        (
            {"assignment_status": CampaignAssignmentStatus.ACCEPTED},
            "CAMPAIGN_ASSIGNMENT_NOT_ACTIVE",
        ),
        ({"campaign_status": CampaignStatus.PAUSED}, "CAMPAIGN_NOT_ACTIVE"),
        ({"start_at": FUTURE, "end_at": None}, "CAMPAIGN_NOT_STARTED"),
        ({"start_at": None, "end_at": PAST}, "CAMPAIGN_EXPIRED"),
        ({"driver_status": DriverOnboardingStatus.SUSPENDED}, "DRIVER_PROFILE_NOT_ACTIVE"),
        ({"vehicle_status": VehicleStatus.SUSPENDED}, "VEHICLE_NOT_ACTIVE"),
    ]
    for index, (overrides, expected_code) in enumerate(cases):
        _, _, _, _, _, rejected_assignment = create_trip_ready_graph(
            db_sessionmaker,
            admin_email=f"admin-{index}@example.com",
            advertiser_email=f"advertiser-{index}@example.com",
            driver_email=f"driver-{index}@example.com",
            plate_number=f"TRP-{index}",
            **overrides,
        )
        response = start_trip(
            db_client,
            rejected_assignment.id,
            email=f"driver-{index}@example.com",
        )
        assert response.status_code == http_status.HTTP_400_BAD_REQUEST
        assert response.json()["error"]["code"] == expected_code

    create_test_user(
        db_sessionmaker,
        email="no-profile@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    no_profile = start_trip(db_client, assignment.id, email="no-profile@example.com")
    assert no_profile.status_code == http_status.HTTP_404_NOT_FOUND
    assert no_profile.json()["error"]["code"] == "DRIVER_PROFILE_NOT_FOUND"

    update_driver_status(db_sessionmaker, profile.id, DriverOnboardingStatus.ACTIVE)
    update_vehicle_status(db_sessionmaker, vehicle.id, VehicleStatus.ACTIVE)


def test_trip_endpoints_enforce_driver_rbac_and_non_leaking_ownership(
    db_client,
    db_sessionmaker,
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    other_driver = create_test_user(
        db_sessionmaker,
        email="other@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    create_test_driver_profile(
        db_sessionmaker,
        user_id=other_driver.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
    )
    create_test_user(db_sessionmaker, email="admin2@example.com", password=PASSWORD)
    create_test_user(
        db_sessionmaker,
        email="advertiser2@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    role_headers = [
        auth_headers(db_client, "admin2@example.com", PASSWORD),
        auth_headers(db_client, "advertiser2@example.com", PASSWORD),
        None,
    ]
    driver_endpoint_requests = [
        (
            "POST",
            "/api/v1/driver/trips/start",
            {"json": {"assignment_id": str(assignment.id), "metadata": {}}},
        ),
        ("GET", "/api/v1/driver/trips/current", {}),
        ("GET", f"/api/v1/driver/trips/{trip_id}", {}),
        (
            "POST",
            f"/api/v1/driver/trips/{trip_id}/end",
            {"json": {"metadata": {}}},
        ),
        (
            "POST",
            f"/api/v1/driver/trips/{trip_id}/pings",
            {"json": ping_payload()},
        ),
    ]

    other_read = db_client.get(
        f"/api/v1/driver/trips/{trip_id}",
        headers=driver_headers(db_client, "other@example.com"),
    )
    other_end = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers=driver_headers(db_client, "other@example.com"),
        json={"metadata": {}},
    )
    rbac_responses = [
        db_client.request(method, path, headers=headers, **kwargs)
        for method, path, kwargs in driver_endpoint_requests
        for headers in role_headers
    ]

    assert other_read.status_code == http_status.HTTP_404_NOT_FOUND
    assert other_end.status_code == http_status.HTTP_404_NOT_FOUND
    assert {other_read.json()["error"]["code"], other_end.json()["error"]["code"]} == {
        "TRIP_NOT_FOUND"
    }
    assert [response.status_code for response in rbac_responses] == [
        expected
        for _ in driver_endpoint_requests
        for expected in (
            http_status.HTTP_403_FORBIDDEN,
            http_status.HTTP_403_FORBIDDEN,
            http_status.HTTP_401_UNAUTHORIZED,
        )
    ]


def test_driver_can_ingest_idempotent_location_ping_batches(db_client, db_sessionmaker) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    headers = driver_headers(db_client)
    payload = ping_payload()

    create_response = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=headers,
        json=payload,
    )
    duplicate = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=headers,
        json=payload,
    )
    conflict_payload = ping_payload(pings=[ping_payload()["pings"][0] | {"lat": 6.5}])
    conflict = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=headers,
        json=conflict_payload,
    )
    read_response = db_client.get(f"/api/v1/driver/trips/{trip_id}", headers=headers)

    assert create_response.status_code == http_status.HTTP_200_OK
    assert create_response.json()["accepted_count"] == 1
    assert create_response.json()["duplicate"] is False
    assert duplicate.status_code == http_status.HTTP_200_OK
    assert duplicate.json()["batch_id"] == create_response.json()["batch_id"]
    assert duplicate.json()["duplicate"] is True
    assert conflict.status_code == http_status.HTTP_409_CONFLICT
    assert conflict.json()["error"]["code"] == "IDEMPOTENCY_KEY_CONFLICT"
    assert read_response.json()["ping_count"] == 1
    assert read_response.json()["first_ping_at"] is not None
    assert len(fetch_location_ping_batches(db_sessionmaker)) == 1
    assert len(fetch_location_pings(db_sessionmaker)) == 1


@pytest.mark.parametrize(
    ("payload_overrides", "expected_status"),
    [
        ({"pings": []}, http_status.HTTP_422_UNPROCESSABLE_CONTENT),
        ({"metadata": ["bad"]}, http_status.HTTP_422_UNPROCESSABLE_CONTENT),
        (
            {"pings": [ping_payload()["pings"][0] | {"lat": 91}]},
            http_status.HTTP_422_UNPROCESSABLE_CONTENT,
        ),
        (
            {"pings": [ping_payload()["pings"][0] | {"lon": 181}]},
            http_status.HTTP_422_UNPROCESSABLE_CONTENT,
        ),
        (
            {"pings": [ping_payload()["pings"][0] | {"accuracy_m": -1}]},
            http_status.HTTP_422_UNPROCESSABLE_CONTENT,
        ),
        (
            {"pings": [ping_payload()["pings"][0] | {"speed_mps": -1}]},
            http_status.HTTP_422_UNPROCESSABLE_CONTENT,
        ),
        (
            {"pings": [ping_payload()["pings"][0] | {"heading_degrees": 360}]},
            http_status.HTTP_422_UNPROCESSABLE_CONTENT,
        ),
        (
            {"pings": [ping_payload()["pings"][0] | {"altitude_m": 10001}]},
            http_status.HTTP_422_UNPROCESSABLE_CONTENT,
        ),
        (
            {"pings": [ping_payload()["pings"][0] | {"sequence_number": -1}]},
            http_status.HTTP_422_UNPROCESSABLE_CONTENT,
        ),
    ],
)
def test_ping_schema_validation_rejects_invalid_batches(
    db_client,
    db_sessionmaker,
    payload_overrides,
    expected_status,
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    payload = ping_payload(**payload_overrides)

    response = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=driver_headers(db_client),
        json=payload,
    )

    assert response.status_code == expected_status
    assert len(fetch_location_pings(db_sessionmaker)) == 0


def test_ping_service_validation_receipts_wholly_refused_batches(
    db_client, db_sessionmaker, monkeypatch
) -> None:
    from app.api.v1 import trips as trip_api

    recorded = []

    async def record(_settings, attempt):
        recorded.append(attempt.rejected)

    monkeypatch.setattr(trip_api, "record_gps_attempt", record)
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    headers = driver_headers(db_client)
    too_future = datetime.now(UTC) + timedelta(seconds=301)
    too_old = PAST - timedelta(seconds=901)
    cases = [
        (ping_payload(too_future), "INVALID_RECORDED_AT"),
        (ping_payload(too_old), "INVALID_RECORDED_AT"),
        (
            ping_payload(pings=[ping_payload()["pings"][0] | {"accuracy_m": 10001}]),
            "INVALID_ACCURACY",
        ),
        (
            ping_payload(pings=[ping_payload()["pings"][0] | {"speed_mps": 121}]),
            "INVALID_SPEED",
        ),
    ]

    for index, (payload, expected_code) in enumerate(cases):
        # D196: each batch counts towards the End record, so each is stored
        # under its own batch number with nothing accepted.
        payload["idempotency_key"] = f"invalid-{index}"
        payload["batch_sequence"] = index
        response = db_client.post(
            f"/api/v1/driver/trips/{trip_id}/pings",
            headers=headers,
            json=payload,
        )
        assert response.status_code == http_status.HTTP_200_OK
        assert response.json()["accepted_count"] == 0
        assert response.json()["sample_results"][0]["rejection_code"] == expected_code
        assert recorded[-1] is True
        assert len(fetch_location_pings(db_sessionmaker)) == 0

    many_pings = [ping_payload()["pings"][0] | {"sequence_number": number} for number in range(501)]
    too_large = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=headers,
        json=ping_payload(idempotency_key="too-large", pings=many_pings),
    )
    assert too_large.status_code == http_status.HTTP_400_BAD_REQUEST
    assert too_large.json()["error"]["code"] == "LOCATION_PING_BATCH_TOO_LARGE"
    assert len(fetch_location_pings(db_sessionmaker)) == 0


def test_pings_require_active_owned_trip_and_active_assignment(db_client, db_sessionmaker) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    other_driver = create_test_user(
        db_sessionmaker,
        email="other@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    create_test_driver_profile(
        db_sessionmaker,
        user_id=other_driver.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
    )
    trip_id = start_trip(db_client, assignment.id).json()["id"]
    payload = ping_payload(idempotency_key="ended", batch_sequence=0)
    parsed = LocationPingBatchCreate.model_validate(payload)
    descriptor = TripEvidenceManifestEntryCreate(
        batch_sequence=0,
        idempotency_key=parsed.idempotency_key,
        payload_hash_version=2,
        payload_hash=batch_payload_hash(parsed),
        submitted_count=len(parsed.pings),
    )

    other = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=driver_headers(db_client, "other@example.com"),
        json=payload,
    )
    db_client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers=driver_headers(db_client),
        json={
            "metadata": {},
            "evidence_manifest": {
                "version": 2,
                "root_sha256": manifest_root(
                    trip_id=UUID(trip_id), entries=[descriptor], ping_count=1
                ),
                "ping_count": 1,
                "complete": False,
                "entries": [descriptor.model_dump()],
            },
        },
    )
    ended = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=driver_headers(db_client),
        json=payload,
    )

    _, _, _, _, _, second_assignment = create_trip_ready_graph(
        db_sessionmaker,
        admin_email="admin2@example.com",
        advertiser_email="advertiser2@example.com",
        driver_email="driver2@example.com",
        plate_number="XYZ-123",
    )
    second_trip_id = start_trip(
        db_client,
        second_assignment.id,
        email="driver2@example.com",
    ).json()["id"]
    update_assignment_status(
        db_sessionmaker,
        second_assignment.id,
        CampaignAssignmentStatus.CANCELLED,
    )
    inactive_assignment = db_client.post(
        f"/api/v1/driver/trips/{second_trip_id}/pings",
        headers=driver_headers(db_client, "driver2@example.com"),
        json=ping_payload(idempotency_key="inactive-assignment"),
    )

    assert other.status_code == http_status.HTTP_404_NOT_FOUND
    assert other.json()["error"]["code"] == "TRIP_NOT_FOUND"
    # D25: ended recovery accepts only an exact precommitted descriptor.
    assert ended.status_code == http_status.HTTP_200_OK
    assert ended.json()["accepted_count"] == 1
    assert "quarantined" not in ended.json()
    assert inactive_assignment.status_code == http_status.HTTP_400_BAD_REQUEST
    assert inactive_assignment.json()["error"]["code"] == "CAMPAIGN_ASSIGNMENT_NOT_ACTIVE"


def test_trip_end_does_not_deactivate_assignment(db_client, db_sessionmaker) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    trip_id = start_trip(db_client, assignment.id).json()["id"]

    response = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers=driver_headers(db_client),
        json={"metadata": {}},
    )

    assert response.status_code == http_status.HTTP_200_OK

    async def fetch_status() -> str:
        async with db_sessionmaker() as session:
            refreshed = await session.get(CampaignAssignment, assignment.id)
            return refreshed.status

    assert asyncio.run(fetch_status()) == CampaignAssignmentStatus.ACTIVE.value


def test_location_pings_are_stored_as_postgis_points(
    postgis_db_client,
    postgis_db_sessionmaker,
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(postgis_db_sessionmaker)
    trip_id = start_trip(postgis_db_client, assignment.id).json()["id"]
    response = postgis_db_client.post(
        f"/api/v1/driver/trips/{trip_id}/pings",
        headers=driver_headers(postgis_db_client),
        json=ping_payload(),
    )

    async def fetch_point() -> tuple[int, float, float]:
        async with postgis_db_sessionmaker() as session:
            result = await session.execute(
                text("SELECT ST_SRID(geom), ST_X(geom), ST_Y(geom) FROM location_pings LIMIT 1")
            )
            row = result.one()
            return int(row[0]), float(row[1]), float(row[2])

    srid, x_lon, y_lat = asyncio.run(fetch_point())
    assert response.status_code == http_status.HTTP_200_OK
    assert srid == 4326
    assert x_lon == pytest.approx(3.39)
    assert y_lat == pytest.approx(6.45)


def test_postgres_trip_summary_and_batch_count_preserve_replay_and_isolation(
    postgis_db_client,
    postgis_db_sessionmaker,
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(postgis_db_sessionmaker)
    _, _, _, _, _, other_assignment = create_trip_ready_graph(
        postgis_db_sessionmaker,
        admin_email="summary-admin@example.com",
        advertiser_email="summary-advertiser@example.com",
        driver_email="summary-driver@example.com",
        plate_number="SUMMARY-2",
    )
    started = start_trip(postgis_db_client, assignment.id)
    other_started = start_trip(postgis_db_client, other_assignment.id, "summary-driver@example.com")
    assert started.status_code == other_started.status_code == http_status.HTTP_201_CREATED
    trip_id = UUID(started.json()["id"])
    other_trip_id = UUID(other_started.json()["id"])

    async def summary_counts(identifier):
        async with postgis_db_sessionmaker() as session:
            trip = await session.get(TripSession, identifier)
            assert trip is not None
            summary = await trips_service.summarize_trip(session, trip)
            batches = await session.scalar(
                select(func.count(LocationPingBatch.id)).where(
                    LocationPingBatch.trip_session_id == identifier
                )
            )
            return summary.ping_count, summary.first_ping_at, summary.last_ping_at, batches

    assert asyncio.run(summary_counts(trip_id)) == (0, None, None, 0)
    payload = ping_payload()
    first_at = datetime.fromisoformat(payload["pings"][0]["recorded_at"])
    last_at = first_at + timedelta(seconds=1)
    payload["pings"].append(
        payload["pings"][0] | {"recorded_at": last_at.isoformat(), "sequence_number": 2}
    )
    headers = driver_headers(postgis_db_client)
    for replay in (False, True):
        response = postgis_db_client.post(
            f"/api/v1/driver/trips/{trip_id}/pings", headers=headers, json=payload
        )
        assert response.status_code == http_status.HTTP_200_OK
        assert response.json()["duplicate"] is replay
        assert asyncio.run(summary_counts(trip_id)) == (2, first_at, last_at, 1)
        assert asyncio.run(summary_counts(other_trip_id)) == (0, None, None, 0)


def test_driver_records_gps_with_no_legal_collection_reference(
    db_client, db_sessionmaker, settings
):
    _, _, driver, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    assert settings.privacy_legal_approval_reference == ""
    started = start_trip(db_client, assignment.id, driver.email)
    assert started.status_code == 201, started.text
    recorded = db_client.post(
        f"/api/v1/driver/trips/{started.json()['id']}/pings",
        headers=driver_headers(db_client, driver.email),
        json=ping_payload(),
    )
    assert recorded.status_code == 200, recorded.text
    assert recorded.json()["accepted_count"] == 1


@pytest.mark.parametrize(
    ("field", "value", "code"),
    [("speed_mps", 121, "INVALID_SPEED"), ("accuracy_m", 10001, "INVALID_ACCURACY")],
)
def test_ping_rejection_uses_fixed_time_and_independent_invalid_field(settings, field, value, code):
    # The time checks must always pass, so neither a slow runner nor midnight
    # can short-circuit the intended speed/accuracy rejection branch.
    from app.schemas.trips import LocationPingCreate

    now = datetime(2026, 10, 13, 12, tzinfo=UTC)
    trip = TripSession(started_at=now - timedelta(minutes=1), ended_at=None)
    ping = LocationPingCreate.model_validate(
        {
            "recorded_at": now,
            "lat": 6.45,
            "lon": 3.39,
            "sequence_number": 0,
            field: value,
        }
    )
    rejection = trips_service.classify_ping(trip=trip, ping=ping, now=now, settings=settings)
    assert rejection is not None
    assert rejection.code == code
