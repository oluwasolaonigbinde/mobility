"""One bank transfer per driver for each pay week: which pay goes, and when
(REQ-361, REQ-408, D231)."""

import asyncio
from datetime import datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from payout_fixtures import (
    PAY_DAY,
    SUNDAY_NIGHT,
    TRIP_START,
    WEEK,
    add_adjustment,
    add_flag,
    add_payee,
    add_trip,
    clean_graph,
    copy_trips,
    deduct,
    drive,
    entry_for,
    execute,
    fetch,
    in_session,
    install_automatic,
    lines,
    pause,
    pay,
    provider_says,
    ready_total,
    release_all,
    run_week,
    second_campaign,
    send_due,
    set_trip,
    trip_money_position,
    work,
)
from sqlalchemy import update

from app.adapters.disbursement import FakeDisbursementAdapter
from app.core.errors import AppError
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutAutomaticRun,
    PayoutBatch,
    PayoutRecoveryOffset,
)
from app.models.payout import EarningsLedgerEntry
from app.services import automatic_payouts as automatic
from app.services.disbursements import pay_drivers
from app.services.payout_balances import driver_money_balance
from app.services.payout_operations import campaign_money_position, payable_driver_rows
from app.services.payout_selection import ready_driver_pay

# A half hour is paid ₦1,000: 40 hours for ₦80,000.
WEEKLY = Decimal("80000.00")
THOUSAND = Decimal("1000.00")
NEXT_PAY_DAY = PAY_DAY + timedelta(days=7)
A_DAY_LATER = PAY_DAY + timedelta(hours=24)


def paid_graph(db, settings, tag, **terms):
    return clean_graph(
        db, settings, f"{tag}-{uuid4().hex[:6]}", weekly_amount_naira=WEEKLY, **terms
    )


def reasons(db, settings, graph, *, now=PAY_DAY) -> dict:
    """{trip: why a person must pay it, or None} for what the driver can be sent."""

    async def read(session):
        ready = await ready_driver_pay(
            session, now=now, settings=settings, driver_ids=[graph.profile.id]
        )
        return {item.trip.id: item.reason for pay in ready for item in pay.entries}

    return in_session(db, read)


# --- one transfer -----------------------------------------------------------------


def test_forty_three_trips_of_a_week_are_one_transfer(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "many", payee=False)
    trips = copy_trips(db, graph, [TRIP_START + timedelta(hours=2 * n) for n in range(1, 43)])
    add_payee(db, graph)

    # The first payment to a bank account is a person's: the driver's whole week.
    assert run_week(db, settings)["line_count"] == 0
    assert pay(db, graph) == {
        "driver_count": 1,
        "total_amount": 43 * THOUSAND,
        "currency": "NGN",
        "queued": True,
    }
    [line] = lines(db)
    assert line.amount == 43 * THOUSAND
    assert line.paid == {trip.id: THOUSAND for trip in [graph.trip, *trips]}

    fake = FakeDisbursementAdapter()
    assert send_due(db, settings, fake) == ["resolved"]
    [(_, [sent])] = fake.calls
    assert Decimal(sent.instruction["amount"]) == 43 * THOUSAND
    provider_says(db, fake, line.id, "succeeded")
    assert [row.status for row in lines(db)] == ["succeeded"]
    assert {entry.status for entry in fetch(db, EarningsLedgerEntry)} == {"paid"}

    # The account has been paid now, so the next week goes out by itself.
    [later] = copy_trips(db, graph, [TRIP_START + timedelta(days=7)])
    assert run_week(db, settings, now=NEXT_PAY_DAY)["line_count"] == 1
    assert lines(db)[1].paid == {later.id: THOUSAND}


def test_more_than_two_hundred_trips_are_still_one_transfer(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "limit")
    copy_trips(
        db,
        graph,
        [TRIP_START + timedelta(minutes=35 * n) for n in range(1, 206)],
        amount="100.00",
    )
    result = run_week(db, settings)
    assert (result["line_count"], result["total_amount"]) == (1, "21500.00")
    assert len(lines(db)[0].paid) == 206


def test_two_campaigns_in_one_transfer_are_each_charged_their_own_part(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "two")
    other = second_campaign(db, settings, graph, weekly_amount_naira=WEEKLY)
    worked = work(db, settings, other, TRIP_START + timedelta(days=1), 3600)
    release_all(db)
    run_week(db, settings)
    [line] = lines(db)
    assert line.paid == {graph.trip.id: THOUSAND, worked.id: 2 * THOUSAND}
    fake = FakeDisbursementAdapter()
    send_due(db, settings, fake)
    provider_says(db, fake, line.id, "succeeded")
    for campaign, amount in ((graph.campaign, THOUSAND), (other.campaign, 2 * THOUSAND)):
        position = in_session(
            db, lambda session, c=campaign: campaign_money_position(session, campaign_id=c.id)
        )
        [row] = position["items"]
        assert (row["cash_paid"], row["unpaid_amount"]) == (amount, Decimal("0"))


# --- ended weeks, ready drivers, one day's wait --------------------------------------


def test_nobody_is_paid_for_a_week_that_has_not_ended(postgis_db_sessionmaker, settings) -> None:
    """Finance's Pay too, for a first payment as well."""
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "early")
    just_before = datetime.fromisoformat("2026-07-26T22:59:59+00:00")  # 23:59:59 in Lagos
    assert run_week(db, settings, now=just_before)["line_count"] == 0
    assert in_session(db, payable_driver_rows, now=just_before) == []
    with pytest.raises(AppError) as refused:
        pay(db, graph, now=just_before, expected=THOUSAND)
    assert refused.value.code == "PAYOUT_AMOUNT_CHANGED"
    assert lines(db) == []

    monday = just_before + timedelta(seconds=1)
    [row] = in_session(db, payable_driver_rows, now=monday)
    assert row["amount"] == THOUSAND
    pay(db, graph, now=monday, expected=THOUSAND)
    assert len(lines(db)) == 1


def test_a_trip_across_sunday_midnight_is_paid_whole_with_the_week_it_ends_in(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "sunday")
    across = work(db, settings, graph, SUNDAY_NIGHT, 1800)  # 23:45 to 00:15 in Lagos
    release_all(db)
    run_week(db, settings)
    run_week(db, settings, now=NEXT_PAY_DAY)
    first, second = lines(db)
    assert (first.week, first.paid) == (WEEK, {graph.trip.id: THOUSAND})
    assert (second.week, second.paid) == (WEEK + timedelta(days=7), {across.id: THOUSAND})


def test_an_open_trip_holds_only_its_driver_until_it_ends(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    """A trip still open on Monday, later ended with a Sunday time, goes in the same
    transfer as the rest of the week."""
    db = postgis_db_sessionmaker
    install_automatic(db)
    waiting = paid_graph(db, settings, "open")
    other = paid_graph(db, settings, "closed")
    [late] = copy_trips(db, waiting, [SUNDAY_NIGHT - timedelta(hours=2)])
    set_trip(db, late.id, status="active", ended_at=None, sealed_at=None, seal_reason=None)
    run_week(db, settings)
    assert [line.driver for line in lines(db)] == [other.profile.id]

    ended = {key: getattr(late, key) for key in ("status", "ended_at", "sealed_at", "seal_reason")}
    set_trip(db, late.id, **ended)
    run_week(db, settings, now=PAY_DAY + timedelta(hours=2))
    assert lines(db)[1].paid == {waiting.trip.id: THOUSAND, late.id: THOUSAND}


def test_an_unpriced_trip_holds_only_its_driver_and_only_until_tuesday(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    waiting = paid_graph(db, settings, "late")
    other = paid_graph(db, settings, "ontime")
    unpriced = add_trip(db, settings, waiting, started_at=TRIP_START + timedelta(days=3))
    fake = FakeDisbursementAdapter()
    run_week(db, settings, adapter=fake)
    almost = datetime.fromisoformat("2026-07-27T22:59:59+00:00")
    run_week(db, settings, adapter=fake, now=almost)
    assert [line.driver for line in lines(db)] == [other.profile.id]
    with pytest.raises(AppError):
        pay(db, waiting, now=almost, expected=THOUSAND)

    # A day after the week ended the clean pay goes; what was not ready follows later.
    run_week(db, settings, adapter=fake, now=almost + timedelta(seconds=1))
    assert lines(db)[1].paid == {waiting.trip.id: THOUSAND}
    drive(db, settings, unpriced)
    release_all(db)
    run_week(db, settings, adapter=fake, now=NEXT_PAY_DAY)
    assert lines(db)[2].paid == {unpriced.id: THOUSAND}


def test_a_check_that_never_finishes_beside_a_held_trip(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    """Pay stuck before its release check delays the driver one day and is told to
    Finance; held pay delays nothing."""
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "stuck")
    stuck, held = copy_trips(db, graph, [TRIP_START + timedelta(days=day) for day in (1, 2)])
    pending = update(EarningsLedgerEntry).values(status="pending")
    execute(db, pending.where(EarningsLedgerEntry.trip_session_id == held.id))
    add_flag(db, graph, trip=held, flag_status="open")
    assert reasons(db, settings, graph) == {graph.trip.id: None, stuck.id: None}
    execute(db, pending.where(EarningsLedgerEntry.trip_session_id == stuck.id))
    assert reasons(db, settings, graph) == {}
    run_week(db, settings)
    assert lines(db) == []

    run_week(db, settings, now=A_DAY_LATER)
    assert lines(db)[0].paid == {graph.trip.id: THOUSAND}

    def scan(now):
        return in_session(db, lambda s: automatic.scan_unpriced_trip_alerts(s, now=now))

    assert (scan(A_DAY_LATER), scan(A_DAY_LATER)) == (1, 0)
    [alert] = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "unpriced_trip")
    assert (alert.detail["trip_session_id"], alert.detail["waiting_for"]) == (
        str(stuck.id),
        "release",
    )
    assert alert.resolved_at is None
    release_all(db)
    scan(A_DAY_LATER)
    [alert] = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "unpriced_trip")
    assert alert.resolved_at is not None


# --- the run --------------------------------------------------------------------------


def test_a_crash_between_two_drivers_leaves_one_paid_and_the_next_run_does_the_other(
    postgis_db_sessionmaker, settings, accounts_paid_before, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graphs = [paid_graph(db, settings, f"crash{n}") for n in range(2)]
    real, calls = automatic.queue_driver_payments, []

    async def second_fails(session, **kwargs):
        calls.append(kwargs)
        result = await real(session, **kwargs)
        if len(calls) == 2:
            raise RuntimeError("synthetic crash")
        return result

    monkeypatch.setattr(automatic, "queue_driver_payments", second_fails)
    result = run_week(db, settings)
    assert (result["line_count"], result["failed_drivers"]) == (1, 1)
    assert result["total_amount"] == "1000.00"
    [done] = lines(db)

    monkeypatch.setattr(automatic, "queue_driver_payments", real)
    assert run_week(db, settings)["line_count"] == 1
    assert run_week(db, settings)["line_count"] == 0
    assert {line.driver for line in lines(db)} == {graph.profile.id for graph in graphs}
    assert lines(db)[0].id == done.id
    # A run that paid nobody leaves no row; Finance's "last run" is the last that did.
    assert sorted(run.line_count for run in fetch(db, PayoutAutomaticRun)) == [1, 1]
    assert len(fetch(db, PayoutBatch)) == 2


def test_two_sweeps_at_once_pay_each_driver_once(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graphs = [paid_graph(db, settings, f"twice{n}") for n in range(2)]

    async def both():
        return await asyncio.gather(
            *(
                automatic.run_automatic_payouts(
                    db, settings=settings, adapter=FakeDisbursementAdapter(), now=PAY_DAY
                )
                for _ in range(2)
            )
        )

    results = asyncio.run(both())
    assert [result["failed_drivers"] for result in results] == [0, 0]
    assert sum(result["line_count"] for result in results) == 2
    assert {line.driver for line in lines(db)} == {graph.profile.id for graph in graphs}


def test_the_run_and_finance_at_once_pay_a_driver_once(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "race")

    async def finance():
        async with db() as session:
            try:
                await pay_drivers(
                    session,
                    request_id=uuid4(),
                    driver_profile_ids=(graph.profile.id,),
                    expected_total=THOUSAND,
                    currency="NGN",
                    actor_user_id=graph.admin.id,
                    adapter=FakeDisbursementAdapter(),
                )
                await session.commit()
                return 1
            except AppError as exc:
                assert exc.code == "PAYOUT_AMOUNT_CHANGED"
                return 0

    async def both():
        return await asyncio.gather(
            finance(),
            automatic.run_automatic_payouts(
                db, settings=settings, adapter=FakeDisbursementAdapter(), now=PAY_DAY
            ),
        )

    paid, result = asyncio.run(both())
    assert paid + result["line_count"] == 1 and result["failed_drivers"] == 0
    assert [line.amount for line in lines(db)] == [THOUSAND]


def test_a_pause_over_the_weekend_delays_the_week_and_loses_nothing(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "pause")
    pause(db, graph)
    assert run_week(db, settings) == {"outcome": "paused"}
    # Everything is Finance's to send while the run is paused.
    [row] = in_session(db, payable_driver_rows, now=PAY_DAY)
    assert (row["amount"], row["reason"]) == (THOUSAND, "automatic_paused")
    pause(db, graph, paused=False)
    assert run_week(db, settings, now=PAY_DAY + timedelta(days=2))["line_count"] == 1
    assert lines(db)[0].paid == {graph.trip.id: THOUSAND}


def test_the_weekly_ceiling_of_a_transfer_of_several_weeks(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    """Each trip is charged to the week it was worked in, whatever week it is paid in."""
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = paid_graph(db, settings, "weeks")
    # Finance paid ₦40,000 of the first week by hand.
    [by_hand] = copy_trips(db, graph, [TRIP_START + timedelta(days=1)], amount="10000.00")
    add_adjustment(db, graph, "29000.00", trip=by_hand)
    pay(db, graph)
    assert lines(db)[0].amount == Decimal("40000.00")

    first, second = copy_trips(
        db,
        graph,
        [TRIP_START + timedelta(days=2), TRIP_START + timedelta(days=7)],
        amount="50000.00",
    )
    # ₦50,000 more would pass the first week's ₦80,000; the second week is its own.
    assert reasons(db, settings, graph, now=NEXT_PAY_DAY) == {
        first.id: "over_weekly_limit",
        second.id: None,
    }
    run_week(db, settings, now=NEXT_PAY_DAY)
    assert lines(db)[1].paid == {second.id: Decimal("50000.00")}
    [alert] = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")
    assert (alert.lagos_week_start, alert.detail["already_paid_or_sending"]) == (WEEK, "40000.00")


# --- how much ---------------------------------------------------------------------------


def test_base_pay_and_adjustment_of_one_trip_never_exceed_what_it_is_owed(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = paid_graph(db, settings, "shared")
    add_adjustment(db, graph, "300.00")
    deduct(db, graph, "500.00")
    pay(db, graph, expected="800.00")
    [line] = lines(db)
    assert line.paid == {graph.trip.id: Decimal("800.00")}
    fake = FakeDisbursementAdapter()
    assert send_due(db, settings, fake) == ["resolved"]
    provider_says(db, fake, line.id, "succeeded")
    assert in_session(db, payable_driver_rows, now=PAY_DAY) == []


def test_debt_is_taken_from_the_week_once(postgis_db_sessionmaker, settings) -> None:
    """A debt on one trip comes off the transfer; one that eats the whole week sends
    nothing and the rest of it waits for the next."""
    db = postgis_db_sessionmaker
    graph = paid_graph(db, settings, "debt")
    fake = FakeDisbursementAdapter()
    pay(db, graph)
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "succeeded")
    deduct(db, graph, "700.00")

    second, third, fourth = copy_trips(
        db, graph, [TRIP_START + timedelta(days=day) for day in (7, 14, 15)], amount="400.00"
    )
    result = pay(db, graph, now=NEXT_PAY_DAY, expected="0.00")
    assert result["queued"] is False and len(lines(db)) == 1
    week_three = NEXT_PAY_DAY + timedelta(days=7)
    pay(db, graph, now=week_three, expected="500.00")
    assert lines(db)[1].paid == {third.id: Decimal("100.00"), fourth.id: Decimal("400.00")}
    assert {(o.funding_entry_id, o.amount) for o in fetch(db, PayoutRecoveryOffset)} == {
        (entry_for(db, second.id).id, Decimal("400.00")),
        (entry_for(db, third.id).id, Decimal("300.00")),
    }
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[1].id, "succeeded")

    async def balance(session):
        return (
            await driver_money_balance(session, driver_profile_id=graph.profile.id, currency="NGN"),
            await trip_money_position(session, trip_session_id=graph.trip.id, currency="NGN"),
            await ready_total(session, [graph.profile.id], settings=settings, now=week_three),
        )

    driver, source, left = in_session(db, balance)
    assert (driver.batch_payable, source.debt, left) == (0, 0, 0)
