"""An extended campaign carries its jobs on, and a driver may stop on the earlier date (D237)."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID

import pytest
from conftest import create_test_campaign_zone, create_test_trip_session, create_test_user
from extension_fixtures import API, WEEK, World, monday, together, when
from sqlalchemy import delete, func, select
from test_campaign_live_positions import NOW, add_point

from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.assignment_extension import AssignmentExtension
from app.models.audit import AuditEvent
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment
from app.models.campaign_cancellation import (
    CampaignCancellation,
    CampaignCancellationSettlementRevision,
)
from app.models.driver import DriverProfile
from app.models.payout import AssignmentRuleBinding
from app.models.vehicle import Vehicle
from app.services.assignment_extensions import lock_campaign_jobs, stop_option
from app.services.campaign_live_positions import _delayed_points
from app.services.campaign_report_data import _deployed_cars
from app.services.driver_onboarding import _lock_review_users
from app.services.driver_paintings import _completed_campaigns
from app.services.list_counts import campaign_matching_facts
from app.services.payout_eligibility import LAGOS_TZ
from app.services.vehicle_onboarding import acquire_work_eligibility_locks
from app.services.work_sources import jobs_to_start_clause, running_job_clause

SECOND, HOUR = timedelta(seconds=1), timedelta(hours=1)
WEEKS = timedelta(days=7)
WHY = {"reason": "Agreed with the driver"}


@pytest.fixture
def world(db_client, db_sessionmaker, settings) -> World:
    return World(db_client, db_sessionmaker, settings)


def _now() -> datetime:
    return datetime.now(UTC)


# --- what each job holds ----------------------------------------------------------------


def test_each_week_is_held_once_whatever_the_campaign_does(
    db_client, db_sessionmaker, settings
) -> None:
    world = World(db_client, db_sessionmaker, settings, weeks=3)
    waiting = world.another_job()
    world.fit(world.job)
    assert world.held() == 3 * WEEK  # the started job; the other holds nothing yet

    change = world.move_end(monday(5))
    assert Decimal(change["requested_liability_amount"]) == 4 * WEEK
    assert world.held() == 7 * WEEK  # two more weeks for each of them
    for job in (world.job, waiting):
        [row] = world.rows(job)
        assert (row.previous_end_at, row.ends_at) == (monday(3), monday(5))
        assert row.held_amount == 2 * WEEK and row.authorization_id
        assert world.ends(job) == monday(5)

    # Shorter, then back again: nothing is held twice, and nobody else gets the car.
    world.move_end(monday(2))
    assert world.held() == 7 * WEEK
    assert world.ends(world.job) == monday(2)
    with pytest.raises(Exception, match="already booked"):
        world.rival(world.job, monday(3), monday(4))
    assert Decimal(world.move_end(monday(5))["requested_liability_amount"]) == 0
    assert len(world.rows(world.job)) == 1 and world.held() == 7 * WEEK

    # Further on: only the weeks beyond the job's own end.
    world.move_end(monday(6))
    assert [row.held_amount for row in world.rows(world.job)] == [2 * WEEK, WEEK]
    assert world.held() == 9 * WEEK

    # The waiting job starts and holds its first weeks only now.
    world.fit(waiting)
    assert world.held() == 12 * WEEK


@pytest.mark.parametrize(
    ("from_end", "to_end", "weeks"),
    [
        (monday(4) - 2 * HOUR, monday(4) - HOUR, 0),  # later in the same week
        (monday(4) - HOUR, monday(4), 0),  # up to Monday 00:00, which starts no week
        (monday(4) - HOUR, monday(4) + SECOND, 1),
        (monday(4), monday(4) + SECOND, 1),
        (monday(4), monday(5), 1),
    ],
)
def test_only_a_new_pay_week_is_held(db_client, db_sessionmaker, settings, from_end, to_end, weeks):
    world = World(db_client, db_sessionmaker, settings)
    world.set(Campaign, world.campaign.id, end_at=from_end)
    world.set_job_end(world.job, from_end)
    world.move_end(to_end)
    [row] = world.rows(world.job)
    assert row.held_amount == weeks * WEEK
    assert (row.authorization_id is not None) == bool(weeks)


def test_a_cancelled_job_and_a_cancelled_campaign_let_their_pay_go(world) -> None:
    other = world.another_job()
    world.fit(world.job)
    world.move_end(monday(6))
    assert world.held() == 8 * WEEK
    cancel = f"{API}/admin/campaign-assignments/{other.id}/cancel"
    world.ok(world.client.post(cancel, headers=world.operations, json=WHY))
    assert world.held() == 6 * WEEK
    # Cancelled jobs are never carried on, and a cancelled one never grows.
    world.move_end(monday(7))
    assert len(world.rows(other)) == 1 and world.held() == 7 * WEEK

    world.cancel_campaign()
    assert world.held() == 0

    async def recorded(session):
        return (
            await session.scalar(select(CampaignCancellation.released_liability_amount)),
            await session.scalar(select(CampaignCancellationSettlementRevision.snapshot)),
        )

    amount, snapshot = world.run(recorded)
    assert amount == Decimal(snapshot["released_liability_amount"]) == 7 * WEEK


def test_a_campaign_cancelled_after_a_job_ended_leaves_that_job_finished(world) -> None:
    other = world.another_job()
    world.fit(world.job)
    world.fit(other)
    world.move_end(monday(6))
    world.ok(world.stop(world.job, monday(4)))
    world.later(4 * WEEKS)
    world.cancel_campaign()
    assert world.job_view(world.job)["status"] == "finished"
    assert world.job_view(other)["status"] == "cancelled"

    # Only the driver whose job had already ended completed the campaign.
    async def credited(session):
        completed = list((await session.execute(_completed_campaigns())).tuples())
        stopped = select(CampaignAssignment.driver_profile_id).where(_is(world.job))
        return completed, await session.scalar(stopped)

    completed, stopped = world.run(credited)
    assert completed == [(stopped, 1)]


# --- telling the driver, and stopping ---------------------------------------------------


def _day(moment: datetime) -> str:
    local = moment.astimezone(LAGOS_TZ)
    return f"{local.day} {local:%B}, {local:%H:%M}"


def _until(moment: datetime) -> str:
    local = moment.astimezone(LAGOS_TZ)
    return f"To choose this, open Jobs before {local:%a} {local.day} {local:%b}, {local:%H:%M}."


def test_the_driver_is_told_and_can_stop_on_the_earlier_date(world) -> None:
    other = world.another_job()
    world.fit(world.job)
    assert world.job_view(world.job)["stop_option"] is None
    world.move_end(monday(6))
    assert world.told(world.job.headers, "Your job's end date changed") == [
        f"This campaign now runs to {_day(monday(6))}, so your job does too, at the same weekly "
        f"pay. You can stop on {_day(monday(4))} instead. {_until(monday(4))}"
    ]
    option = world.job_view(world.job)["stop_option"]
    assert (when(option["stops_at"]), when(option["until"])) == (monday(4), monday(4))

    # A date other than the one shown, now included, and another driver's job are refused.
    for stale in (monday(5), None):
        world.refused(world.stop(world.job, stale), "JOB_STOP_CHANGED")
    refused = world.stop(world.job, monday(4), headers=other.headers)
    world.refused(refused, "CAMPAIGN_ASSIGNMENT_NOT_FOUND", 404)
    assert world.held() == 8 * WEEK and world.ends(world.job) == monday(6)

    stopped = world.ok(world.stop(world.job, monday(4)))
    assert (when(stopped["ends_at"]), stopped["stopped"]) == (monday(4), True)
    assert (stopped["status"], stopped["stop_option"]) == ("active", None)
    assert world.held() == 6 * WEEK
    assert world.staff_view(world.job)["early_end"] == "stopped"
    assert world.staff_view(other)["early_end"] is None

    # A second tap changes nothing, and the job is never carried on again.
    assert world.ok(world.stop(world.job, monday(4))) == stopped
    world.move_end(monday(8))
    assert world.ends(world.job) == monday(4) and len(world.rows(world.job)) == 1
    assert world.ends(other) == monday(8)
    assert world.held() == 8 * WEEK
    assert len(world.notices("job_stopped")) == 1
    [body] = world.told(world.operations, f"{world.job.driver.full_name} chose to stop")
    assert f"this driver's job ends on {_day(monday(4))}." in body
    # Operations also reads it in the campaign's Activity; the advertiser hears nothing.
    activity = f"{API}/admin/activity?record_type=campaign&record_id={world.campaign.id}"
    [row] = [
        item
        for item in world.ok(world.client.get(activity, headers=world.operations))["items"]
        if item["action"] == "driver.campaign_assignment.stopped"
    ]
    assert row["actor"]["name"] == world.job.driver.full_name
    feed = world.ok(world.client.get(f"{API}/notifications", headers=world.operations))["items"]
    # Once it ends, the job is only in the list of all jobs.
    [link] = [item["action_url"] for item in feed if item["type_key"] == "job_stopped"]
    assert link == f"/admin/campaigns/{world.campaign.id}?tab=cars&jobs=all"
    # The advertiser hears nothing about a driver.
    items = world.client.get(f"{API}/notifications", headers=world.owner).json()["items"]
    assert not [item for item in items if "job" in item["type_key"]]


def test_a_stopped_job_is_finished_after_its_date(world) -> None:
    world.another_job()
    world.fit(world.job)
    assert world.run(lambda s: s.scalar(select(running_job_clause()).where(_is(world.job))))
    world.move_end(monday(6))
    world.ok(world.stop(world.job, monday(4)))
    world.later(4 * WEEKS)

    view = world.job_view(world.job)
    assert (view["status"], view["stop_option"]) == ("finished", None)
    trip = {"assignment_id": str(world.job.id), "evidence_protocol_version": 2, "metadata": {}}
    start = world.client.post(f"{API}/driver/trips/start", headers=world.job.headers, json=trip)
    assert start.status_code in (400, 409), start.text
    active = f"{API}/driver/campaign-assignments/active"
    assert world.client.get(active, headers=world.job.headers).json()["assignment"] is None
    # It is not running, and nobody can turn a completed job into a cancelled one.
    assert not world.run(lambda s: s.scalar(select(running_job_clause()).where(_is(world.job))))
    listed = world.client.get(
        f"{API}/admin/campaign-assignments", headers=world.operations, params={"status": "finished"}
    )
    assert [item["id"] for item in listed.json()["items"]] == [str(world.job.id)]
    for path, headers, body in (
        (f"driver/campaign-assignments/{world.job.id}/deactivate", world.job.headers, {}),
        (f"admin/campaign-assignments/{world.job.id}/cancel", world.operations, WHY),
    ):
        ended = world.client.post(f"{API}/{path}", headers=headers, json=body)
        assert world.refused(ended, "ASSIGNMENT_FINISHED", 400)
    # The driver completed the campaign they agreed to, and is free for another one now.
    completed = _completed_campaigns()
    assert world.run(lambda s: s.scalar(select(completed.c.completed))) == 1
    # Ends in two weeks: on a Sunday the offer would otherwise outlast a one-week campaign.
    world.rival(world.job, monday(0), monday(2))


def _is(job):
    return CampaignAssignment.id == job.id


def test_an_ended_job_does_not_hold_a_design_change_open(world) -> None:
    world.fit(world.job)
    change = world.printing()
    world.move_end(monday(6))
    world.ok(world.stop(world.job, monday(4)))
    world.refused(world.act(change, "finish"), "DESIGN_CHANGE_CARS_LEFT")
    world.later(4 * WEEKS)
    world.ok(world.act(change, "finish"))


@pytest.mark.parametrize("stop_after", [30 * timedelta(minutes=1), 47 * HOUR])
def test_an_extension_on_the_last_hour_leaves_48_hours_to_stop(world, stop_after) -> None:
    world.fit(world.job)
    world.later(4 * WEEKS - (_now() - monday(0)) - HOUR)  # an hour before the end
    earlier = world.ends(world.job)
    world.move_end(earlier + 2 * WEEKS)
    [row] = world.rows(world.job)
    assert row.held_amount == 2 * WEEK
    option = world.job_view(world.job)["stop_option"]
    until = when(option["until"])
    assert until - row.created_at == 48 * HOUR
    [body] = world.told(world.job.headers, "Your job's end date changed")
    assert body.endswith(
        f"You can stop on {_day(earlier)} instead, or at once after that. {_until(until)}"
    )
    world.later(stop_after)

    if stop_after < HOUR:
        shown = world.option(world.job)
        world.ok(world.stop(world.job, shown))
        assert world.ends(world.job) == shown
        assert world.rows(world.job)[0].held_amount == 0
        return
    assert world.option(world.job) is None  # the earlier date passed: it is now or not at all
    before = _now()
    world.ok(world.stop(world.job, None))
    [row] = world.rows(world.job)
    assert before <= row.stops_at <= _now() and row.stops_at == row.stopped_at
    # One more week only when a Monday came between the earlier date and the tap.
    assert row.held_amount == (WEEK if row.previous_end_at <= monday(0) else 0)
    assert world.job_view(world.job)["status"] == "finished"


def test_no_stop_after_the_48_hours(world) -> None:
    world.fit(world.job)
    world.later(4 * WEEKS - (_now() - monday(0)) - HOUR)
    world.move_end(world.ends(world.job) + 2 * WEEKS)
    world.later(48 * HOUR + SECOND)
    assert world.job_view(world.job)["stop_option"] is None
    for asked in (None, world.rows(world.job)[0].previous_end_at):
        world.refused(world.stop(world.job, asked), "JOB_STOP_NOT_AVAILABLE")
    assert world.held() == 6 * WEEK


T0 = datetime(2027, 2, 1, tzinfo=UTC)


def _row(previous: int, ends: int, told: int, **values) -> AssignmentExtension:
    """Days from T0."""
    dates = {"previous_end_at": previous, "ends_at": ends, "created_at": told}
    return AssignmentExtension(
        **{name: T0 + timedelta(days=days) for name, days in dates.items()}, **values
    )


@pytest.mark.parametrize(
    ("rows", "now", "ends", "expected"),
    [
        ([_row(10, 20, 0)], timedelta(days=10) - SECOND, 20, (10, 10)),
        ([_row(10, 20, 0)], timedelta(days=10), 20, None),
        ([_row(10, 20, 9)], timedelta(days=11) - SECOND, 20, (None, 11)),
        ([_row(10, 20, 9)], timedelta(days=11), 20, None),
        # Two extensions: the first date they can still choose.
        ([_row(10, 20, 0), _row(20, 30, 5)], timedelta(days=9), 30, (10, 10)),
        ([_row(10, 20, 0), _row(20, 30, 5)], timedelta(days=10), 30, (20, 20)),
        ([_row(10, 20, 9), _row(20, 30, 9)], timedelta(days=10.5), 30, (None, 11)),
        ([_row(10, 20, 9), _row(20, 30, 9)], timedelta(days=11), 30, (20, 20)),
        # The campaign was made shorter: the date must still come before the job's end.
        ([_row(10, 20, 0)], timedelta(days=5), 10, None),
        ([_row(10, 20, 0)], timedelta(days=5), 11, (10, 10)),
        # An extension of a few hours is over before the 48 hours are.
        ([_row(10, 11, 10)], timedelta(days=11), 11, None),
        ([_row(10, 11, 10)], timedelta(days=11) - SECOND, 11, (None, 11)),
        ([_row(10, 20, 0, stopped_at=T0, stops_at=T0)], timedelta(days=1), 20, None),
        ([], timedelta(0), 20, None),
    ],
)
def test_the_date_a_driver_can_still_choose(rows, now, ends, expected) -> None:
    option = stop_option(rows, now=T0 + now, ends_at=T0 + timedelta(days=ends))
    if expected is None:
        assert option is None
        return
    stops_at, until = expected
    assert option is not None and option.until == T0 + timedelta(days=until)
    assert option.stops_at == (None if stops_at is None else T0 + timedelta(days=stops_at))


@pytest.mark.parametrize("weeks_passed", [0, 4])
def test_after_two_extensions_the_first_open_date_is_offered(world, weeks_passed) -> None:
    world.fit(world.job)
    world.move_end(monday(6))
    world.move_end(monday(7))
    world.later(weeks_passed * WEEKS)
    earlier = monday(6 - weeks_passed if weeks_passed else 4)
    assert world.option(world.job) == earlier
    world.ok(world.stop(world.job, earlier))
    assert world.ends(world.job) == earlier
    # Stopping in February lets both go; later, only the weeks after the date chosen.
    kept = [Decimal(0), Decimal(0)] if not weeks_passed else [2 * WEEK, Decimal(0)]
    assert [row.held_amount for row in world.rows(world.job)] == kept
    assert len(world.notices("job_stopped")) == 1


def test_a_shorter_campaign_tells_the_driver_the_date_only(world) -> None:
    world.fit(world.job)
    world.move_end(monday(3))
    world.move_end(monday(4))
    assert sorted(world.told(world.job.headers, "Your job's end date changed")) == sorted(
        f"Your job now ends on {_day(monday(weeks))}." for weeks in (3, 4)
    )
    assert world.rows(world.job) == []
    view = world.job_view(world.job)
    assert (when(view["ends_at"]), view["stop_option"]) == (monday(4), None)


def test_an_end_in_a_days_last_minute_is_named_by_the_day_alone(world) -> None:
    last_minute = monday(3) - timedelta(minutes=1)
    world.move_end(last_minute)
    day = _day(last_minute).removesuffix(", 23:59")
    assert world.told(world.job.headers, "Your job's end date changed") == [
        f"Your job now ends on {day}."
    ]


def test_a_car_whose_job_ended_cannot_be_offered_the_campaign_again(world) -> None:
    world.fit(world.job)
    world.move_end(monday(6))
    world.ok(world.stop(world.job, monday(4)))
    world.later(4 * WEEKS)

    async def of_job(session):
        job = await session.get(CampaignAssignment, world.job.id)
        profile = await session.get(DriverProfile, job.driver_profile_id)
        return profile, await session.get(Vehicle, job.vehicle_id)

    with pytest.raises(AppError) as refusal:
        world._job(world.job.driver, *world.run(of_job))
    assert refusal.value.code == "DUPLICATE_CAMPAIGN_VEHICLE_ASSIGNMENT"
    assert "or its job there has ended" in refusal.value.message


# --- a campaign cancelled ---------------------------------------------------------------


def test_a_cancelled_campaign_tells_each_driver_with_a_job_once(
    db_client, db_sessionmaker, settings
) -> None:
    world = World(db_client, db_sessionmaker, settings, weeks=2)
    accepted, ended = world.another_job(), world.another_job()
    offered = world.another_job(accept=False)
    for job in (world.job, ended):
        world.fit(job)
    world.move_end(monday(4))
    world.ok(world.stop(ended, monday(2)))
    world.later(2 * WEEKS)
    world.cancel_campaign()
    for job in (world.job, accepted):
        assert world.told(job.headers, "Your job has ended") == [
            "This campaign was cancelled, so your job on it has ended. "
            "Trips you drove before that are still paid."
        ]
    for job in (ended, offered):
        assert world.told(job.headers, "Your job has ended") == []


# --- not enough driver pay --------------------------------------------------------------


def test_a_driver_told_after_the_earlier_date_can_only_stop_now(world) -> None:
    """Extended again after the first end passed, within the 48 hours of the first notice."""
    world.fit(world.job)
    world.later(4 * WEEKS - (_now() - monday(0)) - HOUR)
    first = world.ends(world.job)
    world.move_end(first + 2 * WEEKS)
    world.later(2 * HOUR)
    world.move_end(first + 3 * WEEKS)
    option = world.job_view(world.job)["stop_option"]
    assert option["stops_at"] is None
    ends = _day(first + 3 * WEEKS)
    assert (
        f"This campaign now runs to {ends}, so your job does too, at the same weekly pay. "
        f"You can stop now instead. {_until(when(option['until']))}"
    ) in world.told(world.job.headers, "Your job's end date changed")


def test_nothing_is_extended_until_the_pay_covers_every_job(world) -> None:
    others = [world.another_job(), world.another_job()]
    jobs = [world.job, *others]
    world.leave_driver_pay(5 * WEEK)  # two weeks for two jobs of three
    change = world.move_end(monday(6))
    assert (change["status"], Decimal(change["requested_liability_amount"])) == (
        "pending_funding",
        6 * WEEK,
    )
    assert [world.rows(job) for job in jobs] == [[], [], []]
    assert [world.ends(job) for job in jobs] == 3 * [monday(4)]
    assert world.notices("job_end_changed") == []

    # One job is cancelled while it waits: the rest is covered as it stands.
    cancel = f"{API}/admin/campaign-assignments/{others[0].id}/cancel"
    world.ok(world.client.post(cancel, headers=world.operations, json=WHY))
    assert world.approve(change["id"])["status"] == "applied"
    assert [len(world.rows(job)) for job in jobs] == [1, 0, 1]
    assert world.held() == 4 * WEEK


def test_more_driver_pay_carries_the_jobs_on(world) -> None:
    world.leave_driver_pay(WEEK)
    change = world.move_end(monday(6))
    assert change["status"] == "pending_funding"
    authorization = world.run(world.raising_driver_pay(str(2 * WEEK)))
    [row] = world.rows(world.job)
    assert (row.held_amount, row.authorization_id) == (2 * WEEK, authorization.id)
    assert (world.ends(world.job), world.held()) == (monday(6), 2 * WEEK)


def _changes(world, headers, path: str) -> list[dict]:
    return world.ok(world.client.get(f"{API}/{path}", headers=headers))["items"]


def test_finance_reads_the_same_shortfall_the_approval_checks(world) -> None:
    world.leave_driver_pay(WEEK)
    limit = world.held() + WEEK
    world.move_end(monday(6))  # two more weeks, one of them spare
    whole = 6 * WEEK  # with the four the accepted job holds once it starts
    waiting = "admin/campaign-change-requests/pending?status=pending_funding"

    def need() -> list[Decimal]:
        [change] = _changes(world, world.finance, waiting)
        names = ("short_amount", "limit_amount", "limit_needed_amount")
        return [Decimal(change["driver_pay"][name]) for name in names]

    assert need() == [WEEK, limit, whole]
    world.run(world.raising_driver_pay(str(limit + WEEK - 1)))
    assert need() == [1, limit + WEEK - 1, whole]
    assert world.rows(world.job) == []
    world.run(world.raising_driver_pay(str(limit + WEEK)))
    assert _changes(world, world.finance, waiting) == []
    assert world.ends(world.job) == monday(6)


def test_a_change_another_one_overtook_asks_for_no_money(world) -> None:
    world.leave_driver_pay(WEEK)
    limit = world.held() + WEEK
    page = f"admin/campaign-change-requests/pending?campaign_id={world.campaign.id}"
    change = world.ask_end(monday(6))  # two more weeks, one of them spare

    def read(path) -> tuple[bool, bool]:
        [row] = _changes(world, world.finance, path)
        return row["out_of_date"], row["driver_pay"] is not None

    assert read(page) == (False, True)
    # The list of changes to decide shows no driver pay, so it works none out.
    assert read("admin/campaign-change-requests/pending?status=pending_admin") == (False, False)
    world.approve(change)
    world.move_end(monday(5))  # fits, so it applies and leaves the first out of date
    assert read(page) == read(f"{page}&status=pending_funding") == (True, False)
    world.run(world.raising_driver_pay(str(limit + WEEK)))
    assert _changes(world, world.finance, page) == []
    assert world.ends(world.job) == monday(5)


def test_the_money_tab_lists_waiting_changes_in_the_order_funding_tries_them(world) -> None:
    world.leave_driver_pay(Decimal(1))  # not enough for either
    first, second = world.ask_end(monday(6)), world.ask_end(monday(5))
    for change in (second, first):  # approved the other way round
        world.approve(change)
    waiting = "admin/campaign-change-requests/pending?status=pending_funding"
    campaign = f"{waiting}&campaign_id={world.campaign.id}"
    assert [row["id"] for row in _changes(world, world.finance, campaign)] == [first, second]
    # Finance's work list still goes by the approval, the date it shows.
    assert [row["id"] for row in _changes(world, world.finance, waiting)] == [second, first]
    world.run(world.raising_driver_pay(str(world.held() + WEEK)))  # enough for the second only
    assert world.ends(world.job) == monday(4)


@pytest.mark.parametrize("cancelled", [False, True])
@pytest.mark.parametrize("approved", [False, True])
def test_a_change_its_campaign_ended_before_was_never_applied(world, approved, cancelled) -> None:
    world.leave_driver_pay(WEEK)
    change = world.ask_end(monday(6))
    if approved:
        world.approve(change)
    own = f"advertiser/campaigns/{world.campaign.id}/change-requests"
    page = f"admin/campaign-change-requests/pending?campaign_id={world.campaign.id}"
    lists = ((world.owner, own), (world.operations, page))
    for headers, path in lists:
        [row] = _changes(world, headers, path)
        assert (row["id"], row["campaign_ended_first"]) == (change, False)
    assert when(row["campaign_end_at"]) == monday(4)  # by when Finance must fund it

    if cancelled:
        world.cancel_campaign()
    else:
        world.later(4 * WEEKS)
    for headers, path in lists:
        [row] = _changes(world, headers, path)
        assert (row["id"], row["campaign_ended_first"]) == (change, True)
    assert row["driver_pay"] is None
    # It is nobody's work any more.
    assert _changes(world, world.operations, "admin/campaign-change-requests/pending") == []


def test_driver_pay_that_comes_after_the_end_extends_nothing(world) -> None:
    world.leave_driver_pay(WEEK)
    change = world.move_end(monday(6))
    world.later(4 * WEEKS)
    world.run(world.raising_driver_pay(str(2 * WEEK)))
    assert world.rows(world.job) == [] and world.held() == 0
    # The change still reads as the end left it, not as refused.
    own = f"advertiser/campaigns/{world.campaign.id}/change-requests"
    [row] = _changes(world, world.owner, own)
    assert (row["id"], row["campaign_ended_first"]) == (change["id"], True)
    assert (row["status"], row["review_reason"]) == (change["status"], change["review_reason"])


# --- clashes ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("own_car", "amount", "starts", "reason"),
    [
        (False, WEEK, 4, "booked_elsewhere"),
        (True, WEEK, 5, "booked_elsewhere"),
        (True, WEEK + 1, 6, "different_weekly_pay"),
        (False, WEEK, 6, None),  # it starts when this one ends
    ],
)
def test_a_job_that_clashes_keeps_its_own_end(world, own_car, amount, starts, reason) -> None:
    other = world.another_job()
    # Ends within week 6, so a job from that week's middle shares only the pay week.
    new_end = monday(6) + (12 * HOUR if reason == "different_weekly_pay" else timedelta(0))
    start = monday(starts) + (24 * HOUR if reason == "different_weekly_pay" else timedelta(0))
    world.rival(world.job, start, monday(8), own_car=own_car, amount=amount)
    world.move_end(new_end)
    assert world.ends(other) == new_end
    assert world.ends(world.job) == (monday(4) if reason else new_end)
    assert world.staff_view(world.job)["early_end"] == reason
    assert "early_end" not in world.job_view(world.job)
    told = world.told(world.operations, "Some jobs keep their old end date")
    assert len(told) == bool(reason)
    assert len(world.notices("job_end_changed")) == (1 if reason else 2)


def test_after_a_stop_the_driver_takes_another_campaign(world) -> None:
    world.move_end(monday(6))
    with pytest.raises(Exception, match="already booked"):
        world.rival(world.job, monday(4), monday(6))
    world.ok(world.stop(world.job, monday(4)))
    world.rival(world.job, monday(4), monday(6), amount=WEEK + 1)


def test_a_campaign_cannot_take_a_car_at_the_moment_its_job_carries_on(world) -> None:
    rival = world.rival(world.job, monday(4), monday(6), accept=False)
    change = world.ask_end(monday(6))
    outcome = together(world, world.approving(change), world.accepting(rival))
    assert outcome == ["done", "VEHICLE_BOOKED_FOR_THESE_DATES"]
    assert world.ends(world.job) == monday(6)


def test_a_car_taken_a_moment_before_leaves_its_job_behind(world) -> None:
    rival = world.rival(world.job, monday(4), monday(6), accept=False)
    change = world.ask_end(monday(6))
    outcome = together(world, world.accepting(rival), world.approving(change))
    assert outcome == ["done", "done"]
    assert world.rows(world.job) == [] and world.ends(world.job) == monday(4)


def test_funding_that_extends_holds_the_cars_too(world) -> None:
    rival = world.rival(world.job, monday(4), monday(6), accept=False)
    world.leave_driver_pay(WEEK)
    world.move_end(monday(6))
    outcome = together(world, world.raising_driver_pay(str(2 * WEEK)), world.accepting(rival))
    assert outcome == ["done", "VEHICLE_BOOKED_FOR_THESE_DATES"]


def test_a_stop_and_a_second_extension_at_once(world) -> None:
    world.move_end(monday(6))
    change = world.ask_end(monday(8))
    outcome = together(world, world.stopping(world.job, monday(4)), world.approving(change))
    assert outcome == ["done", "done"]
    assert len(world.rows(world.job)) == 1 and world.held() == 0


def test_a_second_extension_and_a_stop_at_once(world) -> None:
    world.move_end(monday(6))
    change = world.ask_end(monday(8))
    outcome = together(world, world.approving(change), world.stopping(world.job, monday(4)))
    assert outcome == ["done", "done"]
    # The stop saw both extensions, so neither carries the job past the date.
    assert [row.stops_at for row in world.rows(world.job)] == [monday(4), monday(4)]
    assert world.ends(world.job) == monday(4) and world.held() == 0


def test_a_cancellation_and_a_stop_at_once(world) -> None:
    world.move_end(monday(6))
    outcome = together(world, world.cancelling(), world.stopping(world.job, monday(4)))
    assert outcome == ["done", "JOB_STOP_NOT_AVAILABLE"]
    assert world.held() == 0 and world.rows(world.job)[0].stopped_at is None


def test_drivers_and_cars_are_held_in_one_order(world) -> None:
    """Two campaigns that share drivers, or one and an acceptance, never block each other."""
    jobs = [world.job, world.another_job(), world.another_job()]

    async def held(session):
        pairs = select(CampaignAssignment.driver_profile_id, CampaignAssignment.vehicle_id).where(
            CampaignAssignment.id.in_([job.id for job in jobs])
        )
        return sorted({item for row in (await session.execute(pairs)) for item in row}, key=str)

    first, *others = world.run(held)

    async def go() -> None:
        async with world.maker() as one, world.maker() as two:
            await acquire_work_eligibility_locks(one, {first})
            waiting = asyncio.create_task(lock_campaign_jobs(two, world.campaign.id))
            await asyncio.sleep(0.3)
            assert not waiting.done()
            # The one that waits holds nothing yet, so the other can take the rest.
            await asyncio.wait_for(acquire_work_eligibility_locks(one, set(others)), 5)
            await one.rollback()
            await asyncio.wait_for(waiting, 5)
            await two.rollback()

    asyncio.run(go())


def test_two_taps_at_once_stop_the_job_once(world) -> None:
    world.move_end(monday(6))
    stop = world.stopping(world.job, monday(4))
    assert together(world, stop, stop) == ["done", "done"]
    assert len(world.notices("job_stopped")) == 1
    stopped = AuditEvent.action == "driver.campaign_assignment.stopped"
    recorded = select(func.count()).select_from(AuditEvent).where(stopped)
    assert world.run(lambda session: session.scalar(recorded)) == 1


# --- jobs that have not started ---------------------------------------------------------


def test_a_job_started_after_its_first_end_asks_for_no_more_pay(world) -> None:
    world.move_end(monday(6))
    world.later(4 * WEEKS)
    world.leave_driver_pay(Decimal(0))
    view = world.staff_view(world.job)
    assert (view["status"], when(view["ends_at"])) == ("accepted", monday(2))
    world.fit(world.job)
    assert world.job_view(world.job)["status"] == "active"
    kept = world.reservation(world.job)
    assert (kept.covered_weeks, kept.reserved_amount) == (0, 0)
    assert world.held() == 2 * WEEK
    world.drive(world.job)


def _first_end_earlier_this_week(world) -> None:
    """The job's first end fell earlier in this pay week; it was carried on to monday(3)."""
    ended = monday(0) + (_now() - monday(0)) / 2
    world.set(Campaign, world.campaign.id, end_at=ended + 4 * WEEKS)
    world.set_job_end(world.job, ended + 4 * WEEKS)
    world.move_end(monday(7))
    world.later(4 * WEEKS)
    [row] = world.rows(world.job)
    assert row.previous_end_at < _now() and row.held_amount == 2 * WEEK


def test_a_job_started_in_the_week_its_first_end_fell_in_holds_that_week(world) -> None:
    _first_end_earlier_this_week(world)
    world.fit(world.job)
    kept = world.reservation(world.job)
    assert (kept.covered_weeks, kept.reserved_amount) == (1, WEEK)
    assert world.held() == 3 * WEEK  # this week and the two after it

    # Told just now, the driver stops at once: this week can still be earned, so it stays held.
    [row] = world.rows(world.job)
    world.set(AssignmentExtension, row.id, created_at=_now())
    world.ok(world.stop(world.job, None))
    assert world.held() == WEEK


def test_the_approved_driver_pay_must_cover_that_week_too(world) -> None:
    _first_end_earlier_this_week(world)
    world.leave_driver_pay(WEEK - 1)
    world.fit(world.job)
    assert world.job_view(world.job)["status"] == "accepted"
    assert world.held() == 2 * WEEK


def test_a_late_car_holds_only_the_weeks_left(db_client, db_sessionmaker, settings) -> None:
    world = World(db_client, db_sessionmaker, settings, weeks=12)
    world.later(8 * WEEKS)
    world.fit(world.job)
    assert world.reservation(world.job).covered_weeks == 4
    assert world.held() == 4 * WEEK


def test_a_job_stopped_before_it_started_never_starts_after_its_date(world) -> None:
    world.move_end(monday(6))
    world.ok(world.stop(world.job, monday(4)))
    assert world.held() == 0
    sent = world.send_photos(world.job)
    world.later(4 * WEEKS)
    world.refused(world.review_photos(sent), "JOB_NOT_OPEN")
    waiting = select(CampaignAssignment.id).where(jobs_to_start_clause())
    assert world.run(lambda session: session.scalar(waiting)) is None
    ready = f"{API}/admin/campaign-assignments/{world.job.id}/readiness"
    answer = world.ok(world.client.get(ready, headers=world.operations))
    assert (answer["ready"], answer["blocker_code"]) == (False, "ASSIGNMENT_FINISHED")
    assert answer["message"] == "This job has already ended."


@pytest.mark.parametrize("left", [2 * WEEK, 2 * WEEK - 1])
def test_an_offer_accepted_after_an_extension(world, left) -> None:
    offered = world.another_job(accept=False)
    assert world.job_view(offered)["ends_at"] is None
    world.move_end(monday(6))
    world.leave_driver_pay(Decimal(left))
    world.accept_job(offered)
    covered = left == 2 * WEEK
    assert world.ends(offered) == (monday(6) if covered else monday(4))
    assert len(world.rows(offered)) == covered
    assert len(world.told(offered.headers, "Your job's end date changed")) == covered
    expected = None if covered else "not_enough_driver_pay"
    assert world.staff_view(offered)["early_end"] == expected
    if covered:
        assert world.option(offered) == monday(4)


def test_an_offer_accepted_after_an_extension_with_the_car_taken_next(world) -> None:
    offered = world.another_job(accept=False)
    world.rival(offered, monday(4), monday(5))
    world.move_end(monday(6))
    world.accept_job(offered)  # it stands on the offer's own dates
    assert world.ends(offered) == monday(4) and world.rows(offered) == []
    assert world.staff_view(offered)["early_end"] == "booked_elsewhere"


def test_an_offer_accepted_after_the_campaign_got_shorter_books_its_own_dates(world) -> None:
    offered = world.another_job(accept=False)
    world.move_end(monday(3))
    world.rival(offered, monday(3), monday(5))
    refused = world.client.post(
        f"{API}/driver/campaign-assignments/{offered.id}/accept", headers=offered.headers, json={}
    )
    world.refused(refused, "VEHICLE_BOOKED_FOR_THESE_DATES")


# --- with the rest of the product -------------------------------------------------------


def test_the_advertisers_report_leaves_out_cars_whose_job_ended(
    db_client, db_sessionmaker, settings
) -> None:
    world = World(db_client, db_sessionmaker, settings, weeks=2)
    cars = [world.job, *(world.another_job() for _ in range(3))]
    for car in cars:
        world.fit(car)
    world.move_end(monday(3))
    for car in cars[1:]:
        world.ok(world.stop(car, monday(2)))
    world.later(2 * WEEKS)  # those three ended when this week began

    def deployed(start):
        times = {"campaign": world.campaign, "start": start, "end": _now()}
        return world.run(lambda session: _deployed_cars(session, **times))

    assert deployed(monday(0) - SECOND) == 4
    assert deployed(monday(0)) is None  # one car is left: too few to show
    world.set_job_end(world.job, monday(0))
    world.rewrite(delete(AssignmentExtension))
    assert deployed(monday(0)) == 0


def test_the_campaign_list_leaves_out_jobs_that_ended(db_client, db_sessionmaker, settings) -> None:
    world = World(db_client, db_sessionmaker, settings, weeks=2)
    jobs = [world.job, *(world.another_job() for _ in range(3))]
    for job in jobs[:2]:
        world.fit(job)
    world.move_end(monday(3))
    for job in jobs[1:3]:
        world.ok(world.stop(job, monday(2)))

    def counted():
        facts = world.run(lambda session: campaign_matching_facts(session, [world.campaign.id]))
        counts = facts[world.campaign.id]["job_counts"]
        return counts["accepted"], counts["active"], counts["running"]

    assert counted() == (2, 2, 2)
    world.later(2 * WEEKS)
    assert counted() == (1, 1, 1)


def test_no_photos_for_a_job_that_ended(world) -> None:
    other = world.another_job()
    first = world.photos(world.job)
    sent = world.ok(world.send_photos(world.job, body=first), 201)
    world.move_end(monday(6))
    for job in (world.job, other):
        world.ok(world.stop(job, monday(4)))
    world.later(4 * WEEKS)
    refused = world.refused(world.send_photos(other), "JOB_NOT_OPEN")
    assert "This job has ended" in refused
    # The same photos sent again are answered as before.
    assert world.ok(world.send_photos(world.job, body=first), 201)["id"] == sent["id"]


def test_staff_see_no_reason_once_a_left_behind_job_ended(world) -> None:
    world.rival(world.job, monday(4), monday(8))
    world.move_end(monday(6))
    assert world.staff_view(world.job)["early_end"] == "booked_elsewhere"
    world.later(4 * WEEKS)
    assert world.staff_view(world.job)["early_end"] is None


@pytest.mark.parametrize("work", ["extension", "acceptance"])
def test_a_document_review_of_the_driver_at_the_same_moment(world, work) -> None:
    """The review holds the driver's login before it waits for the driver and car."""
    job = world.another_job(accept=False) if work == "acceptance" else world.job
    profile = select(CampaignAssignment.driver_profile_id).where(_is(job))
    driver = world.run(lambda session: session.scalar(profile))
    reviewer = create_test_user(world.maker, email="reviewer@example.com")
    second = {
        "extension": lambda: world.approving(world.ask_end(monday(6))),
        "acceptance": lambda: world.accepting(job),
    }[work]()

    async def review(session):
        await _lock_review_users(
            session,
            actor_user_id=reviewer.id,
            application_id=None,
            driver_profile_id=driver,
            capability=Capability.IDENTITY_DECIDE,
        )
        await asyncio.sleep(0.8)  # the other begins now, and must hold nothing yet
        await acquire_work_eligibility_locks(session, {driver})
        campaign = select(Campaign.id).where(Campaign.id == world.campaign.id)
        await session.scalar(campaign.with_for_update())

    assert together(world, review, second) == ["done", "done"]
    if work == "extension":
        assert world.ends(world.job) == monday(6)
    else:
        assert world.job_view(job)["status"] == "accepted"


def test_a_car_leaves_the_advertisers_map_when_its_own_job_ends(world) -> None:
    world.fit(world.job)
    job = world.run(lambda session: session.get(CampaignAssignment, world.job.id))
    world.set(Campaign, job.campaign_id, status="active", start_at=NOW - WEEKS)
    create_test_campaign_zone(
        world.maker, campaign_id=job.campaign_id, created_by_user_id=world.admin.id
    )
    trip = create_test_trip_session(
        world.maker,
        assignment_id=job.id,
        campaign_id=job.campaign_id,
        driver_profile_id=job.driver_profile_id,
        vehicle_id=job.vehicle_id,
        started_by_user_id=world.job.driver.id,
        started_at=NOW - HOUR,
    )
    add_point(world.maker, {"trip": trip})
    times = {"now": NOW, "cutoff": NOW - HOUR / 4, "oldest": NOW - HOUR / 2}
    for end, seen in ((NOW + SECOND, 1), (NOW, 0)):
        world.set_job_end(world.job, end)
        points = world.run(
            lambda session: _delayed_points(session, campaign_id=job.campaign_id, **times)
        )
        assert len(points) == seen


def test_what_the_driver_accepted_never_changes(world) -> None:
    """Pay, payee, areas and dates are the frozen ones; a suspended driver's job carries on too."""

    async def accepted(session):
        frozen = await session.execute(
            select(AssignmentRuleBinding.__table__, CampaignAssignment.__table__)
            .join(CampaignAssignment, CampaignAssignment.id == AssignmentRuleBinding.assignment_id)
            .where(CampaignAssignment.id == world.job.id)
        )
        return frozen.one()

    before = world.run(accepted)
    world.set(DriverProfile, before.driver_profile_id, onboarding_status="suspended")
    world.move_end(monday(6))
    world.set(DriverProfile, before.driver_profile_id, onboarding_status="active")
    assert world.run(accepted) == before
    world.ok(world.stop(world.job, monday(4)))
    assert world.run(accepted) == before


def test_the_record_keeps_every_step(world) -> None:
    change = world.move_end(monday(6))
    world.ok(world.stop(world.job, monday(4)))

    async def read(session):
        rows = await session.execute(
            select(AuditEvent.action, AuditEvent.event_metadata).where(
                AuditEvent.entity_id == str(world.job.id),
                AuditEvent.action.in_(
                    ("campaign_assignment.carried_on", "driver.campaign_assignment.stopped")
                ),
            )
        )
        return dict(rows.tuples().all())

    kept = world.run(read)
    assert kept["campaign_assignment.carried_on"]["campaign_change_request_id"] == change["id"]
    assert Decimal(kept["campaign_assignment.carried_on"]["held_amount"]) == 2 * WEEK
    assert when(kept["driver.campaign_assignment.stopped"]["stops_at"]) == monday(4)
    assert UUID(change["id"]) == world.rows(world.job)[0].change_request_id
