"""What the driver and staff read about a transfer: cash, pay that went to a debt, and
money the bank returned (REQ-361, D140, D231)."""

from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_user
from payout_fixtures import (
    PAY_DAY,
    TRIP_START,
    add_adjustment,
    add_flag,
    add_payee,
    clean_graph,
    copy_trips,
    deduct,
    in_session,
    install_automatic,
    lines,
    pay,
    provider_says,
    review_flag,
    run_week,
    send_due,
)

from app.adapters.disbursement import FakeDisbursementAdapter
from app.services.payout_operations import payable_driver_rows

MINUTE = timedelta(minutes=1)
WEEK = timedelta(days=7)


@pytest.fixture
def fake():
    return FakeDisbursementAdapter()


def graph_of(db, settings, tag):
    """A driver whose first trip earned ₦1,000."""
    return clean_graph(
        db, settings, f"{tag}-{uuid4().hex[:6]}", weekly_amount_naira=Decimal("80000.00")
    )


def trip_on(db, graph, day, amount):
    [trip] = copy_trips(db, graph, [TRIP_START + timedelta(days=day)], amount=amount)
    return trip


def paid(db, settings, graph, fake, outcome="succeeded", *, now=PAY_DAY, at=PAY_DAY, **request):
    """Finance pays all that is ready, it is sent, and the bank answers."""
    pay(db, graph, now=now, **request)
    assert send_due(db, settings, fake) == ["resolved"]
    provider_says(db, fake, lines(db)[-1].id, outcome, at=at)


def said(parts):
    """ "paid 5.00, ready 2.00"."""
    return ", ".join(f"{part['status']} {part['amount']}" for part in parts)


class DriverReads:
    """The driver's own reads. Every one checks that the figures add up: each trip here
    has a day of its own."""

    def __init__(self, db, client, graph):
        self.db, self.client = db, client
        self.headers = auth_headers(client, graph.driver.email)

    def get(self, path):
        response = self.client.get(f"/api/v1/driver{path}", headers=self.headers)
        assert response.status_code == 200, response.text
        return response.json()

    def __call__(self, *trips, taken_back=()):
        """What each trip says about its money, on its day and on its own page alike."""
        cash = {}
        for line in lines(self.db):
            if line.status == "succeeded":
                for trip_id, amount in line.paid.items():
                    cash[str(trip_id)] = cash.get(str(trip_id), Decimal(0)) + amount
        taken = {str(trip.id): Decimal(amount) for trip, amount in taken_back}
        self.body = self.get("/earnings/days")
        shown = {}
        for day in self.body["days"]:
            [trip_id] = day["trip_ids"]
            page = self.get(f"/trips/{trip_id}/earnings-breakdown")
            assert (page["parts"], page["amount"], page["to_deduct"]) == (
                day["parts"],
                day["amount"],
                day["to_deduct"],
            )
            to_deduct, back = Decimal(day["to_deduct"]), taken.get(trip_id, Decimal(0))
            parts = {part["status"]: Decimal(part["amount"]) for part in day["parts"]}
            # While some of a deduction is to come the day keeps the pay it comes off
            # whole; once all of it is taken back, the plain net is left (D140).
            still_whole = back if to_deduct else Decimal(0)
            assert sum(parts.values()) == Decimal(day["amount"]) + to_deduct + still_whole
            assert parts.get("paid", Decimal(0)) == (
                cash.get(trip_id, Decimal(0)) - back + still_whole
            )
            for part in day["parts"]:
                assert bool(part["paid_at"]) == (part["status"] == "paid")
            shown[trip_id] = said(day["parts"])
        return [shown[str(trip.id)] for trip in trips]

    def on_hold(self):
        return self.body["totals"][0]["on_hold"]

    def payments(self):
        return [(row["status"], row["amount"]) for row in self.body["payments"]]

    def to_deduct(self):
        return sum(Decimal(day["to_deduct"]) for day in self.body["days"])


def test_pay_that_goes_to_a_debt_is_never_called_paid(
    postgis_db_client, postgis_db_sessionmaker, settings, fake
) -> None:
    """₦1,000 was paid, then ₦700 taken off: the next pay goes to that debt, all of the
    first trip and part of the second."""
    db = postgis_db_sessionmaker
    graph = graph_of(db, settings, "debt")
    read = DriverReads(db, postgis_db_client, graph)
    first = graph.trip
    paid(db, settings, graph, fake)
    assert read(first) == ["paid 1000.00"]
    deduct(db, graph, "700.00")
    assert (read(first), read.to_deduct()) == (["paid 1000.00"], Decimal("700.00"))

    whole, part, later = (trip_on(db, graph, day, "400.00") for day in (7, 14, 15))
    in_two_weeks, in_three = PAY_DAY + WEEK, PAY_DAY + 2 * WEEK

    def to_pay(now):
        [row] = in_session(db, payable_driver_rows, now=now)
        return row["amount"], [
            (trip["amount"], trip["went_to_debt"])
            for week in row["weeks"]
            for trip in week["trips"]
        ]

    assert to_pay(in_two_weeks) == (0, [(0, 400)])
    pay(db, graph, now=in_two_weeks, expected="0.00")
    assert read(first, whole, taken_back=[(first, "400.00")]) == [
        "paid 1000.00",
        "went_to_debt 400.00",
    ]
    assert (read.to_deduct(), len(read.payments())) == (Decimal("300.00"), 1)

    assert to_pay(in_three) == (500, [(100, 300), (400, 0)])
    pay(db, graph, now=in_three, expected="500.00")
    recovered = [(first, "700.00")]
    assert read(first, whole, part, later, taken_back=recovered) == [
        "paid 300.00",
        "went_to_debt 400.00",
        "went_to_debt 300.00, being_sent 100.00",
        "being_sent 400.00",
    ]
    assert read.to_deduct() == 0
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[-1].id, "succeeded", at=PAY_DAY + 2 * WEEK)
    assert read(part, later, taken_back=recovered) == [
        "paid 100.00, went_to_debt 300.00",
        "paid 400.00",
    ]
    # The transfer says which of its trips the debt came off, and never twice.
    add_adjustment(db, graph, "50.00", trip=part)
    pay(db, graph, now=in_three, expected="50.00")
    assert read(part, taken_back=recovered) == [
        "paid 100.00, went_to_debt 300.00, being_sent 50.00"
    ]
    assert [
        [(trip["amount"], trip["went_to_debt"]) for week in row["weeks"] for trip in week["trips"]]
        for row in read.body["payments"]
    ] == [
        [("50.00", "0.00")],
        [("100.00", "300.00"), ("400.00", "0.00")],
        [("1000.00", "0.00")],
    ]


def test_a_transfer_made_again_still_says_what_went_to_the_debt(
    postgis_db_client, postgis_db_sessionmaker, settings, fake
) -> None:
    db = postgis_db_sessionmaker
    graph = graph_of(db, settings, "again")
    read = DriverReads(db, postgis_db_client, graph)
    paid(db, settings, graph, fake)
    deduct(db, graph, "300.00")
    owing, flagged = (trip_on(db, graph, day, "400.00") for day in (7, 8))
    pay(db, graph, now=PAY_DAY + WEEK, expected="500.00")
    # The review cancels that transfer before it is sent; the debt stays settled.
    add_flag(db, graph, trip=flagged, flag_status="open")
    send_due(db, settings, fake)
    assert lines(db)[-1].status == "void"
    pay(db, graph, now=PAY_DAY + WEEK, expected="100.00")
    assert read(owing, taken_back=[(graph.trip, "300.00")]) == [
        "went_to_debt 300.00, being_sent 100.00"
    ]
    newest = read.body["payments"][0]
    assert [
        (trip["amount"], trip["went_to_debt"]) for week in newest["weeks"] for trip in week["trips"]
    ] == [("100.00", "300.00")]


def test_a_paid_trip_corrected_away_ends_with_nothing_to_pay(
    postgis_db_client, postgis_db_sessionmaker, settings, fake
) -> None:
    db = postgis_db_sessionmaker
    graph = graph_of(db, settings, "away")
    read = DriverReads(db, postgis_db_client, graph)
    first = graph.trip
    paid(db, settings, graph, fake)
    deduct(db, graph, "1000.00")
    assert (read(first), read.to_deduct()) == (["paid 1000.00"], Decimal("1000.00"))
    second = trip_on(db, graph, 7, "1000.00")
    pay(db, graph, now=PAY_DAY + WEEK, expected="0.00")
    assert read(first, second, taken_back=[(first, "1000.00")]) == ["", "went_to_debt 1000.00"]
    assert read.to_deduct() == 0


@pytest.mark.parametrize("amount", ["400.00", "1000.00"])
def test_a_correction_before_the_transfer_leaves_only_what_is_still_to_pay(
    postgis_db_client, postgis_db_sessionmaker, settings, amount
) -> None:
    db = postgis_db_sessionmaker
    graph = graph_of(db, settings, "unpaid")
    read = DriverReads(db, postgis_db_client, graph)
    deduct(db, graph, amount)
    assert read(graph.trip) == ["ready 600.00" if amount == "400.00" else ""]


def test_a_returned_transfer_says_so_until_its_pay_goes_again(
    postgis_db_client, postgis_db_sessionmaker, settings, fake
) -> None:
    db = postgis_db_sessionmaker
    graph = graph_of(db, settings, "returned")
    second = trip_on(db, graph, 1, "1000.00")
    read = DriverReads(db, postgis_db_client, graph)
    trips = (graph.trip, second)
    paid(db, settings, graph, fake, "failed")
    assert read(*trips) == ["returned 1000.00"] * 2
    [payment] = read.body["payments"]
    assert (payment["status"], payment["amount"], payment["paid_at"]) == (
        "returned",
        "2000.00",
        None,
    )
    assert payment["returned_at"].startswith(PAY_DAY.date().isoformat())
    assert len(payment["weeks"][0]["trips"]) == 2
    # On hold is only what a review holds, and a review's hold is what its trip says.
    assert read.on_hold() == "0.00"
    flag = add_flag(db, graph, trip=second, flag_status="open")
    assert read(*trips) == ["returned 1000.00", "on_hold 1000.00"]
    assert read.on_hold() == "1000.00"
    review_flag(db, graph, flag)

    # A payment cancelled before it was sent was never a transfer.
    pay(db, graph)
    assert read(*trips) == ["being_sent 1000.00"] * 2
    assert read.payments() == [("being_sent", "2000.00"), ("returned", "2000.00")]
    deduct(db, graph, "200.00", trip=second)
    assert [line.status for line in lines(db)] == ["failed", "void"]
    assert read(*trips) == ["returned 1000.00", "returned 800.00"]
    assert read.payments() == [("returned", "2000.00")]

    paid(db, settings, graph, fake, at=PAY_DAY + MINUTE, expected="1800.00")
    assert read(*trips) == ["paid 1000.00", "paid 800.00"]
    assert read.payments() == [("paid", "1800.00"), ("returned", "2000.00")]


def test_a_refusal_comes_before_a_new_account_until_the_driver_changes_banks(
    postgis_db_sessionmaker, settings, fake
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = graph_of(db, settings, "refused")

    def to_pay(now=PAY_DAY):
        [row] = in_session(db, lambda session: payable_driver_rows(session, manual=False), now=now)
        return row["reason"], row["refused_account"], row["new_bank_account"]

    assert to_pay() == ("new_bank_account", False, True)
    paid(db, settings, graph, fake, "failed")
    assert to_pay() == ("bank_refused", True, True)
    # The pay was refused once, but the account it goes to now never was.
    add_payee(db, graph, account_number="9876543210")
    assert to_pay() == ("bank_refused", False, True)
    paid(db, settings, graph, fake, at=PAY_DAY + MINUTE)
    trip_on(db, graph, 7, "400.00")
    assert to_pay(PAY_DAY + WEEK) == (None, False, False)
    # A later refusal of the same account counts until a payment reaches it.
    assert run_week(db, settings, now=PAY_DAY + WEEK)["line_count"] == 1
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[-1].id, "failed", at=PAY_DAY + WEEK)
    assert to_pay(PAY_DAY + WEEK) == ("bank_refused", True, False)
    paid(db, settings, graph, fake, now=PAY_DAY + WEEK, at=PAY_DAY + WEEK + MINUTE)
    trip_on(db, graph, 14, "400.00")
    assert to_pay(PAY_DAY + 2 * WEEK) == (None, False, False)


def test_the_banks_last_answer_decides_not_the_last_transfer(
    postgis_db_sessionmaker, settings, fake
) -> None:
    db = postgis_db_sessionmaker
    graph = graph_of(db, settings, "late-refusal")
    pay(db, graph)
    send_due(db, settings, fake)
    trip_on(db, graph, 7, "400.00")
    paid(db, settings, graph, fake, now=PAY_DAY + WEEK, at=PAY_DAY + WEEK)
    provider_says(db, fake, lines(db)[0].id, "failed", at=PAY_DAY + WEEK + MINUTE)
    [row] = in_session(db, payable_driver_rows, now=PAY_DAY + WEEK)
    assert row["refused_account"] is True


def test_staff_read_every_payment_of_a_driver_newest_first(
    postgis_db_client, postgis_db_sessionmaker, settings, fake
) -> None:
    db, client = postgis_db_sessionmaker, postgis_db_client
    graph = graph_of(db, settings, "staff")
    paid(
        db,
        settings,
        graph,
        fake,
        "failed",
    )
    pay(db, graph)
    deduct(db, graph, "200.00")
    paid(db, settings, graph, fake, at=PAY_DAY + MINUTE)
    trip_on(db, graph, 7, "400.00")
    pay(db, graph, now=PAY_DAY + WEEK)
    assert [line.status for line in lines(db)] == ["failed", "void", "succeeded", "reserved"]
    service = create_test_user(
        db, email=f"cs-{uuid4().hex}@example.com", staff_departments=["customer_service"]
    )
    headers = auth_headers(client, service.email)

    def listed(**params):
        response = client.get(
            "/api/v1/admin/payout-lines",
            headers=headers,
            params={"driver_profile_id": str(graph.profile.id), **params},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["total"] == len(body["items"]) or "limit" in params
        return [(row["status"], row["amount"]) for row in body["items"]]

    every = [("sending", "400.00"), ("paid", "800.00"), ("failed", "1000.00")]
    assert listed() == every
    assert listed(limit=1, offset=1) == every[1:2]
    assert listed(state="returned") == every[2:]
    # Its pay reached the driver since, so nobody has to act on it.
    assert listed(state="failed") == []
