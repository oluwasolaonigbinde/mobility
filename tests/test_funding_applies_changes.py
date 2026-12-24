"""REQ-346 round 3 A5: recording funding applies the changes waiting for it,
oldest first, each checked again as things are now: the liability is worked
out from the jobs as they are (a job accepted after the request counts), a
finished campaign's change is rejected, and a stale change is rejected
without stopping a later one that fits."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

from conftest import (
    create_test_campaign_assignment,
    create_test_campaign_payout_revision,
    create_test_driver_profile,
    create_test_user,
    create_test_vehicle,
)
from test_campaign_changes import _service_confirmation_payload as confirmation
from test_campaign_changes import change_graph

from app.models.billing import AcceptanceMethod, PaymentClass, QuoteRequestSource
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignmentStatus
from app.models.campaign_change import CampaignChangeRequest
from app.models.driver import DriverOnboardingStatus
from app.models.payout import AssignmentRuleBinding
from app.models.user import UserRole
from app.models.vehicle import VehicleStatus
from app.services import campaign_changes
from app.services.billing.authority import (
    funding_change_outcome,
    record_approved_credit_authorization,
)
from app.services.billing.quotes import (
    accept_quotation_revision,
    record_quotation_revision,
    request_custom_quote,
)
from app.services.campaign_changes import (
    FUNDING_STALE_REASON,
    decide_campaign_change,
    request_campaign_change,
)

WEEKLY_AMOUNT = Decimal("12000.00")


class World:
    def __init__(self, maker, suffix):
        self.maker = maker
        self.admin, self.advertiser, self.campaign = change_graph(maker, suffix)
        self.revision = create_test_campaign_payout_revision(
            maker, campaign_id=self.campaign.id, created_by_user_id=self.admin.id
        )
        self.jobs = 0
        self.credit_revision = 0

    def add_job(self):
        """A driver accepts a job on the campaign (with its pay binding)."""
        self.jobs += 1
        tag = f"{self.campaign.id.hex[:6]}-{self.jobs}"
        driver = create_test_user(
            self.maker, email=f"funding-change-driver-{tag}@example.com", role=UserRole.DRIVER
        )
        profile = create_test_driver_profile(
            self.maker, user_id=driver.id, onboarding_status=DriverOnboardingStatus.ACTIVE
        )
        vehicle = create_test_vehicle(
            self.maker,
            driver_profile_id=profile.id,
            plate_number=f"FCH-{self.jobs}{uuid4().hex[:4]}",
            vehicle_status=VehicleStatus.ACTIVE,
        )
        assignment = create_test_campaign_assignment(
            self.maker,
            campaign_id=self.campaign.id,
            driver_profile_id=profile.id,
            vehicle_id=vehicle.id,
            assigned_by_user_id=self.admin.id,
            assignment_status=CampaignAssignmentStatus.ACCEPTED,
            accepted_at=datetime.now(UTC),
        )

        async def bind():
            async with self.maker() as session:
                session.add(
                    AssignmentRuleBinding(
                        assignment_id=assignment.id,
                        revision_id=self.revision.id,
                        weekly_amount_naira=str(WEEKLY_AMOUNT),
                        currency="NGN",
                        eligibility_params={},
                        resolved_eligibility_params={},
                        formula_version="payout_v5",
                        premium_zone_ids=[],
                        premium_zone_geometry_hash="0" * 64,
                        premium_zone_geometry_wkts=[],
                        exclusion_zone_ids=[],
                        exclusion_zone_geometry_hash="0" * 64,
                        exclusion_zone_geometry_wkts=[],
                        stationary_policy_marker="ext-rm2-fail-closed",
                        campaign_window_start_at=self.campaign.start_at,
                        campaign_window_end_at=self.campaign.end_at,
                        campaign_window_frozen=True,
                    )
                )
                await session.commit()

        asyncio.run(bind())

    def accept_terms(self):
        async def accept():
            async with self.maker() as session:
                quote = await request_custom_quote(
                    session,
                    campaign_id=self.campaign.id,
                    actor_user_id=self.advertiser.id,
                    source=QuoteRequestSource.IN_PLATFORM,
                    request_details={"synthetic_test": True},
                )
                revision = await record_quotation_revision(
                    session,
                    quote_request_id=quote.id,
                    actor_user_id=self.admin.id,
                    quote_reference=f"FUND-CHANGE-{uuid4().hex[:6]}",
                    currency="NGN",
                    line_items=[
                        {
                            "code": "TEST",
                            "description": "Synthetic",
                            "kind": "media",
                            "amount": "100000.00",
                        }
                    ],
                    production_scope={"vehicle_count": 1},
                    payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT,
                    payment_terms={"synthetic_test": True},
                    tax_rate="0",
                )
                await accept_quotation_revision(
                    session,
                    quotation_revision_id=revision.id,
                    actor_user_id=self.advertiser.id,
                    acceptance_method=AcceptanceMethod.IN_PLATFORM,
                )
                await session.commit()

        asyncio.run(accept())

    def fund(self, amount: str):
        """Record credit funding; returns (applied, rejected) change ids."""
        self.credit_revision += 1

        async def record():
            async with self.maker() as session:
                authorization = await record_approved_credit_authorization(
                    session,
                    campaign_id=self.campaign.id,
                    actor_user_id=self.admin.id,
                    credit_limit=amount,
                    max_driver_liability=amount,
                    due_at=datetime.now(UTC) + timedelta(days=30),
                    credit_terms={"synthetic_test": True, "revision": self.credit_revision},
                    reason="Synthetic funding",
                )
                outcome = funding_change_outcome(session, authorization)
                await session.commit()
                return outcome

        return asyncio.run(record())

    def waiting_change(self, *, extra_weeks: int):
        """The advertiser asks for more weeks; Operations approves; it waits for
        funding."""

        async def create():
            async with self.maker() as session:
                current = await session.get(Campaign, self.campaign.id)
                payload = await confirmation(
                    session,
                    advertiser_id=self.advertiser.id,
                    campaign_id=self.campaign.id,
                    client_request_id=uuid4(),
                    end_at=current.end_at + timedelta(weeks=extra_weeks),
                    reason="More weeks please",
                )
                request = await request_campaign_change(
                    session,
                    actor_user_id=self.advertiser.id,
                    campaign_id=self.campaign.id,
                    payload=payload,
                )
                await session.commit()
                decided = await decide_campaign_change(
                    session,
                    actor_user_id=self.admin.id,
                    request_id=request.id,
                    approve=True,
                    reason="Approved; waits for funding",
                )
                await session.commit()
                assert decided.status == "pending_funding"
                return request.id

        return asyncio.run(create())

    def change(self, request_id):
        async def read():
            async with self.maker() as session:
                return await session.get(CampaignChangeRequest, request_id)

        return asyncio.run(read())


def test_a_job_accepted_after_the_request_counts_when_funding_arrives(db_sessionmaker):
    world = World(db_sessionmaker, "a5-later-job")
    world.add_job()
    world.accept_terms()
    world.fund("10000.00")
    change_id = world.waiting_change(extra_weeks=1)
    assert world.change(change_id).requested_liability_amount == WEEKLY_AMOUNT
    world.add_job()  # accepted after the request: one more week each for two cars
    # Enough for the request as it was asked, not for the jobs as they are now.
    assert world.fund("20000.00") == ([], [])
    waiting = world.change(change_id)
    assert waiting.status == "pending_funding"
    assert waiting.requested_liability_amount == 2 * WEEKLY_AMOUNT
    assert world.fund("30000.00") == ([change_id], [])
    assert world.change(change_id).status == "applied"


def test_a_finished_campaigns_waiting_change_is_rejected_when_funded(db_sessionmaker, monkeypatch):
    world = World(db_sessionmaker, "a5-finished")
    world.add_job()
    world.accept_terms()
    world.fund("10000.00")
    change_id = world.waiting_change(extra_weeks=1)
    end_at = world.campaign.end_at

    async def after_the_end(_session):
        return end_at + timedelta(hours=1)

    monkeypatch.setattr(campaign_changes, "database_clock", after_the_end)
    assert world.fund("50000.00") == ([], [change_id])
    rejected = world.change(change_id)
    assert rejected.status == "rejected"
    assert rejected.review_reason == FUNDING_STALE_REASON


def test_a_stale_unaffordable_change_is_rejected_and_a_later_one_that_fits_applies(
    db_sessionmaker,
):
    world = World(db_sessionmaker, "a5-stale-then-fits")
    world.add_job()
    world.accept_terms()
    world.fund("10000.00")
    stale_id = world.waiting_change(extra_weeks=2)  # 24,000: more than the funding below

    async def other_change():
        async with db_sessionmaker() as session:
            (await session.get(Campaign, world.campaign.id)).budget_amount = Decimal("1100.00")
            await session.commit()

    asyncio.run(other_change())
    fits_id = world.waiting_change(extra_weeks=1)  # 12,000, asked after the change
    assert world.fund("15000.00") == ([fits_id], [stale_id])
    assert world.change(stale_id).status == "rejected"
    assert world.change(stale_id).review_reason == FUNDING_STALE_REASON
    assert world.change(fits_id).status == "applied"


def test_a_change_still_right_but_not_covered_blocks_a_cheaper_later_one(db_sessionmaker):
    """B4: changes apply oldest first and stop at the first that is still
    right but does not fit; a cheaper change asked after it keeps waiting."""
    world = World(db_sessionmaker, "b4-blocks")
    world.add_job()
    world.accept_terms()
    world.fund("10000.00")
    first_id = world.waiting_change(extra_weeks=2)  # 24,000
    second_id = world.waiting_change(extra_weeks=1)  # 12,000: would fit on its own
    assert world.fund("15000.00") == ([], [])
    assert (world.change(first_id).status, world.change(second_id).status) == (
        "pending_funding",
        "pending_funding",
    )


def test_more_time_inside_the_last_week_holds_nothing_more(db_sessionmaker):
    world = World(db_sessionmaker, "same-week")
    world.add_job()
    world.add_job()
    monday = datetime(2030, 1, 6, 23, 0, tzinfo=UTC)  # Monday 7 January, 00:00 in Lagos

    async def extra(proposed_end_at):
        async with db_sessionmaker() as session:
            campaign = await session.get(Campaign, world.campaign.id)
            campaign.end_at = monday - timedelta(days=5)
            return await campaign_changes._additional_window_liability(
                session,
                campaign=campaign,
                proposed_start_at=None,
                proposed_end_at=proposed_end_at,
                lock_bindings=False,
            )

    assert asyncio.run(extra(monday - timedelta(days=1))) == 0
    assert asyncio.run(extra(monday)) == 0
    assert asyncio.run(extra(monday + timedelta(seconds=1))) == 2 * WEEKLY_AMOUNT
    assert asyncio.run(extra(monday + timedelta(days=7, seconds=1))) == 4 * WEEKLY_AMOUNT
