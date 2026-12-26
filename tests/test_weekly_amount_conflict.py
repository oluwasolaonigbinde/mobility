"""One driver never holds jobs paying two weekly amounts in one pay week (D230):
refused at the offer, its acceptance and the job's start, by one rule."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from conftest import (
    create_test_campaign,
    create_test_campaign_creative,
    create_test_campaign_payout_revision,
    create_test_campaign_zone,
    create_test_trip_session,
    create_test_vehicle,
)
from database_guards import lift_guards
from sqlalchemy import select, update
from test_campaign_assignments import create_assignment_ready_graph, create_postgres_offer

from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.campaign import Campaign, CampaignStatus, CreativeStatus
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.payout import AssignmentRuleBinding
from app.models.vehicle import VehicleStatus
from app.schemas.campaign_assignments import CampaignAssignmentTransition
from app.seeds.demo_authority import DEMO_WEEKLY_AMOUNT_NAIRA
from app.services import campaign_assignments as assignments
from app.services.payout_eligibility import LAGOS_TZ, lagos_week_start, lagos_week_utc_range

OTHER_AMOUNT = DEMO_WEEKLY_AMOUNT_NAIRA + Decimal("0.01")
THIS_WEEK, NEXT_WEEK = lagos_week_utc_range(lagos_week_start(datetime.now(LAGOS_TZ).date()))
CONFLICT = "DRIVER_WEEKLY_AMOUNT_CONFLICT"


class Driver:
    """One driver, offered jobs on several campaigns, each on its own car."""

    def __init__(self, db, settings) -> None:
        self.db, self.settings = db, settings
        self.admin, _, self.user, self.profile, _ = create_assignment_ready_graph(db)

    def campaign(self, amount, *, start_at=THIS_WEEK, end_at=NEXT_WEEK) -> Campaign:
        campaign = create_test_campaign(
            self.db,
            created_by_user_id=self.admin.id,
            organization_id=self._organization_id(),
            name=f"Conflict {uuid4().hex[:8]}",
            campaign_status=CampaignStatus.APPROVED,
            start_at=start_at,
            end_at=end_at,
        )
        creative = create_test_campaign_creative(
            self.db, campaign_id=campaign.id, creative_status=CreativeStatus.APPROVED
        )
        campaign.campaign_metadata["_test_creative_id"] = str(creative.id)
        create_test_campaign_payout_revision(
            self.db,
            campaign_id=campaign.id,
            created_by_user_id=self.admin.id,
            weekly_amount_naira=amount,
            effective_from=datetime(2020, 1, 1, tzinfo=UTC),
        )
        create_test_campaign_zone(
            self.db, campaign_id=campaign.id, created_by_user_id=self.admin.id
        )
        return campaign

    def _organization_id(self) -> UUID:
        async def read():
            async with self.db() as session:
                return await session.scalar(select(Campaign.organization_id).limit(1))

        return asyncio.run(read())

    def offer(self, campaign) -> UUID:
        vehicle = create_test_vehicle(
            self.db,
            driver_profile_id=self.profile.id,
            plate_number=f"C{uuid4().hex[:8].upper()}",
            vehicle_status=VehicleStatus.ACTIVE,
        )
        return create_postgres_offer(
            self.db, self.settings, self.admin, campaign, self.profile, vehicle
        )

    async def accept(self, assignment_id) -> str:
        async with self.db() as session:
            try:
                await assignments.accept_driver_assignment(
                    session,
                    user_id=self.user.id,
                    assignment_id=assignment_id,
                    payload=CampaignAssignmentTransition(),
                    settings=self.settings,
                )
            except AppError as exc:
                return exc.code
            await session.commit()
            return "accepted"

    def start(self, assignment_id) -> str:
        """The start's own checks, up to the first refusal."""

        async def run():
            async with self.db() as session:
                try:
                    await assignments.activate_admin_assignment(
                        session,
                        admin_user_id=self.admin.id,
                        assignment_id=assignment_id,
                        payload=CampaignAssignmentTransition(),
                        capability=Capability.ASSIGNMENTS_MANAGE,
                        settings=self.settings,
                    )
                except AppError as exc:
                    return exc.code

        return asyncio.run(run())

    def change(self, statement) -> None:
        async def run():
            async with self.db() as session:
                await lift_guards(session, statement.table)
                await session.execute(statement)
                await session.commit()

        asyncio.run(run())


@pytest.fixture
def driver(postgis_db_sessionmaker, settings) -> Driver:
    return Driver(postgis_db_sessionmaker, settings)


def test_an_offer_with_another_amount_in_the_same_week_is_refused(driver) -> None:
    first = driver.offer(driver.campaign(DEMO_WEEKLY_AMOUNT_NAIRA))
    different = driver.campaign(OTHER_AMOUNT, end_at=NEXT_WEEK + timedelta(days=30))
    # An offer nobody accepted holds nothing back.
    driver.offer(driver.campaign(OTHER_AMOUNT))
    assert asyncio.run(driver.accept(first)) == "accepted"
    with pytest.raises(AppError) as refused:
        driver.offer(different)
    assert refused.value.code == CONFLICT
    assert refused.value.message == (
        "This driver's other job pays a different weekly amount. "
        "Offer again when that job has ended."
    )
    # The same amount is fine, and so is another amount from the Monday after.
    driver.offer(driver.campaign(DEMO_WEEKLY_AMOUNT_NAIRA))
    driver.offer(
        driver.campaign(OTHER_AMOUNT, start_at=NEXT_WEEK, end_at=NEXT_WEEK + timedelta(days=30))
    )


def test_a_finished_job_holds_its_week_only_when_it_has_a_trip_there(driver) -> None:
    first = driver.offer(driver.campaign(DEMO_WEEKLY_AMOUNT_NAIRA))
    assert asyncio.run(driver.accept(first)) == "accepted"
    driver.change(
        update(CampaignAssignment)
        .where(CampaignAssignment.id == first)
        .values(status=CampaignAssignmentStatus.CANCELLED.value, cancelled_at=datetime.now(UTC))
    )
    different = driver.campaign(OTHER_AMOUNT)
    driver.offer(different)

    async def job():
        async with driver.db() as session:
            return await session.get(CampaignAssignment, first)

    cancelled = asyncio.run(job())
    create_test_trip_session(
        driver.db,
        assignment_id=first,
        campaign_id=cancelled.campaign_id,
        driver_profile_id=driver.profile.id,
        vehicle_id=cancelled.vehicle_id,
        started_by_user_id=driver.user.id,
        started_at=THIS_WEEK,
        ended_at=THIS_WEEK + timedelta(seconds=1),
    )
    with pytest.raises(AppError) as refused:
        driver.offer(driver.campaign(OTHER_AMOUNT))
    assert refused.value.code == CONFLICT


def test_two_acceptances_at_once_cannot_both_pass(driver) -> None:
    offers = [
        driver.offer(driver.campaign(amount)) for amount in (DEMO_WEEKLY_AMOUNT_NAIRA, OTHER_AMOUNT)
    ]

    async def both():
        return await asyncio.wait_for(
            asyncio.gather(*(driver.accept(offer) for offer in offers)), timeout=30
        )

    assert sorted(asyncio.run(both())) == [CONFLICT, "accepted"]


def test_a_start_checks_the_amounts_again(driver, monkeypatch) -> None:
    async def approved(*args, **kwargs) -> None:
        return None

    monkeypatch.setattr(assignments, "ensure_campaign_review_approved", approved)
    offers = [driver.offer(driver.campaign(DEMO_WEEKLY_AMOUNT_NAIRA)) for _ in range(2)]
    assert [asyncio.run(driver.accept(offer)) for offer in offers] == ["accepted"] * 2
    assert driver.start(offers[0]) not in {None, CONFLICT}  # Stops later, at the money gates.
    driver.change(
        update(AssignmentRuleBinding)
        .where(AssignmentRuleBinding.assignment_id == offers[1])
        .values(weekly_amount_naira=OTHER_AMOUNT)
    )
    assert driver.start(offers[0]) == CONFLICT
