"""A running campaign that is extended, its drivers' stops, and time passing (D237)."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from uuid import UUID, uuid4

from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_creative,
    create_test_campaign_payout_revision,
    create_test_campaign_zone,
    create_test_vehicle,
)
from design_change_fixtures import API
from design_change_fixtures import World as DesignWorld
from sqlalchemy import select, update
from test_campaign_assignments import PASSWORD, create_postgres_offer
from test_campaign_changes import _preview_and_confirm

from app.core.errors import AppError
from app.models.assignment_extension import AssignmentExtension
from app.models.billing import CampaignFinancialAuthorization, CampaignLiabilityReservation
from app.models.campaign import Campaign, CampaignStatus, CreativeStatus
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverProfile
from app.models.notification import Notification
from app.models.payout import AssignmentRuleBinding
from app.models.vehicle import Vehicle, VehicleStatus
from app.schemas.campaign_assignments import CampaignAssignmentTransition
from app.schemas.campaign_cancellations import CampaignCancellationCreate
from app.seeds.demo_authority import DEMO_WEEKLY_AMOUNT_NAIRA as WEEK
from app.services import assignment_extensions as extensions
from app.services.billing.authority import (
    record_prepaid_cash_authorization,
    reserved_campaign_liability_total,
)
from app.services.campaign_assignments import accept_driver_assignment
from app.services.campaign_cancellations import request_campaign_cancellation
from app.services.campaign_changes import decide_campaign_change
from app.services.payout_eligibility import LAGOS_TZ, lagos_week_start, lagos_week_utc_range


def monday(weeks: int) -> datetime:
    """00:00 in Lagos on the Monday that many weeks after this week's."""
    this_week = lagos_week_start(datetime.now(LAGOS_TZ).date())
    return lagos_week_utc_range(this_week + timedelta(days=7 * weeks))[0]


def when(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None


class World(DesignWorld):
    """A campaign that ends in four pay weeks, this one included, with one accepted job."""

    def __init__(self, client, maker, settings, *, weeks: int = 4, **values):
        super().__init__(client, maker, settings, end_at=monday(weeks), **values)

    # --- the campaign's dates ---------------------------------------------------

    def ask_end(self, end_at: datetime, **more) -> str:
        """The advertiser asks for another end; Operations has not answered yet."""
        _, sent = _preview_and_confirm(
            self.client,
            campaign_id=self.campaign.id,
            headers=self.owner,
            payload={
                "client_request_id": str(uuid4()),
                "end_at": end_at.isoformat(),
                "reason": "More time",
                **more,
            },
        )
        return self.ok(sent, sent.status_code)["id"]

    def approve(self, change_id: str) -> dict:
        url = f"{API}/admin/campaign-change-requests/{change_id}/approve"
        return self.ok(self.client.post(url, headers=self.operations, json={"reason": "Agreed"}))

    def move_end(self, end_at: datetime) -> dict:
        return self.approve(self.ask_end(end_at))

    def approving(self, change_id: str):
        return lambda session: decide_campaign_change(
            session,
            actor_user_id=self.admin.id,
            request_id=UUID(change_id),
            approve=True,
            reason="Agreed",
        )

    def cancelling(self):
        return lambda session: request_campaign_cancellation(
            session,
            actor_user_id=self.admin.id,
            campaign_id=self.campaign.id,
            payload=CampaignCancellationCreate(client_request_id=uuid4(), reason="Agreed"),
            actor_session_version=self.admin.session_version,
        )

    def later(self, passed: timedelta) -> None:
        """That much time passes: every date of the campaign and its jobs moves back."""

        async def shift(session):
            for model, names in (
                (Campaign, ("start_at", "end_at")),
                (AssignmentRuleBinding, ("campaign_window_start_at", "campaign_window_end_at")),
                (
                    AssignmentExtension,
                    ("previous_end_at", "ends_at", "created_at", "stopped_at", "stops_at"),
                ),
            ):
                await session.execute(
                    update(model).values({name: getattr(model, name) - passed for name in names})
                )

        self.run(shift)

    # --- the jobs ---------------------------------------------------------------

    def set_job_end(self, job, end_at: datetime) -> None:
        """The job was accepted with this end."""
        self.run(
            lambda session: session.execute(
                update(AssignmentRuleBinding)
                .where(AssignmentRuleBinding.assignment_id == job.id)
                .values(campaign_window_end_at=end_at)
            )
        )

    def stop(self, job, stops_at: datetime | None, *, headers=None):
        return self.client.post(
            f"{API}/driver/campaign-assignments/{job.id}/stop",
            headers=headers or job.headers,
            json={"stops_at": stops_at.isoformat() if stops_at else None},
        )

    def stopping(self, job, stops_at: datetime | None):
        return lambda session: extensions.stop_driver_job(
            session, user_id=job.driver.id, assignment_id=job.id, stops_at=stops_at
        )

    def ends(self, job) -> datetime | None:
        return when(self.job_view(job)["ends_at"])

    def option(self, job) -> datetime | None:
        """The date the driver may stop on; the campaign must offer one."""
        return when(self.job_view(job)["stop_option"]["stops_at"])

    def staff_view(self, job) -> dict:
        url = f"{API}/admin/campaign-assignments/{job.id}"
        return self.ok(self.client.get(url, headers=self.operations))

    def rows(self, job) -> list[AssignmentExtension]:
        async def read(session):
            rows = select(AssignmentExtension).where(AssignmentExtension.assignment_id == job.id)
            return list(await session.scalars(rows.order_by(AssignmentExtension.previous_end_at)))

        return self.run(read)

    def reservation(self, job) -> CampaignLiabilityReservation:
        return self.run(
            lambda session: session.scalar(
                select(CampaignLiabilityReservation).where(
                    CampaignLiabilityReservation.assignment_id == job.id
                )
            )
        )

    def notices(self, type_key: str) -> list[dict]:
        async def read(session):
            rows = select(Notification.payload).where(Notification.type_key == type_key)
            return list(await session.scalars(rows.order_by(Notification.created_at)))

        return self.run(read)

    def told(self, headers, title: str) -> list[str]:
        """What the person reads under notices with this title."""
        items = self.ok(self.client.get(f"{API}/notifications", headers=headers))["items"]
        return [item["body"] for item in items if title in item["title"]]

    # --- another campaign for the same driver or car ----------------------------

    def rival(
        self,
        job,
        start_at: datetime,
        end_at: datetime,
        *,
        amount: Decimal = WEEK,
        own_car: bool = False,
        accept: bool = True,
    ) -> SimpleNamespace:
        """The driver is offered a job on another campaign, with this car or another one."""

        async def of_job(session):
            row = await session.get(CampaignAssignment, job.id)
            return (
                await session.get(DriverProfile, row.driver_profile_id),
                await session.get(Vehicle, row.vehicle_id),
            )

        profile, vehicle = self.run(of_job)
        if own_car:
            vehicle = create_test_vehicle(
                self.maker,
                driver_profile_id=profile.id,
                plate_number=f"R{uuid4().hex[:8].upper()}",
                vehicle_status=VehicleStatus.ACTIVE,
            )
        campaign = create_test_campaign(
            self.maker,
            organization_id=self.campaign.organization_id,
            created_by_user_id=self.owner_id,
            name=f"Rival {uuid4().hex[:6]}",
            campaign_status=CampaignStatus.APPROVED,
            start_at=start_at,
            end_at=end_at,
        )
        creative = create_test_campaign_creative(
            self.maker, campaign_id=campaign.id, creative_status=CreativeStatus.APPROVED
        )
        campaign.campaign_metadata["_test_creative_id"] = str(creative.id)
        create_test_campaign_payout_revision(
            self.maker,
            campaign_id=campaign.id,
            created_by_user_id=self.admin.id,
            weekly_amount_naira=amount,
            effective_from=datetime(2020, 1, 1, tzinfo=UTC),
        )
        create_test_campaign_zone(
            self.maker, campaign_id=campaign.id, created_by_user_id=self.admin.id
        )
        offered = SimpleNamespace(
            campaign=campaign,
            driver=job.driver,
            headers=auth_headers(self.client, job.driver.email, PASSWORD),
            id=create_postgres_offer(
                self.maker, self.settings, self.admin, campaign, profile, vehicle
            ),
        )
        if accept:
            self.accept_job(offered)
        return offered

    def accepting(self, offered):
        return lambda session: accept_driver_assignment(
            session,
            user_id=offered.driver.id,
            assignment_id=offered.id,
            payload=CampaignAssignmentTransition(),
            settings=self.settings,
        )

    # --- driver pay -------------------------------------------------------------

    def held(self) -> Decimal:
        return self.run(
            lambda session: reserved_campaign_liability_total(session, campaign_id=self.campaign.id)
        )

    def leave_driver_pay(self, amount: Decimal) -> None:
        """Approved driver pay leaves exactly this much after what the jobs hold."""
        limit = self.held() + amount
        self.run(
            lambda session: session.execute(
                update(CampaignFinancialAuthorization)
                .where(CampaignFinancialAuthorization.campaign_id == self.campaign.id)
                .values(max_driver_liability=limit)
            )
        )

    def raising_driver_pay(self, limit: str):
        return lambda session: record_prepaid_cash_authorization(
            session,
            campaign_id=self.campaign.id,
            actor_user_id=self.admin.id,
            max_driver_liability=limit,
            reason="More driver pay",
        )


def together(world, first, second, *, head_start: float = 0.4) -> list[str]:
    """Two pieces of work at once, each in its own session. The first is done but not yet
    saved when the second begins, so only a lock can make the second wait for it."""

    async def one(work, *, wait: float, hold: float) -> str:
        await asyncio.sleep(wait)
        async with world.maker() as session:
            try:
                await work(session)
                await asyncio.sleep(hold)
                await session.commit()
            except AppError as refusal:
                await session.rollback()
                return refusal.code
            return "done"

    async def go():
        return list(
            await asyncio.gather(
                one(first, wait=0, hold=2 * head_start), one(second, wait=head_start, hold=0)
            )
        )

    return asyncio.run(go())


__all__ = ["API", "WEEK", "World", "monday", "together", "when"]
