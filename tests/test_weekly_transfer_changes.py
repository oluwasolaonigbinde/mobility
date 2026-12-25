"""One bank transfer per driver a week: what happens when a trip in it goes bad, and
when the bank's answer is a failure, late or taken back (REQ-361, D204, D231)."""

import asyncio
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import auth_headers
from payout_correction_fixtures import create_order, seed_misposted_amount
from payout_correction_fixtures import execute as execute_order
from payout_fixtures import (
    PAY_DAY,
    TRIP_START,
    add_adjustment,
    add_dispute,
    add_flag,
    add_payee,
    add_trip,
    clean_graph,
    copy_trips,
    deduct,
    drive,
    entry_for,
    execute,
    expire_claims,
    fetch,
    in_session,
    install_automatic,
    intent_of,
    lines,
    pay,
    provider_says,
    ready_total,
    release_all,
    review_flag,
    run_week,
    send_due,
    trip_money_position,
)
from sqlalchemy import update

from app.adapters.disbursement import FakeDisbursementAdapter, ProviderLookup, ProviderLookupStatus
from app.adapters.payments.paystack import PaystackRejectedError
from app.core.errors import AppError
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutSubmissionAttempt,
)
from app.models.fraud_assessment import FraudAssessment
from app.models.fraud_dispute import FraudDispute
from app.models.payout import EarningsLedgerEntry
from app.models.trip_analytics import FraudFlag
from app.models.user import User
from app.services import disbursements, payout_lines, payout_selection
from app.services.automatic_payouts import run_automatic_payouts
from app.services.disbursements import (
    claim_payout_submission_intent,
    failed_payments_waiting,
    process_payout_submission_intent,
)
from app.services.payout_adjustments import record_negative_adjustment
from app.services.payout_operations import payable_driver_rows

pytestmark = pytest.mark.usefixtures("accounts_paid_before")

THOUSAND = Decimal("1000.00")
MINUTE = timedelta(minutes=1)


def graph_of(db, settings, tag, *, trips=1):
    """A driver with this many ₦1,000 trips more than the graph's own one."""
    graph = clean_graph(
        db, settings, f"{tag}-{uuid4().hex[:6]}", weekly_amount_naira=Decimal("80000.00")
    )
    starts = [TRIP_START + timedelta(days=day) for day in range(1, trips + 1)]
    return graph, copy_trips(db, graph, starts)


def position(db, trip):
    return in_session(
        db, lambda session: trip_money_position(session, trip_session_id=trip.id, currency="NGN")
    )


def to_pay(db, now=PAY_DAY) -> list[tuple[Decimal, str]]:
    rows = in_session(db, payable_driver_rows, now=now)
    return [(row["amount"], row["reason"]) for row in rows]


def paid_line(db, settings, graph, fake, outcome, *, at=PAY_DAY):
    """Finance pays all that is ready, it is sent, and the bank answers."""
    pay(db, graph)
    assert send_due(db, settings, fake) == ["resolved"]
    line = lines(db)[-1]
    if outcome:
        provider_says(db, fake, line.id, outcome, at=at)
    return line


class LosesTheAnswer(FakeDisbursementAdapter):
    """The bank never got it, and we only know that after asking."""

    async def submit_batch(self, **kwargs):
        raise TimeoutError


def a_day_after_the_send(db, monkeypatch, line_index=-1):
    """The last send is old enough now, and every lookup so far came before that."""
    attempts = fetch(
        db,
        PayoutSubmissionAttempt,
        PayoutSubmissionAttempt.intent_id == intent_of(db, lines(db)[line_index].id).id,
    )
    sent_at = max(row.created_at for row in attempts if row.action == "submit")
    monkeypatch.setattr(
        disbursements,
        "NOT_FOUND_IS_FINAL_AFTER",
        max(row.created_at for row in attempts) + timedelta(microseconds=1) - sent_at,
    )


def assert_given_up_after_a_day(db, settings, fake, monkeypatch):
    """Refused while the "not found" is fresh; a day on the bank is asked once more."""
    with pytest.raises(AppError) as refused:
        send_due(db, settings, fake)
    assert refused.value.code == "PAYOUT_TRIP_AMOUNT_CHANGED"
    a_day_after_the_send(db, monkeypatch)
    assert send_due(db, settings, fake) == ["pending"]
    assert lines(db)[-1].status == "reserved"
    assert send_due(db, settings, fake) == ["skipped"]
    assert (lines(db)[-1].status, lines(db)[-1].void_reason) == ("void", "cancelled")


def double_payment_alerts(db):
    return fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "duplicate_payment")


# --- before it is sent -----------------------------------------------------------------


@pytest.mark.parametrize("by", ["run", "finance"])
def test_a_flag_before_sending_rebuilds_the_transfer_without_that_trip_once(
    postgis_db_sessionmaker, settings, by
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, [flagged] = graph_of(db, settings, "flag")
    if by == "run":
        run_week(db, settings)
    else:
        pay(db, graph)
    assert lines(db)[0].paid == {graph.trip.id: THOUSAND, flagged.id: THOUSAND}
    add_flag(db, graph, trip=flagged, flag_status="open")
    fake = FakeDisbursementAdapter()
    assert send_due(db, settings, fake) == ["skipped"]
    assert fake.calls == []
    assert (lines(db)[0].status, lines(db)[0].void_reason) == ("void", "trip_changed")

    # Whoever made it, the next run sends the good trip: once.
    assert run_week(db, settings)["line_count"] == 1
    assert run_week(db, settings)["line_count"] == 0
    assert (  # Finance is not offered the held trip either.
        in_session(
            db,
            lambda s: ready_total(s, [graph.profile.id], settings=settings, now=PAY_DAY),
        )
        == 0
    )
    assert send_due(db, settings, fake) == ["resolved"]
    [_, rebuilt] = lines(db)
    assert rebuilt.paid == {graph.trip.id: THOUSAND}
    [(_, [sent])] = fake.calls
    assert sent.instruction["amount"] == "1000.00"


def test_a_check_out_of_date_at_sending_time_does_not_hold_the_good_trip(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, [stale] = graph_of(db, settings, "stale")
    run_week(db, settings)
    execute(
        db,
        update(FraudAssessment)
        .where(FraudAssessment.trip_session_id == stale.id)
        .values(inputs_fingerprint="f" * 64),
    )
    fake = FakeDisbursementAdapter()
    assert send_due(db, settings, fake) == ["skipped"]
    assert run_week(db, settings)["line_count"] == 1
    assert send_due(db, settings, fake) == ["resolved"]
    assert [(line.status, set(line.paid)) for line in lines(db)] == [
        ("void", {graph.trip.id, stale.id}),
        ("submitted", {graph.trip.id}),
    ]


def test_a_dispute_opened_after_pay_stops_the_send_until_it_is_closed(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph, _ = graph_of(db, settings, "dispute")
    pay(db, graph)
    # On a trip of another week, which the transfer does not hold.
    [elsewhere] = copy_trips(db, graph, [TRIP_START + timedelta(days=8)])
    dispute = add_dispute(db, graph, add_flag(db, graph, trip=elsewhere))
    [line] = lines(db)
    fake = FakeDisbursementAdapter()
    with pytest.raises(AppError) as refused:
        send_due(db, settings, fake)
    assert refused.value.code == "PAYOUT_DRIVER_DISPUTE_OPEN"
    assert (fake.calls, lines(db)[0].status) == ([], "reserved")
    # Nothing else of this driver's can be sent either.
    assert to_pay(db, now=PAY_DAY + timedelta(days=7)) == []
    execute(
        db,
        update(FraudDispute)
        .where(FraudDispute.id == dispute.id)
        .values(
            status="replied",
            replied_by_user_id=graph.admin.id,
            replied_at=PAY_DAY,
            reply_text="Checked",
        ),
    )
    assert send_due(db, settings, fake) == ["resolved"]
    assert lines(db)[0].id == line.id


@pytest.mark.parametrize("how", ["deduction", "correction"])
def test_a_correction_before_during_and_after_sending(
    postgis_db_sessionmaker, settings, how, monkeypatch
) -> None:
    """It touches the transfer's second trip each time. Unsent: rebuilt with the new
    amount. Being sent: left alone until the bank says it never got it."""
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = clean_graph(
        db, settings, f"correct-{uuid4().hex[:6]}", weekly_amount_naira=Decimal("80000.00")
    )
    second = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, second)
    release_all(db)

    def lower():
        if how == "deduction":
            deduct(db, graph, "200.00", trip=second)
        else:
            order = create_order(db, settings, graph)
            assert execute_order(db, settings, order.id, graph.admin.id)[1]

    if how == "correction":
        seed_misposted_amount(db, second.id, "1200.00")
    full = Decimal("2000.00") if how == "deduction" else Decimal("2200.00")
    fake = FakeDisbursementAdapter()
    pay(db, graph, expected=full)
    lower()
    assert [(line.status, line.void_reason) for line in lines(db)] == [("void", "trip_changed")]
    assert to_pay(db)[0][0] == full - 200

    pay(db, graph, expected=full - 200)
    intent = intent_of(db, lines(db)[1].id)
    claim = asyncio.run(
        claim_payout_submission_intent(db, intent_id=intent.id, adapter=fake, settings=settings)
    )
    assert claim is not None
    if how == "correction":  # Only a week posted wrong can be corrected again.
        return
    lower()
    assert lines(db)[1].status == "reserved" and position(db, second).batch_payable == 0
    # Its outcome is asked for, never guessed. The bank never got it, so its pay is free
    # again, but the run leaves all of it to a person (D204).
    expire_claims(db)
    assert send_due(db, settings, fake) == ["pending"]
    assert_given_up_after_a_day(db, settings, fake, monkeypatch)
    assert fake.calls == []
    assert run_week(db, settings)["line_count"] == 0
    pay(db, graph, expected=full - 400)
    assert send_due(db, settings, fake) == ["resolved"]


def test_a_late_success_frees_a_payment_the_bank_never_received(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, _ = graph_of(db, settings, "late-tried")
    fake = LosesTheAnswer()
    first = paid_line(db, settings, graph, FakeDisbursementAdapter(), "failed")
    add_adjustment(db, graph, "300.00")
    pay(db, graph, expected="2300.00")
    assert send_due(db, settings, fake) == ["query_only"]
    assert send_due(db, settings, fake) == ["pending"]
    provider_says(db, fake, first.id, "succeeded", at=PAY_DAY + MINUTE)
    assert (lines(db)[1].status, to_pay(db)) == ("reserved", [])
    assert_given_up_after_a_day(db, settings, fake, monkeypatch)
    assert [amount for amount, _ in to_pay(db)] == [Decimal("300.00")]


def test_a_payment_that_arrives_after_all_is_settled_not_given_up(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    graph, [second] = graph_of(db, settings, "arrives")
    fake = LosesTheAnswer()
    pay(db, graph)
    assert send_due(db, settings, fake) == ["query_only"]
    assert send_due(db, settings, fake) == ["pending"]
    deduct(db, graph, "200.00", trip=second)
    a_day_after_the_send(db, monkeypatch)
    fake.set_lookup_result(
        idempotency_key=intent_of(db, lines(db)[0].id).idempotency_key,
        result=ProviderLookup(
            status=ProviderLookupStatus.FOUND,
            provider_submission_reference="sent-late",
            provider_transfer_reference="arrived-late",
        ),
    )
    assert send_due(db, settings, fake) == ["resolved"]
    assert (lines(db)[0].status, to_pay(db)) == ("submitted", [])


def test_a_correction_frees_a_flagged_payment_the_bank_never_received(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, [flagged] = graph_of(db, settings, "flag-tried")
    fake = LosesTheAnswer()
    run_week(db, settings)
    assert send_due(db, settings, fake) == ["query_only"]
    assert send_due(db, settings, fake) == ["pending"]
    add_flag(db, graph, trip=flagged, flag_status="confirmed")
    with pytest.raises(AppError) as refused:
        send_due(db, settings, fake)
    assert refused.value.code == "PAYOUT_ENTRY_HELD"
    deduct(db, graph, "200.00", trip=flagged)
    assert_given_up_after_a_day(db, settings, fake, monkeypatch)
    # The good trip waits for a person; the flagged one is still held.
    assert to_pay(db) == [(THOUSAND, "released_earlier")]
    assert run_week(db, settings)["line_count"] == 0


def test_a_correction_never_frees_a_payment_whose_answer_is_unknown(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph, [second] = graph_of(db, settings, "unknown")
    fake = LosesTheAnswer()
    pay(db, graph)
    fake.set_lookup_result(
        idempotency_key=intent_of(db, lines(db)[0].id).idempotency_key,
        result=ProviderLookup(status=ProviderLookupStatus.UNKNOWN),
    )
    assert send_due(db, settings, fake) == ["query_only"]
    deduct(db, graph, "200.00", trip=second)
    for _ in range(3):
        assert send_due(db, settings, fake) == ["query_only"]
    assert (lines(db)[0].status, to_pay(db)) == ("reserved", [])


def test_a_trip_that_joins_a_transfer_while_a_correction_waits_is_locked_too(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    """The run pays both trips just before the correction of one gets its lock."""
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, [second] = graph_of(db, settings, "joins")
    fake = FakeDisbursementAdapter()
    real, locked = payout_lines.lock_fraud_hold_scopes, []

    async def slow(session, trip_ids):
        if not locked:
            await run_automatic_payouts(db, settings=settings, adapter=fake, now=PAY_DAY)
        locked.append(set(trip_ids))
        return await real(session, trip_ids)

    monkeypatch.setattr(payout_lines, "lock_fraud_hold_scopes", slow)
    source = entry_for(db, second.id)
    in_session(
        db,
        lambda session: record_negative_adjustment(
            session,
            source_entry_id=source.id,
            request_id=uuid4(),
            amount=Decimal("200.00"),
            currency="NGN",
            reason="Checked deduction",
            actor_user_id=graph.admin.id,
        ),
    )
    assert locked == [{second.id}, {graph.trip.id, second.id}]
    assert [(line.status, line.void_reason) for line in lines(db)] == [("void", "trip_changed")]


def test_a_trip_that_becomes_payable_while_pay_waits_is_locked_and_paid_too(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    graph, [late] = graph_of(db, settings, "payable")
    entry = update(EarningsLedgerEntry).where(EarningsLedgerEntry.trip_session_id == late.id)
    execute(db, entry.values(status="pending"))
    real, locked = payout_selection.lock_fraud_hold_scopes, []

    async def slow(session, trip_ids):
        if not locked:
            async with db() as release:
                await release.execute(entry.values(status="available"))
                await release.commit()
        locked.append(set(trip_ids))
        return await real(session, trip_ids)

    monkeypatch.setattr(payout_selection, "lock_fraud_hold_scopes", slow)
    pay(db, graph, now=PAY_DAY + timedelta(days=1), expected=2 * THOUSAND)
    assert locked == [{graph.trip.id}, {graph.trip.id, late.id}]
    assert set(lines(db)[0].paid) == {graph.trip.id, late.id}


def test_a_correction_after_the_transfer_arrived_is_a_debt_on_its_trip(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph, [second] = graph_of(db, settings, "after")
    fake = FakeDisbursementAdapter()
    line = paid_line(db, settings, graph, fake, None)
    deduct(db, graph, "200.00", trip=second)
    assert lines(db)[0].status == "submitted"
    provider_says(db, fake, line.id, "succeeded")
    assert position(db, second).debt == Decimal("200.00")
    assert position(db, graph.trip).debt == 0
    # One payment above what is owed is a correction, not a double payment.
    assert double_payment_alerts(db) == []


def test_a_correction_and_a_send_at_once_end_in_one_true_order(
    postgis_db_sessionmaker, settings
) -> None:
    """The correction touches the second trip of the transfer; whichever commits first
    wins, nothing deadlocks, and no trip is sent more than it was owed at that moment."""
    db = postgis_db_sessionmaker
    graph, [second] = graph_of(db, settings, "serial")
    source = entry_for(db, second.id)
    fake = FakeDisbursementAdapter()
    for _ in range(3):
        pay(db, graph)
        line = lines(db)[-1]
        intent = intent_of(db, line.id)

        async def lower():
            async with db() as session:
                await record_negative_adjustment(
                    session,
                    source_entry_id=source.id,
                    request_id=uuid4(),
                    amount=Decimal("10.00"),
                    currency="NGN",
                    reason="Checked deduction",
                    actor_user_id=graph.admin.id,
                )
                await session.commit()

        async def both(intent_id=intent.id):
            return await asyncio.wait_for(
                asyncio.gather(
                    process_payout_submission_intent(
                        db, intent_id=intent_id, adapter=fake, settings=settings
                    ),
                    lower(),
                ),
                30,
            )

        outcome, _ = asyncio.run(both())
        status = lines(db)[-1].status
        assert (outcome, status) in {("resolved", "submitted"), ("skipped", "void")}
        if status == "submitted":
            provider_says(db, fake, line.id, "failed")


# --- while the bank has it ---------------------------------------------------------------


def test_a_flag_during_and_after_sending_changes_nothing_that_may_have_left(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, [second] = graph_of(db, settings, "during")

    run_week(db, settings)
    fake = LosesTheAnswer()
    assert send_due(db, settings, fake) == ["query_only"]
    flag = add_flag(db, graph, trip=second, flag_status="open")
    # The provider never got it: it is waiting again, but was tried once, so it is
    # refused while the flag stands and never taken apart (D204).
    assert send_due(db, settings, fake) == ["pending"]
    with pytest.raises(AppError) as refused:
        send_due(db, settings, fake)
    assert refused.value.code == "PAYOUT_ENTRY_HELD"
    assert run_week(db, settings)["line_count"] == 0
    assert [(line.status, len(line.paid)) for line in lines(db)] == [("reserved", 2)]
    assert len(fetch(db, PayoutSubmissionAttempt)) == 2
    # The week is not paid by hand beside it.
    assert to_pay(db) == []
    # Dismissed: the same payment goes out as it was, under its own reference.
    review_flag(db, graph, flag)
    assert send_due(db, settings, FakeDisbursementAdapter()) == ["resolved"]
    assert [(line.status, len(line.paid)) for line in lines(db)] == [("submitted", 2)]

    other, [late] = graph_of(db, settings, "after")
    sent = FakeDisbursementAdapter()
    pay(db, other)
    [line] = lines(db)[1:]
    asyncio.run(
        process_payout_submission_intent(
            db, intent_id=intent_of(db, line.id).id, adapter=sent, settings=settings
        )
    )
    add_flag(db, other, trip=late, flag_status="open")
    provider_says(db, sent, line.id, "succeeded")
    assert lines(db)[1].status == "succeeded"


def test_the_driver_reads_the_same_state_on_the_day_and_on_the_trip(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    db, client = postgis_db_sessionmaker, postgis_db_client
    graph, [second] = graph_of(db, settings, "same-state")
    headers = auth_headers(client, graph.driver.email)

    def reads():
        trip = client.get(f"/api/v1/driver/trips/{second.id}/earnings-breakdown", headers=headers)
        days = client.get("/api/v1/driver/earnings/days", headers=headers).json()
        [day] = [day for day in days["days"] if str(second.id) in day["trip_ids"]]
        [entry] = trip.json()["entries"]
        assert trip.json()["parts"] == day["parts"]
        return entry["being_sent"], entry["payment_returned"], [p["status"] for p in day["parts"]]

    assert reads() == (False, False, ["ready"])
    fake = LosesTheAnswer()
    pay(db, graph)
    assert reads() == (True, False, ["being_sent"])
    add_flag(db, graph, trip=second, flag_status="open")
    assert reads() == (False, False, ["on_hold"])
    review_flag(db, graph, fetch(db, FraudFlag)[0])
    assert send_due(db, settings, fake) == ["query_only"]
    add_flag(db, graph, trip=second, flag_status="open")
    # The bank may have it now, whatever the review says.
    assert reads() == (True, False, ["being_sent"])


# --- after a failure -----------------------------------------------------------------------


def test_a_failed_payment_is_paid_again_with_what_is_ready_then_the_blocked_trip_alone(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, [blocked] = graph_of(db, settings, "failed")
    run_week(db, settings)
    fake = FakeDisbursementAdapter()
    send_due(db, settings, fake)
    failed = lines(db)[0]
    provider_says(db, fake, failed.id, "failed")
    # The bank refused it, so the run leaves it to Finance, who sees one row.
    assert run_week(db, settings, now=PAY_DAY + timedelta(days=7))["line_count"] == 0
    assert to_pay(db) == [(2 * THOUSAND, "bank_refused")]
    assert in_session(db, failed_payments_waiting) == {failed.id: 2 * THOUSAND}

    flag = add_flag(db, graph, trip=blocked, flag_status="open")
    # The driver changed banks: the new payment goes to the account checked now.
    add_payee(db, graph, account_number="9876543210")
    pay(db, graph, expected=THOUSAND)
    assert lines(db)[1].paid == {graph.trip.id: THOUSAND}
    first, second = (intent_of(db, line.id).instruction for line in lines(db))
    assert first["bank_account_version_id"] != second["bank_account_version_id"]
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[1].id, "succeeded")
    assert to_pay(db) == []

    review_flag(db, graph, flag)
    pay(db, graph, expected=THOUSAND)
    assert lines(db)[2].paid == {blocked.id: THOUSAND}
    assert in_session(db, failed_payments_waiting) == {}


@pytest.mark.parametrize("second_sent", [False, True])
def test_a_late_success_after_a_second_payment(
    postgis_db_sessionmaker, settings, second_sent
) -> None:
    db = postgis_db_sessionmaker
    graph, [other] = graph_of(db, settings, "late")
    fake = FakeDisbursementAdapter()
    first = paid_line(db, settings, graph, fake, "failed")
    # More pay came in meanwhile, so the second payment is not the same again.
    add_adjustment(db, graph, "300.00")
    pay(db, graph, expected="2300.00")
    if second_sent:
        send_due(db, settings, fake)
        provider_says(db, fake, lines(db)[1].id, "succeeded", at=PAY_DAY + MINUTE)
    provider_says(db, fake, first.id, "succeeded", at=PAY_DAY + 2 * MINUTE)
    if not second_sent:
        # Nothing was sent twice, and what is still owed can go again at once.
        assert (lines(db)[1].status, lines(db)[1].void_reason) == (
            "void",
            "earlier_payment_succeeded",
        )
        assert double_payment_alerts(db) == []
        assert to_pay(db)[0][0] == Decimal("300.00")
        pay(db, graph, expected="300.00")
        return
    assert [line.status for line in lines(db)] == ["succeeded", "succeeded"]
    [alert] = double_payment_alerts(db)
    assert alert.amount == 2 * THOUSAND
    assert set(alert.detail["trip_session_ids"]) == {str(graph.trip.id), str(other.id)}
    assert position(db, graph.trip).debt == position(db, other).debt == THOUSAND
    assert to_pay(db) == []


def test_a_late_success_leaves_an_unsent_payment_its_trips_still_cover(
    postgis_db_sessionmaker, settings
) -> None:
    """Base pay is with the bank while an unsent payment holds that trip's adjustment
    and another trip: all of it is owed, so it stays."""
    db = postgis_db_sessionmaker
    graph, _ = graph_of(db, settings, "beside", trips=0)
    fake = FakeDisbursementAdapter()
    base = paid_line(db, settings, graph, fake, None)
    add_adjustment(db, graph, "300.00")
    copy_trips(db, graph, [TRIP_START + timedelta(days=1)])
    pay(db, graph, expected="1300.00")
    provider_says(db, fake, base.id, "failed")
    provider_says(db, fake, base.id, "succeeded", at=PAY_DAY + MINUTE)
    assert [line.status for line in lines(db)] == ["succeeded", "reserved"]


def test_the_reviews_case_with_and_without_a_reversal(postgis_db_sessionmaker, settings) -> None:
    """What a trip is owed is worked out each time, so 40 is sent after 100 failed, 60
    was sent and the trip is worth 100 again."""
    db = postgis_db_sessionmaker
    for reversal in (False, True):
        graph = clean_graph(
            db, settings, f"review-{uuid4().hex[:6]}", weekly_amount_naira=Decimal("8000.00")
        )
        fake = FakeDisbursementAdapter()
        first = paid_line(db, settings, graph, fake, "failed")
        assert first.amount == Decimal("100.00")
        deduct(db, graph, "40.00")
        second = paid_line(db, settings, graph, fake, "succeeded", at=PAY_DAY + MINUTE)
        assert second.amount == Decimal("60.00")
        if reversal:
            provider_says(db, fake, first.id, "succeeded", at=PAY_DAY + 2 * MINUTE)
            assert position(db, graph.trip).debt == Decimal("100.00")
            provider_says(db, fake, first.id, "reversed", at=PAY_DAY + 3 * MINUTE)
            assert position(db, graph.trip).debt == 0
        alerts = len(double_payment_alerts(db))
        assert to_pay(db) == []
        add_adjustment(db, graph, "40.00")
        top_up = paid_line(db, settings, graph, fake, "succeeded", at=PAY_DAY + 4 * MINUTE)
        assert top_up.amount == Decimal("40.00")
        assert Decimal(fake.calls[-1][1][0].instruction["amount"]) == Decimal("40.00")
        # A rightful top-up is not a double payment.
        assert len(double_payment_alerts(db)) == alerts
        settled = position(db, graph.trip)
        assert (settled.settled, settled.debt, settled.batch_payable) == (Decimal("100.00"), 0, 0)


# --- who may send voided pay next ------------------------------------------------------------


def test_pay_the_provider_refused_waits_for_a_person_while_other_pay_goes(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, trips = graph_of(db, settings, "refused")

    class Refuses(FakeDisbursementAdapter):
        async def submit_batch(self, **kwargs):
            raise PaystackRejectedError(provider_message="Your balance is not enough")

    run_week(db, settings)
    refuses = Refuses()
    assert send_due(db, settings, refuses) == ["query_only"]
    refuses.set_lookup_result(
        idempotency_key=intent_of(db, lines(db)[0].id).idempotency_key,
        result=ProviderLookup(status=ProviderLookupStatus.NOT_FOUND),
    )
    assert send_due(db, settings, refuses) == ["cancelled"]
    assert lines(db)[0].void_reason == "provider_refused"
    # The next sweep leaves that pay and sends the pay that came in since.
    [fresh] = copy_trips(db, graph, [TRIP_START + timedelta(days=4)])
    assert run_week(db, settings)["line_count"] == 1
    assert lines(db)[1].paid == {fresh.id: THOUSAND}
    assert to_pay(db) == [(2 * THOUSAND, "released_earlier")]
    pay(db, graph, expected=2 * THOUSAND)
    assert set(lines(db)[2].paid) == {graph.trip.id, trips[0].id}


def test_a_new_bank_account_or_a_lost_approval_frees_the_pay_for_the_run(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph, _ = graph_of(db, settings, "account")
    run_week(db, settings)
    add_payee(db, graph, account_number="9876543210")
    fake = FakeDisbursementAdapter()
    assert send_due(db, settings, fake) == ["skipped"]
    pay(db, graph)
    execute(db, update(User).where(User.id == graph.admin.id).values(status="disabled"))
    assert send_due(db, settings, fake) == ["skipped"]
    assert [line.void_reason for line in lines(db)] == ["account_replaced", "approval_lost"]
    assert run_week(db, settings)["line_count"] == 1
    assert send_due(db, settings, fake) == ["resolved"]
