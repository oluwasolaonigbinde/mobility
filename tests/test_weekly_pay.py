"""Weekly pay for hours in the campaign area (D230): the classifier, the week
sum, the engine, offers and publishing. Orders and locks: test_payout_ordering.
"""

import asyncio
import math
import random
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from fractions import Fraction
from types import SimpleNamespace

import pytest
from conftest import (
    auth_headers,
    fetch_audit_events,
    fetch_earnings_ledger_entries,
    fetch_payout_calculations,
)
from database_guards import lift_guards
from payout_fixtures import (
    BASE_LAT,
    BASE_LON,
    TRIP_END,
    TRIP_START,
    accept_assignment,
    add_trip,
    build_job,
    build_offered_graph,
    build_payout_graph,
    calculate,
    calculations_by_trip,
    create_payout_rule,
    drive,
    ledger_total,
    materialize_offer,
    moving_points,
    second_campaign,
    work,
)
from sqlalchemy import select
from test_trip_processing import add_pings, build_graph, run_pipeline

from app.core.errors import AppError
from app.models.campaign_assignment import CampaignAssignment
from app.models.payout import AssignmentRuleBinding, PayoutCalculationStatus
from app.models.trip import TripSession
from app.schemas.payouts import CampaignPayoutRevisionCreate
from app.seeds.demo_authority import DEMO_WEEKLY_AMOUNT_NAIRA
from app.services.payout_eligibility import (
    D39_STOP_OVERLAY,
    FULL_WEEK_SECONDS,
    LAGOS_TZ,
    PAYOUT_V5,
    STATIONARY_POLICY_D39,
    EligibilityParams,
    EligibilityPing,
    classify_session,
    credited_distance_m_by_day,
    lagos_weeks,
)
from app.services.payouts import engine as payouts_engine
from app.services.payouts import rules as payout_rules
from app.services.payouts.breakdown import driver_trip_earnings_breakdown
from app.services.payouts.weekly import price_days, week_pay
from app.services.trip_processing import find_unprocessed_trips

EARTH_RADIUS_M = 6371000.0
PASSWORD = "long-secure-password"
MONDAY = date(2026, 7, 20)


# --- Independent expectations (never call the code under test) ---------------


def haversine(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    a = (
        math.sin(math.radians(lat2 - lat1) / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(a)))


def metres_along(points, *, max_gap_seconds: int = 120) -> int:
    """Whole metres over consecutive pings, skipping GPS gaps."""
    total = Fraction(0)
    for first, second in zip(points, points[1:], strict=False):
        if (second[0] - first[0]).total_seconds() > max_gap_seconds:
            continue
        total += Fraction(haversine(first[1], first[2], second[1], second[2]))
    return math.floor(total)


# --- The week sum: demo amount 72,000 for 40 hours, so 50 kobo a second ---------


@pytest.mark.parametrize(
    ("seconds", "pay"),
    [
        (0, "0.00"),
        (1, "0.50"),
        (20 * 3600, "36000.00"),
        (FULL_WEEK_SECONDS - 1, "71999.50"),
        (FULL_WEEK_SECONDS, "72000.00"),
        (FULL_WEEK_SECONDS + 1, "72000.00"),
        (90 * 3600, "72000.00"),
    ],
)
def test_forty_hours_earn_the_amount_fewer_a_share_and_more_nothing_extra(seconds, pay) -> None:
    assert week_pay(seconds, DEMO_WEEKLY_AMOUNT_NAIRA) == Decimal(pay)


def test_week_pay_rounds_half_up_to_kobo() -> None:
    # 0.01 a week: 20 hours are worth exactly half a kobo.
    assert week_pay(20 * 3600, Decimal("0.01")) == Decimal("0.01")
    assert week_pay(20 * 3600 - 1, Decimal("0.01")) == Decimal("0.00")


def test_days_and_trips_of_a_week_add_up_to_its_pay_exactly() -> None:
    rng = random.Random(230)
    amount = Decimal("33333.33")
    for _ in range(50):
        before, paid = 0, Decimal("0.00")
        while before < FULL_WEEK_SECONDS + 7200:
            days = {f"2026-07-{day}": rng.randrange(1, 9000) for day in (20, 21)}
            priced = price_days(days, seconds_before={MONDAY: before}, weekly_amount=amount)
            assert all(value >= 0 for value in priced.values())
            before += sum(days.values())
            paid += sum(priced.values())
            assert paid == week_pay(before, amount)


def test_each_week_of_a_trip_has_its_own_forty_hours() -> None:
    # Sunday finishes a full week; Monday starts at nothing.
    priced = price_days(
        {"2026-07-26": 3600, "2026-07-27": 3600},
        seconds_before={MONDAY: FULL_WEEK_SECONDS - 600},
        weekly_amount=DEMO_WEEKLY_AMOUNT_NAIRA,
    )
    assert priced == {"2026-07-26": Decimal("300.00"), "2026-07-27": Decimal("1800.00")}


@pytest.mark.parametrize(
    ("start", "days", "weeks"),
    [
        (date(2026, 7, 20), 1, 1),
        (date(2026, 7, 20), 28, 4),  # Monday to a Monday 00:00
        (date(2026, 7, 22), 28, 5),  # from a Wednesday
        (date(2026, 7, 20), 31, 5),
        (date(2026, 7, 26), 1, 1),  # a Sunday, ending on Monday 00:00
        (date(2026, 7, 26), 2, 2),
    ],
)
def test_a_job_holds_one_weekly_amount_for_each_monday_week_it_touches(start, days, weeks) -> None:
    opens = datetime(start.year, start.month, start.day, tzinfo=LAGOS_TZ)
    closes = opens + timedelta(days=days)
    assert len(lagos_weeks(opens, closes)) == weeks
    first = start - timedelta(days=start.weekday())
    assert lagos_weeks(opens, closes) == [first + timedelta(days=7 * n) for n in range(weeks)]
    # One moment past a Monday 00:00 is a week more; any other end is not.
    past = len(lagos_weeks(opens, closes + timedelta(microseconds=1)))
    assert past == weeks + (closes.weekday() == 0)


# --- Stop rule and distance: pure classifier ---------------------------------

T0 = datetime(2026, 7, 20, 8, 0, tzinfo=UTC)
D39_PARAMS = EligibilityParams(
    stationary_radius_m=200.0,
    stationary_window_seconds=300,
    max_accuracy_m=75.0,
    teleport_kmh=180.0,
    max_ping_gap_seconds=120,
)


def ping(seconds, lat, lon=BASE_LON, accuracy=10.0, *, start=T0, premium=True, in_area=True):
    return EligibilityPing(
        recorded_at=start + timedelta(seconds=seconds),
        latitude=lat,
        longitude=lon,
        accuracy_m=accuracy,
        in_area=in_area,
        in_premium=premium,
    )


def stop_trace(stop_seconds: int) -> list[EligibilityPing]:
    """Drive 333 m per 30 s, stop for ``stop_seconds``, then drive on."""
    pings = [ping(t, BASE_LAT + (t // 30) * 0.003) for t in range(0, 181, 30)]
    stop_lat = pings[-1].latitude
    stop_start = 180
    pings += [ping(stop_start + t, stop_lat) for t in range(10, stop_seconds, 10)]
    pings.append(ping(stop_start + stop_seconds, stop_lat))
    end = stop_start + stop_seconds
    pings += [ping(end + t, stop_lat + (t // 30) * 0.003) for t in range(30, 181, 30)]
    return pings


def classify(pings, *, marker=STATIONARY_POLICY_D39, params=D39_PARAMS, window_end=None):
    started = min(p.recorded_at for p in pings)
    ended = max(p.recorded_at for p in pings)
    return classify_session(
        session_started_at=started,
        session_ended_at=ended,
        pings=pings,
        window_start_at=None,
        window_end_at=window_end,
        params=params,
        stationary_policy_marker=marker,
    )


@pytest.mark.parametrize(("stop", "excluded"), [(299, 0), (300, 0), (301, 301)])
def test_d39_stop_rule_counts_stops_up_to_five_minutes(stop, excluded) -> None:
    breakdown = classify(stop_trace(stop))
    assert breakdown.excluded_seconds_by_reason.get("stationary", 0) == excluded
    assert "stationary_rolling_displacement" not in breakdown.excluded_seconds_by_reason
    evidence = breakdown.stationary_detector_evidence
    assert evidence["version"] == STATIONARY_POLICY_D39
    assert evidence["excluded_stop_ranges"] == (
        [{"start_offset": 180, "end_offset": 180 + stop}] if excluded else []
    )


def test_250s_stop_counts_as_driving() -> None:
    # Moving 333 m per 30 s, then a 250 s stop aligned to 120 s windows
    # (240-490 s): D22's rolling detector confirms it; D39 does not.
    pings = [ping(t, BASE_LAT + (t // 30) * 0.003) for t in range(0, 241, 30)]
    stop_lat = pings[-1].latitude
    pings += [ping(240 + t, stop_lat) for t in range(10, 251, 10)]
    pings += [ping(490 + t, stop_lat + (t // 30) * 0.003) for t in range(30, 241, 30)]
    d39 = classify(pings)
    assert d39.excluded_seconds_by_reason == {}


def test_distance_prorates_by_eligible_time_and_skips_every_exclusion() -> None:
    pings = [ping(t, BASE_LAT + (t // 30) * 0.00081) for t in range(0, 601, 30)]
    straight = [(p.recorded_at, p.latitude, p.longitude) for p in pings]
    full = credited_distance_m_by_day(pings=pings, breakdown=classify(pings))
    assert full == {"2026-07-20": metres_along(straight)}

    # A GPS gap (> 120 s) credits nothing for that interval.
    gapped = pings[:6] + pings[11:]
    assert credited_distance_m_by_day(pings=gapped, breakdown=classify(gapped)) == {
        "2026-07-20": metres_along([(p.recorded_at, p.latitude, p.longitude) for p in gapped])
    }

    # Low accuracy removes both intervals touching the bad ping.
    blurred = list(pings)
    blurred[5] = ping(150, blurred[5].latitude, accuracy=150.0)
    expected = math.floor(
        sum(
            (
                Fraction(haversine(a[1], a[2], b[1], b[2]))
                for a, b in zip(straight, straight[1:], strict=False)
                if b[0] != straight[5][0] and a[0] != straight[5][0]
            ),
            Fraction(0),
        )
    )
    assert credited_distance_m_by_day(pings=blurred, breakdown=classify(blurred)) == {
        "2026-07-20": expected
    }

    # A teleport (10 km in 30 s) credits nothing for its interval.
    jumped = list(pings)
    jumped[10] = ping(300, BASE_LAT + 0.09)
    breakdown = classify(jumped)
    assert breakdown.excluded_seconds_by_reason["teleport"] == 60
    credited = credited_distance_m_by_day(pings=jumped, breakdown=breakdown)
    assert credited["2026-07-20"] < full["2026-07-20"]

    # The campaign window cuts an interval: only the eligible share counts
    # (15 of the 300-330 s interval's 30 seconds).
    window = classify(pings, window_end=T0 + timedelta(seconds=315))
    prorated = credited_distance_m_by_day(pings=pings, breakdown=window)
    first_ten = sum(
        (
            Fraction(haversine(a[1], a[2], b[1], b[2]))
            for a, b in zip(straight[:10], straight[1:11], strict=True)
        ),
        Fraction(0),
    )
    half_interval = Fraction(haversine(*straight[10][1:], *straight[11][1:])) / 2
    assert prorated == {"2026-07-20": math.floor(first_ten + half_interval)}


def test_leaving_the_area_midway_pays_only_the_time_inside() -> None:
    # First half inside the target zone, second half outside it.
    pings = [ping(t, BASE_LAT + (t // 30) * 0.00081, premium=t <= 300) for t in range(0, 601, 30)]
    points = [(p.recorded_at, p.latitude, p.longitude) for p in pings]
    inside = sum(
        (
            Fraction(haversine(a[1], a[2], b[1], b[2]))
            for a, b in zip(points[:11], points[1:11], strict=False)
        ),
        Fraction(0),
    )
    breakdown = classify(pings)
    credited = credited_distance_m_by_day(pings=pings, breakdown=breakdown)
    # Exact fraction first, one floor to whole metres per day.
    assert credited == {"2026-07-20": math.floor(inside)}
    # Leaving the area midway: the rest is unpaid, under its own reason.
    assert breakdown.eligible_seconds_by_day == {"2026-07-20": 300}
    assert breakdown.excluded_seconds_by_reason == {"outside_main_area": 300}


def test_an_exclusion_zone_keeps_its_own_reason_inside_or_outside_the_area() -> None:
    pings = [ping(t, BASE_LAT + (t // 30) * 0.00081, in_area=False) for t in range(0, 301, 30)]
    assert classify(pings).excluded_seconds_by_reason == {"out_of_area": 300}


@pytest.mark.parametrize("fraction", [0.0, 0.25, 0.999])
def test_a_midnight_cut_never_starts_a_day_early(fraction) -> None:
    # Ten seconds before Monday 00:00 in Lagos, plus a fraction of a second.
    start = datetime(2026, 7, 26, 22, 59, 50, tzinfo=UTC) + timedelta(seconds=fraction)
    # No point falls on the cut, or it would hide a wrong one.
    pings = [ping(t, BASE_LAT + t * 0.00003, start=start) for t in range(0, 64, 7)]
    by_day = classify(pings).eligible_seconds_by_day
    assert by_day == {"2026-07-26": 10, "2026-07-27": 53}
    # A window that ends on that midnight pays nothing on Monday.
    closed = classify(pings, window_end=datetime(2026, 7, 26, 23, 0, tzinfo=UTC))
    assert list(closed.eligible_seconds_by_day) == ["2026-07-26"]
    assert closed.eligible_seconds <= 10


def test_a_trip_starting_in_sundays_last_second_still_gets_its_monday_cut() -> None:
    start = datetime(2026, 7, 26, 22, 59, 59, 500_000, tzinfo=UTC)
    pings = [ping(t, BASE_LAT + t * 0.00003, start=start) for t in range(0, 61, 10)]
    assert classify(pings).eligible_seconds_by_day == {"2026-07-26": 1, "2026-07-27": 59}


def test_midnight_split_and_sub_second_intervals() -> None:
    # 23:50 -> 00:10 Lagos (22:50 -> 23:10 UTC).
    start = datetime(2026, 7, 20, 22, 50, tzinfo=UTC)
    pings = [ping(t, BASE_LAT + (t // 30) * 0.00081, start=start) for t in range(0, 1201, 30)]
    points = [(p.recorded_at, p.latitude, p.longitude) for p in pings]
    credited = credited_distance_m_by_day(pings=pings, breakdown=classify(pings))
    assert credited == {
        "2026-07-20": metres_along(points[:21]),
        "2026-07-21": metres_along(points[20:]),
    }
    # Two pings in the same whole second have no time slice, yet their
    # distance still counts when that instant is eligible.
    twin = [
        ping(0, BASE_LAT),
        ping(30, BASE_LAT + 0.00081),
        ping(30.4, BASE_LAT + 0.00082),
        ping(60, BASE_LAT + 0.00162),
    ]
    twin_points = [(p.recorded_at, p.latitude, p.longitude) for p in twin]
    assert credited_distance_m_by_day(pings=twin, breakdown=classify(twin)) == {
        "2026-07-20": metres_along(twin_points)
    }


def test_noisy_stationary_trace_jitter_is_bounded_and_long_stops_add_nothing() -> None:
    """Synthetic GPS noise (±5 m) while parked. A 4-minute stop counts as
    driving under D39, so its jitter is credited; a 10-minute stop is excluded
    whole. The measured jitter is the residual recorded for Batch B."""
    rng = random.Random(2026)

    def parked(seconds: int) -> list[EligibilityPing]:
        jitter = 5 / 111_320  # ~5 m in degrees of latitude
        return [
            ping(
                t, BASE_LAT + rng.uniform(-jitter, jitter), BASE_LON + rng.uniform(-jitter, jitter)
            )
            for t in range(0, seconds + 1, 10)
        ]

    short = parked(240)
    short_credit = credited_distance_m_by_day(pings=short, breakdown=classify(short))["2026-07-20"]
    assert 0 < short_credit <= 24 * 15  # at most ~15 m per 10 s interval
    long = parked(600)
    long_breakdown = classify(long)
    assert long_breakdown.eligible_seconds == 0
    assert credited_distance_m_by_day(pings=long, breakdown=long_breakdown) == {}


# --- Engine -------------------------------------------------------------------


def test_forty_hours_across_two_campaigns_pay_one_weekly_amount(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "week-two-jobs")
    other = second_campaign(db, settings, graph)
    first = work(db, settings, graph, TRIP_START, 20 * 3600)
    # One second short of 40 hours, then ten minutes more, on the other campaign's car.
    second = work(db, settings, other, TRIP_START + timedelta(days=1), 20 * 3600 - 1)
    third = work(db, settings, graph, TRIP_START + timedelta(days=2), 600)
    fourth = work(db, settings, other, TRIP_START + timedelta(days=3), 600)

    calcs = calculations_by_trip(db)
    assert [calcs[trip.id].final_payout for trip in (first, second, third, fourth)] == [
        Decimal("36000.00"),
        Decimal("35999.50"),
        Decimal("0.50"),
        Decimal("0.00"),
    ]
    calc = calcs[third.id]
    assert calc.formula_version == PAYOUT_V5
    assert calc.payout_metadata["seconds_by_day"] == {"2026-07-22": 600}
    assert calc.payout_metadata["seconds_before_by_week"] == {"2026-07-20": FULL_WEEK_SECONDS - 1}
    assert calc.amount_by_day == {"2026-07-22": "0.50"}
    assert calc.payout_metadata["stationary_detector"]["version"] == STATIONARY_POLICY_D39
    # Each entry stays on its own trip's campaign; a trip that earned nothing has none.
    entries = {entry.trip_session_id: entry for entry in fetch_earnings_ledger_entries(db)}
    assert set(entries) == {first.id, second.id, third.id}
    assert entries[second.id].campaign_id == other.campaign.id
    assert ledger_total(db) == DEMO_WEEKLY_AMOUNT_NAIRA

    # Idempotent retry: reuse, no second calculation or ledger entry.
    calculation, _, created = calculate(db, first.id, settings)
    assert created is False and calculation.id == calcs[first.id].id
    assert len(fetch_earnings_ledger_entries(db)) == 3

    async def breakdown():
        async with db() as session:
            return await driver_trip_earnings_breakdown(
                session, user_id=graph.driver.id, trip_id=third.id
            )

    driver_view = asyncio.run(breakdown())
    assert driver_view.formula_version == PAYOUT_V5
    [(day, seconds, metres, amount)] = driver_view.days
    assert (day, seconds, amount) == (date(2026, 7, 22), 600, Decimal("0.50"))
    assert metres == calc.distance_m_by_day["2026-07-22"]


def test_a_trip_across_sunday_midnight_pays_into_two_weeks(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "week-sunday")
    work(db, settings, graph, TRIP_START, 40 * 3600 - 600)
    # 23:30 on Sunday to 00:30 on Monday, Lagos time.
    crossing = work(db, settings, graph, datetime(2026, 7, 26, 22, 30, tzinfo=UTC), 3600)
    calc = calculations_by_trip(db)[crossing.id]
    assert calc.payout_metadata["seconds_by_day"] == {"2026-07-26": 1800, "2026-07-27": 1800}
    assert calc.payout_metadata["seconds_before_by_week"] == {
        "2026-07-20": FULL_WEEK_SECONDS - 600,
        "2026-07-27": 0,
    }
    # Ten minutes were left in the old week; the new week starts at nothing.
    assert calc.amount_by_day == {"2026-07-26": "300.00", "2026-07-27": "900.00"}
    assert ledger_total(db) == DEMO_WEEKLY_AMOUNT_NAIRA + Decimal("900.00")


def test_two_weekly_amounts_in_one_week_stop_for_a_person(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "week-mixed")
    other = second_campaign(db, settings, graph, weekly_amount_naira="50000.00")
    work(db, settings, graph, TRIP_START, 1800)
    later = work(db, settings, other, TRIP_START + timedelta(hours=1), 1800, overall="partial")
    assert later.result.stages[-1].reason == "payout_week_amounts_differ"
    assert later.id not in calculations_by_trip(db)
    assert ledger_total(db) == Decimal("900.00")
    # The next week holds only one amount and is priced.
    work(db, settings, other, TRIP_START + timedelta(days=7), 1800)


def test_insufficient_data_counts_no_time_and_no_money(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = build_payout_graph(db, settings, "week-insufficient")
    add_pings(db, trip_id=graph.trip.id, points=[(TRIP_START, BASE_LAT, BASE_LON, 10.0)])
    run_pipeline(db, graph.trip.id, settings)
    calc = fetch_payout_calculations(db)[0]
    assert calc.formula_version == PAYOUT_V5
    assert calc.status == "insufficient_data"
    assert calc.distance_m_by_day == {} and calc.amount_by_day == {}
    assert calc.payout_metadata["seconds_by_day"] == {}
    assert calc.final_payout == Decimal("0.00")
    assert fetch_earnings_ledger_entries(db) == []


def test_a_blocked_trip_counts_no_time_towards_later_trips(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    graph = build_payout_graph(db, settings, "week-blocked")
    later = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(hours=1))
    # The first trip's evidence is blocked (as a fraud/exclusion decision would).
    original_status = payouts_engine.payout_status

    def blocked_for_first(analytics, estimate):
        if analytics.trip_session_id == graph.trip.id:
            return PayoutCalculationStatus.BLOCKED.value
        return original_status(analytics, estimate)

    monkeypatch.setattr(payouts_engine, "payout_status", blocked_for_first)
    drive(db, settings, graph.trip)
    drive(db, settings, later)
    calcs = calculations_by_trip(db)
    blocked = calcs[graph.trip.id]
    assert blocked.status == "blocked"
    assert blocked.distance_m_by_day == {} and blocked.amount_by_day == {}
    assert blocked.final_payout == Decimal("0.00")
    assert calcs[later.id].payout_metadata["seconds_before_by_week"] == {"2026-07-20": 0}
    assert calcs[later.id].final_payout == Decimal("900.00")
    assert [e.trip_session_id for e in fetch_earnings_ledger_entries(db)] == [later.id]


def test_frozen_input_drift_is_flagged_never_requeued_or_repriced(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = build_payout_graph(db, settings, "week-stale")
    drive(db, settings, graph.trip)
    calc = fetch_payout_calculations(db)[0]

    async def drift():
        async with db() as session:
            await lift_guards(session, AssignmentRuleBinding)
            binding = await session.get(AssignmentRuleBinding, graph.binding.id)
            binding.weekly_amount_naira = Decimal("9000.00")  # test-only tampering
            await session.commit()
        async with db() as session:
            trip = await session.get(TripSession, graph.trip.id)
            binding = await session.get(AssignmentRuleBinding, graph.binding.id)
            stale = await payouts_engine._calculation_is_stale(
                session, calc, trip=trip, binding=binding
            )
            due = await find_unprocessed_trips(session, limit=10, settings=settings)
            return stale, due

    stale, due = asyncio.run(drift())
    assert stale is True
    assert due == []
    with pytest.raises(AppError) as exc_info:
        calculate(db, graph.trip.id, settings, strict_staleness=True)
    assert exc_info.value.code == "PAYOUT_CALCULATION_STALE"
    assert {s.stage: s.outcome for s in run_pipeline(db, graph.trip.id, settings).stages}[
        "payout"
    ] == "reused"
    assert [c.final_payout for c in fetch_payout_calculations(db)] == [calc.final_payout]


def test_a_trip_without_frozen_terms_is_not_priced(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = build_graph(db, "week-unbound", started_at=TRIP_START, ended_at=TRIP_END)
    create_payout_rule(db, campaign_id=graph.campaign.id, admin_id=graph.admin.id)
    add_pings(db, trip_id=graph.trip.id, points=moving_points(TRIP_START))
    result = run_pipeline(db, graph.trip.id, settings)
    assert result.overall == "partial"
    assert result.stages[-1].reason == "no_frozen_payout_terms"
    assert fetch_payout_calculations(db) == []


# --- Offers, acceptance and publishing ------------------------------------------


def test_an_offer_freezes_the_weekly_amount_and_acceptance_binds_it(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    graph = build_offered_graph(db, "week-offer")
    happened = []
    database_clock = payout_rules.database_clock
    acquire_lock = payout_rules.acquire_campaign_terms_lock

    async def record_clock(session):
        now = await database_clock(session)
        happened.append(now)
        return now

    async def record_lock(session, campaign_id):
        await acquire_lock(session, campaign_id)
        happened.append("locked")

    with monkeypatch.context() as patch:
        patch.setattr(payout_rules, "database_clock", record_clock)
        patch.setattr(payout_rules, "acquire_campaign_terms_lock", record_lock)
        revision, _, _ = publish(db, graph.campaign.id, graph.admin.id, effective_from="now")

    # Read under the lock: waiting for it must not date the start back.
    assert happened == ["locked", revision.effective_from]
    materialize_offer(db, settings, graph)

    async def offered():
        async with db() as session:
            return (await session.get(CampaignAssignment, graph.assignment.id)).offer_terms

    terms = asyncio.run(offered())
    assert terms["payout"]["formula_version"] == PAYOUT_V5
    assert terms["payout"]["weekly_amount_naira"] == "72000.00"
    assert not {"daily_rate_naira", "daily_target_miles"} & set(terms["payout"])
    assert terms["eligibility"]["stationary_policy_marker"] == STATIONARY_POLICY_D39
    assert terms["eligibility"]["stationary_window_seconds"] == 300

    accept_assignment(db, settings, user_id=graph.driver.id, assignment_id=graph.assignment.id)

    async def bound():
        async with db() as session:
            return await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == graph.assignment.id
                )
            )

    binding = asyncio.run(bound())
    assert binding.formula_version == PAYOUT_V5
    assert binding.revision_id == revision.id
    assert binding.stationary_policy_marker == STATIONARY_POLICY_D39
    assert binding.weekly_amount_naira == DEMO_WEEKLY_AMOUNT_NAIRA

    # A later revision changes nothing for the accepted assignment.
    publish(db, graph.campaign.id, graph.admin.id, weekly_amount_naira=Decimal("9800.00"))
    after = asyncio.run(bound())
    assert (after.id, after.weekly_amount_naira, after.revision_id) == (
        binding.id,
        DEMO_WEEKLY_AMOUNT_NAIRA,
        revision.id,
    )


def revision_payload(**overrides) -> dict:
    return {
        "effective_from": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        "weekly_amount_naira": str(DEMO_WEEKLY_AMOUNT_NAIRA),
        "reason": "synthetic publication",
        **overrides,
    }


def publish(db, campaign_id, admin_id, **overrides):
    payload = CampaignPayoutRevisionCreate(**revision_payload(**overrides))

    async def run():
        async with db() as session:
            result = await payout_rules.publish_payout_revision(
                session, campaign_id=campaign_id, payload=payload, actor_user_id=admin_id
            )
            await session.commit()
            return result

    return asyncio.run(run())


def test_publishing_validates_the_amount_and_is_audited(
    postgis_db_sessionmaker, postgis_db_client
) -> None:
    db, client = postgis_db_sessionmaker, postgis_db_client
    graph = build_offered_graph(db, "week-publish")
    url = f"/api/v1/admin/campaigns/{graph.campaign.id}/payout-revisions"
    headers = auth_headers(client, graph.admin.email, PASSWORD)
    for override in (
        {"daily_rate_naira": "140"},
        {"weekly_amount_naira": "0"},
        {"weekly_amount_naira": "1.001"},
        {"weekly_amount_naira": None},
        {"effective_from": "2020-01-01T00:00:00Z"},
        {"reason": " "},
        {"eligibility_params": {"stationary_window_min": 9}},
    ):
        response = client.post(url, headers=headers, json=revision_payload(**override))
        expected_status = 400 if override.get("effective_from") else 422
        assert response.status_code == expected_status, (override, response.text)
    created = client.post(url, headers=headers, json=revision_payload())
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["weekly_amount_naira"] == "72000.00"
    assert body["eligibility_params"] == D39_STOP_OVERLAY
    again = client.post(
        url, headers=headers, json=revision_payload(effective_from=body["effective_from"])
    )
    assert again.status_code == 400
    immediate = client.post(url, headers=headers, json=revision_payload(effective_from="now"))
    assert immediate.status_code == 400
    assert immediate.json()["error"]["code"] == "INVALID_PAYOUT_RULE_REVISION"
    listing = client.get(
        f"/api/v1/admin/campaigns/{graph.campaign.id}/payout-rules/{body['payout_rule_id']}/revisions",
        headers=headers,
    )
    assert [item["weekly_amount_naira"] for item in listing.json()["items"]] == ["72000.00"]
    events = {event.action: event for event in fetch_audit_events(db)}
    assert (
        events["admin.campaign_payout_rule.created"].event_metadata["formula_version"] == PAYOUT_V5
    )
    event = events["admin.payout_rule_revision.created"].event_metadata
    assert event["after"]["weekly_amount_naira"] == "72000.00"
    assert event["before"] is None


def test_configuration_contains_no_pay_policy_or_amount(settings) -> None:
    assert not any(
        name.startswith(("payout_automatic_", "payout_eligibility_"))
        or any(word in name for word in ("daily_rate", "weekly_amount", "full_week"))
        for name in type(settings).model_fields
    )


def test_pings_recorded_before_the_trip_start_add_no_distance() -> None:
    # The app may upload pings buffered up to 15 minutes before Start: the
    # driving they record is not part of the trip.
    pre = [ping(t, BASE_LAT + (t // 30) * 0.00081) for t in range(-600, 0, 30)]
    trip = [ping(t, BASE_LAT + (t // 30) * 0.00081) for t in range(0, 601, 30)]
    in_trip_only = credited_distance_m_by_day(pings=trip, breakdown=classify(trip))
    started = classify_session(
        session_started_at=T0,
        session_ended_at=T0 + timedelta(seconds=600),
        pings=pre + trip,
        window_start_at=None,
        window_end_at=None,
        params=D39_PARAMS,
        stationary_policy_marker=STATIONARY_POLICY_D39,
    )
    with_buffered = credited_distance_m_by_day(pings=pre + trip, breakdown=started)
    assert with_buffered == in_trip_only

    # An interval that straddles the start credits only its in-trip share.
    straddle = [ping(-30, BASE_LAT), ping(30, BASE_LAT + 0.00162), ping(60, BASE_LAT + 0.00243)]
    breakdown = classify_session(
        session_started_at=T0,
        session_ended_at=T0 + timedelta(seconds=60),
        pings=straddle,
        window_start_at=None,
        window_end_at=None,
        params=D39_PARAMS,
        stationary_policy_marker=STATIONARY_POLICY_D39,
    )
    first_half = Fraction(haversine(BASE_LAT, BASE_LON, BASE_LAT + 0.00162, BASE_LON)) / 2
    last = Fraction(haversine(BASE_LAT + 0.00162, BASE_LON, BASE_LAT + 0.00243, BASE_LON))
    assert credited_distance_m_by_day(pings=straddle, breakdown=breakdown) == {
        "2026-07-20": math.floor(first_half + last)
    }


def test_fractional_ping_timestamps_credit_their_full_distance() -> None:
    # Real phones stamp milliseconds: floored offsets must not shrink an
    # in-trip interval's distance (0.1 s -> 1.9 s floors to a 1 s span).
    pings = [
        ping(0.1, BASE_LAT),
        ping(1.9, BASE_LAT + 0.00005),
        ping(7.4, BASE_LAT + 0.0002),
        ping(12.95, BASE_LAT + 0.00035),
    ]
    breakdown = classify_session(
        session_started_at=T0,
        session_ended_at=T0 + timedelta(seconds=13),
        pings=pings,
        window_start_at=None,
        window_end_at=None,
        params=D39_PARAMS,
        stationary_policy_marker=STATIONARY_POLICY_D39,
    )
    points = [(p.recorded_at, p.latitude, p.longitude) for p in pings]
    assert credited_distance_m_by_day(pings=pings, breakdown=breakdown) == {
        "2026-07-20": metres_along(points)
    }


def test_payout_status_maps_insufficient_blocked_and_excluded() -> None:
    def status(analytics: str, estimate: str) -> str:
        return payouts_engine.payout_status(
            SimpleNamespace(status=analytics), SimpleNamespace(status=estimate)
        )

    assert status("computed", "estimated") == "calculated"
    assert status("insufficient_data", "estimated") == "insufficient_data"
    assert status("computed", "insufficient_data") == "insufficient_data"
    assert status("blocked", "estimated") == "blocked"
    assert status("computed", "excluded") == "blocked"
