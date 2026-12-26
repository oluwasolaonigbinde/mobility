"""REQ-208: driver daily earnings and headline totals come from one server read.

The grouping cases are the former frontend daily-earnings.ts cases, ported unchanged.
"""

import asyncio
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from conftest import auth_headers, create_test_driver_profile, create_test_user
from database_guards import lift_guards
from payout_fixtures import PASSWORD, build_payout_graph, drive
from sqlalchemy import delete

from app.core.errors import AppError
from app.models.payout import EarningsLedgerEntry
from app.models.user import UserRole
from app.schemas.payouts import EarningsWorkDayRead
from app.services.driver_earnings_presentation import earnings_totals, group_earnings_days
from app.services.payout_balances import TripMoneyPosition

TRIP = uuid4()


def row(
    *,
    amount="10.01",
    currency="NGN",
    entry_type="trip_payout",
    status="available",
    trip=TRIP,
    work_days=(("2026-10-09", "10.01"),),
    paid_at=None,
    payment_returned=False,
    occurred_at=datetime(2026, 10, 9, 12, tzinfo=UTC),
):
    entry = SimpleNamespace(
        id=uuid4(),
        amount=Decimal(amount),
        currency=currency,
        entry_type=entry_type,
        status=status,
        trip_session_id=trip,
        occurred_at=occurred_at,
        created_at=occurred_at,
        ledger_metadata={"source_entry_id": "test-credit"} if entry_type == "reversal" else {},
    )
    response = SimpleNamespace(
        work_days=[
            EarningsWorkDayRead(day=date.fromisoformat(day), amount=Decimal(value))
            for day, value in work_days
        ],
        paid_at=paid_at,
        payment_returned=payment_returned,
    )
    return entry, response


def grouped(*rows, held=frozenset(), cash=None, sending=None, at_the_bank=None):
    scopes = {(e.trip_session_id, e.currency) for e, _ in rows}
    positions = {}
    for scope in scopes:
        members = [
            (e, r)
            for e, r in rows
            if (e.trip_session_id, e.currency) == scope and e.status != "voided"
        ]
        earned = sum(
            (e.amount * (-1 if e.entry_type == "reversal" else 1) for e, _ in members), Decimal(0)
        )
        # Partial/net regressions supply their independently verified cash explicitly.
        paid = (cash or {}).get(
            scope,
            sum((e.amount for e, r in members if e.status == "paid" and r.paid_at), Decimal(0)),
        )
        positions[scope] = TripMoneyPosition(
            earned_net=earned,
            cash_paid=paid,
            reserved=(sending or {}).get(scope, Decimal(0)),
            in_flight=(at_the_bank or {}).get(scope, Decimal(0)),
        )
    return group_earnings_days(
        [e for e, _ in rows], [r for _, r in rows], set(held), positions, set()
    )


def show(*rows, **facts):
    return grouped(*rows, **facts)[0]


def states(day):
    """What the day says about its money: "paid 5.00, ready 2.00"."""
    return ", ".join(f"{part['status']} {part['amount']}" for part in day["parts"])


def test_nets_exact_decimals_on_persisted_work_days():
    [day] = show(
        row(), row(amount="0.02", entry_type="reversal", work_days=[("2026-10-09", "0.02")])
    )
    assert (day["day"], day["amount"], states(day)) == (
        date(2026, 10, 9),
        Decimal("9.99"),
        "ready 9.99",
    )


def test_splits_midnight_and_separates_currencies():
    days = show(
        row(work_days=[("2026-10-09", "5.00"), ("2026-10-10", "5.01")]),
        row(currency="USD"),
    )
    assert [(d["day"].isoformat(), d["currency"], str(d["amount"])) for d in days] == [
        ("2026-10-10", "NGN", "5.01"),
        ("2026-10-09", "NGN", "5.00"),
        ("2026-10-09", "USD", "10.01"),
    ]


def test_paid_needs_a_confirmed_transfer_date():
    paid_at = datetime(2026, 10, 10, 23, 30, tzinfo=UTC)
    assert states(show(row(status="paid"))[0]) == "on_hold 10.01"
    [day] = show(row(status="paid", paid_at=paid_at))
    assert day["parts"] == [{"status": "paid", "amount": Decimal("10.01"), "paid_at": paid_at}]


@pytest.mark.parametrize("status,shown", [("pending", "being_checked"), ("available", "ready")])
def test_an_entry_settled_by_its_trips_cash_does_not_hold_later_pay(status, shown):
    """₦1,000 and ₦300 less ₦500 were paid as ₦800 on the first; ₦50 came later."""
    day = "2026-10-09"
    entries = (
        row(
            amount="1000.00",
            status="paid",
            paid_at=datetime(2026, 10, 10, 20, tzinfo=UTC),
            work_days=[(day, "1000.00")],
        ),
        row(amount="300.00", entry_type="adjustment", status="paid", work_days=[(day, "300.00")]),
        row(amount="500.00", entry_type="reversal", work_days=[(day, "500.00")]),
        row(amount="50.00", entry_type="adjustment", status=status, work_days=[(day, "50.00")]),
    )
    [shown_day], held = grouped(*entries, cash={(TRIP, "NGN"): Decimal("800.00")})
    assert (shown_day["amount"], states(shown_day), held) == (
        Decimal("850.00"),
        f"paid 800.00, {shown} 50.00",
        {},
    )


def test_a_day_says_what_is_paid_apart_from_what_is_not():
    first = datetime(2026, 10, 9, 20, tzinfo=UTC)
    second = datetime(2026, 10, 10, 20, tzinfo=UTC)
    paid = row(status="paid", paid_at=first)
    [day] = show(paid, row(entry_type="adjustment"))
    assert states(day) == "paid 10.01, ready 10.01"
    assert [part["paid_at"] for part in day["parts"]] == [first, None]
    [day] = show(paid, row(status="paid", paid_at=second))
    assert (states(day), day["parts"][0]["paid_at"]) == ("paid 20.02", second)


def test_trips_of_one_day_keep_their_own_states():
    held, checking, sending = uuid4(), uuid4(), uuid4()
    [day], held_amounts = grouped(
        paid_credit("10.00"),
        *(
            row(amount=amount, status=status, trip=trip, work_days=[("2026-10-24", amount)])
            for amount, status, trip in (
                ("1.00", "available", uuid4()),
                ("2.00", "available", held),
                ("3.00", "pending", checking),
                ("4.00", "available", sending),
            )
        ),
        held={held},
        sending={(sending, "NGN"): Decimal("4.00")},
    )
    assert states(day) == (
        "paid 10.00, being_sent 4.00, ready 1.00, being_checked 3.00, on_hold 2.00"
    )
    assert (day["amount"], held_amounts) == (Decimal("20.00"), {"NGN": Decimal("2.00")})


@pytest.mark.parametrize(
    "amount,shown", [("10.01", "being_sent 10.01"), ("10.00", "being_sent 10.00, ready 0.01")]
)
def test_only_the_money_on_its_way_is_being_sent(amount, shown):
    [day] = show(row(), sending={(TRIP, "NGN"): Decimal(amount)})
    assert states(day) == shown


def test_a_held_trips_money_is_being_sent_only_when_the_bank_may_have_it():
    some = {(TRIP, "NGN"): Decimal("8.01")}
    [day], held = grouped(row(), held={TRIP}, at_the_bank=some)
    assert (states(day), held) == ("being_sent 8.01, on_hold 2.00", {"NGN": Decimal("2.00")})
    # Not sent, or the bank never got it: refused while the hold stands.
    [day], held = grouped(row(), held={TRIP}, sending=some)
    assert (states(day), held) == ("on_hold 10.01", {"NGN": Decimal("10.01")})


def test_later_pay_on_a_paid_trip_over_midnight_is_ready_on_its_own_day():
    days = show(
        row(
            amount="100.00",
            status="paid",
            paid_at=PAID_AT,
            work_days=[("2026-10-09", "60.00"), ("2026-10-10", "40.00")],
        ),
        row(amount="5.00", entry_type="adjustment", work_days=[("2026-10-10", "5.00")]),
    )
    assert [states(day) for day in days] == ["paid 40.00, ready 5.00", "paid 60.00"]


def test_a_deduction_on_another_day_comes_off_the_pay_still_owed():
    days = show(
        row(amount="50.00", work_days=[("2026-10-09", "50.00")]),
        row(amount="20.00", entry_type="reversal", work_days=[("2026-10-10", "20.00")]),
    )
    assert [(day["amount"], states(day)) for day in days] == [
        (Decimal("-20.00"), ""),
        (Decimal("50.00"), "ready 30.00"),
    ]


def test_money_the_bank_returned_says_so_until_it_is_on_its_way_again():
    back = row(payment_returned=True)
    [day], held = grouped(back)
    # No review holds it, so it is not in the On hold total.
    assert (states(day), held) == ("returned 10.01", {})
    assert states(show(back, sending={(TRIP, "NGN"): Decimal("10.01")})[0]) == "being_sent 10.01"
    paid = row(status="paid", paid_at=PAID_AT)
    assert states(show(paid)[0]) == "paid 10.01"


def test_a_review_hold_stands_over_a_returned_payment():
    [day], held = grouped(row(payment_returned=True), held={TRIP})
    assert (states(day), held) == ("on_hold 10.01", {"NGN": Decimal("10.01")})


def test_only_the_pay_the_bank_returned_is_called_returned():
    """A correction made since was never sent."""
    [day] = show(
        row(amount="100.00", payment_returned=True, work_days=[("2026-10-09", "100.00")]),
        row(amount="30.00", entry_type="adjustment", work_days=[("2026-10-09", "30.00")]),
    )
    assert states(day) == "ready 30.00, returned 100.00"
    [day] = show(
        row(amount="100.00", payment_returned=True, work_days=[("2026-10-09", "100.00")]),
        row(amount="40.00", entry_type="reversal", work_days=[("2026-10-09", "40.00")]),
    )
    assert states(day) == "returned 60.00"


def test_public_trip_holds_hold_unpaid_earnings():
    assert states(show(row(status="pending"), held={TRIP})[0]) == "on_hold 10.01"
    assert states(show(row(), held={TRIP})[0]) == "on_hold 10.01"


def test_missing_allocations_withhold_every_figure():
    with pytest.raises(AppError) as caught:
        show(row(work_days=[]))
    assert caught.value.code == "EARNINGS_DAYS_UNAVAILABLE"


def test_reversed_original_nets_with_its_reversal():
    [day] = show(
        row(amount="100.00", status="reversed", work_days=[("2026-10-09", "100.00")]),
        row(amount="20.00", entry_type="reversal", work_days=[("2026-10-09", "20.00")]),
    )
    assert (day["amount"], states(day)) == (Decimal("80.00"), "on_hold 80.00")
    assert show(row(status="voided")) == []


def test_totals_use_the_lagos_monday_week_lifetime_and_unpaid_held_money():
    # Wednesday 14 October 2026: the week started on Monday 12 October.
    today = date(2026, 10, 14)
    paid_at = datetime(2026, 10, 13, 1, tzinfo=UTC)
    held_trip = uuid4()
    days, held_amounts = grouped(
        row(amount="5.00", work_days=[("2026-10-14", "5.00")]),
        row(amount="6.00", work_days=[("2026-10-18", "6.00")]),
        row(amount="7.00", status="paid", paid_at=paid_at, work_days=[("2026-10-12", "7.00")]),
        row(amount="11.00", work_days=[("2026-10-11", "11.00")]),
        # On hold: 3.00 unpaid plus 4.00 already paid; only the unpaid part is held.
        row(amount="3.00", trip=held_trip, work_days=[("2026-10-10", "3.00")]),
        row(
            amount="4.00",
            trip=uuid4(),
            status="paid",
            paid_at=paid_at,
            work_days=[("2026-10-10", "4.00")],
        ),
        # A held day that only nets money back never shows a negative hold.
        row(amount="2.00", entry_type="reversal", work_days=[("2026-10-09", "2.00")]),
        held={held_trip},
    )
    [totals] = earnings_totals(days, {"NGN": Decimal("34.00")}, today, held_amounts)
    assert totals == {
        "currency": "NGN",
        "today": Decimal("5.00"),
        "this_week": Decimal("18.00"),
        "total": Decimal("34.00"),
        "on_hold": Decimal("3.00"),
    }


def test_endpoint_matches_the_ledger_and_summary(db_client, db_sessionmaker, settings):
    graph = build_payout_graph(db_sessionmaker, settings, "earnings-days")
    drive(db_sessionmaker, settings, graph.trip)
    admin = auth_headers(db_client, graph.admin.email, PASSWORD)
    calculated = db_client.post(
        f"/api/v1/admin/trips/{graph.trip.id}/calculate-payout", headers=admin, json={}
    )
    assert calculated.status_code == 200, calculated.text
    today = datetime.now(UTC).astimezone(ZoneInfo("Africa/Lagos")).date()

    async def seed(**metadata):
        async with db_sessionmaker() as session:
            session.add(
                EarningsLedgerEntry(
                    driver_profile_id=graph.profile.id,
                    driver_user_id=graph.driver.id,
                    campaign_id=graph.campaign.id,
                    vehicle_id=graph.vehicle.id,
                    entry_type="adjustment",
                    status="available",
                    amount=Decimal("12.34"),
                    currency="NGN",
                    description="Synthetic adjustment",
                    occurred_at=datetime.now(UTC),
                    ledger_metadata=metadata,
                )
            )
            await session.commit()

    asyncio.run(seed(lagos_day=today.isoformat()))
    driver = auth_headers(db_client, graph.driver.email, PASSWORD)
    response = db_client.get("/api/v1/driver/earnings/days", headers=driver)
    assert response.status_code == 200, response.text
    body = response.json()
    summary = db_client.get("/api/v1/driver/earnings/summary", headers=driver).json()
    [lifetime] = summary["totals_by_currency"]
    [totals] = body["totals"]
    assert totals["total"] == lifetime["lifetime_earned_amount"] == "912.34"
    assert sum(Decimal(day["amount"]) for day in body["days"]) == Decimal("912.34")
    assert totals["today"] == next(
        day["amount"] for day in body["days"] if day["day"] == today.isoformat()
    )
    assert Decimal(totals["this_week"]) >= Decimal("12.34")
    # Half an hour in the area on the trip's own day; none of it this week.
    assert body["area_days"] == [
        {"day": "2026-07-20", "seconds": 1800, "trip_ids": [str(graph.trip.id)]}
    ]
    assert (body["week_area_seconds"], body["full_week_seconds"]) == (0, 144000)
    assert all(day["trip_ids"] in ([], [str(graph.trip.id)]) for day in body["days"])

    other = create_test_user(
        db_sessionmaker,
        email="earnings-days-other@example.com",
        role=UserRole.DRIVER,
        password=PASSWORD,
    )
    create_test_driver_profile(db_sessionmaker, user_id=other.id)
    stranger = db_client.get(
        "/api/v1/driver/earnings/days", headers=auth_headers(db_client, other.email, PASSWORD)
    )
    assert stranger.json() == {
        "totals": [],
        "days": [],
        "payments": [],
        "owed": [],
        "payees": [None],
        "own_pay_waits": None,
        "area_days": [],
        "week_area_seconds": 0,
        "full_week_seconds": 144000,
    }
    assert db_client.get("/api/v1/driver/earnings/days", headers=admin).status_code == 403

    # An entry without a work day withholds every figure rather than inventing totals.
    asyncio.run(seed())
    broken = db_client.get("/api/v1/driver/earnings/days", headers=driver)
    assert broken.status_code == 409
    assert broken.json()["error"]["code"] == "EARNINGS_DAYS_UNAVAILABLE"

    # Hours wait for their pay, or they would read as unpaid.
    async def unpost():
        async with db_sessionmaker() as session:
            await lift_guards(session, EarningsLedgerEntry)
            await session.execute(delete(EarningsLedgerEntry))
            await session.commit()

    asyncio.run(unpost())
    waiting = db_client.get("/api/v1/driver/earnings/days", headers=driver).json()
    assert (waiting["days"], waiting["area_days"]) == ([], [])


def test_net_adjusted_credit_is_paid_when_actual_cash_covers_net_award():
    paid_at = datetime(2026, 10, 10, 20, tzinfo=UTC)
    [day] = show(
        row(amount="100.00", status="paid", paid_at=paid_at, work_days=[("2026-10-09", "100.00")]),
        row(amount="20.00", entry_type="reversal", work_days=[("2026-10-09", "20.00")]),
        cash={(TRIP, "NGN"): Decimal("80.00")},
    )
    assert day["amount"] == Decimal("80.00")
    assert day["parts"] == [{"status": "paid", "amount": Decimal("80.00"), "paid_at": paid_at}]
    # The deduction came off before the money went out: nothing left to deduct.
    assert day["to_deduct"] == 0


PAID_AT = datetime(2026, 10, 25, 20, tzinfo=UTC)


def paid_credit(amount="10000.00", day="2026-10-24", trip=TRIP):
    return row(amount=amount, status="paid", paid_at=PAID_AT, trip=trip, work_days=[(day, amount)])


def deduction(amount="100.00", day="2026-10-24", trip=TRIP, occurred_at=None):
    return row(
        amount=amount,
        entry_type="reversal",
        trip=trip,
        work_days=[(day, amount)],
        occurred_at=occurred_at or datetime(2026, 10, 27, 9, tzinfo=UTC),
    )


def test_deduction_after_payment_keeps_the_net_and_reports_the_cash_above_it():
    # REQ-256: ₦10,000 reached the bank, then staff recorded a ₦100 deduction.
    [day] = show(paid_credit(), deduction(), cash={(TRIP, "NGN"): Decimal("10000.00")})
    assert (day["day"], day["amount"], states(day), day["to_deduct"]) == (
        date(2026, 10, 24),
        Decimal("9900.00"),
        "paid 10000.00",
        Decimal("100.00"),
    )


def test_duplicate_cash_above_trip_worth_is_recovered():
    [day] = show(paid_credit("100.00"), cash={(TRIP, "NGN"): Decimal("200.00")})
    assert (day["amount"], day["to_deduct"]) == (Decimal("100.00"), Decimal("100.00"))


def test_offset_settled_credit_does_not_hold_new_pay():
    members = [
        row(amount="1000.00", status="paid", work_days=[("2026-10-24", "1000.00")]),
        row(amount="200.00", entry_type="adjustment", work_days=[("2026-10-24", "200.00")]),
    ]
    days, held = group_earnings_days(
        [e for e, _ in members],
        [r for _, r in members],
        set(),
        {
            (TRIP, "NGN"): TripMoneyPosition(
                earned_net=Decimal("1200.00"),
                offsets_funded=Decimal("1000.00"),
            )
        },
        set(),
    )
    # It went to money the driver owed: not paid, and no payment date.
    assert states(days[0]) == "went_to_debt 1000.00, ready 200.00"
    assert days[0]["parts"][0]["paid_at"] is None
    assert held == {}


@pytest.mark.parametrize("multi_day", [False, True])
def test_only_cash_is_paid_and_the_rest_went_to_a_debt(multi_day):
    allocations = (
        [("2026-10-24", "500.00"), ("2026-10-25", "500.00")]
        if multi_day
        else [("2026-10-24", "1000.00")]
    )
    members = [
        row(amount="1000.00", status="paid", paid_at=PAID_AT, work_days=allocations),
        deduction("1000.00"),
    ]
    days, _ = group_earnings_days(
        [e for e, _ in members],
        [r for _, r in members],
        set(),
        {
            (TRIP, "NGN"): TripMoneyPosition(
                earned_net=Decimal(0),
                cash_paid=Decimal("700.00"),
                offsets_funded=Decimal("300.00"),
            )
        },
        set(),
    )
    settled = dict.fromkeys(("paid", "went_to_debt"), Decimal(0))
    for part in (part for d in days for part in d["parts"]):
        settled[part["status"]] += part["amount"]
    assert settled == {"paid": Decimal("700.00"), "went_to_debt": Decimal("300.00")}
    assert sum(d["to_deduct"] for d in days) == Decimal("1000.00")


@pytest.mark.parametrize("recovered,remaining", [("40.00", "60.00"), ("100.00", "0.00")])
def test_zero_worth_day_stays_paid_until_the_recovery_settles(recovered, remaining):
    members = [paid_credit("100.00"), deduction("100.00")]
    [day], _ = group_earnings_days(
        [entry for entry, _ in members],
        [response for _, response in members],
        set(),
        {
            (TRIP, "NGN"): TripMoneyPosition(
                earned_net=Decimal(0),
                cash_paid=Decimal("100.00"),
                offsets_received=Decimal(recovered),
            )
        },
        set(),
    )
    assert day["amount"] == 0
    assert day["to_deduct"] == Decimal(remaining)
    assert states(day) == ("paid 100.00" if day["to_deduct"] else "")


@pytest.mark.parametrize("multi_day", [False, True])
def test_a_recovered_overpayment_leaves_the_plain_net(multi_day):
    """₦1,000 was paid, ₦300 deducted and then taken from later pay (D140)."""
    work_days = [("2026-10-23", "400.00"), ("2026-10-24", "600.00")] if multi_day else None
    paid = row(
        amount="1000.00",
        status="paid",
        paid_at=PAID_AT,
        work_days=work_days or [("2026-10-24", "1000.00")],
    )
    other = row(amount="500.00", trip=uuid4(), work_days=[("2026-10-24", "500.00")])
    members = [paid, deduction("300.00"), other]
    days, _ = group_earnings_days(
        [entry for entry, _ in members],
        [response for _, response in members],
        set(),
        {
            (TRIP, "NGN"): TripMoneyPosition(
                earned_net=Decimal("700.00"),
                cash_paid=Decimal("1000.00"),
                offsets_received=Decimal("300.00"),
            ),
            (other[0].trip_session_id, "NGN"): TripMoneyPosition(earned_net=Decimal("500.00")),
        },
        set(),
    )
    last = "300.00" if multi_day else "700.00"
    assert states(days[0]) == f"paid {last}, ready 500.00"
    assert all(day["to_deduct"] == 0 for day in days)
    assert all(day["amount"] == sum(part["amount"] for part in day["parts"]) for day in days)


@pytest.mark.parametrize(
    ("taken_back", "added", "shown"),
    [
        ("400.00", "200.00", "paid 600.00, went_to_debt 200.00"),
        ("1000.00", "300.00", "went_to_debt 300.00"),
    ],
)
def test_pay_added_after_a_recovery_that_went_to_a_debt_is_not_paid(taken_back, added, shown):
    """₦1,000 was paid and part of it taken back; later pay for the trip went to another
    trip's debt. The cash taken back never makes that pay read as paid."""
    members = [
        row(
            amount="1000.00",
            status="paid",
            paid_at=PAID_AT,
            work_days=[("2026-10-24", "1000.00")],
        ),
        deduction(taken_back),
        row(
            amount=added,
            entry_type="adjustment",
            status="paid",
            work_days=[("2026-10-24", added)],
        ),
    ]
    [day], _ = group_earnings_days(
        [entry for entry, _ in members],
        [response for _, response in members],
        set(),
        {
            (TRIP, "NGN"): TripMoneyPosition(
                earned_net=Decimal("1000.00") - Decimal(taken_back) + Decimal(added),
                cash_paid=Decimal("1000.00"),
                offsets_received=Decimal(taken_back),
                offsets_funded=Decimal(added),
            )
        },
        set(),
    )
    assert states(day) == shown


def test_a_reversed_payment_never_lowers_what_another_trip_was_paid():
    """₦1,000 was paid, ₦400 of it taken back, then the bank reversed the ₦1,000."""
    reversed_trip = row(amount="1000.00", work_days=[("2026-10-24", "1000.00")])
    other = row(
        amount="800.00",
        status="paid",
        paid_at=PAID_AT,
        trip=uuid4(),
        work_days=[("2026-10-24", "800.00")],
    )
    members = [reversed_trip, deduction("400.00"), other]
    [day], _ = group_earnings_days(
        [entry for entry, _ in members],
        [response for _, response in members],
        set(),
        {
            (TRIP, "NGN"): TripMoneyPosition(
                earned_net=Decimal("600.00"), offsets_received=Decimal("400.00")
            ),
            (other[0].trip_session_id, "NGN"): TripMoneyPosition(
                earned_net=Decimal("800.00"), cash_paid=Decimal("800.00")
            ),
        },
        set(),
    )
    assert states(day) == "paid 800.00, ready 1000.00"


def test_a_debt_stays_on_the_same_day_once_the_rest_is_paid():
    credit = row(
        amount="1000.00",
        status="paid",
        paid_at=PAID_AT,
        work_days=[("2026-10-23", "600.00"), ("2026-10-24", "400.00")],
    )
    days, _ = group_earnings_days(
        [credit[0]],
        [credit[1]],
        set(),
        {
            (TRIP, "NGN"): TripMoneyPosition(
                earned_net=Decimal("1000.00"),
                cash_paid=Decimal("700.00"),
                offsets_funded=Decimal("300.00"),
            )
        },
        set(),
    )
    assert [states(day) for day in days] == [
        "paid 400.00",
        "paid 300.00, went_to_debt 300.00",
    ]


def test_a_deduction_larger_than_its_day_never_shows_more_paid_than_was():
    days = show(
        row(
            amount="1000.00",
            status="paid",
            paid_at=PAID_AT,
            work_days=[("2026-10-23", "400.00"), ("2026-10-24", "600.00")],
        ),
        deduction("500.00", day="2026-10-23"),
        row(amount="200.00", entry_type="adjustment", work_days=[("2026-10-23", "200.00")]),
        cash={(TRIP, "NGN"): Decimal("500.00")},
    )
    assert [states(day) for day in days] == ["paid 400.00, ready 200.00", "paid 100.00"]


def test_a_trip_over_midnight_that_pays_an_old_debt_shows_only_the_rest_on_its_way():
    credit = row(amount="1000.00", work_days=[("2026-10-23", "600.00"), ("2026-10-24", "400.00")])
    credit[0].status = "paid"
    credit[1].paid_at = PAID_AT
    for sending, shown in (
        ("700.00", ["being_sent 400.00", "went_to_debt 300.00, being_sent 300.00"]),
        (
            "500.00",
            [
                "being_sent 200.00, ready 200.00",
                "went_to_debt 300.00, being_sent 300.00",
            ],
        ),
    ):
        days, _ = group_earnings_days(
            [credit[0]],
            [credit[1]],
            set(),
            {
                (TRIP, "NGN"): TripMoneyPosition(
                    earned_net=Decimal("1000.00"),
                    offsets_funded=Decimal("300.00"),
                    reserved=Decimal(sending),
                )
            },
            set(),
        )
        assert [states(day) for day in days] == shown


def test_day_mixing_an_overpaid_trip_and_an_unpaid_trip():
    other = uuid4()
    [day] = show(
        paid_credit(),
        deduction(),
        row(amount="500.00", trip=other, work_days=[("2026-10-24", "500.00")]),
        cash={(TRIP, "NGN"): Decimal("10000.00"), (other, "NGN"): Decimal("0.00")},
    )
    assert (day["amount"], states(day), day["to_deduct"]) == (
        Decimal("10400.00"),
        "paid 10000.00, ready 500.00",
        Decimal("100.00"),
    )
    assert set(day["trip_ids"]) == {TRIP, other}


def test_deduction_on_a_day_without_pay_lands_on_its_own_day():
    days = show(
        paid_credit(day="2026-10-24"),
        deduction(day="2026-10-25"),
        cash={(TRIP, "NGN"): Decimal("10000.00")},
    )
    assert [(d["day"].isoformat(), d["amount"], d["to_deduct"]) for d in days] == [
        ("2026-10-25", Decimal("-100.00"), Decimal("100.00")),
        ("2026-10-24", Decimal("10000.00"), 0),
    ]


def test_newest_deduction_is_the_one_still_to_come():
    days = show(
        paid_credit("100.00", day="2026-10-24"),
        deduction("20.00", day="2026-10-24", occurred_at=datetime(2026, 10, 26, tzinfo=UTC)),
        deduction("30.00", day="2026-10-25", occurred_at=datetime(2026, 10, 27, tzinfo=UTC)),
        # 70 paid against a net 50: only 20 of the deductions is still to come.
        cash={(TRIP, "NGN"): Decimal("70.00")},
    )
    assert {d["day"].isoformat(): d["to_deduct"] for d in days} == {
        "2026-10-25": Decimal("20.00"),
        "2026-10-24": 0,
    }


def test_trip_breakdown_keeps_miles_after_a_deduction_and_hides_staff_metadata(
    db_client, db_sessionmaker, settings, monkeypatch
):
    graph = build_payout_graph(db_sessionmaker, settings, "deduction-miles")
    drive(db_sessionmaker, settings, graph.trip)
    admin = auth_headers(db_client, graph.admin.email, PASSWORD)
    calculated = db_client.post(
        f"/api/v1/admin/trips/{graph.trip.id}/calculate-payout", headers=admin, json={}
    )
    assert calculated.status_code == 200, calculated.text
    driver = auth_headers(db_client, graph.driver.email, PASSWORD)
    endpoint = f"/api/v1/driver/trips/{graph.trip.id}/earnings-breakdown"
    before = db_client.get(endpoint, headers=driver).json()
    [work_day] = before["days"]
    assert (work_day["seconds"], work_day["amount"]) == (1800, "900.00")
    [credit] = before["entries"]
    net = Decimal(before["amount"]) - Decimal("100.00")

    recorded = db_client.post(
        f"/api/v1/admin/earnings-ledger/{credit['id']}/negative-adjustments",
        headers=admin,
        json={
            "request_id": str(uuid4()),
            "amount": "100.00",
            "currency": "NGN",
            "reason": "Correct verified overpayment",
            "lagos_day": work_day["lagos_day"],
        },
    )
    assert recorded.status_code == 201, recorded.text
    # Staff still see who recorded it and why.
    assert recorded.json()["metadata"]["actor_user_id"] == str(graph.admin.id)

    after = db_client.get(endpoint, headers=driver)
    assert after.status_code == 200, after.text
    body = after.json()
    assert body["amount"] == str(net)
    assert body["days"] == before["days"]
    assert body["to_deduct"] == "0.00"
    deduction_entry = next(e for e in body["entries"] if e["entry_type"] == "reversal")
    assert deduction_entry["work_days"] == [{"day": work_day["lagos_day"], "amount": "100.00"}]
    ledger = db_client.get("/api/v1/driver/earnings/ledger", headers=driver)
    assert ledger.status_code == 200, ledger.text
    for text, items in ((after.text, body["entries"]), (ledger.text, ledger.json()["items"])):
        assert all("metadata" not in item for item in items)
        assert str(graph.admin.id) not in text
        assert "Correct verified overpayment" not in text

    # Had the full award already gone out, the ₦100 would still be to come.
    from app.services import driver_earnings_presentation as presentation
    from app.services.payouts import breakdown as breakdown_module

    async def paid_in_full(session, entries):
        return {
            (graph.trip.id, "NGN"): TripMoneyPosition(
                earned_net=net, cash_paid=net, offsets_funded=Decimal("100.00")
            )
        }

    for module in (breakdown_module, presentation):
        monkeypatch.setattr(module, "trip_money_positions", paid_in_full)
    to_deduct = db_client.get(endpoint, headers=driver).json()
    assert (to_deduct["amount"], to_deduct["to_deduct"]) == (str(net), "100.00")
    assert to_deduct["parts"] == [
        {"status": "paid", "amount": str(net), "paid_at": None},
        {"status": "went_to_debt", "amount": "100.00", "paid_at": None},
    ]


def test_part_of_a_trip_over_midnight_is_paid_from_its_first_day():
    paid_at = datetime(2026, 10, 10, 20, tzinfo=UTC)
    days, held = grouped(
        row(
            amount="100.00",
            status="paid",
            paid_at=paid_at,
            payment_returned=True,
            work_days=[("2026-10-09", "60.00"), ("2026-10-10", "40.00")],
        ),
        cash={(TRIP, "NGN"): Decimal("30.00")},
    )
    assert [day["amount"] for day in days] == [Decimal("40.00"), Decimal("60.00")]
    assert [states(day) for day in days] == ["returned 40.00", "paid 30.00, returned 30.00"]
    assert held == {}


def test_released_unsent_day_is_ready():
    assert states(show(row(status="available"))[0]) == "ready 10.01"
    assert states(show(row(status="pending"))[0]) == "being_checked 10.01"


def test_fully_deducted_unpaid_trip_does_not_promise_payment():
    [day] = show(
        row(), row(amount="-10.01", entry_type="adjustment", work_days=[("2026-10-09", "-10.01")])
    )
    assert (day["amount"], day["parts"]) == (0, [])
