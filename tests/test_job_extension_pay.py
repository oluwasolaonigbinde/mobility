"""What a trip earns when its job is carried on or stopped (D237): the job's end that
stood when the trip ended, for the first price and every later one."""

from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from conftest import fetch_payout_calculations
from payout_correction_fixtures import project
from payout_fixtures import TRIP_START, build_job, calculate, execute, in_session, work
from sqlalchemy import update

from app.models.assignment_extension import AssignmentExtension
from app.models.campaign import Campaign
from app.models.campaign_change import CampaignChangeRequest
from app.models.payout import AssignmentRuleBinding

MINUTE = timedelta(minutes=1)
FUTURE = TRIP_START + timedelta(days=60)
END = TRIP_START + 15 * MINUTE  # the job's accepted end, in the middle of a 30-minute trip
TO_THE_END, IN_FULL = Decimal("450.00"), Decimal("900.00")  # 50 kobo a second


@pytest.fixture
def job(postgis_db_sessionmaker, settings) -> SimpleNamespace:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "job-end")
    execute(
        db,
        update(AssignmentRuleBinding)
        .where(AssignmentRuleBinding.id == graph.binding.id)
        .values(campaign_window_end_at=END),
    )
    return SimpleNamespace(db=db, settings=settings, graph=graph)


def _carry_on(job, *, told, to=FUTURE, **stop) -> None:
    async def save(session):
        change = CampaignChangeRequest(
            campaign_id=job.graph.campaign.id,
            organization_id=job.graph.campaign.organization_id,
            requested_by_user_id=job.graph.admin.id,
            client_request_id=uuid4(),
            request_fingerprint="a" * 64,
            proposed_changes={},
            classifications=[],
            impact_preview={},
            status="pending_admin",
            requested_liability_amount=0,
        )
        session.add(change)
        await session.flush()
        session.add(
            AssignmentExtension(
                assignment_id=job.graph.assignment.id,
                change_request_id=change.id,
                previous_end_at=END,
                ends_at=to,
                held_amount=0,
                created_at=told,
                **stop,
            )
        )

    in_session(job.db, save)


def _paid(job) -> Decimal:
    [calculation] = fetch_payout_calculations(job.db)
    return calculation.final_payout


BEFORE, DURING, AFTER = (TRIP_START + minutes * MINUTE for minutes in (-60, 10, 31))


@pytest.mark.parametrize(
    ("rows", "pay"),
    [
        ({}, TO_THE_END),
        ({"told": BEFORE}, IN_FULL),
        ({"told": DURING}, IN_FULL),
        # Told after the trip ended: the end that stood then still decides.
        ({"told": AFTER}, TO_THE_END),
        ({"told": BEFORE, "stopped_at": DURING, "stops_at": END}, TO_THE_END),
        # Stop now, under way: paid to the tap, and the trip isn't cut off.
        (
            {
                "told": BEFORE,
                "stopped_at": TRIP_START + 20 * MINUTE,
                "stops_at": TRIP_START + 20 * MINUTE,
            },
            Decimal("600.00"),
        ),
        ({"told": BEFORE, "stopped_at": AFTER, "stops_at": AFTER}, IN_FULL),
    ],
)
def test_a_trip_across_the_old_end(job, rows, pay) -> None:
    if rows:
        _carry_on(job, **rows)
    work(job.db, job.settings, job.graph, TRIP_START, 1800)
    assert _paid(job) == pay


@pytest.mark.parametrize(
    ("before", "after"),
    [
        (None, {"told": AFTER}),
        (None, {"told": AFTER, "stopped_at": AFTER + MINUTE, "stops_at": AFTER + MINUTE}),
        ({"told": BEFORE, "to": AFTER}, {"stopped_at": AFTER - MINUTE / 2, "stops_at": END}),
    ],
)
def test_pay_already_worked_out_never_changes(job, before, after) -> None:
    if before:
        _carry_on(job, **before)
    trip = work(job.db, job.settings, job.graph, TRIP_START, 1800)
    paid = _paid(job)
    if before:
        execute(job.db, update(AssignmentExtension).values(**after))
    else:
        _carry_on(job, **after)
    again, *_ = calculate(job.db, trip.id, job.settings)
    [kept] = fetch_payout_calculations(job.db)
    assert (kept.id, kept.final_payout) == (again.id, paid)
    week = project(job.db, job.settings, job.graph).projected_delta["week_totals"]
    assert week["delta_amount"] == "0.00"


def test_the_campaigns_own_dates_never_change_a_jobs_pay(job) -> None:
    """Its start moved past a trip already driven, and its end into that trip."""
    _carry_on(job, told=BEFORE)
    execute(
        job.db,
        update(Campaign)
        .where(Campaign.id == job.graph.campaign.id)
        .values(start_at=TRIP_START + 5 * MINUTE, end_at=TRIP_START + 20 * MINUTE),
    )
    work(job.db, job.settings, job.graph, TRIP_START, 1800)
    assert _paid(job) == IN_FULL
