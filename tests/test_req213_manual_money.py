"""REQ-213: trip-local net pay, manual negatives and one-person controls."""

import asyncio
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_trip_session, create_test_user
from database_guards import guards_lifted, lift_guards
from payout_fixtures import (
    fetch,
    in_session,
    lines,
    look_up_says,
    pay_ready,
    seed_released_pay,
    send_due,
)
from sqlalchemy import func, select
from test_mny03a_earnings_release import build_graph, create_flag

from app.adapters.disbursement import FakeDisbursementAdapter
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.disbursement import PayoutBatchLine
from app.models.payout import EarningsLedgerEntry
from app.models.trip import TripSessionStatus
from app.services import payout_adjustments, payout_balances, payout_selection
from app.services.disbursements import poll_payout_line
from app.services.payout_adjustments import _adjustment_day, record_negative_adjustment
from app.services.payout_balances import driver_money_balance, trip_cash_position
from app.services.payout_operations import payable_driver_rows


def credit(amount="100.00", status="available", kind="adjustment"):
    return SimpleNamespace(
        amount=Decimal(amount), status=status, entry_type=kind, ledger_metadata={}
    )


def paid(amount="100.00", status="succeeded", active=False, intent=None):
    """One payment's part of the trip, as `trip_cash_position` reads it."""
    return Decimal(amount), status, active, intent


DEDUCTED = [credit(), credit("20.00", kind="reversal")]


@pytest.mark.parametrize(
    "entries,payments,expected",
    [
        # A deduction lowers what the trip is owed, not the entry it came from.
        (DEDUCTED, [], {"earned_net": "80", "batch_payable": "80"}),
        (DEDUCTED, [paid("80.00")], {"earned_net": "80", "cash_paid": "80"}),
        (DEDUCTED, [paid("80.00", "reserved", True)], {"earned_net": "80", "reserved": "80"}),
        (
            DEDUCTED,
            [paid("80.00", "reserved", True, "query_only")],
            {"earned_net": "80", "in_flight": "80"},
        ),
        # A failed payment's money is owed again; a second one holds it.
        (DEDUCTED, [paid("80.00", "failed")], {"earned_net": "80", "batch_payable": "80"}),
        (
            DEDUCTED,
            [paid("80.00", "failed"), paid("80.00", "submitted", True)],
            {"earned_net": "80", "in_flight": "80"},
        ),
        (
            [credit(kind="trip_payout", status="pending")],
            [],
            {"earned_net": "100", "not_released": "100"},
        ),
        # Two transfers that both arrived stay counted, however large.
        (
            [credit("999999999999.99")],
            [paid("999999999999.99")] * 2,
            {
                "earned_net": "999999999999.99",
                "cash_paid": "1999999999999.98",
                "debt": "999999999999.99",
            },
        ),
    ],
)
def test_a_trips_money_is_in_one_place(entries, payments, expected):
    position = trip_cash_position(entries, payments)
    fields = (
        "earned_net",
        "not_released",
        "reserved",
        "in_flight",
        "cash_paid",
        "batch_payable",
        "debt",
    )
    assert {field: getattr(position, field) for field in fields} == {
        field: Decimal(expected.get(field, "0")) for field in fields
    }


def test_manual_adjustment_requires_the_actual_nigeria_day_for_a_multi_day_trip():
    trip = SimpleNamespace(
        started_at=datetime(2026, 10, 9, 22, 30, tzinfo=UTC),
        ended_at=datetime(2026, 10, 9, 23, 30, tzinfo=UTC),
    )
    with pytest.raises(AppError) as exc:
        _adjustment_day(trip, None)
    assert exc.value.code == "PAYOUT_ADJUSTMENT_DAY_REQUIRED"
    assert _adjustment_day(trip, date(2026, 10, 10)) == date(2026, 10, 10)
    with pytest.raises(AppError) as exc:
        _adjustment_day(trip, date(2026, 10, 11))
    assert exc.value.code == "PAYOUT_ADJUSTMENT_DAY_INVALID"


def test_a_deduction_is_add_only_audited_and_repeats_safely(db_client, db_sessionmaker):
    db = db_sessionmaker
    graph = build_graph(db, "manual-negative-" + uuid4().hex[:8])
    fake = FakeDisbursementAdapter()

    async def exercise(session):
        original = await seed_released_pay(session, graph)
        async with guards_lifted(session, EarningsLedgerEntry):
            original.ledger_metadata = {"lagos_day": "2026-08-21"}
        args = {
            "source_entry_id": original.id,
            "request_id": uuid4(),
            "amount": Decimal("20.00"),
            "currency": "NGN",
            "reason": "Correct verified overpayment",
            "actor_user_id": graph.admin.id,
        }
        negative = await record_negative_adjustment(session, **args)
        assert (await record_negative_adjustment(session, **args)).id == negative.id
        assert negative.ledger_metadata["lagos_day"] == "2026-08-21"
        with pytest.raises(AppError) as exc:
            await record_negative_adjustment(session, **{**args, "amount": Decimal("21.00")})
        assert exc.value.code == "PAYOUT_ADJUSTMENT_RETRY_CONFLICT"
        await pay_ready(session, graph, expected=Decimal("80.00"))
        return original.id

    original_id = in_session(db, exercise)
    assert send_due(db, get_settings(), fake) == ["resolved"]
    [line] = fetch(db, PayoutBatchLine)
    assert line.instruction["amount"] == "80.00"
    look_up_says(fake, line, "succeeded")
    in_session(
        db,
        lambda session: poll_payout_line(
            session,
            line_id=line.id,
            actor_user_id=graph.admin.id,
            adapter=fake,
            reason="Verified net payment with bank",
        ),
    )
    money = in_session(
        db,
        lambda session: driver_money_balance(
            session, driver_profile_id=graph.profile.id, currency="NGN"
        ),
    )
    assert money.earned_net == money.cash_paid == Decimal("80.00")
    assert money.batch_payable == 0
    [original] = fetch(db, EarningsLedgerEntry, EarningsLedgerEntry.id == original_id)
    assert (original.amount, original.status) == (Decimal("100.00"), "paid")
    assert (
        len(fetch(db, AuditEvent, AuditEvent.action == "admin.earnings.negative_adjustment")) == 1
    )
    [audit] = fetch(db, AuditEvent, AuditEvent.action == "admin.payout_line.reconciled")
    assert audit.actor_user_id == graph.admin.id
    assert audit.event_metadata["reason"] == "Verified net payment with bank"

    response = db_client.get(
        "/api/v1/driver/earnings/days",
        headers=auth_headers(db_client, graph.driver.email, "long-secure-password"),
    )
    assert response.status_code == 200, response.text
    [day] = response.json()["days"]
    [part] = day["parts"]
    assert (day["amount"], part["amount"], part["status"]) == ("80.00", "80.00", "paid")
    assert part["paid_at"]


@pytest.mark.parametrize(
    "case,code,status_code",
    [
        ("driver", "FORBIDDEN_ROLE", 403),
        ("disabled", "FORBIDDEN_ROLE", 403),
        ("currency", "PAYOUT_ADJUSTMENT_CURRENCY_INVALID", 422),
        ("reason", "PAYOUT_REASON_INVALID", 422),
    ],
)
def test_negative_refusals_leave_ledger_audit_and_lines_unchanged(
    db_sessionmaker, case, code, status_code
):
    from app.models.user import User

    graph = build_graph(db_sessionmaker, "negative-refusal-" + uuid4().hex[:8])

    async def exercise():
        async with db_sessionmaker() as session:
            original = await seed_released_pay(session, graph)
            if case == "disabled":
                actor = await session.get(User, graph.admin.id)
                actor.status = "disabled"
                await session.flush()

            async def counts():
                return tuple(
                    [
                        await session.scalar(select(func.count(model.id)))
                        for model in (EarningsLedgerEntry, AuditEvent, PayoutBatchLine)
                    ]
                )

            before = await counts()
            with pytest.raises(AppError) as exc:
                await record_negative_adjustment(
                    session,
                    source_entry_id=original.id,
                    request_id=uuid4(),
                    amount=Decimal("20.00"),
                    currency="USD" if case == "currency" else "NGN",
                    reason="   " if case == "reason" else "Correct verified overpayment",
                    actor_user_id=graph.driver.id if case == "driver" else graph.admin.id,
                )
            assert exc.value.code == code
            assert exc.value.status_code == status_code
            assert await counts() == before
            await session.refresh(original)
            assert original.amount == Decimal("100.00") and original.status == "available"

    asyncio.run(exercise())


def test_unpaid_deduction_is_capped_at_its_trip_worth(db_sessionmaker):
    graph = build_graph(db_sessionmaker, "trip-isolation-" + uuid4().hex[:8])
    other = create_test_trip_session(
        db_sessionmaker,
        assignment_id=graph.assignment.id,
        campaign_id=graph.campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=graph.vehicle.id,
        started_by_user_id=graph.driver.id,
        trip_status=TripSessionStatus.SEALED,
        started_at=graph.trip.started_at,
        ended_at=graph.trip.ended_at,
    )

    async def exercise():
        async with db_sessionmaker() as session:
            original = await seed_released_pay(session, graph, amount="100.00")
            await record_negative_adjustment(
                session,
                source_entry_id=original.id,
                request_id=uuid4(),
                amount=Decimal("150.00"),
                currency="NGN",
                reason="Record earlier overpayment",
                actor_user_id=graph.admin.id,
            )
            later = EarningsLedgerEntry(
                driver_profile_id=graph.profile.id,
                driver_user_id=graph.driver.id,
                campaign_id=graph.campaign.id,
                trip_session_id=other.id,
                vehicle_id=graph.vehicle.id,
                entry_type="adjustment",
                status="available",
                amount=Decimal("70.00"),
                currency="NGN",
                occurred_at=graph.trip.ended_at,
                ledger_metadata={"lagos_day": "2026-08-21"},
            )
            session.add(later)
            await session.flush()
            balance = await driver_money_balance(
                session, driver_profile_id=graph.profile.id, currency="NGN"
            )
            assert balance.earned_net == Decimal("70.00")
            assert balance.batch_payable == Decimal("70.00")

    asyncio.run(exercise())


@pytest.mark.parametrize("amount", [Decimal("0"), Decimal("-1"), Decimal("1.001"), Decimal("NaN")])
def test_bad_negative_amount_never_changes_ledger(db_sessionmaker, amount):
    graph = build_graph(db_sessionmaker, "bad-negative-" + uuid4().hex[:8])

    async def exercise():
        async with db_sessionmaker() as session:
            source = await seed_released_pay(session, graph)
            with pytest.raises(AppError) as exc:
                await record_negative_adjustment(
                    session,
                    source_entry_id=source.id,
                    request_id=uuid4(),
                    amount=amount,
                    currency="NGN",
                    reason="Correction checked",
                    actor_user_id=graph.admin.id,
                )
            assert exc.value.code == "PAYOUT_ADJUSTMENT_AMOUNT_INVALID"
            assert await session.scalar(select(func.count(EarningsLedgerEntry.id))) == 1

    asyncio.run(exercise())


@pytest.mark.parametrize("cross_midnight", [False, True])
def test_confirmed_flag_holds_without_money_rewrite_and_driver_earnings_stay_readable(
    db_client, db_sessionmaker, cross_midnight
):
    from app.models.trip import TripSession

    graph = build_graph(db_sessionmaker, "confirmed-readable-" + uuid4().hex[:8])

    async def seed():
        async with db_sessionmaker() as session:
            source = await seed_released_pay(session, graph)
            await lift_guards(session, EarningsLedgerEntry, TripSession)
            source.ledger_metadata = {"lagos_day": "2026-08-21"}
            if cross_midnight:
                trip = await session.get(TripSession, graph.trip.id)
                trip.started_at = datetime(2026, 8, 21, 22, 30, tzinfo=UTC)
                trip.ended_at = datetime(2026, 8, 21, 23, 30, tzinfo=UTC)
            await session.commit()
            return source.id

    source_id = asyncio.run(seed())
    flag = create_flag(db_sessionmaker, graph)
    staff = auth_headers(db_client, graph.admin.email, "long-secure-password")
    response = db_client.post(
        f"/api/v1/admin/fraud-flags/{flag.id}/review/resolve",
        headers=staff,
        json={"outcome": "confirmed", "note": "Evidence verified"},
    )
    assert response.status_code == 200, response.text
    driver = auth_headers(db_client, graph.driver.email, "long-secure-password")
    earnings = db_client.get("/api/v1/driver/earnings/days", headers=driver)
    assert earnings.status_code == 200, earnings.text
    assert earnings.json()["days"][0]["amount"] == "100.00"
    assert [part["status"] for part in earnings.json()["days"][0]["parts"]] == ["on_hold"]

    async def verify():
        async with db_sessionmaker() as session:
            assert await session.scalar(select(func.count(EarningsLedgerEntry.id))) == 1
            source = await session.get(EarningsLedgerEntry, source_id)
            assert source.amount == Decimal("100.00") and source.status == "available"
            assert await payable_driver_rows(session, manual=False) == []

    asyncio.run(verify())


@pytest.mark.parametrize("deduction_first", [False, True])
def test_a_deduction_and_a_pay_at_once_end_in_one_true_order(
    postgis_db_sessionmaker, monkeypatch, deduction_first
):
    """The second waits for the first. Either way ₦80 is what can be sent, once."""
    db = postgis_db_sessionmaker
    graph = build_graph(db, "negative-race-" + uuid4().hex[:8])
    adjuster = create_test_user(db, email="negative-race-" + uuid4().hex + "@example.com")
    source_id = in_session(db, lambda s: seed_released_pay(s, graph)).id

    async def adjust(session):
        await record_negative_adjustment(
            session,
            source_entry_id=source_id,
            request_id=uuid4(),
            amount=Decimal("20.00"),
            currency="NGN",
            reason="Verified correction in race",
            actor_user_id=adjuster.id,
        )

    async def send(session):
        await pay_ready(session, graph, expected=Decimal("80.00" if deduction_first else "100.00"))

    async def committed(work):
        async with db() as session:
            await work(session)
            await session.commit()

    async def race():
        entered, release = asyncio.Event(), asyncio.Event()
        lock_money = payout_balances.lock_driver_money_scope

        async def controlled(session, **kwargs):
            result = await lock_money(session, **kwargs)
            if asyncio.current_task() is leader and not entered.is_set():
                entered.set()
                await release.wait()
            return result

        monkeypatch.setattr(payout_selection, "lock_driver_money_scope", controlled)
        monkeypatch.setattr(payout_adjustments, "lock_driver_money_scope", controlled)
        first, second = (adjust, send) if deduction_first else (send, adjust)
        leader = asyncio.create_task(committed(first))
        await asyncio.wait_for(entered.wait(), 30)
        follower = asyncio.create_task(committed(second))
        try:
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(follower), 1)
        finally:
            release.set()
        await asyncio.wait_for(asyncio.gather(leader, follower), 30)

    asyncio.run(race())
    if not deduction_first:
        [line] = lines(db)
        assert (line.amount, line.status) == (Decimal("100.00"), "void")
        in_session(db, lambda s: pay_ready(s, graph, expected=Decimal("80.00")))
    assert (lines(db)[-1].amount, lines(db)[-1].status) == (Decimal("80.00"), "reserved")
    money = in_session(
        db,
        lambda session: driver_money_balance(
            session, driver_profile_id=graph.profile.id, currency="NGN"
        ),
    )
    assert money.earned_net == money.reserved == Decimal("80.00")
    assert money.batch_payable == 0
