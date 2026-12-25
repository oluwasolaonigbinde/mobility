"""REQ-410 (D234): a free car painting for every 12 completed campaigns."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from conftest import (
    auth_headers,
    create_test_driver_profile,
    create_test_organization,
    create_test_user,
    create_test_vehicle,
    fetch_audit_events,
)
from sqlalchemy import func, select, update

from app.core.errors import AppError
from app.jobs.driver_paintings import sweep_earned_paintings
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver_painting import DriverPainting
from app.models.notification import Notification, NotificationType
from app.models.user import UserRole, UserStatus
from app.services.driver_paintings import record_painting

PASSWORD = "long-secure-password"
LONG_AGO = datetime(2026, 1, 5, tzinfo=UTC)
TODAY = datetime.now(ZoneInfo("Africa/Lagos")).date()


def _staff(maker, name: str, department: str):
    return create_test_user(
        maker,
        email=f"paint-{name}@example.com",
        password=PASSWORD,
        staff_departments=[department],
    )


@pytest.fixture
def world(db_client, db_sessionmaker):
    maker = db_sessionmaker
    operations = _staff(maker, "ops", "operations")
    driver = create_test_user(
        maker, email="paint-driver@example.com", password=PASSWORD, role=UserRole.DRIVER
    )
    profile = create_test_driver_profile(maker, user_id=driver.id)
    return SimpleNamespace(
        client=db_client,
        maker=maker,
        operations=operations,
        ops=auth_headers(db_client, operations.email, PASSWORD),
        driver=driver,
        profile=profile,
        vehicles=[
            create_test_vehicle(maker, driver_profile_id=profile.id, plate_number=plate)
            for plate in ("PAINT-1", "PAINT-2")
        ],
        organization=create_test_organization(maker)[0],
    )


def _campaigns(world, count: int, *, jobs: int = 1, end_at=LONG_AGO, status="active", **job):
    """`count` campaigns, each with a job on `jobs` cars; driven to the end by default."""

    async def write() -> list[UUID]:
        async with world.maker() as session:
            campaigns = [
                Campaign(
                    organization_id=world.organization.id,
                    created_by_user_id=world.operations.id,
                    name="Done",
                    status=status,
                    end_at=end_at,
                    campaign_metadata={},
                )
                for _ in range(count)
            ]
            session.add_all(campaigns)
            await session.flush()
            for campaign in campaigns:
                for vehicle in world.vehicles[:jobs]:
                    values = {
                        "status": "active",
                        "accepted_at": LONG_AGO,
                        "activated_at": LONG_AGO,
                        **job,
                    }
                    session.add(
                        CampaignAssignment(
                            campaign_id=campaign.id,
                            driver_profile_id=world.profile.id,
                            vehicle_id=vehicle.id,
                            assigned_by_user_id=world.operations.id,
                            offered_at=LONG_AGO,
                            **values,
                        )
                    )
            await session.commit()
            return [campaign.id for campaign in campaigns]

    return asyncio.run(write())


def _progress(world) -> tuple[int, int | None]:
    """(campaigns, due milestone), the same on the staff record, the staff list
    and the driver's own profile."""
    own = world.client.get(
        "/api/v1/driver/profile", headers=auth_headers(world.client, world.driver.email, PASSWORD)
    ).json()["painting"]
    record = world.client.get(f"/api/v1/admin/drivers/{world.profile.id}", headers=world.ops)
    (listed,) = world.client.get("/api/v1/admin/drivers", headers=world.ops).json()["items"]
    assert own == record.json()["painting"] == listed["painting"]
    assert own["needed"] == 12
    return own["campaigns"], own["due_milestone"]


def _record(world, milestone: int, *, headers=None, done_on: date = TODAY):
    return world.client.post(
        f"/api/v1/admin/drivers/{world.profile.id}/paintings",
        headers=headers or world.ops,
        json={"milestone": milestone, "done_on": done_on.isoformat()},
    )


def _notices(world) -> dict[str, list[UUID]]:
    async def read() -> dict[str, list[UUID]]:
        async with world.maker() as session:
            rows = await session.scalars(
                select(Notification).where(
                    Notification.type_key == NotificationType.DRIVER_PAINTING_EARNED.value
                )
            )
            found: dict[str, list[UUID]] = {}
            for row in rows:
                assert row.staff_department == "operations"
                found.setdefault(row.payload["milestone"], []).append(row.recipient_user_id)
            return found

    return asyncio.run(read())


def _sweep(world) -> int:
    result = asyncio.run(sweep_earned_paintings({"sessionmaker": world.maker}))
    return result["milestones_noticed"]


def test_only_campaigns_driven_to_their_end_count(world) -> None:
    assert _progress(world) == (0, None)
    _campaigns(world, 2)
    # Two jobs in one campaign count once.
    twice = _campaigns(world, 1, jobs=2)
    assert _progress(world) == (3, None)

    # Not yet ended, no end date, cancelled, never started, and ended early by
    # the driver or by staff: none of them counts.
    (running,) = _campaigns(world, 1, end_at=datetime.now(UTC) + timedelta(days=1))
    _campaigns(world, 1, end_at=None)
    _campaigns(world, 1, status="cancelled")
    _campaigns(world, 1, status="active", activated_at=None)
    _campaigns(world, 1, status="active", cancelled_at=LONG_AGO, deactivated_at=LONG_AGO)
    assert _progress(world) == (3, None)

    def move_end(campaign_id: UUID, end_at: datetime) -> None:
        async def write() -> None:
            async with world.maker() as session:
                await session.execute(
                    update(Campaign).where(Campaign.id == campaign_id).values(end_at=end_at)
                )
                await session.commit()

        asyncio.run(write())

    move_end(running, datetime.now(UTC) - timedelta(seconds=1))
    assert _progress(world) == (4, None)
    # An extension moves the end, so it delays the credit.
    move_end(twice[0], datetime.now(UTC) + timedelta(days=30))
    assert _progress(world) == (3, None)


def test_eleven_twelve_and_twenty_four(world) -> None:
    _campaigns(world, 11)
    assert _progress(world) == (11, None)
    refused = _record(world, 12)
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "PAINTING_NOT_DUE"

    _campaigns(world, 1)
    assert _progress(world) == (12, 12)
    _campaigns(world, 12)
    assert _progress(world) == (24, 12)  # passes 12 while a painting is owed

    # The lowest one first, and never one the driver has not reached.
    for milestone in (24, 36):
        assert _record(world, milestone).json()["error"]["code"] == "PAINTING_NOT_DUE"
    done = _record(world, 12)
    assert done.status_code == 201, done.text
    assert done.json()["painting"] == {
        "campaigns": 12,
        "needed": 12,
        "painted": 1,
        "due_milestone": 24,
    }
    assert _progress(world) == (12, 24)

    again = _record(world, 12)
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "PAINTING_ALREADY_RECORDED"
    assert _record(world, 24).status_code == 201
    assert _progress(world) == (0, None)

    events = [
        event
        for event in fetch_audit_events(world.maker)
        if event.action == "admin.driver_painting.recorded"
    ]
    assert sorted(event.event_metadata["milestone"] for event in events) == [12, 24]
    assert {event.actor_user_id for event in events} == {world.operations.id}
    # The driver's own history shows both.
    activity = world.client.get(
        "/api/v1/admin/activity",
        headers=world.ops,
        params={"record_type": "driver", "record_id": str(world.profile.id)},
    ).json()["items"]
    assert [row["action"] for row in activity] == ["admin.driver_painting.recorded"] * 2


def test_a_painting_that_cannot_be_recorded_leaves_nothing(world) -> None:
    _campaigns(world, 12)
    # In the future, or before the driver joined.
    for days in (2, -2):
        wrong = _record(world, 12, done_on=TODAY + timedelta(days=days))
        assert (wrong.status_code, wrong.json()["error"]["code"]) == (400, "PAINTING_DATE_INVALID")
    assert _record(world, 13).json()["error"]["code"] == "PAINTING_NOT_DUE"
    assert _record(world, 0).status_code == 422
    unknown = world.client.post(
        f"/api/v1/admin/drivers/{uuid4()}/paintings",
        headers=world.ops,
        json={"milestone": 12, "done_on": TODAY.isoformat()},
    )
    assert unknown.status_code == 404
    for department in ("compliance", "finance", "customer_service"):
        staff = _staff(world.maker, department, department)
        refused = _record(world, 12, headers=auth_headers(world.client, staff.email, PASSWORD))
        assert refused.status_code == 403, department
        assert refused.json()["error"]["code"] == "FORBIDDEN_DEPARTMENT"
    assert _progress(world) == (12, 12)
    assert not [
        event
        for event in fetch_audit_events(world.maker)
        if event.action == "admin.driver_painting.recorded"
    ]


def test_the_same_milestone_recorded_twice_at_once_is_one_painting(world) -> None:
    # 24 are reached, so a second submission must not slip on to the next one.
    _campaigns(world, 24)
    other = _staff(world.maker, "ops-two", "operations")

    async def submit(actor_id: UUID) -> str:
        async with world.maker() as session:
            try:
                await record_painting(
                    session,
                    driver_profile_id=world.profile.id,
                    milestone=12,
                    done_on=TODAY,
                    actor_user_id=actor_id,
                )
                await asyncio.sleep(0.2)  # hold the row while the other one waits
                await session.commit()
                return "recorded"
            except AppError as error:
                await session.rollback()
                return error.code

    async def race() -> list[str]:
        return list(await asyncio.gather(submit(world.operations.id), submit(other.id)))

    assert sorted(asyncio.run(race())) == ["PAINTING_ALREADY_RECORDED", "recorded"]

    async def stored() -> list[int]:
        async with world.maker() as session:
            return list(await session.scalars(select(DriverPainting.milestone)))

    assert asyncio.run(stored()) == [12]


def test_operations_is_told_once_about_each_milestone(world) -> None:
    _campaigns(world, 11)
    assert _sweep(world) == 0
    assert _notices(world) == {}

    # From 11 to 24 between two runs: both milestones are sent.
    _campaigns(world, 13)
    _progress(world)  # reading a profile sends nothing
    assert _notices(world) == {}
    assert _sweep(world) == 2
    sent = {"12": [world.operations.id], "24": [world.operations.id]}
    assert _notices(world) == sent

    # A repeated run, someone who joined later, and a recorded painting: nothing new.
    late_joiner = _staff(world.maker, "new-ops", "operations")
    assert _record(world, 12).status_code == 201
    assert _sweep(world) == 0
    assert _notices(world) == sent

    # A painting recorded before the run that would announce it is not announced.
    _campaigns(world, 24)
    for milestone in (24, 36):
        assert _record(world, milestone).status_code == 201
    assert _sweep(world) == 1
    assert "36" not in _notices(world)
    assert set(_notices(world)["48"]) == {world.operations.id, late_joiner.id}

    feed = world.client.get("/api/v1/notifications", headers=world.ops).json()["items"]
    assert {(item["title"], item["action_url"]) for item in feed} == {
        ("Test User · Free car painting earned", f"/admin/drivers/{world.profile.id}")
    }


def test_a_milestone_nobody_could_be_told_about_is_sent_on_a_later_run(world) -> None:
    _campaigns(world, 12)

    def set_login(status: UserStatus) -> None:
        async def write() -> None:
            async with world.maker() as session:
                user = await session.get(type(world.operations), world.operations.id)
                user.status = status.value
                await session.commit()

        asyncio.run(write())

    set_login(UserStatus.SUSPENDED)
    assert _sweep(world) == 0
    set_login(UserStatus.ACTIVE)
    assert _sweep(world) == 1

    async def count() -> int:
        async with world.maker() as session:
            return int(await session.scalar(select(func.count()).select_from(Notification)))

    assert asyncio.run(count()) == 1
