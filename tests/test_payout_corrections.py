"""REQ-213: correction orders for one driver's pay week (D230).

The projection, the state machine, stale previews, one money effect under a
race, positive changes pending on their own release date, reversals, and the
week repriced in trip order across campaigns.
"""

import asyncio
from datetime import timedelta
from decimal import Decimal

import pytest
from conftest import auth_headers, fetch_audit_events, fetch_earnings_ledger_entries
from payout_correction_fixtures import (
    RELEASE_AT,
    correction_entries,
    create_order,
    drift_inputs,
    drop_pings,
    execute,
    mark_binding_unresolved,
    project,
    reload_order,
    seed_misposted_amount,
    service,
    set_trip_payout_status,
    void_trip_payout,
)
from payout_fixtures import (
    TRIP_START,
    add_trip,
    build_job,
    build_payout_graph,
    calculations_by_trip,
    drive,
    driver_totals,
    ledger_total,
    second_campaign,
    work,
)
from sqlalchemy import delete, select, text, update
from starlette import status as http_status
from test_trip_processing import PASSWORD, run_pipeline

from app.core.errors import AppError
from app.models.campaign import Campaign
from app.models.payout import (
    AssignmentRuleBinding,
    CampaignPayoutRule,
    CampaignPayoutRuleRevision,
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
    PayoutCorrectionOrderStatus,
)
from app.models.trip import TripSession
from app.services import payout_corrections
from app.services.payout_corrections import approve_correction_order
from app.services.payouts import corrections, engine
from app.services.payouts.breakdown import driver_trip_earnings_breakdown
from app.services.payouts.common import lagos_day_for

MONDAY = lagos_day_for(TRIP_START)
SUNDAY_NIGHT = TRIP_START.replace(day=26, hour=22, minute=30)  # 23:30 in Lagos


# --- The week, in trip order, on every campaign -------------------------------


def test_money_moves_to_a_later_trip_on_another_campaign_once(
    postgis_db_sessionmaker, settings
) -> None:
    """The first trip filled the week, so the second earned nothing; without the
    first, the second is paid, on its own campaign."""
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "co-other")
    other = second_campaign(db, settings, graph)
    first = work(db, settings, graph, TRIP_START, 40 * 3600)
    second = work(db, settings, other, TRIP_START + timedelta(days=2), 3600)
    assert calculations_by_trip(db)[second.id].final_payout == Decimal("0.00")
    assert len(fetch_earnings_ledger_entries(db)) == 1

    void_trip_payout(db, first.id)
    order = create_order(db, settings, graph)
    projected = {
        trip["trip_session_id"]: trip["delta_amount"] for trip in order.projected_delta["trips"]
    }
    assert projected == {str(first.id): "0.00", str(second.id): "1800.00"}
    executed, executed_now = execute(db, settings, order.id, graph.admin.id)
    assert executed_now
    [entry] = correction_entries(db)
    assert (entry.campaign_id, entry.trip_session_id) == (other.campaign.id, second.id)
    assert (entry.entry_type, entry.status) == ("adjustment", "pending")
    assert entry.release_at == RELEASE_AT
    assert entry.ledger_metadata["amount_by_day"] == {"2026-07-22": "1800.00"}
    assert ledger_total(db) == Decimal("1800.00")

    # The same order again, and a fresh look at the week, change nothing.
    again, executed_now = execute(db, settings, order.id, graph.admin.id)
    assert not executed_now and again.execution_result == executed.execution_result
    assert len(correction_entries(db)) == 1
    assert project(db, settings, graph).projected_delta["week_totals"]["delta_amount"] == "0.00"

    # A later trip is priced after the corrected hours, not the ones first paid.
    third = work(db, settings, graph, TRIP_START + timedelta(days=3), 3600)
    calc = calculations_by_trip(db)[third.id]
    assert calc.payout_metadata["seconds_before_by_week"] == {"2026-07-20": 3600}
    assert ledger_total(db) == Decimal("3600.00")


def test_corrected_hours_count_later_even_when_the_pay_did_not_change(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    # So small an amount that both trips round to nothing.
    graph = build_job(db, settings, "co-zero", weekly_amount_naira="0.01")
    first = work(db, settings, graph, TRIP_START, 3600)
    drop_pings(db, first.trip, 600, 600)
    order = create_order(db, settings, graph)
    executed, _ = execute(db, settings, order.id, graph.admin.id)
    [record] = executed.execution_result["trips"]
    assert (record["delta_amount"], record["entry_id"]) == ("0.00", None)
    assert record["seconds_by_day"] == {"2026-07-20": 3360}
    assert fetch_earnings_ledger_entries(db) == []

    later = work(db, settings, graph, TRIP_START + timedelta(hours=4), 3600)
    calc = calculations_by_trip(db)[later.id]
    assert calc.payout_metadata["seconds_before_by_week"] == {"2026-07-20": 3360}


def test_each_week_of_a_trip_is_corrected_without_moving_the_other(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "co-two-weeks")
    trip = work(db, settings, graph, SUNDAY_NIGHT, 3600).trip
    next_monday = MONDAY + timedelta(days=7)
    # Four minutes lost on Sunday, then eight on Monday.
    drop_pings(db, trip, 600, 600)
    drop_pings(db, trip, 2400, 2640)

    sunday = create_order(db, settings, graph, week=MONDAY)
    assert sunday.projected_delta["week_totals"]["delta_amount"] == "-120.00"
    execute(db, settings, sunday.id, graph.admin.id)
    monday = create_order(db, settings, graph, week=next_monday)
    assert monday.projected_delta["week_totals"]["delta_amount"] == "-240.00"
    execute(db, settings, monday.id, graph.admin.id)
    assert ledger_total(db) == Decimal("1440.00")

    view = service(
        db,
        lambda session: driver_trip_earnings_breakdown(
            session, user_id=graph.driver.id, trip_id=trip.id
        ),
    )
    assert view.superseded_by_recompute is True
    assert view.amount == Decimal("1440.00")
    assert [(day, seconds, amount) for day, seconds, _, amount in view.days] == [
        (MONDAY + timedelta(days=6), 1560, Decimal("780.00")),
        (next_monday, 1320, Decimal("660.00")),
    ]


def test_orders_for_two_weeks_of_one_trip_mend_it_once(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "co-two-orders")
    trip = work(db, settings, graph, SUNDAY_NIGHT, 3600)
    seed_misposted_amount(db, trip.id, "1700.00")
    orders = [
        create_order(db, settings, graph, week=MONDAY + timedelta(days=days)) for days in (0, 7)
    ]
    assert [o.projected_delta["week_totals"]["delta_amount"] for o in orders] == ["100.00"] * 2

    async def attempt(order_id):
        async with db() as session:
            try:
                await approve_correction_order(
                    session,
                    reason="Approve both weeks",
                    order_id=order_id,
                    actor_user_id=graph.admin.id,
                    release_at=RELEASE_AT,
                    request_metadata={},
                    settings=settings,
                )
                await session.commit()
                return "executed"
            except AppError as exc:
                return exc.code

    async def race():
        return await asyncio.wait_for(
            asyncio.gather(*(attempt(order.id) for order in orders)), timeout=20
        )

    assert sorted(asyncio.run(race())) == ["CORRECTION_ORDER_STALE", "executed"]
    assert [entry.amount for entry in correction_entries(db)] == [Decimal("100.00")]
    assert ledger_total(db) == Decimal("1800.00")


def test_a_trip_whose_evidence_is_blocked_is_never_paid_by_a_correction(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "co-blocked")
    status = engine.payout_status

    def blocked(analytics, estimate):
        if analytics.trip_session_id in blocked_ids:
            return "blocked"
        return status(analytics, estimate)

    blocked_ids = set()
    monkeypatch.setattr(engine, "payout_status", blocked)
    monkeypatch.setattr(corrections, "payout_status", blocked)
    first = work(db, settings, graph, TRIP_START, 1800)
    blocked_ids.add(first.id)
    second = work(db, settings, graph, TRIP_START + timedelta(hours=1), 1800)
    order = create_order(db, settings, graph)
    deltas = [trip["delta_amount"] for trip in order.projected_delta["trips"]]
    assert deltas == ["-900.00", "0.00"]
    execute(db, settings, order.id, graph.admin.id)
    assert ledger_total(db) == calculations_by_trip(db)[second.id].final_payout


def test_a_week_with_two_weekly_amounts_is_refused(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "co-mixed")
    other = second_campaign(db, settings, graph)
    work(db, settings, graph, TRIP_START, 1800)
    work(db, settings, other, TRIP_START + timedelta(hours=1), 1800)

    async def tamper(session):
        binding = await session.get(AssignmentRuleBinding, other.binding.id)
        binding.weekly_amount_naira = Decimal("50000.00")

    service(db, tamper)
    with pytest.raises(AppError) as refused:
        project(db, settings, graph)
    assert refused.value.code == "PAYOUT_WEEK_AMOUNTS_DIFFER"


def test_a_new_trip_in_the_week_makes_the_preview_stale(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = build_correction_graph(db, settings, "co-new-trip")
    drive(db, settings, graph.trip)
    order = create_order(db, settings, graph)
    # Never priced, so not in the preview, but it changes the week.
    unpriced = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(hours=1))
    with pytest.raises(AppError) as stale:
        execute(db, settings, order.id, graph.admin.id)
    assert stale.value.code == "CORRECTION_ORDER_STALE"

    # So does that trip closing on other GPS evidence, still unpriced.
    order = create_order(db, settings, graph)
    service(
        db,
        lambda session: session.execute(
            update(TripSession)
            .where(TripSession.id == unpriced.id)
            .values(evidence_manifest_root_sha256="f" * 64)
        ),
    )
    with pytest.raises(AppError) as stale:
        execute(db, settings, order.id, graph.admin.id)
    assert stale.value.code == "CORRECTION_ORDER_STALE"


def test_a_trip_whose_own_pay_is_not_posted_yet_is_not_corrected(
    postgis_db_sessionmaker, settings
) -> None:
    """The sweep still posts it; a correction first would pay the trip twice."""
    db = postgis_db_sessionmaker
    graph = build_correction_graph(db, settings, "co-unposted")
    drive(db, settings, graph.trip)
    service(db, lambda session: session.execute(delete(EarningsLedgerEntry)))
    with pytest.raises(AppError) as refused:
        create_order(db, settings, graph)
    assert refused.value.code == "PAYOUT_WEEK_ENTRY_MISSING"
    run_pipeline(db, graph.trip.id, settings)
    assert project(db, settings, graph).projected_delta["week_totals"]["delta_amount"] == "0.00"


@pytest.mark.parametrize(
    ("posted", "voided", "expected_delta", "left"),
    [
        ("900.00", False, "0.00", "700.00"),
        ("1000.00", False, "-100.00", "700.00"),
        ("900.00", True, "0.00", "-200.00"),
        ("100.00", False, "800.00", "700.00"),
    ],
)
def test_manual_deduction_survives_correction(
    postgis_db_sessionmaker, settings, posted, voided, expected_delta, left
):
    db = postgis_db_sessionmaker
    graph = build_correction_graph(db, settings, f"deduct-{posted}-{voided}")
    drive(db, settings, graph.trip)
    seed_misposted_amount(db, graph.trip.id, posted)

    async def deduct(session):
        credit = await session.scalar(
            select(EarningsLedgerEntry).where(EarningsLedgerEntry.trip_session_id == graph.trip.id)
        )
        session.add(
            EarningsLedgerEntry(
                driver_profile_id=credit.driver_profile_id,
                driver_user_id=credit.driver_user_id,
                campaign_id=credit.campaign_id,
                trip_session_id=credit.trip_session_id,
                vehicle_id=credit.vehicle_id,
                entry_type="reversal",
                status="available",
                amount=Decimal("200.00"),
                currency=credit.currency,
                occurred_at=credit.occurred_at,
                ledger_metadata={
                    "source_entry_id": str(credit.id),
                    "lagos_day": MONDAY.isoformat(),
                },
            )
        )
        if voided:
            credit.status = "voided"

    service(db, deduct)
    order = create_order(db, settings, graph, reason="Keep the staff deduction")
    assert order.projected_delta["week_totals"]["delta_amount"] == expected_delta
    execute(db, settings, order.id, graph.admin.id)
    assert ledger_total(db) == Decimal(left)


def build_correction_graph(db, settings, tag):
    """One 30-minute trip in the area: 900.00 of the demo amount."""
    return build_payout_graph(db, settings, tag)


# --- Projection + create (C1) ------------------------------------------------


def test_unresolved_binding_rejects_correction_projection_without_writes(
    postgis_db_sessionmaker, settings
) -> None:
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-rm2-old")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    original_entries = fetch_earnings_ledger_entries(postgis_db_sessionmaker)
    original_entry_ids = [entry.id for entry in original_entries]
    mark_binding_unresolved(postgis_db_sessionmaker, graph.assignment.id)

    try:
        create_order(postgis_db_sessionmaker, settings, graph)
        raise AssertionError("expected unresolved binding to reject projection")
    except AppError as exc:
        assert exc.code == "PAYOUT_STATIONARY_POLICY_UNRESOLVED"

    assert [
        entry.id for entry in fetch_earnings_ledger_entries(postgis_db_sessionmaker)
    ] == original_entry_ids
    assert correction_entries(postgis_db_sessionmaker) == []
    breakdown = service(
        postgis_db_sessionmaker,
        lambda session: driver_trip_earnings_breakdown(
            session, user_id=graph.driver.id, trip_id=graph.trip.id
        ),
    )
    assert breakdown.amount == Decimal("900.00")


def test_unresolved_binding_rejects_approved_execution_atomically(
    postgis_db_sessionmaker, settings
) -> None:
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-rm2-exec")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    order, approver = prepared_order(postgis_db_sessionmaker, settings, graph, "co-rm2-exec")
    mark_binding_unresolved(postgis_db_sessionmaker, graph.assignment.id)

    try:
        execute(postgis_db_sessionmaker, settings, order.id, approver.id)
        raise AssertionError("expected unresolved binding to reject execution")
    except AppError as exc:
        assert exc.code == "PAYOUT_STATIONARY_POLICY_UNRESOLVED"

    reloaded = reload_order(postgis_db_sessionmaker, order.id)
    assert reloaded.status == PayoutCorrectionOrderStatus.DRAFT.value
    assert reloaded.executed_at is None
    assert reloaded.execution_result is None
    assert correction_entries(postgis_db_sessionmaker) == []


def test_create_projects_value_complete_draft_and_matches_dry_run_endpoint(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-create")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    seed_misposted_amount(postgis_db_sessionmaker, graph.trip.id, "450.00")

    admin_headers = auth_headers(postgis_db_client, graph.admin.email, PASSWORD)
    week = {
        "driver_profile_id": str(graph.profile.id),
        "lagos_week_start": MONDAY.isoformat(),
    }

    # Read-only dry-run first: same PR6 core, no state created.
    projection = postgis_db_client.get(
        "/api/v1/admin/payouts/week-projection",
        headers=admin_headers,
        params=week,
    )
    assert projection.status_code == http_status.HTTP_200_OK
    projected = projection.json()
    assert projected["projected_delta"]["week_totals"]["delta_amount"] == "450.00"

    response = postgis_db_client.post(
        "/api/v1/admin/payouts/correction-orders",
        headers=admin_headers,
        json={**week, "reason": "historical posting was too low"},
    )
    assert response.status_code == http_status.HTTP_201_CREATED
    body = response.json()
    assert body["status"] == "draft"
    assert body["projection_fingerprint"] == projected["projection_fingerprint"]
    assert body["projected_at"] is not None
    trips = body["projected_delta"]["trips"]
    assert len(trips) == 1
    # Per-trip old vs new amounts, Decimal strings on the wire (§6.4.4).
    assert trips[0]["previous_posted_amount"] == "450.00"
    # The same trip in words for staff: its campaign, its start and its time.
    assert trips[0]["campaign_name"] == graph.campaign.name
    assert trips[0]["started_at"] == graph.trip.started_at.isoformat()
    assert trips[0]["previous_eligible_seconds"] == trips[0]["eligible_seconds"] > 0
    assert trips[0]["target_amount"] == "900.00"
    assert trips[0]["delta_amount"] == "450.00"
    assert body["projected_delta"]["week_totals"]["projected_adjustment_count"] == 1

    detail = postgis_db_client.get(
        f"/api/v1/admin/payouts/correction-orders/{body['id']}",
        headers=admin_headers,
    )
    assert detail.status_code == http_status.HTTP_200_OK
    assert detail.json() == body

    listed = postgis_db_client.get(
        "/api/v1/admin/payouts/correction-orders",
        headers=admin_headers,
        params={"driver_profile_id": str(graph.profile.id)},
    )
    assert listed.status_code == http_status.HTTP_200_OK
    assert listed.json()["total"] == 1
    assert listed.json()["items"][0]["id"] == body["id"]

    # Nothing was written by projecting: the day's money is untouched.
    assert correction_entries(postgis_db_sessionmaker) == []


def test_correction_endpoints_require_admin(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-perm")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    week = {
        "driver_profile_id": str(graph.profile.id),
        "lagos_week_start": MONDAY.isoformat(),
    }
    body = {**week, "reason": "perm probe"}
    assert (
        postgis_db_client.post("/api/v1/admin/payouts/correction-orders", json=body).status_code
        == http_status.HTTP_401_UNAUTHORIZED
    )
    driver_headers = auth_headers(postgis_db_client, graph.driver.email, PASSWORD)
    assert (
        postgis_db_client.post(
            "/api/v1/admin/payouts/correction-orders",
            json=body,
            headers=driver_headers,
        ).status_code
        == http_status.HTTP_403_FORBIDDEN
    )
    assert (
        postgis_db_client.get(
            "/api/v1/admin/payouts/week-projection",
            headers=driver_headers,
            params=week,
        ).status_code
        == http_status.HTTP_403_FORBIDDEN
    )


# --- State machine (C1) ------------------------------------------------------


# --- Stale projection (C2) ---------------------------------------------------


def test_input_drift_marks_order_stale_at_execute_with_no_money_effect(
    postgis_db_sessionmaker, settings
) -> None:
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-stale-exec")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    seed_misposted_amount(postgis_db_sessionmaker, graph.trip.id, "450.00")
    order, approver = prepared_order(postgis_db_sessionmaker, settings, graph, "co-stale-exec")

    drift_inputs(postgis_db_sessionmaker, graph)

    try:
        execute(postgis_db_sessionmaker, settings, order.id, approver.id)
        raise AssertionError("expected CORRECTION_ORDER_STALE")
    except AppError as exc:
        assert exc.code == "CORRECTION_ORDER_STALE"

    reloaded = reload_order(postgis_db_sessionmaker, order.id)
    assert reloaded.status == PayoutCorrectionOrderStatus.STALE.value
    assert reloaded.executed_at is None
    assert reloaded.execution_result is None
    assert correction_entries(postgis_db_sessionmaker) == []


# --- Execution (C3) ----------------------------------------------------------


def test_concurrent_double_execute_has_exactly_one_money_effect(
    postgis_db_sessionmaker, settings
) -> None:
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-race")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    seed_misposted_amount(postgis_db_sessionmaker, graph.trip.id, "450.00")
    order, approver = prepared_order(postgis_db_sessionmaker, settings, graph, "co-race")

    async def attempt():
        async with postgis_db_sessionmaker() as session:
            result_order, executed_now = await approve_correction_order(
                session,
                reason="Approve the checked correction",
                order_id=order.id,
                actor_user_id=approver.id,
                release_at=RELEASE_AT,
                request_metadata={"source": "race"},
                settings=settings,
            )
            await session.commit()
            return result_order.execution_result, executed_now

    async def race():
        return await asyncio.gather(attempt(), attempt())

    outcomes = asyncio.run(race())
    executed_flags = sorted(executed_now for _, executed_now in outcomes)
    assert executed_flags == [False, True]
    # The loser replays the winner's recorded result, never recomputing.
    assert outcomes[0][0] == outcomes[1][0]

    entries = correction_entries(postgis_db_sessionmaker)
    assert len(entries) == 1
    assert entries[0].amount == Decimal("450.00")


def test_execution_is_atomic_when_a_late_failure_rolls_back(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    """A crash after the ledger writes but before commit leaves NOTHING: no
    entries, no execution_result, order still approved — the retry re-runs
    under a fresh fingerprint check."""
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-atomic")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    seed_misposted_amount(postgis_db_sessionmaker, graph.trip.id, "450.00")
    order, approver = prepared_order(postgis_db_sessionmaker, settings, graph, "co-atomic")

    def boom(*args, **kwargs):
        raise RuntimeError("simulated crash after ledger writes")

    monkeypatch.setattr(payout_corrections, "create_audit_event", boom)

    async def failing_execute():
        async with postgis_db_sessionmaker() as session:
            await approve_correction_order(
                session,
                reason="Approve the checked correction",
                order_id=order.id,
                actor_user_id=approver.id,
                release_at=RELEASE_AT,
                request_metadata={},
                settings=settings,
            )
            await session.commit()

    try:
        asyncio.run(failing_execute())
        raise AssertionError("expected RuntimeError")
    except RuntimeError:
        pass

    assert correction_entries(postgis_db_sessionmaker) == []
    reloaded = reload_order(postgis_db_sessionmaker, order.id)
    assert reloaded.status == PayoutCorrectionOrderStatus.DRAFT.value
    assert reloaded.execution_result is None

    monkeypatch.undo()
    _, executed_now = execute(postgis_db_sessionmaker, settings, order.id, approver.id)
    assert executed_now is True
    assert len(correction_entries(postgis_db_sessionmaker)) == 1


def test_positive_deltas_stay_pending_even_when_the_trip_is_available(
    postgis_db_sessionmaker, settings
) -> None:
    """No API-reachable path creates a non-pending positive delta: even with
    the trip's payout already AVAILABLE, the correction adjustment posts as
    pending with its own release_at, and available money does not move."""
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-pending")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    set_trip_payout_status(
        postgis_db_sessionmaker,
        graph.trip.id,
        EarningsLedgerEntryStatus.AVAILABLE.value,
    )
    seed_misposted_amount(postgis_db_sessionmaker, graph.trip.id, "450.00")
    totals_before = driver_totals(postgis_db_sessionmaker, settings, graph.driver.id)
    order, approver = prepared_order(postgis_db_sessionmaker, settings, graph, "co-pending")

    execute(postgis_db_sessionmaker, settings, order.id, approver.id)

    entries = correction_entries(postgis_db_sessionmaker)
    assert len(entries) == 1
    assert entries[0].entry_type == EarningsLedgerEntryType.ADJUSTMENT.value
    assert entries[0].status == EarningsLedgerEntryStatus.PENDING.value
    assert entries[0].release_at == RELEASE_AT

    totals_after = driver_totals(postgis_db_sessionmaker, settings, graph.driver.id)
    # Pending grew by the delta; available is untouched until MNY-03A's
    # release sweep consumes release_at.
    assert totals_after.pending_amount == totals_before.pending_amount + Decimal("450.00")
    assert totals_after.available_amount == totals_before.available_amount


def test_negative_delta_posts_reversal_without_debt_handling(
    postgis_db_sessionmaker, settings
) -> None:
    """MNY-11A boundary: a downward correction posts a positive-amount
    reversal (netted negative); no carry-forward debt is created here even if
    later reversals could exceed the day's balance."""
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-negative")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    seed_misposted_amount(postgis_db_sessionmaker, graph.trip.id, "1050.00")
    totals_before = driver_totals(postgis_db_sessionmaker, settings, graph.driver.id)
    order, approver = prepared_order(postgis_db_sessionmaker, settings, graph, "co-negative")

    # Negative-only corrections need no release_at (Q22 covers positives).
    executed, executed_now = execute(
        postgis_db_sessionmaker, settings, order.id, approver.id, release_at=None
    )
    assert executed_now is True
    assert executed.execution_result["reversal_count"] == 1
    assert executed.execution_result["adjustment_count"] == 0

    entries = correction_entries(postgis_db_sessionmaker)
    assert len(entries) == 1
    assert entries[0].entry_type == EarningsLedgerEntryType.REVERSAL.value
    assert entries[0].amount == Decimal("150.00")
    assert entries[0].release_at is None
    totals_after = driver_totals(postgis_db_sessionmaker, settings, graph.driver.id)
    assert totals_after.pending_amount == totals_before.pending_amount - Decimal("150.00")


def test_paid_trip_correction_inserts_available_reversal_without_terminal_rewrite(
    postgis_db_sessionmaker,
    settings,
) -> None:
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "co-paid-negative")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    set_trip_payout_status(
        postgis_db_sessionmaker,
        graph.trip.id,
        EarningsLedgerEntryStatus.PAID.value,
    )
    seed_misposted_amount(postgis_db_sessionmaker, graph.trip.id, "1050.00")
    order, approver = prepared_order(
        postgis_db_sessionmaker,
        settings,
        graph,
        "co-paid-negative",
    )

    async def install_paid_terminal_guard() -> None:
        async with postgis_db_sessionmaker() as session:
            await session.execute(
                text(
                    """
                    CREATE FUNCTION test_reject_paid_ledger_rewrite()
                    RETURNS trigger AS $$
                    BEGIN
                      IF OLD.status = 'paid' AND NEW.status <> OLD.status THEN
                        RAISE EXCEPTION 'paid ledger status is terminal';
                      END IF;
                      RETURN NEW;
                    END;
                    $$ LANGUAGE plpgsql
                    """
                )
            )
            await session.execute(
                text(
                    "CREATE TRIGGER test_paid_ledger_terminal "
                    "BEFORE UPDATE ON earnings_ledger_entries FOR EACH ROW "
                    "EXECUTE FUNCTION test_reject_paid_ledger_rewrite()"
                )
            )
            await session.commit()

    asyncio.run(install_paid_terminal_guard())
    execute(postgis_db_sessionmaker, settings, order.id, approver.id, release_at=None)

    entries = correction_entries(postgis_db_sessionmaker)
    assert len(entries) == 1
    assert entries[0].entry_type == EarningsLedgerEntryType.REVERSAL.value
    assert entries[0].status == EarningsLedgerEntryStatus.AVAILABLE.value


# --- Frozen terms --------------------------------------------------------------


def test_the_week_is_repriced_from_frozen_terms_only(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = build_correction_graph(db, settings, "co-frozen")
    drive(db, settings, graph.trip)
    before = project(db, settings, graph)
    [target] = before.computation.targets
    assert (target.target_amount, target.delta_amount) == (Decimal("900.00"), Decimal("0.00"))
    assert target.governing_values["binding_id"] == graph.binding.id
    assert target.governing_values["weekly_amount_naira"] == "72000.00"

    async def edit_live_rows(session):
        rule = await session.get(CampaignPayoutRule, graph.rule.id)
        rule.currency = "USD"
        await session.execute(
            update(Campaign)
            .where(Campaign.id == graph.campaign.id)
            .values(
                start_at=graph.trip.ended_at + timedelta(days=10),
                end_at=graph.trip.ended_at + timedelta(days=20),
            )
        )

    service(db, edit_live_rows)
    assert project(db, settings, graph).fingerprint == before.fingerprint


def test_a_voided_trip_is_owed_nothing(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = build_correction_graph(db, settings, "co-void")
    drive(db, settings, graph.trip)
    void_trip_payout(db, graph.trip.id)
    order = create_order(db, settings, graph)
    executed, _ = execute(db, settings, order.id, graph.admin.id, release_at=None)
    [record] = executed.execution_result["trips"]
    assert (record["previous_posted_amount"], record["target_amount"]) == ("0.00", "0.00")
    assert record["delta_amount"] == "0.00" and record["voided"] is True


def test_disagreeing_currencies_are_refused(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = build_correction_graph(db, settings, "co-currency")
    drive(db, settings, graph.trip)

    def set_currencies(revision_currency, ledger_currency):
        async def run(session):
            revision = await session.get(CampaignPayoutRuleRevision, graph.revision.id)
            revision.currency = revision_currency
            await session.execute(
                update(EarningsLedgerEntry)
                .where(EarningsLedgerEntry.trip_session_id == graph.trip.id)
                .values(currency=ledger_currency)
            )

        service(db, run)

    for currencies, code in (
        (("USD", "NGN"), "INVALID_PAYOUT_RULE"),
        (("NGN", "USD"), "PAYOUT_WEEK_CURRENCY_MISMATCH"),
    ):
        set_currencies(*currencies)
        with pytest.raises(AppError) as refused:
            project(db, settings, graph)
        assert refused.value.code == code


def prepared_order(db_sessionmaker, settings, graph, tag):
    """A saved draft is ready for its creator to approve and apply."""
    return create_order(db_sessionmaker, settings, graph), graph.admin


def test_same_admin_approves_applies_and_replays_with_required_reason(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    graph = build_correction_graph(postgis_db_sessionmaker, settings, "one-admin-correction")
    drive(postgis_db_sessionmaker, settings, graph.trip)
    seed_misposted_amount(postgis_db_sessionmaker, graph.trip.id, "450.00")
    order = create_order(postgis_db_sessionmaker, settings, graph)
    headers = auth_headers(postgis_db_client, graph.admin.email, PASSWORD)
    url = f"/api/v1/admin/payouts/correction-orders/{order.id}/approve"
    assert postgis_db_client.post(url, headers=headers, json={"reason": "  "}).status_code == 422
    body = {"reason": "Checked the corrected distance", "release_at": RELEASE_AT.isoformat()}
    response = postgis_db_client.post(url, headers=headers, json=body)
    assert response.status_code == 200, response.text
    stored = reload_order(postgis_db_sessionmaker, order.id)
    assert stored.status == "executed"
    assert stored.approved_by_user_id == stored.executed_by_user_id == graph.admin.id
    assert len(correction_entries(postgis_db_sessionmaker)) == 1
    replay = postgis_db_client.post(url, headers=headers, json=body)
    assert replay.status_code == 200, replay.text
    assert len(correction_entries(postgis_db_sessionmaker)) == 1
    audits = [
        e
        for e in fetch_audit_events(postgis_db_sessionmaker)
        if e.action == "admin.payout_correction_order.approved"
    ]
    assert len(audits) == 1 and audits[0].event_metadata["reason"] == body["reason"]
