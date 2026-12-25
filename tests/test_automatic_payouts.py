"""Automatic payouts: the safeguards of the weekly run, its alerts and Finance's controls
(D39(c), Batch C, D231). Which pay goes and when is in test_weekly_transfer.

Weekly amounts are synthetic fixtures.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_user
from payout_correction_fixtures import (
    correction_entries,
    create_order,
    drop_pings,
    seed_misposted_amount,
)
from payout_correction_fixtures import execute as apply_order
from payout_fixtures import (
    PAY_DAY,
    SUNDAY_NIGHT,
    TRIP_START,
    WEEK,
    add_adjustment,
    add_dispute,
    add_flag,
    add_payee,
    add_trip,
    build_job,
    build_payout_graph,
    clean_graph,
    copy_trips,
    drive,
    entry_for,
    execute,
    fetch,
    in_session,
    install_automatic,
    intent_of,
    lines,
    pause,
    pay,
    provider_says,
    release_all,
    run_week,
    second_campaign,
    send_due,
    work,
)
from sqlalchemy import text, update

from app.adapters.disbursement import DisabledDisbursementAdapter, FakeDisbursementAdapter
from app.adapters.payments.paystack import PaystackRejectedError
from app.core.errors import AppError
from app.jobs.automatic_payouts import sweep_automatic_payouts
from app.models.audit import AuditEvent, AuditEventSubjectResolution
from app.models.disbursement import (
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL,
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
    PayoutAutomaticAlert,
    PayoutAutomaticRun,
    PayoutBatch,
    PayoutSubmissionAttempt,
    PayoutSubmissionIntent,
    PayoutSubmissionObservation,
)
from app.models.notification import Notification
from app.models.payout import AssignmentRuleBinding, EarningsLedgerEntry, PayoutCalculation
from app.models.user import User
from app.services import automatic_payouts as automatic
from app.services import disbursements, fraud_disputes
from app.services.audit_subjects import resolve_audit_subjects
from app.services.disbursements import (
    claim_payout_submission_intent,
    find_due_payout_submission_intent_ids,
)
from app.services.fraud_holds import lock_driver_fraud_scopes
from app.services.payees import create_driver_payee
from app.services.payout_operations import payable_driver_rows
from app.services.payout_selection import _cash_by_week, ready_driver_pay

NEXT_PAY_DAY = PAY_DAY + timedelta(days=7)


def alerts(db, kind) -> list[PayoutAutomaticAlert]:
    return fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == kind)


def release_unsent(db, graph) -> dict:
    return in_session(
        db,
        lambda session: automatic.release_unsent_automatic_payments(
            session, reason="Moving to manual", actor_user_id=graph.admin.id
        ),
    )


def scan(db, **limits) -> int:
    return in_session(db, lambda s: automatic.scan_automatic_payout_alerts(s, **limits))


def cash_by_week(db, graph) -> dict:
    result = in_session(db, lambda session: _cash_by_week(session, [graph.profile.id]))
    return result[graph.profile.id]


def reasons(db, settings, graph, *, now=PAY_DAY) -> dict:
    """{entry: why the run leaves it to a person, or None}."""

    async def read(session):
        ready = await ready_driver_pay(
            session, now=now, settings=settings, driver_ids=[graph.profile.id]
        )
        return {item.entry.id: item.reason for pay in ready for item in pay.entries}

    return in_session(db, read)


# --- the switch, the system actor and the provider -------------------------------------


def test_nothing_runs_without_system_identity_provider_or_while_paused(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-closed")
    # The system actor/control rows are missing: never auto-created (R8).
    assert run_week(db, settings) == {"outcome": "control_missing"}
    install_automatic(db)
    pause(db, graph)
    assert run_week(db, settings) == {"outcome": "paused"}
    pause(db, graph, paused=False)
    unavailable = DisabledDisbursementAdapter()
    for _ in range(2):  # Finance is told once a day.
        assert run_week(db, settings, adapter=unavailable) == {"outcome": "provider_unavailable"}
    execute(
        db,
        update(User)
        .where(User.id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID)
        .values(full_name="Terrax Media Finance"),
    )
    assert run_week(db, settings) == {"outcome": "actor_changed"}
    assert fetch(db, PayoutBatch) == [] and fetch(db, PayoutAutomaticRun) == []
    assert sorted(alert.detail["reason"] for alert in alerts(db, "run_failed")) == [
        "actor_changed",
        "control_missing",
        "provider_unavailable",
    ]


def test_clean_pay_is_approved_by_cardvert_sent_and_paid(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-happy")
    install_automatic(db)
    entry = entry_for(db, graph.trip.id)
    priced = [(c.id, c.final_payout, c.amount_by_day) for c in fetch(db, PayoutCalculation)]
    fake = FakeDisbursementAdapter()
    result = run_week(db, settings, adapter=fake)
    [run] = fetch(db, PayoutAutomaticRun)
    assert result == {
        "outcome": "completed",
        "run_id": str(run.id),
        "line_count": 1,
        "total_amount": "900.00",
        "failed_drivers": 0,
    }
    assert (run.lagos_week_start, run.line_count, run.total_amount) == (WEEK, 1, entry.amount)
    [batch] = fetch(db, PayoutBatch)
    assert (batch.approval_mode, batch.status, batch.total_amount) == (
        "automatic",
        "reserved",
        entry.amount,
    )
    # No person is named anywhere as the approver.
    assert batch.created_by_user_id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID
    assert batch.approved_by_user_id is None and batch.approved_at is not None
    [line] = lines(db)
    assert intent_of(db, line.id).requested_by_user_id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID

    assert send_due(db, settings, fake) == ["resolved"]
    assert send_due(db, settings, fake) == []
    [(_, [sent])] = fake.calls
    assert Decimal(sent.instruction["amount"]) == entry.amount
    provider_says(db, fake, line.id, "succeeded")
    paid = entry_for(db, graph.trip.id)
    assert (paid.status, paid.amount) == ("paid", entry.amount)
    actions = {
        "system.payout_batch.automatically_approved",
        "worker.payout_submission.authorized",
    }
    audits = {row.action: row for row in fetch(db, AuditEvent, AuditEvent.action.in_(actions))}
    assert set(audits) == actions
    assert {row.actor_user_id for row in audits.values()} == {CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID}
    authorized = audits["worker.payout_submission.authorized"].event_metadata
    assert authorized["approval_mode"] == "automatic"
    # Paying never changes what was worked out.
    assert priced == [(c.id, c.final_payout, c.amount_by_day) for c in fetch(db, PayoutCalculation)]


def test_one_cause_refusing_an_automatic_run_makes_one_alert(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    """REQ-353 A3: the run makes one batch per driver; refusals for one cause
    across the run are one "Couldn't be sent" row naming no single driver."""
    db = postgis_db_sessionmaker
    for tag in ("a-refused", "b-refused"):
        clean_graph(db, settings, tag)
    install_automatic(db)

    class Refusing(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            self.calls.append((batch_id, instructions))
            raise PaystackRejectedError("refused", provider_message="Insufficient balance")

    fake = Refusing()
    assert run_week(db, settings, adapter=fake)["line_count"] == 2
    assert send_due(db, settings, fake) == ["query_only"] * 2
    assert send_due(db, settings, fake) == ["cancelled"] * 2  # The lookup finds nothing.
    assert len(fake.calls) == 2
    [run] = fetch(db, PayoutAutomaticRun)
    [alert] = alerts(db, "submission_blocked")
    assert (alert.run_id, alert.batch_id, alert.line_id) == (run.id, None, None)
    assert alert.detail == {"error_code": "provider_refused", "message": "Insufficient balance"}
    listed = in_session(
        db, lambda s: automatic.list_automatic_payout_alerts(s, alert_status="open")
    )
    [row] = [item for item in listed["items"] if item["kind"] == "submission_blocked"]
    assert (row["driver_name"], row["amount"], row["trips"]) == (None, None, [])


# --- what the run leaves to a person ----------------------------------------------------


def test_pay_that_is_not_clean_stays_to_pay_with_its_reason(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    flagged = clean_graph(db, settings, "r-flagged")
    add_flag(db, flagged)  # Any flag, a dismissed one too.
    adjusted = clean_graph(db, settings, "r-adjusted")
    more = add_adjustment(db, adjusted, "5.00")
    stale = clean_graph(db, settings, "r-stale")
    execute(
        db,
        update(PayoutCalculation)
        .where(PayoutCalculation.trip_session_id == stale.trip.id)
        .values(status="blocked"),
    )
    assert reasons(db, settings, flagged) == {entry_for(db, flagged.trip.id).id: "flagged"}
    assert reasons(db, settings, adjusted) == {
        entry_for(db, adjusted.trip.id).id: "adjusted",
        more.id: "adjusted",
    }
    assert reasons(db, settings, stale) == {entry_for(db, stale.trip.id).id: "not_weekly_pay"}
    assert run_week(db, settings)["line_count"] == 0
    rows = {
        row["driver_profile_id"]: (row["kind"], row["reason"], row["amount"])
        for row in in_session(db, payable_driver_rows, now=PAY_DAY)
    }
    assert rows == {
        flagged.profile.id: ("to_pay", "flagged", Decimal("900.00")),
        # One row per driver shows its first reason in order.
        adjusted.profile.id: ("to_pay", "adjusted", Decimal("905.00")),
        stale.profile.id: ("to_pay", "not_weekly_pay", Decimal("900.00")),
    }


def test_pay_in_another_currency_is_a_row_and_a_transfer_of_its_own(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = clean_graph(db, settings, "r-dollars")
    dollars = add_adjustment(db, graph, "5.00")
    execute(
        db,
        update(EarningsLedgerEntry)
        .where(EarningsLedgerEntry.id == dollars.id)
        .values(currency="USD"),
    )
    rows = {
        row["currency"]: (row["amount"], row["reason"])
        for row in in_session(db, payable_driver_rows, now=PAY_DAY)
    }
    assert rows == {
        "NGN": (Decimal("900.00"), "adjusted"),
        "USD": (Decimal("5.00"), "not_naira"),
    }
    pay(db, graph, expected="900.00")
    assert [line.amount for line in lines(db)] == [Decimal("900.00")]


def test_the_first_payment_to_an_account_is_a_persons_and_later_ones_are_automatic(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-first")
    install_automatic(db)
    assert run_week(db, settings)["line_count"] == 0
    [row] = in_session(db, payable_driver_rows, now=PAY_DAY)
    assert (row["kind"], row["reason"], row["new_bank_account"]) == (
        "to_pay",
        "new_bank_account",
        True,
    )
    fake = FakeDisbursementAdapter()
    pay(db, graph)
    copy_trips(db, graph, [TRIP_START + timedelta(days=7)])
    # A payment on its way has not reached the account yet.
    assert run_week(db, settings, now=NEXT_PAY_DAY)["line_count"] == 0
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "succeeded")

    async def every(session):
        return await payable_driver_rows(session, manual=False)

    [row] = in_session(db, every, now=NEXT_PAY_DAY)
    assert (row["kind"], row["reason"], row["new_bank_account"]) == ("automatic", None, False)
    assert in_session(db, payable_driver_rows, now=NEXT_PAY_DAY) == []
    assert run_week(db, settings, now=NEXT_PAY_DAY)["line_count"] == 1
    # A changed account starts over.
    add_payee(db, graph, account_number="9876543210")
    copy_trips(db, graph, [TRIP_START + timedelta(days=14)])
    assert run_week(db, settings, now=NEXT_PAY_DAY + timedelta(days=7))["line_count"] == 0


def test_a_driver_without_a_checked_account_is_listed_but_never_paid(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-noaccount", payee=False)
    install_automatic(db)
    for has_payee in (False, True):
        if has_payee:
            in_session(
                db,
                lambda session: create_driver_payee(
                    session, driver_profile_id=graph.profile.id, actor_user_id=graph.admin.id
                ),
            )
        [row] = in_session(db, payable_driver_rows, now=PAY_DAY)
        assert (row["kind"], row["reason"], row["bank_account_version_id"]) == (
            "blocked",
            "bank_details_needed",
            None,
        )
        assert run_week(db, settings)["line_count"] == 0


# --- the week ceilings across campaigns -------------------------------------------------


def second_campaign_trip(db, settings, graph):
    """The same driver works half an hour on a second campaign the same week."""
    trip = work(
        db, settings, second_campaign(db, settings, graph), TRIP_START.replace(day=22), 1800
    )
    release_all(db)
    return trip


def test_a_week_across_campaigns_is_paid_within_the_weekly_amount_only(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-cross")
    install_automatic(db)
    second = second_campaign_trip(db, settings, graph)
    first_id, second_id = (entry_for(db, trip.id).id for trip in (graph.trip, second))
    assert reasons(db, settings, graph) == {first_id: None, second_id: None}

    # Two weekly amounts in one week: a person decides.
    binding = update(AssignmentRuleBinding).where(
        AssignmentRuleBinding.assignment_id == second.trip.assignment_id
    )
    execute(db, binding.values(weekly_amount_naira=Decimal("90000.00")))
    assert set(reasons(db, settings, graph).values()) == {"weekly_amounts_differ"}
    execute(db, binding.values(weekly_amount_naira=Decimal("72000.00")))

    # Pricing never goes past the weekly amount: model a calculation that did.
    execute(
        db,
        update(PayoutCalculation)
        .where(PayoutCalculation.trip_session_id == second.id)
        .values(amount_by_day={"2026-07-22": "71100.01"}, final_payout=Decimal("71100.01")),
    )
    execute(
        db,
        update(EarningsLedgerEntry)
        .where(EarningsLedgerEntry.id == second_id)
        .values(amount=Decimal("71100.01")),
    )
    for _ in range(2):
        assert run_week(db, settings)["line_count"] == 0
    [alert] = alerts(db, "weekly_limit")
    assert alert.lagos_week_start == WEEK
    assert (alert.detail["ceiling"], alert.detail["earned"]) == ("72000.00", "72000.01")
    told = {
        notice.recipient_user_id
        for notice in fetch(db, Notification, Notification.type_key == "payout_automatic_alert")
    }
    assert graph.admin.id in told and CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID not in told


def test_a_transfer_has_no_limit_of_its_own(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-large", weekly_amount_naira="960000000000.00")
    copy_trips(
        db,
        graph,
        [TRIP_START + timedelta(days=day) for day in (1, 2)],
        amount="12000000000.00",
    )
    install_automatic(db)
    assert run_week(db, settings)["total_amount"] == "36000000000.00"
    [batch] = fetch(db, PayoutBatch)
    assert batch.total_amount == lines(db)[0].amount == Decimal("36000000000.00")


def test_cash_is_charged_to_the_weeks_it_was_worked_in(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    """Two trips touch the middle week: ten minutes of the first, twenty of the later."""
    db = postgis_db_sessionmaker
    start = SUNDAY_NIGHT - timedelta(minutes=5)
    graph = clean_graph(
        db, settings, "two-weeks", started_at=start, ended_at=start + timedelta(minutes=30)
    )
    later = add_trip(db, settings, graph, started_at=start + timedelta(days=7), minutes=30)
    drive(db, settings, later)
    release_all(db)
    install_automatic(db)
    assert run_week(db, settings, now=PAY_DAY + timedelta(days=14))["line_count"] == 1
    assert cash_by_week(db, graph) == {
        WEEK: Decimal("600.00"),
        WEEK + timedelta(days=7): Decimal("900.00"),
        WEEK + timedelta(days=14): Decimal("300.00"),
    }


def test_cash_whose_weeks_cannot_be_read_leaves_later_pay_to_a_person(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "bad-cash")
    install_automatic(db)
    run_week(db, settings)
    copy_trips(db, graph, [TRIP_START + timedelta(days=7)])
    for bad in ({}, {"invalid-day": "1.00"}, {"2026-07-20": "x"}, {"2026-07-20": "-1.00"}):
        execute(
            db,
            update(PayoutCalculation)
            .where(PayoutCalculation.trip_session_id == graph.trip.id)
            .values(amount_by_day=bad),
        )
        assert cash_by_week(db, graph) is None
        assert run_week(db, settings, now=NEXT_PAY_DAY)["line_count"] == 0
    [alert] = alerts(db, "weekly_limit")
    assert alert.driver_profile_id == graph.profile.id
    assert alert.detail["reason"] == "cash_position_unavailable"
    [row] = in_session(db, payable_driver_rows, now=NEXT_PAY_DAY)
    assert row["reason"] == "over_weekly_limit"


@pytest.mark.parametrize("over_ceiling", [False, True])
def test_a_paid_correction_counts_in_both_weeks_of_its_trip(
    postgis_db_sessionmaker, settings, accounts_paid_before, over_ceiling
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(
        db,
        settings,
        "both-weeks",
        started_at=SUNDAY_NIGHT,
        ended_at=SUNDAY_NIGHT + timedelta(minutes=30),
    )
    install_automatic(db)
    # A week the trip earned nothing in is still a week a correction can touch.
    execute(
        db,
        update(PayoutCalculation).values(
            amount_by_day={"2026-07-26": "0.00", "2026-07-27": "900.00"}
        ),
    )
    correction = Decimal("70200.01" if over_ceiling else "70200.00")
    add_adjustment(db, graph, correction)
    pay(db, graph, now=NEXT_PAY_DAY)
    assert cash_by_week(db, graph) == {
        WEEK: correction,
        WEEK + timedelta(days=7): correction + 900,
    }
    [later] = copy_trips(db, graph, [SUNDAY_NIGHT + timedelta(hours=3)], amount="900.00")
    reason = "over_weekly_limit" if over_ceiling else None
    assert reasons(db, settings, graph, now=NEXT_PAY_DAY) == {entry_for(db, later.id).id: reason}


def test_a_correction_paid_alone_still_counts_after_its_hours_move(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    """A trip across two weeks is mended by a correction a person pays; its hours then
    move. The next clean trip fits what the driver earned that week, but not with that
    payment, which may belong to either week: a person decides."""
    db = postgis_db_sessionmaker
    # The job's own old trip is never priced, so the driver waits until Tuesday.
    tuesday = NEXT_PAY_DAY + timedelta(days=1)
    graph = build_job(db, settings, "cash-moved")
    add_payee(db, graph)
    install_automatic(db)
    # Sunday 09:00 in Lagos for 40 hours: 15 in this week, 25 in the next.
    first = work(db, settings, graph, datetime(2026, 7, 26, 8, 0, tzinfo=UTC), 40 * 3600)
    seed_misposted_amount(db, first.id, "1000.00")
    apply_order(db, settings, create_order(db, settings, graph, week=WEEK).id, graph.admin.id)
    release_all(db)
    [mended] = correction_entries(db)
    assert mended.amount == Decimal("71000.00")
    pay(db, graph, now=tuesday, expected="72000.00")
    fake = FakeDisbursementAdapter()
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "succeeded")

    drop_pings(db, first.trip, 0, 10 * 3600)
    apply_order(db, settings, create_order(db, settings, graph, week=WEEK).id, graph.admin.id)
    work(db, settings, graph, datetime(2026, 7, 29, 8, 0, tzinfo=UTC), 20 * 3600)
    release_all(db)
    assert run_week(db, settings, now=tuesday)["line_count"] == 0
    [alert] = alerts(db, "weekly_limit")
    assert alert.lagos_week_start == WEEK + timedelta(days=7)
    assert alert.detail["earned"] == "72000.00"
    assert Decimal(alert.detail["already_paid_or_sending"]) >= Decimal("71000.00")


# --- pause, release, claim authority ------------------------------------------------------


def test_pause_stops_sending_but_not_asking_and_is_audited(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-pause")
    # Another driver, paid by a person, so the pause does not touch them.
    other = clean_graph(db, settings, "auto-other")
    pay(db, other)
    install_automatic(db)
    run_week(db, settings)
    manual_line, automatic_line = lines(db)
    manual, unsent = (intent_of(db, line.id).id for line in (manual_line, automatic_line))

    def due(limit=100) -> set:
        return set(
            in_session(
                db,
                lambda session: find_due_payout_submission_intent_ids(
                    session, limit=limit, settings=settings
                ),
            )
        )

    assert due() == {manual, unsent}
    pause(db, graph)
    for again, code in (
        ({"paused": True}, "PAYOUT_AUTOMATIC_ALREADY_PAUSED"),
        ({"paused": False, "reason": "  "}, "PAYOUT_AUTOMATIC_REASON_INVALID"),
    ):
        with pytest.raises(AppError) as refused:
            pause(db, graph, **again)
        assert refused.value.code == code
    # The payment that cannot be sent never takes the only place in the queue.
    assert due(limit=1) == due() == {manual}
    fake = FakeDisbursementAdapter()

    def claim():
        return asyncio.run(
            claim_payout_submission_intent(db, intent_id=unsent, adapter=fake, settings=settings)
        )

    assert claim() is None and fake.calls == []
    # A send that may have reached the provider is still looked up while paused.
    execute(
        db,
        update(PayoutSubmissionIntent)
        .where(PayoutSubmissionIntent.id == unsent)
        .values(state="query_only"),
    )
    assert due() == {manual, unsent}
    assert sorted(send_due(db, settings, fake)) == ["pending", "resolved"]
    pause(db, graph, paused=False, reason="Checked with the bank")
    assert send_due(db, settings, fake) == ["resolved"]
    audits = fetch(
        db,
        AuditEvent,
        AuditEvent.action.in_(("admin.payout_automatic.paused", "admin.payout_automatic.resumed")),
    )
    assert {(a.actor_user_id, a.event_metadata["reason"]) for a in audits} == {
        (graph.admin.id, "Bank holiday check"),
        (graph.admin.id, "Checked with the bank"),
    }


def test_release_needs_a_pause_and_only_cancels_untried_payments(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-release")
    tried = clean_graph(db, settings, "auto-tried")
    install_automatic(db)
    run_week(db, settings)
    with pytest.raises(AppError) as running:
        release_unsent(db, graph)
    assert running.value.code == "PAYOUT_AUTOMATIC_RELEASE_REQUIRES_PAUSE"
    by_driver = {line.driver: line for line in lines(db)}
    claimed = intent_of(db, by_driver[tried.profile.id].id).id
    assert asyncio.run(
        claim_payout_submission_intent(
            db, intent_id=claimed, adapter=FakeDisbursementAdapter(), settings=settings
        )
    )
    pause(db, graph)
    assert release_unsent(db, graph) == {
        "released_count": 1,
        "released_amount": Decimal("900.00"),
    }
    after = {line.driver: line for line in lines(db)}
    released = after[graph.profile.id]
    assert (released.status, released.void_reason) == ("void", "cancelled")
    assert intent_of(db, released.id).state == "cancelled"
    assert after[tried.profile.id].status == "reserved"
    [audit] = fetch(
        db, AuditEvent, AuditEvent.action == "admin.payout_automatic.released_to_manual"
    )
    assert audit.event_metadata == {"reason": "Moving to manual", "line_ids": [str(released.id)]}
    # Finance took it over: the run leaves it alone from now on.
    pause(db, graph, paused=False)
    assert run_week(db, settings)["line_count"] == 0
    [row] = in_session(db, payable_driver_rows, now=PAY_DAY)
    assert (row["driver_profile_id"], row["reason"]) == (graph.profile.id, "released_earlier")
    pay(db, graph)


def test_a_changed_actor_or_requester_blocks_sending_but_not_asking(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-tamper")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run_week(db, settings)
    intent_id = intent_of(db, lines(db)[0].id).id

    def claim():
        return asyncio.run(
            claim_payout_submission_intent(db, intent_id=intent_id, adapter=fake, settings=settings)
        )

    # REQ-377: its own code, so it is reported and not read as staff losing access.
    requester = update(PayoutSubmissionIntent).values
    execute(db, requester(requested_by_user_id=graph.admin.id))
    with pytest.raises(AppError) as changed:
        claim()
    assert changed.value.code == "PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID"
    execute(db, requester(requested_by_user_id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID))

    execute(
        db,
        update(User).where(User.id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID).values(status="active"),
    )
    with pytest.raises(AppError) as refused:
        claim()
    assert refused.value.code == "PAYOUT_AUTOMATIC_ACTOR_INVALID"
    assert fake.calls == []
    execute(db, requester(state="query_only"))
    assert claim().action.value == "query"


# --- alerts -------------------------------------------------------------------------------


def test_a_failed_payment_and_a_reused_reference_are_alerted_once(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-scan")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run_week(db, settings)
    send_due(db, settings, fake)
    [line] = lines(db)
    intent = intent_of(db, line.id)
    provider_says(db, fake, line.id, "failed")

    async def duplicate_reference(session):
        attempt = PayoutSubmissionAttempt(
            intent_id=intent.id,
            generation=7,
            claim_token=uuid4(),
            action="query",
            idempotency_key=intent.idempotency_key,
            instruction_fingerprint=intent.instruction_fingerprint,
        )
        session.add(attempt)
        await session.flush()
        session.add(
            PayoutSubmissionObservation(
                attempt_id=attempt.id,
                intent_id=intent.id,
                generation=attempt.generation,
                idempotency_key=intent.idempotency_key,
                instruction_fingerprint=intent.instruction_fingerprint,
                outcome="submitted",
                provider_submission_reference="dup-sub",
                provider_transfer_reference="dup-ref",
                evidence_fingerprint="f" * 64,
                error_code="provider_transfer_reference_duplicate",
                observed_at=PAY_DAY,
            )
        )

    in_session(db, duplicate_reference)
    assert [scan(db), scan(db)] == [2, 0]
    assert len(alerts(db, "duplicate_payment")) == 1
    [alert] = alerts(db, "failed_payment")
    assert (alert.line_id, alert.driver_profile_id) == (line.id, graph.profile.id)

    def resolve():
        in_session(
            db,
            lambda session: automatic.resolve_automatic_payout_alert(
                session, alert_id=alert.id, note="Bank asked", actor_user_id=graph.admin.id
            ),
        )

    resolve()
    with pytest.raises(AppError) as again:
        resolve()
    assert again.value.code == "PAYOUT_AUTOMATIC_ALERT_RESOLVED"
    # The alert's trips are the payment's.
    listed = in_session(
        db,
        lambda s: automatic.list_automatic_payout_alerts(s, alert_status="all", alert_id=alert.id),
    )
    [row] = listed["items"]
    assert [trip["trip_session_id"] for trip in row["trips"]] == [graph.trip.id]


def test_a_failed_payment_paid_again_closes_its_alert(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-again")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run_week(db, settings)
    send_due(db, settings, fake)
    provider_says(db, fake, lines(db)[0].id, "failed")
    assert scan(db) == 1
    pay(db, graph)
    assert scan(db) == 0
    [alert] = alerts(db, "failed_payment")
    assert alert.resolved_at is not None


def test_a_send_that_keeps_failing_is_alerted_once_with_its_payment(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-blocked")
    by_hand = clean_graph(db, settings, "auto-byhand")
    pay(db, by_hand)
    install_automatic(db)
    run_week(db, settings)
    manual, blocked = lines(db)

    def failures(entity_id, code, count):
        return [
            AuditEvent(
                actor_user_id=None,
                action="worker.payout_submission.failed",
                entity_type="payout_submission_intent",
                entity_id=str(entity_id),
                event_metadata={"error_code": code},
            )
            for _ in range(count)
        ]

    async def record(session):
        # More failures of payments made by hand than the scan reads at once.
        session.add_all(failures(intent_of_line[manual.id], "MANUAL_FAILURE", 7))
        session.add_all(failures(intent_of_line[blocked.id], "PAYOUT_DRIVER_DISPUTE_OPEN", 2))
        session.add_all(failures("not-a-uuid", "x", 1))

    intent_of_line = {line.id: intent_of(db, line.id).id for line in (manual, blocked)}
    in_session(db, record)
    assert [scan(db, limit=1), scan(db, limit=1)] == [1, 0]
    [alert] = alerts(db, "submission_blocked")
    assert alert.detail["error_code"] == "PAYOUT_DRIVER_DISPUTE_OPEN"
    listed = in_session(
        db, lambda s: automatic.list_automatic_payout_alerts(s, alert_status="open")
    )
    [row] = listed["items"]
    assert (row["driver_name"], row["amount"], row["currency"], row["batch_id"]) == (
        graph.driver.full_name,
        blocked.amount,
        "NGN",
        blocked.batch_id,
    )


def test_a_changed_actor_is_alerted_for_each_waiting_payment(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    for tag in ("invalid-a", "invalid-b"):
        clean_graph(db, settings, tag)
    install_automatic(db)
    run_week(db, settings)
    execute(
        db,
        update(User)
        .where(User.id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID)
        .values(full_name="Changed identity"),
    )

    def due():
        return in_session(db, lambda s: find_due_payout_submission_intent_ids(s, settings=settings))

    assert due() == ()
    assert [scan(db, limit=1) for _ in range(3)] == [1, 1, 0]
    assert len(alerts(db, "submission_blocked")) == 2
    execute(db, update(PayoutSubmissionIntent).values(state="query_only"))
    assert len(due()) == 2


def test_alert_creation_audited_once_with_direct_subject(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-audit")
    install_automatic(db)

    async def create():
        async with db() as session:
            for _ in range(2):
                await automatic.raise_alert(
                    session,
                    kind=automatic.PayoutAutomaticAlertKind.WEEKLY_LIMIT,
                    dedupe=("w1p-audit",),
                    detail={"secret": "untrusted text"},
                    driver_profile_id=graph.profile.id,
                    amount=Decimal("8000.00"),
                )
            await session.commit()

    asyncio.run(create())
    (audit,) = fetch(db, AuditEvent, AuditEvent.action == "system.payout_automatic_alert.created")
    assert audit.event_metadata == {"kind": "weekly_limit"}
    subjects = fetch(
        db, AuditEventSubjectResolution, AuditEventSubjectResolution.audit_event_id == audit.id
    )
    assert {(row.role, row.subject_user_id) for row in subjects} == {
        ("actor", CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID),
        ("target", graph.driver.id),
    }


def test_alert_transaction_rollback_and_missing_actor(postgis_db_sessionmaker, monkeypatch):
    db = postgis_db_sessionmaker

    async def failing_notice(*args, **kwargs):
        raise RuntimeError("synthetic notice failure")

    async def attempt(fail):
        async with db() as session:
            try:
                await automatic.raise_alert(
                    session,
                    kind=automatic.PayoutAutomaticAlertKind.RUN_FAILED,
                    dedupe=("w1p-rollback",),
                    detail={"reason": "control_missing"},
                )
                if fail:
                    raise AssertionError("notice should fail")
                await session.commit()
            except RuntimeError:
                await session.rollback()
                if not fail:
                    raise

    with monkeypatch.context() as patch:
        patch.setattr(automatic, "create_active_admin_notices", failing_notice)
        asyncio.run(attempt(True))
    assert fetch(db, PayoutAutomaticAlert) == []
    assert fetch(db, AuditEvent) == []
    asyncio.run(attempt(False))
    audit = fetch(db, AuditEvent)[0]
    assert audit.actor_user_id is None
    assert audit.event_metadata == {"kind": "run_failed"}


def test_a_trip_unpriced_for_a_day_is_alerted_once_and_closed_when_priced(
    postgis_db_sessionmaker, settings
):
    """It holds the driver's later pay of that week, so Finance hears of it."""
    db = postgis_db_sessionmaker
    graph = build_payout_graph(db, settings, "unpriced")
    install_automatic(db)
    sealed_at = graph.trip.sealed_at

    def scan(hours: float) -> int:
        async def go():
            async with db() as session:
                created = await automatic.scan_unpriced_trip_alerts(
                    session, now=sealed_at + timedelta(hours=hours)
                )
                await session.commit()
                return created

        return asyncio.run(go())

    assert scan(23.9) == 0
    assert [scan(24), scan(25)] == [1, 0]
    (alert,) = fetch(db, PayoutAutomaticAlert)
    assert (alert.kind, alert.driver_profile_id) == ("unpriced_trip", graph.profile.id)
    assert alert.detail["trip_session_id"] == str(graph.trip.id)
    assert alert.resolved_at is None

    async def close_by_hand():
        async with db() as session:
            await automatic.resolve_automatic_payout_alert(
                session, alert_id=alert.id, note="Looked at it", actor_user_id=graph.admin.id
            )

    with pytest.raises(AppError) as refused:
        asyncio.run(close_by_hand())
    assert refused.value.code == "PAYOUT_AUTOMATIC_ALERT_CLOSES_ITSELF"

    drive(db, settings, graph.trip)
    assert scan(26) == 0
    (alert,) = fetch(db, PayoutAutomaticAlert)
    assert alert.resolved_at is not None


def test_concurrent_alert_attempts_create_one_audit(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-alert-race")
    install_automatic(db)

    async def create():
        async with db() as session:
            result = await automatic.raise_alert(
                session,
                kind=automatic.PayoutAutomaticAlertKind.WEEKLY_LIMIT,
                dedupe=("w1p-concurrent",),
                detail={},
                driver_profile_id=graph.profile.id,
            )
            await session.commit()
            return result is not None

    async def race():
        return await asyncio.wait_for(asyncio.gather(create(), create()), timeout=20)

    assert sorted(asyncio.run(race())) == [False, True]
    assert len(fetch(db, PayoutAutomaticAlert)) == 1
    assert (
        len(fetch(db, AuditEvent, AuditEvent.action == "system.payout_automatic_alert.created"))
        == 1
    )


def test_automatic_alert_filters_preserve_manual_resolution_and_exact_totals(db_sessionmaker):
    admin = create_test_user(db_sessionmaker, email="alert-filter-admin@example.test")

    async def scenario():
        async with db_sessionmaker() as session:
            alerts = [
                PayoutAutomaticAlert(
                    kind="business_health", dedupe_key=f"filter-{i}", currency="NGN", detail={}
                )
                for i in range(2)
            ]
            session.add_all(alerts)
            await session.flush()
            await automatic.resolve_automatic_payout_alert(
                session,
                alert_id=alerts[0].id,
                actor_user_id=admin.id,
                note="Reviewed synthetic case",
            )
            for state, expected in (
                ("open", [alerts[1].id]),
                ("resolved", [alerts[0].id]),
                ("all", [alerts[0].id, alerts[1].id]),
            ):
                result = await automatic.list_automatic_payout_alerts(session, alert_status=state)
                assert {item["id"] for item in result["items"]} == set(expected)
                assert result["total"] == len(expected)
            result = await automatic.list_automatic_payout_alerts(
                session, alert_status="open", alert_id=alerts[0].id
            )
            assert result["items"] == [] and result["total"] == 0
            result = await automatic.list_automatic_payout_alerts(
                session, alert_status="resolved", alert_id=alerts[0].id, offset=1
            )
            assert result["items"] == [] and result["total"] == 1
            for limit, offset in ((0, 0), (101, 0), (1, -1)):
                with pytest.raises(AppError) as caught:
                    await automatic.list_automatic_payout_alerts(
                        session, alert_status="all", limit=limit, offset=offset
                    )
                assert caught.value.code == "PAYOUT_PAGE_INVALID"
            assert alerts[0].resolved_by_user_id == admin.id and alerts[1].resolved_at is None

    asyncio.run(scenario())


# --- API --------------------------------------------------------------------------------


def test_finance_api_status_pause_release_and_alerts(
    postgis_db_client, postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db, client = postgis_db_sessionmaker, postgis_db_client
    graph = clean_graph(db, settings, "auto-api")
    install_automatic(db)
    run_week(db, settings)
    send_due(db, settings, FakeDisbursementAdapter())
    headers = auth_headers(client, graph.admin.email)
    base = "/api/v1/admin/payouts/automatic"
    body = client.get(f"{base}/status", headers=headers).json()
    assert (body["runnable"], body["identity_ready"], body["provider_ready"]) == (
        False,
        True,
        False,
    )
    assert body["unsent_count"] == 0
    assert {key: body["last_run"][key] for key in ("lagos_week_start", "line_count")} == {
        "lagos_week_start": WEEK.isoformat(),
        "line_count": 1,
    }

    def post(action, reason, expected):
        response = client.post(f"{base}/{action}", headers=headers, json={"reason": reason})
        assert response.status_code == expected, response.text
        return response.json()

    paused = post("pause", "Month-end check", 200)
    assert paused["paused"] is True and paused["pause_changed_by_name"] == graph.admin.full_name
    post("resume", "x", 422)
    assert post("resume", "Done", 200)["paused"] is False
    refused = post("release-unsent", "Move untried payments to manual", 409)
    assert refused["error"]["code"] == "PAYOUT_AUTOMATIC_RELEASE_REQUIRES_PAUSE"
    post("pause", "Move untried payments to manual", 200)
    # A payment already sent stays as it is.
    assert post("release-unsent", "Move untried payments to manual", 200) == {
        "released_count": 0,
        "released_amount": "0.00",
    }
    alert_list = client.get(f"{base}/alerts", headers=headers)
    assert alert_list.status_code == 200 and alert_list.json()["total"] == 0
    assert client.get(f"{base}/reconciliation", headers=headers).status_code == 404
    sending = client.get(
        "/api/v1/admin/payout-lines", headers=headers, params={"state": "sending"}
    ).json()["items"]
    assert [(row["automatic"], row["by_name"], row["trip_count"]) for row in sending] == [
        (True, None, 1)
    ]
    driver_headers = auth_headers(client, graph.driver.email)
    for path in ("status", "alerts"):
        assert client.get(f"{base}/{path}", headers=driver_headers).status_code == 403


def test_automatic_audit_targets_resolve_to_the_driver(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-subject")
    install_automatic(db)
    run_week(db, settings)
    [line] = lines(db)

    async def read(session):
        targets = {"control": ("payout_automatic_control", 1)}
        for key, values in {
            "by_profile": {"driver_profile_id": graph.profile.id},
            "by_line": {"line_id": line.id},
        }.items():
            alert = PayoutAutomaticAlert(
                kind="failed_payment", dedupe_key=f"subject-{key}", detail={}, **values
            )
            session.add(alert)
            await session.flush()
            targets[key] = ("payout_automatic_alert", alert.id)
        connection = await session.connection()
        return {
            name: await connection.run_sync(
                lambda sync, entity_type=entity_type, entity_id=entity_id: resolve_audit_subjects(
                    sync,
                    actor_user_id=graph.admin.id,
                    entity_type=entity_type,
                    entity_id=str(entity_id),
                    action="synthetic.subject",
                    metadata={},
                )
            )
            for name, (entity_type, entity_id) in targets.items()
        }

    actor = ("actor", graph.admin.id, "resolved")
    driver = ("target", graph.driver.id, "resolved")
    # The pause switch holds no personal data: only the actor is recorded.
    assert in_session(db, read) == {
        "control": [actor],
        "by_profile": [actor, driver],
        "by_line": [actor, driver],
    }


def test_actor_cannot_sign_in(postgis_db_client, postgis_db_sessionmaker) -> None:
    install_automatic(postgis_db_sessionmaker)
    response = postgis_db_client.post(
        "/api/v1/auth/login",
        json={"email": CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL, "password": "long-secure-password"},
    )
    assert response.status_code in {401, 403}


@pytest.mark.parametrize(
    "payload",
    [
        {"full_name": "Renamed"},
        {"status": "active", "current_password": "long-secure-password"},
    ],
)
def test_staff_cannot_edit_the_actor(postgis_db_client, postgis_db_sessionmaker, payload) -> None:
    install_automatic(postgis_db_sessionmaker)
    admin = create_test_user(
        postgis_db_sessionmaker, email="actor-editor@example.com", password="long-secure-password"
    )
    headers = auth_headers(postgis_db_client, admin.email, "long-secure-password")
    response = postgis_db_client.patch(
        f"/api/v1/admin/users/{CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID}", headers=headers, json=payload
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "SYSTEM_ACCOUNT_READ_ONLY"
    users = fetch(postgis_db_sessionmaker, User)
    actor = next(u for u in users if u.id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID)
    assert (actor.full_name, actor.status) == ("Cardvert (automatic payouts)", "disabled")


# --- PostgreSQL concurrency (plan review R2/AC6) ------------------------------------------


def test_a_claim_a_run_and_a_pause_at_once_do_not_deadlock(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-race")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run_week(db, settings)
    intent_id = intent_of(db, lines(db)[0].id).id
    copy_trips(db, graph, [TRIP_START + timedelta(days=7)])

    async def switch_off():
        async with db() as session:
            await automatic.set_automatic_payouts_paused(
                session, paused=True, reason="Race pause", actor_user_id=graph.admin.id
            )
            await session.commit()

    async def race():
        return await asyncio.wait_for(
            asyncio.gather(
                disbursements.process_payout_submission_intent(
                    db, intent_id=intent_id, adapter=fake, settings=settings
                ),
                automatic.run_automatic_payouts(
                    db, settings=settings, adapter=fake, now=NEXT_PAY_DAY
                ),
                switch_off(),
            ),
            timeout=60,
        )

    claimed, ran, _ = asyncio.run(race())
    assert claimed in {"resolved", "skipped"}
    assert ran["outcome"] == "paused" or ran["failed_drivers"] == 0
    assert len(fake.calls) == (1 if claimed == "resolved" else 0)


@pytest.mark.parametrize("winner", ["dispute", "reply", "claim"])
def test_a_dispute_and_a_send_wait_for_each_other(
    postgis_db_sessionmaker, settings, accounts_paid_before, monkeypatch, winner
) -> None:
    """The driver's fraud lock decides: a dispute that commits first stops the payment, a
    reply that commits first lets it go, and a dispute after the committed claim does
    neither."""
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "dispute-race")
    [other] = copy_trips(db, graph, [TRIP_START + timedelta(days=8)])
    flag = add_flag(db, graph, trip=other, flag_status="open")
    install_automatic(db)
    run_week(db, settings)
    intent_id = intent_of(db, lines(db)[0].id).id
    fake = FakeDisbursementAdapter()
    opened = add_dispute(db, graph, flag) if winner == "reply" else None

    async def scenario():
        waiting = asyncio.Event()
        waiter_pid = None

        async def observed(session, driver_profile_ids):
            nonlocal waiter_pid
            waiter_pid = await session.scalar(text("SELECT pg_backend_pid()"))
            waiting.set()
            return await lock_driver_fraud_scopes(session, driver_profile_ids)

        waiter = fraud_disputes if winner == "claim" else disbursements

        async def dispute(session):
            await fraud_disputes.create_driver_dispute(
                session,
                flag_id=flag.id,
                user_id=graph.driver.id,
                message="Please review the other trip",
            )

        async def second():
            if winner != "claim":
                return await claim_payout_submission_intent(
                    db, intent_id=intent_id, adapter=fake, settings=settings
                )
            async with db() as session:
                await dispute(session)
                await session.commit()

        async with db() as holder:
            if winner == "dispute":
                await dispute(holder)
            elif opened is not None:
                await fraud_disputes.reply_to_dispute(
                    holder, dispute_id=opened.id, actor_user_id=graph.admin.id, reply="Checked"
                )
            else:
                await lock_driver_fraud_scopes(holder, (graph.profile.id,))
            holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
            monkeypatch.setattr(waiter, "lock_driver_fraud_scopes", observed)
            task = asyncio.create_task(second())
            await asyncio.wait_for(waiting.wait(), timeout=20)
            async with db() as monitor:
                for _ in range(200):
                    blockers = await monitor.scalar(
                        text("SELECT pg_blocking_pids(:pid)"), {"pid": waiter_pid}
                    )
                    if holder_pid in blockers:
                        break
                    await asyncio.sleep(0.05)
                else:
                    raise AssertionError("Expected a real PostgreSQL lock wait")
            assert not task.done()
            await holder.commit()
        return await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), timeout=30)

    [result] = asyncio.run(scenario())
    if winner == "dispute":
        assert isinstance(result, AppError) and result.code == "PAYOUT_DRIVER_DISPUTE_OPEN"
    elif winner == "reply":
        assert result.action == "submit"
    else:
        assert result is None
    assert fake.calls == [] and lines(db)[0].status == "reserved"


def test_the_worker_job_scans_then_runs_with_the_context_adapter(
    postgis_db_sessionmaker, settings, accounts_paid_before
) -> None:
    db = postgis_db_sessionmaker
    clean_graph(db, settings, "auto-job")
    install_automatic(db)
    context = {"sessionmaker": db, "settings": settings}
    # The worker's default adapter is the disabled port: nothing is created.
    result = asyncio.run(sweep_automatic_payouts(context))
    assert result["outcome"] == "provider_unavailable" and result["alerts_created"] == 0
    assert fetch(db, PayoutBatch) == []
    context["disbursement_adapter"] = FakeDisbursementAdapter()
    result = asyncio.run(sweep_automatic_payouts(context))
    assert result["outcome"] == "completed" and result["line_count"] == 1


def test_templates_do_not_require_automatic_payout_settings() -> None:
    root = Path(__file__).resolve().parents[1]
    removed = (
        "PAYOUT_AUTOMATIC_APPROVAL_ENABLED",
        "PAYOUT_AUTOMATIC_FREQUENCY",
        "PAYOUT_AUTOMATIC_BATCH_LIMIT_NGN",
    )
    for name in (
        ".env.example",
        "production.env.example",
        "staging.env.example",
        "docker-compose.yml",
        "docker-compose.production.yml",
    ):
        text = (root / name).read_text()
        assert not any(key in text for key in removed), name
