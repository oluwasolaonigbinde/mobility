import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from conftest import (
    create_test_campaign_creative,
    create_test_campaign_zone,
    create_test_driver_profile,
    create_test_installation_evidence,
    create_test_user,
    create_test_vehicle,
    fetch_user_by_email,
)
from database_guards import lift_guards
from payout_fixtures import create_payout_revision
from sqlalchemy import func, select, update
from test_campaign_assignments import create_postgres_offer
from test_trips import PASSWORD, create_trip_ready_graph

import app.services.campaign_assignments as assignments_service
import app.services.campaign_changes as changes_service
import app.services.trips as trips_service
from app.core.errors import AppError
from app.models.campaign import Campaign, CreativeStatus
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.driver import DriverOnboardingStatus
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.models.payout import AssignmentRuleBinding, CampaignPayoutRuleRevision
from app.models.trip import TripSession
from app.models.user import UserRole
from app.models.vehicle import VehicleStatus
from app.schemas.campaign_assignments import CampaignAssignmentTransition
from app.schemas.campaign_changes import CampaignChangeCreate, CampaignChangePreviewCreate
from app.schemas.trips import TripStartRequest
from app.services.billing.authority import reserve_assignment_liability
from app.services.payout_eligibility import LAGOS_TZ, lagos_week_start, lagos_week_utc_range
from app.services.payout_rule_serialization import database_clock
from app.services.trips import start_driver_trip


@pytest.mark.parametrize("offset_microseconds", [-1, 0, 1])
def test_frozen_start_survives_earlier_mutable_campaign_start(
    postgis_db_sessionmaker, settings, monkeypatch, offset_microseconds
) -> None:
    frozen_start = datetime.now(UTC) + timedelta(minutes=5)
    _, campaign, driver, _, _, assignment = create_trip_ready_graph(
        postgis_db_sessionmaker,
        start_at=frozen_start,
        end_at=frozen_start + timedelta(days=1),
        eligibility_settings=settings,
    )
    checked_at = frozen_start + timedelta(microseconds=offset_microseconds)

    async def clock(_session):
        return checked_at

    monkeypatch.setattr(trips_service, "database_clock", clock)

    async def exercise():
        async with postgis_db_sessionmaker() as session:
            current_campaign = await session.get(Campaign, campaign.id)
            current_campaign.start_at = frozen_start - timedelta(days=1)
            await session.commit()
        async with postgis_db_sessionmaker() as session:
            payload = TripStartRequest(assignment_id=assignment.id, evidence_protocol_version=2)
            if offset_microseconds < 0:
                with pytest.raises(AppError) as error:
                    await start_driver_trip(
                        session, user_id=driver.id, payload=payload, settings=settings
                    )
                assert error.value.code == "ASSIGNMENT_PAYOUT_WINDOW_NOT_STARTED"
                assert error.value.status_code == 409
                assert await session.scalar(select(func.count()).select_from(TripSession)) == 0
            else:
                trip = await start_driver_trip(
                    session, user_id=driver.id, payload=payload, settings=settings
                )
                assert trip.started_at == checked_at
                assert trip.status == "active"
            binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == assignment.id
                )
            )
            assert binding.campaign_window_start_at == frozen_start

    asyncio.run(exercise())


def keep_photos_approved(db, until) -> None:
    """On a Monday the job ends more than the photos' seven days from now."""

    async def run() -> None:
        async with db() as session:
            await lift_guards(session, InstallationEvidenceSubmission)
            await session.execute(
                update(InstallationEvidenceSubmission).values(approved_until=until)
            )
            await session.commit()

    asyncio.run(run())


def test_campaign_extension_and_trip_start_serialize_on_frozen_assignment_window(
    postgis_db_sessionmaker,
    settings,
    monkeypatch,
) -> None:
    # Two days more stay inside the pay week the job ends in, so no pay is asked for.
    _, next_monday = lagos_week_utc_range(lagos_week_start(datetime.now(LAGOS_TZ).date()))
    frozen_end = next_monday + timedelta(hours=12)
    admin, campaign, old_driver, _, _, old_assignment = create_trip_ready_graph(
        postgis_db_sessionmaker,
        end_at=frozen_end,
        admin_email="r31-admin@example.com",
        advertiser_email="r31-advertiser@example.com",
        driver_email="r31-old-driver@example.com",
        plate_number="R31-OLD",
    )
    keep_photos_approved(postgis_db_sessionmaker, frozen_end + timedelta(days=1))
    advertiser = fetch_user_by_email(
        postgis_db_sessionmaker,
        "r31-advertiser@example.com",
    )
    assert advertiser is not None

    creative = create_test_campaign_creative(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        creative_status=CreativeStatus.APPROVED,
    )
    create_test_campaign_zone(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        created_by_user_id=admin.id,
    )

    async def prepare_fresh_offer_authority() -> UUID:
        async with postgis_db_sessionmaker() as session:
            old_binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == old_assignment.id
                )
            )
            assert old_binding is not None
            old_revision = await session.get(
                CampaignPayoutRuleRevision,
                old_binding.revision_id,
            )
            assert old_revision is not None
            current_campaign = await session.get(Campaign, campaign.id)
            assert current_campaign is not None
            current_campaign.campaign_metadata = {
                **(current_campaign.campaign_metadata or {}),
                "_test_creative_id": str(creative.id),
            }
            await session.commit()
            return old_revision.payout_rule_id

    payout_rule_id = asyncio.run(prepare_fresh_offer_authority())
    campaign.campaign_metadata = {
        **(campaign.campaign_metadata or {}),
        "_test_creative_id": str(creative.id),
    }
    create_payout_revision(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        rule_id=payout_rule_id,
        admin_id=admin.id,
        number=2,
        effective_from=datetime.now(UTC) - timedelta(seconds=1),
        weekly_amount_naira="1.00",
    )

    requested_end = frozen_end + timedelta(days=2)

    async def request_extension() -> UUID:
        async with postgis_db_sessionmaker() as session:
            proposal = {
                "end_at": requested_end,
                "reason": "Extend funded campaign work by two days",
            }
            preview = await changes_service.preview_campaign_change(
                session,
                actor_user_id=advertiser.id,
                campaign_id=campaign.id,
                payload=CampaignChangePreviewCreate(**proposal),
            )
            request = await changes_service.request_campaign_change(
                session,
                actor_user_id=advertiser.id,
                campaign_id=campaign.id,
                payload=CampaignChangeCreate(
                    client_request_id=uuid4(),
                    source_sha256=preview.source_sha256,
                    preview_sha256=preview.preview_sha256,
                    **proposal,
                ),
            )
            await session.commit()
            return request.id

    request_id = asyncio.run(request_extension())

    async def extension_clock(_session):
        return frozen_end - timedelta(seconds=1)

    async def trip_clock(_session):
        return frozen_end + timedelta(seconds=1)

    monkeypatch.setattr(changes_service, "database_clock", extension_clock)
    monkeypatch.setattr(trips_service, "database_clock", trip_clock)

    extension_has_lock = asyncio.Event()
    release_extension = asyncio.Event()
    acquire_campaign_terms_lock = changes_service.acquire_campaign_terms_lock

    async def pause_extension_with_real_lock(session, campaign_id) -> None:
        await acquire_campaign_terms_lock(session, campaign_id)
        extension_has_lock.set()
        await release_extension.wait()

    monkeypatch.setattr(
        changes_service,
        "acquire_campaign_terms_lock",
        pause_extension_with_real_lock,
    )

    async def approve_extension() -> None:
        async with postgis_db_sessionmaker() as session:
            request = await changes_service.decide_campaign_change(
                session,
                actor_user_id=admin.id,
                request_id=request_id,
                approve=True,
                reason="Approve funded two-day campaign extension",
            )
            assert request.status == "applied"
            await session.commit()

    async def start_old_assignment() -> datetime:
        async with postgis_db_sessionmaker() as session:
            trip = await start_driver_trip(
                session,
                user_id=old_driver.id,
                payload=TripStartRequest(
                    assignment_id=old_assignment.id,
                    evidence_protocol_version=2,
                ),
                settings=settings,
            )
            started_at = trip.started_at
            await session.rollback()
            return started_at

    async def force_overlap() -> tuple[datetime, bool]:
        extension_task = asyncio.create_task(approve_extension())
        await asyncio.wait_for(extension_has_lock.wait(), timeout=5)
        start_task = asyncio.create_task(start_old_assignment())
        await asyncio.sleep(0.1)
        serialized = not start_task.done()
        release_extension.set()
        started_at, _ = await asyncio.wait_for(
            asyncio.gather(start_task, extension_task),
            timeout=10,
        )
        return started_at, serialized

    started_at, serialized = asyncio.run(force_overlap())
    assert serialized is True
    # Its accepted end has passed, but the extension it waited for carried the job on.
    assert started_at == frozen_end + timedelta(seconds=1)

    async def extension_state() -> tuple[datetime, datetime, int]:
        async with postgis_db_sessionmaker() as session:
            current_campaign = await session.get(Campaign, campaign.id)
            old_binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == old_assignment.id
                )
            )
            assert current_campaign is not None
            assert old_binding is not None
            binding_count = len(
                list(
                    await session.scalars(
                        select(AssignmentRuleBinding).where(
                            AssignmentRuleBinding.assignment_id == old_assignment.id
                        )
                    )
                )
            )
            return (
                current_campaign.end_at,
                old_binding.campaign_window_end_at,
                binding_count,
            )

    campaign_end, old_binding_end, old_binding_count = asyncio.run(extension_state())
    assert campaign_end == requested_end
    assert old_binding_end == frozen_end
    assert old_binding_count == 1

    fresh_driver = create_test_user(
        postgis_db_sessionmaker,
        email="r31-fresh-driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    fresh_profile = create_test_driver_profile(
        postgis_db_sessionmaker,
        user_id=fresh_driver.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
    )
    fresh_vehicle = create_test_vehicle(
        postgis_db_sessionmaker,
        driver_profile_id=fresh_profile.id,
        plate_number="R31-NEW",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    fresh_assignment_id = create_postgres_offer(
        postgis_db_sessionmaker,
        settings,
        admin,
        campaign,
        fresh_profile,
        fresh_vehicle,
    )

    async def accept_and_activate_fresh_assignment() -> AssignmentRuleBinding:
        async with postgis_db_sessionmaker() as session:
            await assignments_service.accept_driver_assignment(
                session,
                user_id=fresh_driver.id,
                assignment_id=fresh_assignment_id,
                payload=CampaignAssignmentTransition(metadata={}),
                settings=settings,
            )
            assignment = await session.get(CampaignAssignment, fresh_assignment_id)
            assert assignment is not None
            assignment.status = CampaignAssignmentStatus.ACTIVE.value
            assignment.activated_at = await database_clock(session)
            await session.commit()
            binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == fresh_assignment_id
                )
            )
            assert binding is not None
            return binding

    fresh_binding = asyncio.run(accept_and_activate_fresh_assignment())
    create_test_installation_evidence(
        postgis_db_sessionmaker,
        assignment_id=fresh_assignment_id,
        reviewed_by_user_id=admin.id,
    )
    keep_photos_approved(postgis_db_sessionmaker, frozen_end + timedelta(days=1))

    async def reserve_and_start_fresh_assignment():
        async with postgis_db_sessionmaker() as session:
            await reserve_assignment_liability(
                session,
                assignment_id=fresh_assignment_id,
                actor_user_id=admin.id,
            )
            await session.commit()
        async with postgis_db_sessionmaker() as session:
            trip = await start_driver_trip(
                session,
                user_id=fresh_driver.id,
                payload=TripStartRequest(
                    assignment_id=fresh_assignment_id,
                    evidence_protocol_version=2,
                ),
                settings=settings,
            )
            await session.commit()
            return trip

    fresh_trip = asyncio.run(reserve_and_start_fresh_assignment())
    assert fresh_binding.campaign_window_frozen is True
    assert fresh_binding.campaign_window_end_at == requested_end
    assert fresh_binding.formula_version == "payout_v5"
    assert Decimal(fresh_binding.weekly_amount_naira) > 0
    assert fresh_trip.started_at < requested_end
