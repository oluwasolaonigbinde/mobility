"""REQ-409: pay goes to whoever the job was accepted for, a fleet or the driver (D235)."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_user
from fleet_fixtures import (
    CRYPTO,
    PASSWORD,
    add_fleet,
    add_fleet_account,
    code_of,
    emails,
    put_in_fleet,
    rows,
    set_fleet,
    staff,
)
from payout_fixtures import (
    PAY_DAY,
    TRIP_START,
    add_adjustment,
    add_dispute,
    add_flag,
    clean_graph,
    copy_trips,
    deduct,
    entry_for,
    execute,
    expire_claims,
    fetch,
    in_session,
    install_automatic,
    intent_of,
    lines,
    pay,
    pay_ready,
    pay_row,
    pay_rows,
    provider_says,
    release_all,
    run_week,
    second_campaign,
    send_due,
    sent_rows,
    trip_money_position,
    work,
)
from sqlalchemy import delete, select, update

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.disbursement import FakeDisbursementAdapter, ProviderLookup, ProviderLookupStatus
from app.api.v1.disbursements import get_disbursement_adapter
from app.core import clock
from app.core.errors import AppError
from app.models.disbursement import PayoutAutomaticAlert, PayoutRecoveryOffset
from app.models.notification import NotificationType
from app.models.payee import Payee, PayeeBankAccount, PayeeType
from app.models.payout import AssignmentRuleBinding
from app.models.user import User, UserRole
from app.services import payout_selection
from app.services.automatic_payouts import run_automatic_payouts
from app.services.disbursements import claim_payout_submission_intent
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_own_bank_account_version,
    rewrap_bank_account,
)
from app.services.payout_operations import payable_driver_rows

ADDED = NotificationType.DRIVER_BANK_ACCOUNT_ADDED
BANK = {
    "account_name": "Ada Batch",
    "account_number": "0987654321",
    "bank_code": "058",
    "verification_reference": "TRF-0042",
}
WEEKLY = Decimal("80000.00")  # Half an hour earns 1,000.
THOUSAND = Decimal("1000.00")
MINUTE = timedelta(minutes=1)
WEEK = timedelta(days=7)


def set_job_fleet(db, graph, fleet) -> None:
    execute(
        db,
        update(AssignmentRuleBinding)
        .where(AssignmentRuleBinding.assignment_id == graph.assignment.id)
        .values(fleet_id=fleet.id if fleet else None),
    )


def driver(db, settings, tag, *, fleet=None, member=False):
    """A driver with one released 1,000 trip on a job accepted in `fleet`, or alone."""
    graph = clean_graph(db, settings, tag, weekly_amount_naira=WEEKLY)
    if fleet:
        set_job_fleet(db, graph, fleet)
    if member:
        put_in_fleet(db, graph.profile.id, fleet.id)
    return graph


def next_job(db, settings, graph, fleet=None, *, day, seconds=1800):
    """The same driver's next job, accepted in `fleet` or alone, with one released trip."""
    job = second_campaign(db, settings, graph, weekly_amount_naira=WEEKLY)
    set_job_fleet(db, job, fleet)
    job.trip = work(db, settings, job, TRIP_START + timedelta(days=day), seconds).trip
    release_all(db)
    return job


def checked_fleet(db, name="Sunrise Cabs", **account):
    fleet = add_fleet(db, name)
    fleet.account = add_fleet_account(db, fleet, **account)
    fleet.payee = fleet.account.payee
    return fleet


def payee_of(db, graph):
    [payee] = rows(db, Payee, Payee.subject_id == graph.profile.id)
    return payee.id


def sent(db) -> list:
    return [(line.payee, line.amount, line.status) for line in lines(db)]


def last_line(db, payee):
    return [line for line in lines(db) if line.payee == payee][-1]


def finance_row(db, graph, amount, fleet=None):
    return in_session(
        db,
        lambda session: pay_row(session, graph, amount, payee_of=fleet.id if fleet else None),
    )


def pay_just(db, graph, *chosen, now=PAY_DAY) -> dict:
    return in_session(db, lambda session: pay_ready(session, graph, rows=chosen), now=now)


def refused_pay(db, graph, *chosen) -> str:
    with pytest.raises(AppError) as error:
        pay_just(db, graph, *chosen)
    return error.value.code


def to_pay(db, graph, *, now=PAY_DAY) -> dict:
    """{payee: amount} of the driver's To pay rows."""
    found = in_session(db, lambda session: pay_rows(session, [graph.profile.id]), now=now)
    return {row.payee_id: row.amount for row in found}


def debt(db, trip) -> Decimal:
    position = in_session(
        db, lambda session: trip_money_position(session, trip_session_id=trip.id, currency="NGN")
    )
    return position.debt


# --- who is paid ------------------------------------------------------------------


def test_a_week_under_two_fleets_and_alone_is_three_transfers_within_forty_hours(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    db = postgis_db_sessionmaker
    install_automatic(db)
    a, b = checked_fleet(db), checked_fleet(db, "Harbour Cars")
    graph = driver(db, settings, "three")  # Monday, half an hour, alone.
    in_a = next_job(db, settings, graph, a, day=1, seconds=20 * 3600)
    in_b = next_job(db, settings, graph, b, day=3, seconds=20 * 3600)
    assert run_week(db, settings)["line_count"] == 3
    amounts = {line.payee: line.amount for line in lines(db)}
    assert amounts == {
        payee_of(db, graph): THOUSAND,
        a.payee: Decimal("40000.00"),
        b.payee: Decimal("39000.00"),
    }
    assert sum(amounts.values()) == WEEKLY
    trips = {line.payee: set(line.paid) for line in lines(db)}
    assert (trips[a.payee], trips[b.payee]) == ({in_a.trip.id}, {in_b.trip.id})
    assert run_week(db, settings)["line_count"] == 0


@pytest.mark.parametrize("moved", ["before_monday", "queued", "failed"])
def test_a_driver_who_moves_leaves_earned_pay_with_the_old_fleet(
    postgis_db_sessionmaker, settings, accounts_paid_before, moved
):
    db = postgis_db_sessionmaker
    install_automatic(db)
    a, b = checked_fleet(db), checked_fleet(db, "Harbour Cars")
    graph = driver(db, settings, "moves", fleet=a, member=True)
    fake = FakeDisbursementAdapter()
    if moved == "before_monday":
        put_in_fleet(db, graph.profile.id, b.id)
    run_week(db, settings)
    if moved == "queued":
        put_in_fleet(db, graph.profile.id, b.id)
    assert send_due(db, settings, fake) == ["resolved"]
    if moved == "failed":
        provider_says(db, fake, lines(db)[0].id, "failed")
        put_in_fleet(db, graph.profile.id, b.id)
        pay(db, graph)
        assert send_due(db, settings, fake) == ["resolved"]
    assert {line.payee for line in lines(db)} == {a.payee}
    [*_, (_, [instruction])] = fake.calls
    assert instruction.instruction["bank_account_version_id"] == str(a.account.account)


def test_pay_whose_job_has_no_terms_goes_to_nobody_and_is_reported(
    postgis_db_sessionmaker, settings, accounts_paid_before, monkeypatch
):
    db = postgis_db_sessionmaker
    install_automatic(db)
    known, unknown = driver(db, settings, "known"), driver(db, settings, "unknown")
    confirmed = finance_row(db, unknown, "1000.00")
    execute(
        db,
        delete(AssignmentRuleBinding).where(
            AssignmentRuleBinding.assignment_id == unknown.assignment.id
        ),
    )
    reported = []
    monkeypatch.setattr(payout_selection, "report_unexpected", reported.append)
    assert refused_pay(db, unknown, confirmed) == "PAYOUT_AMOUNT_CHANGED"
    run_week(db, settings)
    assert {line.driver for line in lines(db)} == {known.profile.id}
    assert reported and all(str(unknown.trip.id) in str(error) for error in reported)


def test_two_drivers_of_a_fleet_are_paid_at_the_same_moment(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    db = postgis_db_sessionmaker
    fleet = checked_fleet(db)
    graphs = [driver(db, settings, f"both-{n}", fleet=fleet) for n in range(2)]
    chosen = [finance_row(db, graph, "1000.00", fleet) for graph in graphs]

    async def attempt(graph, row):
        async with db() as session:
            result = await pay_ready(session, graph, rows=[row])
            await session.commit()
            return result["transfer_count"]

    async def both():
        work = (attempt(*pair) for pair in zip(graphs, chosen, strict=True))
        return await asyncio.wait_for(asyncio.gather(*work), 30)

    with clock.use_clock(lambda: PAY_DAY):
        assert asyncio.run(both()) == [1, 1]
    assert sorted((line.driver, line.payee) for line in lines(db)) == sorted(
        (graph.profile.id, fleet.payee) for graph in graphs
    )


def test_one_persons_payment_opens_a_fleets_account_for_all_its_drivers(
    postgis_db_sessionmaker, settings
):
    db = postgis_db_sessionmaker
    install_automatic(db)
    fleet = checked_fleet(db)
    first, second = (driver(db, settings, tag, fleet=fleet) for tag in ("first", "second"))
    assert run_week(db, settings)["line_count"] == 0
    listed = in_session(db, payable_driver_rows, now=PAY_DAY)
    assert [(row["reason"], row["fleet_name"]) for row in listed] == [
        ("new_bank_account", fleet.name)
    ] * 2
    pay(db, first)
    fake = FakeDisbursementAdapter()
    send_due(db, settings, fake)
    assert run_week(db, settings)["line_count"] == 0  # Sent, but not yet confirmed.
    provider_says(db, fake, lines(db)[0].id, "succeeded")
    assert run_week(db, settings)["line_count"] == 1
    assert lines(db)[1].driver == second.profile.id


# --- the driver's limits, shared by the payees ------------------------------------------


def limited_week(db, settings, fleets):
    """A driver a person already sent 40,000 of the week's 80,000 (most of it a correction,
    which the hours do not show), and a job with each fleet from Tuesday on."""
    install_automatic(db)
    graph = driver(db, settings, "limit")
    add_adjustment(db, graph, "39000.00")
    pay(db, graph)
    return [
        next_job(db, settings, graph, fleet, day=day) for day, fleet in enumerate(fleets, start=1)
    ]


def test_the_weekly_limit_is_one_for_all_the_drivers_payees(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    """One fleet's 30,000 leaves 10,000 of the week. The other's 1,000 trip still fits, and
    a person decides about its 29,000 one."""
    db = postgis_db_sessionmaker
    fleets = [checked_fleet(db), checked_fleet(db, "Harbour Cars")]
    for day, job in enumerate(limited_week(db, settings, fleets), start=3):
        copy_trips(db, job, [TRIP_START + timedelta(days=day)], amount="29000.00")
    assert run_week(db, settings)["line_count"] == 2
    week = {line.amount: line.payee for line in lines(db)[1:]}
    assert week.keys() == {Decimal("30000.00"), THOUSAND}
    assert set(week.values()) == {fleet.payee for fleet in fleets}
    [row] = in_session(db, payable_driver_rows, now=PAY_DAY)
    assert row["payee_id"] == week[THOUSAND]
    assert (row["amount"], row["reason"]) == (Decimal("29000.00"), "over_weekly_limit")


def test_new_pay_for_a_filled_week_uses_none_of_the_limit(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    """A's transfer went. More A pay waits for next week, so B's still fits this one."""
    db = postgis_db_sessionmaker
    a, b = checked_fleet(db), add_fleet(db, "Harbour Cars")
    in_a, in_b = limited_week(db, settings, [a, b])
    copy_trips(db, in_a, [TRIP_START + timedelta(days=1, hours=5)], amount="19000.00")
    assert run_week(db, settings)["line_count"] == 1
    copy_trips(db, in_a, [TRIP_START + timedelta(days=1, hours=9)], amount="5000.00")
    copy_trips(db, in_b, [TRIP_START + timedelta(days=4)], amount="19000.00")
    harbour = add_fleet_account(db, b).payee
    assert run_week(db, settings)["line_count"] == 1
    assert sent(db)[1:] == [
        (a.payee, Decimal("20000.00"), "reserved"),
        (harbour, Decimal("20000.00"), "reserved"),
    ]
    assert fetch(db, PayoutAutomaticAlert) == []


def test_two_runs_at_once_fill_each_payees_week_once(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    db = postgis_db_sessionmaker
    install_automatic(db)
    fleet = checked_fleet(db)
    graph = driver(db, settings, "runs")
    next_job(db, settings, graph, fleet, day=1)

    async def both():
        runs = (
            run_automatic_payouts(
                db, settings=settings, adapter=FakeDisbursementAdapter(), now=PAY_DAY
            )
            for _ in range(2)
        )
        return await asyncio.wait_for(asyncio.gather(*runs), 60)

    results = asyncio.run(both())
    assert [result["failed_drivers"] for result in results] == [0, 0]
    assert sum(result["line_count"] for result in results) == 2
    assert {line.payee for line in lines(db)} == {fleet.payee, payee_of(db, graph)}


# --- Finance's Pay ----------------------------------------------------------------


def test_finance_pays_each_payee_on_its_own_row(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    fleet = checked_fleet(db)
    graph = driver(db, settings, "rows")
    next_job(db, settings, graph, fleet, day=1, seconds=3600)
    client.app.dependency_overrides[get_disbursement_adapter] = FakeDisbursementAdapter

    def listed():
        page = client.get("/api/v1/admin/payout-batches/eligible", headers=finance)
        assert page.status_code == 200, page.text
        return {row["fleet_name"]: row for row in page.json()["items"]}

    with clock.use_clock(lambda: PAY_DAY):
        finance = staff(client, db, "finance")
        rows_before = listed()
        assert {name: row["amount"] for name, row in rows_before.items()} == {
            None: "1000.00",
            fleet.name: "2000.00",
        }
        paid = client.post(
            "/api/v1/admin/payout-batches/pay",
            headers=finance,
            json={
                "request_id": str(uuid4()),
                "rows": sent_rows([rows_before[fleet.name]]),
                "currency": "NGN",
            },
        )
        assert paid.status_code == 200, paid.text
        assert set(listed()) == {None}
        sending = client.get("/api/v1/admin/payout-lines?state=sending", headers=finance)
    [line] = sending.json()["items"]
    assert (line["fleet_name"], line["driver_name"], line["amount"]) == (
        fleet.name,
        graph.driver.full_name,
        "2000.00",
    )


def test_pay_is_refused_when_money_moved_between_payees_or_an_account_changed(
    postgis_db_sessionmaker, settings
):
    db = postgis_db_sessionmaker
    a, b = checked_fleet(db), checked_fleet(db, "Harbour Cars")
    graph = driver(db, settings, "moved", fleet=a)
    other = next_job(db, settings, graph, b, day=1)
    confirmed = [finance_row(db, graph, "1000.00", fleet) for fleet in (a, b)]
    # The two rows still add up to 2,000.
    add_adjustment(db, graph, "200.00")
    deduct(db, other, "200.00")
    assert to_pay(db, graph) == {a.payee: Decimal("1200.00"), b.payee: Decimal("800.00")}
    assert refused_pay(db, graph, *confirmed) == "PAYOUT_AMOUNT_CHANGED"
    # A payee's amount is only ever its own.
    swapped = [
        row.model_copy(update={"amount": amount})
        for row, amount in zip(confirmed, (Decimal("800.00"), Decimal("1200.00")), strict=True)
    ]
    assert refused_pay(db, graph, *swapped) == "PAYOUT_AMOUNT_CHANGED"

    read = [finance_row(db, graph, "1200.00", a), finance_row(db, graph, "800.00", b)]
    add_fleet_account(db, a, number="0987654321")
    assert refused_pay(db, graph, *read) == "PAYOUT_AMOUNT_CHANGED"
    assert lines(db) == []
    fresh = [finance_row(db, graph, "1200.00", a), read[1]]
    assert pay_just(db, graph, *fresh)["transfer_count"] == 2


@pytest.mark.parametrize("line", ["unsent", "claimed", "unknown"])
def test_a_fleets_new_account_takes_only_payments_the_bank_cannot_have(
    postgis_db_sessionmaker, settings, line
):
    """Finance checks another account while a payment is queued: one not tried yet goes
    back to be paid there, one the bank may have keeps the account it was made for."""
    db = postgis_db_sessionmaker
    fleet = checked_fleet(db)
    graph = driver(db, settings, "account", fleet=fleet)
    pay(db, graph)
    [first] = lines(db)
    intent = intent_of(db, first.id)
    fake = FakeDisbursementAdapter()
    if line != "unsent":
        claim = claim_payout_submission_intent(db, intent_id=intent.id, adapter=fake)
        assert asyncio.run(claim).action == "submit"
    new = add_fleet_account(db, fleet, number="0987654321")
    if line == "unknown":
        # The worker died after claiming it; the bank says it never had it.
        expire_claims(db)
        fake.set_lookup_result(
            idempotency_key=intent.idempotency_key,
            result=ProviderLookup(status=ProviderLookupStatus.NOT_FOUND),
        )
        assert send_due(db, settings, fake) == ["pending"]
    if line == "claimed":
        assert send_due(db, settings, fake) == []
        assert lines(db)[0].void_reason is None
        return
    if line == "unsent":
        assert send_due(db, settings, fake) == ["skipped"]
        assert (lines(db)[0].status, lines(db)[0].void_reason) == ("void", "account_replaced")
        assert pay(db, graph)["transfer_count"] == 1
    assert send_due(db, settings, fake) == ["resolved"]
    [(_, [instruction])] = fake.calls
    account = new.account if line == "unsent" else fleet.account.account
    assert instruction.instruction["bank_account_version_id"] == str(account)


# --- money owed back --------------------------------------------------------------


def test_what_a_fleet_was_overpaid_comes_only_from_its_own_later_pay(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    db = postgis_db_sessionmaker
    install_automatic(db)
    a, b = checked_fleet(db), checked_fleet(db, "Harbour Cars")
    graph = driver(db, settings, "debt", fleet=a, member=True)
    fake = FakeDisbursementAdapter()
    run_week(db, settings)
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "succeeded")
    deduct(db, graph, "700.00")
    put_in_fleet(db, graph.profile.id, b.id)
    in_b = next_job(db, settings, graph, b, day=7)
    alone = next_job(db, settings, graph, day=8)

    run_week(db, settings, now=PAY_DAY + WEEK)
    assert sorted(sent(db)[1:]) == sorted(
        [(b.payee, THOUSAND, "reserved"), (payee_of(db, graph), THOUSAND, "reserved")]
    )
    assert fetch(db, PayoutRecoveryOffset) == [] and debt(db, graph.trip) == Decimal("700.00")
    assert debt(db, in_b.trip) == debt(db, alone.trip) == 0

    # Back in A: the first pay there settles it.
    [later] = copy_trips(db, graph, [TRIP_START + 2 * WEEK])
    run_week(db, settings, now=PAY_DAY + 2 * WEEK)
    assert last_line(db, a.payee).paid == {later.id: Decimal("300.00")}
    [offset] = fetch(db, PayoutRecoveryOffset)
    assert (offset.source_trip_id, offset.funding_entry_id, offset.amount) == (
        graph.trip.id,
        entry_for(db, later.id).id,
        Decimal("700.00"),
    )
    assert debt(db, graph.trip) == 0


def test_a_dispute_holds_the_drivers_pay_to_everyone_and_no_other_drivers(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    db = postgis_db_sessionmaker
    install_automatic(db)
    fleet = checked_fleet(db)
    held, colleague = (driver(db, settings, tag, fleet=fleet) for tag in ("held", "colleague"))
    alone = next_job(db, settings, held, day=1)
    add_dispute(db, held, add_flag(db, held, trip=alone.trip))
    run_week(db, settings)
    assert [(line.driver, line.payee) for line in lines(db)] == [
        (colleague.profile.id, fleet.payee)
    ]
    assert to_pay(db, held) == {}


def test_a_failed_late_and_reversed_payment_of_one_fleet_never_touches_the_other(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    """A's payment fails, is corrected and sent again after the driver moved to B; then
    the first one arrives after all, and is reversed. B's pay is exact throughout."""
    db = postgis_db_sessionmaker
    install_automatic(db)
    a, b = checked_fleet(db), checked_fleet(db, "Harbour Cars")
    graph = driver(db, settings, "story", fleet=a, member=True)
    fake = FakeDisbursementAdapter()
    run_week(db, settings)
    send_due(db, settings, fake)
    [first] = lines(db)
    provider_says(db, fake, first.id, "failed")
    deduct(db, graph, "200.00")
    put_in_fleet(db, graph.profile.id, b.id)
    in_b = next_job(db, settings, graph, b, day=7)
    now = PAY_DAY + WEEK
    assert to_pay(db, graph, now=now) == {a.payee: Decimal("800.00"), b.payee: THOUSAND}

    pay_just(db, graph, finance_row(db, graph, "800.00", a), now=now)
    send_due(db, settings, fake)
    provider_says(db, fake, last_line(db, a.payee).id, "succeeded", at=now + MINUTE)
    provider_says(db, fake, first.id, "succeeded", at=now + 2 * MINUTE)
    assert debt(db, graph.trip) == THOUSAND  # 1,800 arrived for 800 of work.
    assert to_pay(db, graph, now=now) == {b.payee: THOUSAND}
    run_week(db, settings, now=now)
    assert last_line(db, b.payee).paid == {in_b.trip.id: THOUSAND}

    provider_says(db, fake, first.id, "reversed", at=now + 3 * MINUTE)
    assert debt(db, graph.trip) == 0 and to_pay(db, graph, now=now) == {}
    send_due(db, settings, fake)
    provider_says(db, fake, last_line(db, b.payee).id, "succeeded", at=now + 4 * MINUTE)
    assert [(payee, amount) for payee, amount, status in sent(db) if status == "succeeded"] == [
        (a.payee, Decimal("800.00")),
        (b.payee, THOUSAND),
    ]
    assert fetch(db, PayoutRecoveryOffset) == []


# --- what the fleet and the driver read -----------------------------------------------


def shown(client, db, email, path, *, now=PAY_DAY) -> dict:
    with clock.use_clock(lambda: now):
        headers = auth_headers(client, email, PASSWORD)
        answer = client.get(f"/api/v1/{path}", headers=headers)
    assert answer.status_code == 200, answer.text
    return answer.json()


def test_a_fleet_reads_its_drivers_weeks_and_money_and_nothing_else(
    postgis_db_client, postgis_db_sessionmaker, settings, accounts_paid_before
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    a, b = checked_fleet(db), checked_fleet(db, "Harbour Cars")
    graph = driver(db, settings, "reads", fleet=a, member=True)
    colleague = driver(db, settings, "colleague", fleet=a, member=True)
    execute(db, update(User).where(User.id == graph.admin.id).values(full_name="Funmi of Finance"))
    fake = FakeDisbursementAdapter()
    assert shown(client, db, b.email, "fleet/pay") == {"weeks": [], "overpaid": []}

    def week(graph, start="2026-07-20", **changes):
        return {
            "week_start": start,
            "driver_profile_id": str(graph.profile.id),
            "full_name": graph.driver.full_name,
            "seconds": 1800,
            "currency": "NGN",
            "transfers": [],
            "returned": "0.00",
            "not_sent": "0.00",
            "went_to_overpaid": "0.00",
        } | changes

    def transfer(status, amount, whole=None, paid_at=None):
        return {
            "status": status,
            "amount": amount,
            "transfer_amount": whole or amount,
            "paid_at": paid_at,
        }

    def weeks(fleet=a):
        found = shown(client, db, fleet.email, "fleet/pay")
        return {(row["week_start"], row["driver_profile_id"]): row for row in found["weeks"]}

    this, other = (("2026-07-20", str(one.profile.id)) for one in (graph, colleague))
    assert weeks() == {
        this: week(graph, not_sent="1000.00"),
        other: week(colleague, not_sent="1000.00"),
    }
    pay(db, graph)
    assert weeks()[this] == week(graph, transfers=[transfer("being_sent", "1000.00")])
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "failed")
    # The bank gave it back. The fleet reads why in one place, and only for its account.
    assert weeks()[this] == week(graph, returned="1000.00")
    assert shown(client, db, a.email, "fleet")["payment_returned"] is True
    assert shown(client, db, b.email, "fleet")["payment_returned"] is False
    [refused] = [
        row
        for row in in_session(db, payable_driver_rows, now=PAY_DAY)
        if row["driver_profile_id"] == colleague.profile.id
    ]
    assert (refused["refused_account"], refused["fleet_name"]) == (True, a.name)
    add_fleet_account(db, a, number="0987654321")
    assert shown(client, db, a.email, "fleet")["payment_returned"] is False

    # The next transfer pays two weeks, each with its part of it.
    copy_trips(db, graph, [TRIP_START + WEEK], amount="400.00")
    pay(db, graph, now=PAY_DAY + WEEK)
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[-1].id, "succeeded", at=PAY_DAY + WEEK)
    later = ("2026-07-27", str(graph.profile.id))
    paid_at = weeks()[this]["transfers"][0]["paid_at"]
    assert paid_at
    assert weeks()[this] == week(graph, transfers=[transfer("paid", "1000.00", "1400.00", paid_at)])
    assert weeks()[later] == week(
        graph, "2026-07-27", transfers=[transfer("paid", "400.00", "1400.00", paid_at)]
    )

    # Overpaid: listed until a week of theirs settles it, which then says so.
    deduct(db, graph, "700.00")
    owed = {
        "driver_profile_id": str(graph.profile.id),
        "full_name": graph.driver.full_name,
        "amount": "700.00",
        "currency": "NGN",
    }
    assert shown(client, db, a.email, "fleet/pay")["overpaid"] == [owed]
    copy_trips(db, graph, [TRIP_START + 2 * WEEK], amount="500.00")
    assert pay(db, graph, now=PAY_DAY + 2 * WEEK)["transfer_count"] == 0
    settled = ("2026-08-03", str(graph.profile.id))
    assert weeks()[settled] == week(graph, "2026-08-03", went_to_overpaid="500.00")
    assert shown(client, db, a.email, "fleet/pay")["overpaid"] == [owed | {"amount": "200.00"}]

    # After a move the old fleet keeps its own weeks and reads nothing later.
    before = shown(client, db, a.email, "fleet/pay")
    put_in_fleet(db, graph.profile.id, b.id)
    next_job(db, settings, graph, b, day=22)
    assert shown(client, db, a.email, "fleet/pay") == before
    assert weeks(b) == {
        ("2026-08-10", str(graph.profile.id)): week(graph, "2026-08-10", not_sent="1000.00")
    }
    newest_first = [row["week_start"] for row in before["weeks"]]
    assert newest_first == sorted(newest_first, reverse=True)
    pages = str(before) + str(shown(client, db, a.email, "fleet"))
    for private in (graph.campaign.name, str(graph.trip.id), "Funmi of Finance", b.name):
        assert private not in pages


def test_a_driver_reads_who_each_payment_goes_to_and_who_owes(
    postgis_db_client, postgis_db_sessionmaker, settings, accounts_paid_before
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    fleet = checked_fleet(db)
    graph = driver(db, settings, "payees", fleet=fleet, member=True)
    fake = FakeDisbursementAdapter()

    def earnings():
        return shown(client, db, graph.driver.email, "driver/earnings/days")

    def parts(day):
        [found] = [row for row in earnings()["days"] if row["day"] == day]
        return {part["status"]: part["amount"] for part in found["parts"]}

    assert (earnings()["payees"], earnings()["owed"]) == ([fleet.name], [])
    pay(db, graph)
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "failed")
    assert parts("2026-07-20") == {"fleet_returned": "1000.00"}
    trip = shown(client, db, graph.driver.email, f"driver/trips/{graph.trip.id}/earnings-breakdown")
    assert [part["status"] for part in trip["parts"]] == ["fleet_returned"]

    # The next job is the driver's own; each payee is paid, then overpaid, on its own.
    put_in_fleet(db, graph.profile.id, None)
    own = next_job(db, settings, graph, day=1)
    pay(db, graph)
    send_due(db, settings, fake)
    assert earnings()["payees"] == [fleet.name, None]
    for line in lines(db)[1:]:
        provider_says(db, fake, line.id, "succeeded", at=PAY_DAY + MINUTE)
    # The fleet they left has all its pay: only their own new pay is left to name.
    assert earnings()["payees"] == [None]
    assert sorted(
        (payment["status"], payment["paid_to"] or "") for payment in earnings()["payments"]
    ) == [("paid", ""), ("paid", fleet.name), ("returned", fleet.name)]
    deduct(db, graph, "700.00")
    deduct(db, own, "300.00")
    assert earnings()["owed"] == [
        {"paid_to": fleet.name, "amount": "700.00", "currency": "NGN"},
        {"paid_to": None, "amount": "300.00", "currency": "NGN"},
    ]

    for job, day in ((graph, 7), (own, 8)):
        copy_trips(db, job, [TRIP_START + timedelta(days=day)], amount="200.00")
    assert pay(db, graph, now=PAY_DAY + WEEK)["transfer_count"] == 0
    assert parts("2026-07-27") == {"fleet_went_to_debt": "200.00"}
    assert parts("2026-07-28") == {"went_to_debt": "200.00"}


# --- a fleet driver's own old pay ------------------------------------------------------


def test_a_driver_who_joins_a_fleet_is_still_paid_what_they_earned_alone(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    """Their payment fails after they joined. Finance adds a new account, Pay sends it
    there, and the form is gone once nothing is owed."""
    client, db = postgis_db_client, postgis_db_sessionmaker
    graph, single = clean_graph(db, settings, "joins"), clean_graph(db, settings, "single")
    fake = FakeDisbursementAdapter()
    finance, operations = staff(client, db, "finance"), staff(client, db, "operations")

    def account(driver):
        record = client.get(f"/api/v1/admin/drivers/{driver.profile.id}", headers=finance)
        return record.json()["own_account"]

    assert account(graph) is None
    fleet = add_fleet(db)
    put_in_fleet(db, graph.profile.id, fleet.id)
    assert account(graph)["checked"] is True and account(single) is None
    pay(db, graph)
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "failed")
    owed = account(graph)
    [payee] = rows(db, Payee, Payee.subject_id == graph.profile.id)
    assert (owed["payee_id"], owed["checked"]) == (str(payee.id), True)

    path = f"/api/v1/admin/payees/{owed['payee_id']}/bank-account-versions"
    assert client.post(path, headers=operations, json=BANK).status_code == 403
    before = len(emails(db, ADDED))
    added = client.post(path, headers=finance, json=BANK)
    assert added.status_code == 201, added.text
    [*_, notice] = emails(db, ADDED)
    assert len(emails(db, ADDED)) == before + 1
    assert notice.recipient_user_id == graph.driver.id and "0987654321" not in str(notice.payload)
    assert account(graph)["bank_account_version_id"] == added.json()["id"]

    pay(db, graph)
    send_due(db, settings, fake)
    again = lines(db)[-1]
    assert again.status == "submitted", again
    provider_says(db, fake, again.id, "succeeded")
    assert account(graph) is None


def test_finance_is_asked_to_check_the_own_account_of_a_driver_who_joined_a_fleet(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    graph = clean_graph(db, settings, "unchecked")
    [payee] = rows(db, Payee, Payee.payee_type == PayeeType.DRIVER)

    async def new_details(session):
        user = await session.get_one(User, graph.driver.id)
        await add_own_bank_account_version(
            session,
            payee_id=payee.id,
            details=VerifiedBankAccountDetails(
                account_name="Ada Batch", account_number="0987654321", bank_code="058"
            ),
            verification_reference="sent-by-the-driver",
            actor_user_id=user.id,
            crypto=CRYPTO,
        )

    in_session(db, new_details)
    finance = staff(client, db, "finance")

    def waiting():
        badges = client.get("/api/v1/admin/badge-summary", headers=finance).json()
        page = client.get(
            "/api/v1/admin/drivers", headers=finance, params={"review": "bank_check"}
        ).json()
        assert badges["source_counts"]["bank_checks"] == page["total"] == len(page["items"])
        return page["items"]

    assert waiting() == []
    fleet = add_fleet(db)
    put_in_fleet(db, graph.profile.id, fleet.id)
    [listed] = waiting()
    assert listed["id"] == str(graph.profile.id) and listed["waiting_since"]
    assert to_pay(db, graph) == {}
    record = client.get(f"/api/v1/admin/drivers/{graph.profile.id}", headers=finance).json()
    version = record["own_account"]["bank_account_version_id"]
    assert record["own_account"]["checked"] is False
    checked = client.post(
        f"/api/v1/admin/payees/bank-account-versions/{version}/payout-verification",
        headers=finance,
        json={"verification_reference": "TRF-0043"},
    )
    assert checked.status_code == 200, checked.text
    assert waiting() == []
    # Pay from the fleet's jobs asks for nothing.
    set_job_fleet(db, graph, fleet)
    record = client.get(f"/api/v1/admin/drivers/{graph.profile.id}", headers=finance).json()
    assert record["own_account"] is None


def test_a_fleet_owner_reaches_no_drivers_own_pages(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    graph = clean_graph(db, settings, "private")
    fleet = add_fleet(db)
    put_in_fleet(db, graph.profile.id, fleet.id)
    owner = auth_headers(client, fleet.email, PASSWORD)
    for path in ("driver/earnings/summary", "driver/earnings/ledger", "admin/drivers"):
        answer = client.get(f"/api/v1/{path}", headers=owner)
        assert (answer.status_code, code_of(answer)) == (403, "FORBIDDEN_ROLE"), path


# --- pay a bank account holds up ----------------------------------------------------------


def test_pay_waiting_for_a_bank_account_is_listed_with_its_reason_and_never_sent(
    postgis_db_client, postgis_db_sessionmaker, settings, accounts_paid_before
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    install_automatic(db)
    waiting, without = add_fleet(db), add_fleet(db, "Harbour Cars")
    add_fleet_account(db, waiting, checked=False)
    first, second = (
        driver(db, settings, tag, fleet=fleet, member=True)
        for tag, fleet in (("waits", waiting), ("without", without))
    )
    with clock.use_clock(lambda: PAY_DAY):
        finance = staff(client, db, "finance")

    def listed():
        with clock.use_clock(lambda: PAY_DAY):
            page = client.get("/api/v1/admin/payout-batches/eligible", headers=finance).json()
            badges = client.get("/api/v1/admin/badge-summary", headers=finance).json()
        assert badges["source_counts"]["to_pay"] == page["total"] == len(page["items"])
        return {row["driver_profile_id"]: row for row in page["items"]}

    def blocked(graph):
        row = listed()[str(graph.profile.id)]
        assert (row["kind"], row["payee_id"], row["bank_account_version_id"]) == (
            "blocked",
            None,
            None,
        )
        return row["reason"], row["amount"], row["fleet_name"]

    assert blocked(first) == ("bank_details_checking", "1000.00", waiting.name)
    assert blocked(second) == ("bank_details_needed", "1000.00", without.name)
    # Neither the automatic run nor Pay can send it.
    assert run_week(db, settings)["line_count"] == 0
    assert refused_pay(db, first, finance_row(db, first, "1000.00", waiting))
    assert lines(db) == []
    # The driver is told nothing about the fleet's account.
    for graph in (first, second):
        read = shown(client, db, graph.driver.email, "driver/earnings/days")
        assert read["own_pay_waits"] is None

    # Refused details are needed again; checked ones are ordinary pay the next run sends.
    account = add_fleet_account(db, waiting, number="0987654321", checked=False)
    set_fleet(db, waiting.id, refused_bank_version_id=account.account)
    assert blocked(first)[0] == "bank_details_needed"
    checked = add_fleet_account(db, waiting)
    assert str(first.profile.id) not in listed()
    assert run_week(db, settings)["line_count"] == 1
    assert sent(db) == [(checked.payee, THOUSAND, "reserved")]


def test_pay_waiting_for_one_payees_account_holds_up_no_other_payees(
    postgis_db_sessionmaker, settings, accounts_paid_before
):
    """A's 40,000 waits for its account. B's 40,000, the rest of the week, still goes."""
    db = postgis_db_sessionmaker
    a, b = add_fleet(db), checked_fleet(db, "Harbour Cars")
    install_automatic(db)
    graph = driver(db, settings, "blocked", fleet=a)
    copy_trips(db, graph, [TRIP_START + timedelta(days=1)], amount="39000.00")
    in_b = next_job(db, settings, graph, b, day=2)
    copy_trips(db, in_b, [TRIP_START + timedelta(days=3)], amount="39000.00")
    assert run_week(db, settings)["line_count"] == 1
    assert sent(db) == [(b.payee, Decimal("40000.00"), "reserved")]


def test_a_driver_is_told_their_own_pay_waits_for_their_bank_account(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    graph = clean_graph(db, settings, "told")
    [payee] = rows(db, Payee, Payee.subject_id == graph.profile.id)

    def waits():
        return shown(client, db, graph.driver.email, "driver/earnings/days")["own_pay_waits"]

    def reason():
        [row] = in_session(db, payable_driver_rows, now=PAY_DAY)
        return row["reason"]

    async def new_details(session):
        await add_own_bank_account_version(
            session,
            payee_id=payee.id,
            details=VerifiedBankAccountDetails(
                account_name="Ada Batch", account_number="0987654321", bank_code="058"
            ),
            verification_reference="sent-by-the-driver",
            actor_user_id=graph.driver.id,
            crypto=CRYPTO,
        )

    assert waits() is None
    in_session(db, new_details)
    assert (waits(), reason()) == ("bank_details_needed",) * 2
    # In a fleet, their old pay of their own is in Finance's bank checks.
    fleet = add_fleet(db)
    put_in_fleet(db, graph.profile.id, fleet.id)
    assert (waits(), reason()) == ("bank_details_checking",) * 2
    # Pay that is the fleet's waits for the fleet's account, which the driver never reads.
    set_job_fleet(db, graph, fleet)
    assert (waits(), reason()) == (None, "bank_details_needed")


def test_a_returned_payment_says_when_a_newer_account_was_sent(
    postgis_db_client, postgis_db_sessionmaker, settings, accounts_paid_before
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    fleet = checked_fleet(db)
    graph = driver(db, settings, "newer", fleet=fleet, member=True)
    fake = FakeDisbursementAdapter()
    pay(db, graph)
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "failed")
    finance = staff(client, db, "finance")

    def newer():
        answer = client.get("/api/v1/admin/payout-lines?state=failed", headers=finance).json()
        [line] = answer["items"]
        assert line["still_owed"] == "1000.00"
        return line["newer_account"]

    assert newer() is None
    # Encrypted again it is the same account: not a newer one, and still the one that refused.
    tools = create_test_user(db, email="tools@example.com", role=UserRole.ADMIN)

    async def rewrap(session):
        return await rewrap_bank_account(
            session,
            bank_account_id=await session.scalar(
                select(PayeeBankAccount.id)
                .join(Payee, Payee.id == PayeeBankAccount.payee_id)
                .where(Payee.subject_id == fleet.id)
            ),
            actor_user_id=tools.id,
            crypto=EnvelopeCryptoProvider(
                keys={1: bytes(range(32)), 2: b"h" * 32}, active_key_version=2
            ),
        )

    in_session(db, rewrap)
    assert newer() is None
    [owed] = in_session(db, payable_driver_rows, now=PAY_DAY)
    assert (owed["refused_account"], owed["payee_subject_id"]) == (True, fleet.id)
    account = add_fleet_account(db, fleet, number="0987654321", checked=False)
    assert newer() == "checking"
    set_fleet(db, fleet.id, refused_bank_version_id=account.account)
    assert newer() is None
    add_fleet_account(db, fleet, number="0987654322")
    assert newer() == "checked"

    # The owner reads as returned only what the trip is still owed.
    deduct(db, graph, "300.00")
    [week] = shown(client, db, fleet.email, "fleet/pay")["weeks"]
    assert (week["returned"], week["not_sent"]) == ("700.00", "0.00")


def test_staff_see_what_was_deducted_and_who_was_overpaid(
    postgis_db_client, postgis_db_sessionmaker, settings, accounts_paid_before
):
    client, db = postgis_db_client, postgis_db_sessionmaker
    fleet = checked_fleet(db)
    graph = driver(db, settings, "deducted", fleet=fleet)
    own = next_job(db, settings, graph, day=1)
    fake = FakeDisbursementAdapter()
    pay(db, graph)
    send_due(db, settings, fake)
    for line in lines(db):
        provider_says(db, fake, line.id, "succeeded")
    finance = staff(client, db, "finance")
    query = f"driver_profile_id={graph.profile.id}"

    def deducted():
        page = client.get(f"/api/v1/admin/payout-calculations?{query}", headers=finance).json()
        return {row["trip_session_id"]: row["deducted"] for row in page["items"]}

    def overpaid():
        path = f"/api/v1/admin/payout-batches/money-balances/{graph.profile.id}"
        balance = client.get(path, headers=finance, params={"currency": "NGN"})
        return sorted((row["paid_to"] or "", row["amount"]) for row in balance.json()["overpaid"])

    trips = str(graph.trip.id), str(own.trip.id)
    assert deducted() == dict.fromkeys(trips, "0.00") and overpaid() == []
    deduct(db, graph, "400.00")
    deduct(db, graph, "100.00")
    deduct(db, own, "300.00")
    assert deducted() == dict(zip(trips, ("500.00", "300.00"), strict=True))
    assert overpaid() == [("", "300.00"), (fleet.name, "500.00")]
    # Pay worked out again is not staff's deduction, but it was overpaid too.
    add_adjustment(db, own, "50.00", entry_type="reversal")
    assert deducted()[trips[1]] == "300.00"
    assert overpaid()[0] == ("", "350.00")
