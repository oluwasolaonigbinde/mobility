"""Automatic payout approval with safeguards (D39(c), Batch C).

Weekly amounts are synthetic fixtures; daily cadence and no run limit are fixed by D43.
"""

import asyncio
import hashlib
import json
import secrets
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_user,
)
from payout_fixtures import (
    TRIP_START,
    add_trip,
    build_job,
    build_payout_graph,
    drive,
    moving_points,
    second_campaign,
    work,
)
from sqlalchemy import func, select, update
from test_mny03a_earnings_release import build_graph as build_manual_graph
from test_payout_batches import _seed_authority
from test_trip_processing import add_pings, run_pipeline

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.disbursement import DisabledDisbursementAdapter, FakeDisbursementAdapter
from app.core.config import Settings
from app.core.errors import AppError
from app.core.security import hash_password
from app.models.audit import AuditEvent
from app.models.disbursement import (
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL,
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
    PayoutAutomaticAlert,
    PayoutAutomaticControl,
    PayoutAutomaticRun,
    PayoutBatch,
    PayoutBatchLine,
    PayoutSubmissionAttempt,
    PayoutSubmissionIntent,
    PayoutSubmissionObservation,
)
from app.models.fraud_dispute import FraudDispute
from app.models.notification import Notification
from app.models.payout import AssignmentRuleBinding, EarningsLedgerEntry, PayoutCalculation
from app.models.trip_analytics import FraudFlag, TripAnalytics
from app.models.user import User
from app.services import automatic_payouts as automatic
from app.services.disbursements import (
    approve_payout_batch,
    claim_payout_submission_intent,
    create_payout_batch_draft,
    find_due_payout_submission_intent_ids,
    process_payout_submission_intent,
    reconcile_payout_webhook,
    reserve_payout_batch,
    submit_payout_batch,
)
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_verified_bank_account_version,
    create_pilot_payee,
)

RUN_AT = datetime(2026, 7, 21, 1, 0, tzinfo=UTC)
DAY = date(2026, 7, 20)
WEEK = DAY  # That Monday starts the pay week.
SUNDAY_NIGHT = datetime(2026, 7, 26, 22, 45, tzinfo=UTC)  # 23:45 in Lagos


def install_automatic(db, *, actor_status: str = "disabled") -> None:
    async def create():
        async with db() as session:
            password_hash = hash_password(secrets.token_urlsafe(48))
            session.add(
                User(
                    id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
                    email=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL,
                    password_hash=password_hash,
                    full_name="Cardvert (automatic payouts)",
                    role="admin",
                    status=actor_status,
                )
            )
            await session.flush()
            session.add(
                PayoutAutomaticControl(
                    id=1,
                    paused=False,
                    actor_password_fingerprint=hashlib.sha256(password_hash.encode()).hexdigest(),
                )
            )
            await session.commit()

    asyncio.run(create())


REAL_BANK_ACCOUNT_PAID_BEFORE = automatic.bank_account_paid_before


@pytest.mark.parametrize("original_reversed", [False, True])
def test_automatic_pays_only_remaining_authority_after_manual_batch_void(
    postgis_db_sessionmaker, settings, original_reversed
):
    from test_payout_recoveries import seed_debt

    from app.services.disbursements import (
        create_payout_batch_draft,
        reserve_payout_batch,
        void_payout_batch,
    )

    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = clean_graph(
        db,
        settings,
        f"auto-void-offset-{uuid4().hex[:8]}",
        weekly_amount_naira=Decimal("80000.00"),  # ₦1,000 for its half hour.
    )
    funding_id = entry_for(db, graph.trip.id).id

    async def seed():
        async with db() as session:
            funding = await session.get(EarningsLedgerEntry, funding_id)
            _, source = await seed_debt(session, graph, funding=funding, deduction="300.00")
            draft = await create_payout_batch_draft(
                session, currency="NGN", actor_user_id=graph.admin.id, reason="Next payout"
            )
            batch, lines = await reserve_payout_batch(
                session,
                batch_id=draft.id,
                ledger_entry_ids=(funding.id,),
                actor_user_id=graph.admin.id,
                reason="Next payout",
            )
            assert lines[0].amount == Decimal("700.00")
            await void_payout_batch(session, batch_id=batch.id, actor_user_id=graph.admin.id)
            if original_reversed:
                original = await session.scalar(
                    select(PayoutBatchLine).where(PayoutBatchLine.ledger_entry_id == source.id)
                )
                original.status = "failed"
                source.status = "available"
            await session.commit()

    asyncio.run(seed())
    result = run(db, settings)
    assert result["total_amount"] == "700.00"
    assert result["line_count"] == 1


@pytest.mark.parametrize(
    "weekly_amount,cash,remaining",
    [("48000.00", "500.00", "0.00"), ("3200.00", "0.00", "60.00")],
)
def test_automatic_payout_nets_final_offsets_without_empty_batches(
    postgis_db_sessionmaker,
    settings,
    weekly_amount,
    cash,
    remaining,
):
    from test_payout_recoveries import seed_debt

    from app.models.disbursement import PayoutRecoveryOffset
    from app.services.payout_balances import trip_money_position

    db = postgis_db_sessionmaker
    install_automatic(db)
    graph = clean_graph(
        db,
        settings,
        f"auto-offset-{uuid4().hex[:8]}",
        weekly_amount_naira=Decimal(weekly_amount),
    )
    funding_id = entry_for(db, graph.trip.id).id

    async def seed():
        async with db() as session:
            funding = await session.get(EarningsLedgerEntry, funding_id)
            _, source = await seed_debt(session, graph, funding=funding)
            await session.commit()
            return source.trip_session_id

    source_trip_id = asyncio.run(seed())
    result = run(db, settings)
    assert result["outcome"] == "completed"
    assert result["total_amount"] == cash
    assert result["batch_count"] == (1 if Decimal(cash) else 0)
    assert result["line_count"] == (1 if Decimal(cash) else 0)
    offsets = fetch(db, PayoutRecoveryOffset)
    assert len(offsets) == 1 and offsets[0].amount == Decimal("100.00") - Decimal(remaining)

    async def check():
        async with db() as session:
            position = await trip_money_position(
                session, trip_session_id=source_trip_id, currency="NGN"
            )
            assert position.debt == Decimal(remaining)

    asyncio.run(check())
    assert run(db, settings)["outcome"] == "already_ran"


@pytest.fixture(autouse=True)
def accounts_paid_before(monkeypatch):
    """Treat every bank account as already paid by a person, so tests exercise the
    other rules; the first-payment tests restore the real check."""

    async def paid_before(session, bank_account_version_id) -> bool:
        return True

    monkeypatch.setattr(automatic, "bank_account_paid_before", paid_before)


def add_payee(db, graph) -> None:
    async def create():
        async with db() as session:
            payee, _ = await create_pilot_payee(
                session, driver_profile_id=graph.profile.id, actor_user_id=graph.admin.id
            )
            await add_verified_bank_account_version(
                session,
                payee_id=payee.id,
                details=VerifiedBankAccountDetails(
                    account_name="Ada Automatic", account_number="0123456789", bank_code="058"
                ),
                verification_reference=f"auto-provider-evidence-{uuid4().hex}",
                actor_user_id=graph.admin.id,
                crypto=EnvelopeCryptoProvider(keys={1: b"e" * 32}, active_key_version=1),
            )
            await session.commit()

    asyncio.run(create())


def release_all(db) -> None:
    async def change():
        async with db() as session:
            await session.execute(
                update(EarningsLedgerEntry)
                .where(EarningsLedgerEntry.status == "pending")
                .values(status="available")
            )
            await session.commit()

    asyncio.run(change())


def clean_graph(db, settings, tag, *, payee=True, **terms):
    graph = build_payout_graph(db, settings, tag, **terms)
    drive(db, settings, graph.trip)
    release_all(db)
    if payee:
        add_payee(db, graph)
    return graph


def run(db, settings, *, adapter=None, now=RUN_AT):
    async def go():
        async with db() as session:
            result = await automatic.run_automatic_payouts(
                session,
                settings=settings,
                adapter=adapter or FakeDisbursementAdapter(),
                now=now,
            )
            await session.commit()
            return result

    return asyncio.run(go())


def fetch(db, model, *where):
    async def go():
        async with db() as session:
            return list((await session.scalars(select(model).where(*where))).all())

    return asyncio.run(go())


def entry_for(db, trip_id) -> EarningsLedgerEntry:
    (entry,) = fetch(
        db,
        EarningsLedgerEntry,
        EarningsLedgerEntry.trip_session_id == trip_id,
        EarningsLedgerEntry.entry_type == "trip_payout",
    )
    return entry


def execute(db, statement) -> None:
    async def go():
        async with db() as session:
            await session.execute(statement)
            await session.commit()

    asyncio.run(go())


def add_flag(db, graph, *, flag_status="dismissed"):
    async def go():
        async with db() as session:
            analytics = await session.scalar(
                select(TripAnalytics).where(TripAnalytics.trip_session_id == graph.trip.id)
            )
            flag = FraudFlag(
                trip_session_id=graph.trip.id,
                trip_analytics_id=analytics.id,
                assignment_id=graph.assignment.id,
                campaign_id=graph.campaign.id,
                driver_profile_id=graph.profile.id,
                vehicle_id=graph.vehicle.id,
                flag_type="impossible_speed",
                severity="low",
                status="open",
                description="Synthetic review evidence.",
                evidence={"test": True},
                detected_at=TRIP_START,
            )
            session.add(flag)
            await session.flush()
            if flag_status != "open":
                flag.status = flag_status
                flag.reviewed_by_user_id = graph.admin.id
                flag.reviewed_at = TRIP_START + timedelta(hours=2)
                flag.resolution_note = "Synthetic review."
            await session.commit()
            return flag

    return asyncio.run(go())


# --- fail-closed settings and switch -------------------------------------------


def test_period_keys_follow_nigeria_time() -> None:
    late_utc = datetime(2026, 9, 27, 23, 30, tzinfo=UTC)  # 00:30 WAT on 28 Sep
    assert automatic.period_key_for(late_utc) == "2026-09-28"


def test_nothing_runs_without_system_identity_or_while_paused(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-closed")
    # The system actor/control rows are missing: never auto-created (R8).
    result = run(db, settings)
    assert result == {"outcome": "actor_invalid", "reason": "control_missing"}
    install_automatic(db)
    execute(
        db,
        update(PayoutAutomaticControl).values(
            paused=True,
            reason="Synthetic pause",
            changed_by_user_id=graph.admin.id,
            changed_at=RUN_AT,
        ),
    )
    assert run(db, settings) == {"outcome": "paused"}
    execute(db, update(PayoutAutomaticControl).values(paused=False, reason="Synthetic resume"))
    assert run(db, settings, adapter=DisabledDisbursementAdapter())["outcome"] == (
        "provider_unavailable"
    )
    assert fetch(db, PayoutBatch) == []
    assert fetch(db, PayoutAutomaticRun) == []
    kinds = sorted(alert.detail["reason"] for alert in fetch(db, PayoutAutomaticAlert))
    assert kinds == ["control_missing", "provider_unavailable"]


# --- the happy path ---------------------------------------------------------------


def test_clean_earning_is_approved_by_cardvert_and_submitted(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-happy")
    install_automatic(db)
    entry = entry_for(db, graph.trip.id)
    fake = FakeDisbursementAdapter()
    result = run(db, settings, adapter=fake)
    assert result["outcome"] == "completed"
    assert (result["batch_count"], result["line_count"]) == (1, 1)
    (batch,) = fetch(db, PayoutBatch)
    assert batch.approval_mode == "automatic"
    assert batch.created_by_user_id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID
    assert batch.approved_by_user_id is None and batch.approved_at is not None
    assert batch.status == "reserved" and batch.total_amount == entry.amount
    (line,) = fetch(db, PayoutBatchLine)
    assert line.ledger_entry_id == entry.id and line.amount == entry.amount
    (intent,) = fetch(db, PayoutSubmissionIntent)
    assert intent.requested_by_user_id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID
    (run_row,) = fetch(db, PayoutAutomaticRun)
    assert run_row.period_key == "2026-07-21" and run_row.total_amount == entry.amount

    # Idempotent: the same period never runs twice.
    assert run(db, settings, adapter=fake)["outcome"] == "already_ran"
    assert len(fetch(db, PayoutBatch)) == 1

    # The unchanged submission sweep sends it through the same port.
    outcome = asyncio.run(
        process_payout_submission_intent(db, intent_id=intent.id, adapter=fake, settings=settings)
    )
    assert outcome == "resolved"
    assert len(fake.calls) == 1
    assert Decimal(fake.calls[0][1][0].instruction["amount"]) == entry.amount
    (line,) = fetch(db, PayoutBatchLine)
    assert line.status == "submitted"

    # Verified provider evidence pays it through the unchanged reconciliation.
    payload = json.dumps(
        {
            "provider_transfer_reference": line.provider_transfer_reference,
            "provider_event_id": "evt-auto-1",
            "outcome": "succeeded",
            "occurred_at": "2026-07-21T02:00:00Z",
        }
    ).encode()

    async def webhook():
        async with db() as session:
            await reconcile_payout_webhook(
                session, payload=payload, signature=fake.sign_webhook(payload), adapter=fake
            )
            await session.commit()

    asyncio.run(webhook())
    assert entry_for(db, graph.trip.id).status == "paid"
    assert entry_for(db, graph.trip.id).amount == entry.amount
    audits = fetch(
        db,
        AuditEvent,
        AuditEvent.action.in_(
            (
                "system.payout_batch.automatically_approved",
                "system.payout_automatic_run.completed",
                "worker.payout_submission.authorized",
            )
        ),
    )
    assert {audit.actor_user_id for audit in audits} == {CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID}
    authorized = next(a for a in audits if a.action == "worker.payout_submission.authorized")
    assert authorized.event_metadata["approval_mode"] == "automatic"
    # No person is named anywhere as the approver.
    assert batch.approved_by_user_id is None


def test_one_cause_refusing_an_automatic_run_makes_one_alert(
    postgis_db_sessionmaker, settings
) -> None:
    """REQ-353 A3: the run makes one batch per driver; refusals for one cause
    across the run are one "Couldn't be sent" row naming no single driver."""
    from app.adapters.payments.paystack import PaystackRejectedError
    from app.services.disbursements import _record_refused_payment

    db = postgis_db_sessionmaker
    clean_graph(db, settings, "a-refused")
    install_automatic(db)

    class Refusing(FakeDisbursementAdapter):
        async def submit_batch(self, *, batch_id, instructions):
            self.calls.append((batch_id, instructions))
            raise PaystackRejectedError("refused", provider_message="Insufficient balance")

    fake = Refusing()
    assert run(db, settings, adapter=fake)["batch_count"] == 1
    (intent,) = fetch(db, PayoutSubmissionIntent)
    for _ in range(2):  # submit (refused), then the lookup that finds nothing
        asyncio.run(
            process_payout_submission_intent(
                db, intent_id=intent.id, adapter=fake, settings=settings
            )
        )
    assert len(fake.calls) == 1
    assert fetch(db, PayoutSubmissionIntent)[0].state == "cancelled"
    (run_row,) = fetch(db, PayoutAutomaticRun)
    (batch,) = fetch(db, PayoutBatch)
    (line,) = fetch(db, PayoutBatchLine)

    async def another_driver_refused_in_the_same_run():
        async with db() as session:
            other = PayoutBatch(id=uuid4(), automatic_run_id=run_row.id)
            await _record_refused_payment(
                session, batch=other, lines=(line,), line=line, message="Insufficient balance"
            )
            await session.commit()

    asyncio.run(another_driver_refused_in_the_same_run())
    (alert,) = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "submission_blocked")
    assert batch.automatic_run_id == run_row.id
    assert (alert.run_id, alert.batch_id, alert.line_id) == (run_row.id, None, None)
    assert alert.detail == {"error_code": "provider_refused", "message": "Insufficient balance"}

    async def listed():
        async with db() as session:
            return (await automatic.list_automatic_payout_alerts(session, alert_status="open"))[
                "items"
            ]

    (row,) = [item for item in asyncio.run(listed()) if item["kind"] == "submission_blocked"]
    assert row["driver_name"] is None and row["amount"] is None


def test_human_cannot_approve_or_submit_an_automatic_batch(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-human")
    install_automatic(db)
    run(db, settings)
    (batch,) = fetch(db, PayoutBatch)

    async def attempt():
        codes = []
        async with db() as session:
            for action in (approve_payout_batch, submit_payout_batch):
                kwargs = (
                    {"adapter": FakeDisbursementAdapter()}
                    if action is submit_payout_batch
                    else {"reason": "Verify automatic batch refuses manual approval"}
                )
                try:
                    await action(session, batch_id=batch.id, actor_user_id=graph.admin.id, **kwargs)
                except AppError as error:
                    codes.append((error.code, error.status_code))
            await session.rollback()
        return codes

    assert asyncio.run(attempt()) == [("PAYOUT_BATCH_AUTOMATIC", 409)] * 2
    (after,) = fetch(db, PayoutBatch)
    assert after.approved_by_user_id is None


# --- what is not clean stays manual -----------------------------------------------


@pytest.mark.parametrize(
    "case",
    [
        "open_hold",
        "dismissed_flag",
        "open_dispute",
        "no_payee",
        "never_paid_account",
        "negative_adjusted",
        "adjusted",
        "already_reserved",
        "stale_assessment",
        "earlier_automatic",
    ],
)
def test_unclean_earnings_stay_on_the_manual_path(
    postgis_db_sessionmaker, settings, case, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    if case == "never_paid_account":
        monkeypatch.setattr(automatic, "bank_account_paid_before", REAL_BANK_ACCOUNT_PAID_BEFORE)
    graph = clean_graph(db, settings, f"auto-{case[:10]}", payee=case != "no_payee")
    install_automatic(db)
    entry = entry_for(db, graph.trip.id)
    # A flagged trip (any status, so also the disputed one) and a trip with another
    # non-voided entry are permanently unclean: the candidate query leaves them out,
    # so they take no scan place and are not counted as exclusions (money review #2).
    expected_reason = {
        "no_payee": "payee_unverified",
        # One admin can add and verify an account (D29); its first payment needs a person.
        "never_paid_account": "new_bank_destination",
        "stale_assessment": "assessment_not_current",
    }.get(case)
    if case == "open_hold":
        add_flag(db, graph, flag_status="open")
    elif case == "dismissed_flag":
        add_flag(db, graph)
    elif case == "open_dispute":
        flag = add_flag(db, graph)

        async def dispute():
            async with db() as session:
                session.add(
                    FraudDispute(
                        fraud_flag_id=flag.id,
                        driver_profile_id=graph.profile.id,
                        submitted_by_user_id=graph.driver.id,
                        message="Synthetic dispute.",
                    )
                )
                await session.commit()

        asyncio.run(dispute())
        # test_open_dispute_alone_keeps_the_driver_manual covers a dispute on
        # another trip keeping a clean trip manual.
    elif case in {"adjusted", "negative_adjusted"}:

        async def adjust():
            async with db() as session:
                session.add(
                    EarningsLedgerEntry(
                        driver_profile_id=entry.driver_profile_id,
                        driver_user_id=entry.driver_user_id,
                        campaign_id=entry.campaign_id,
                        trip_session_id=entry.trip_session_id,
                        vehicle_id=entry.vehicle_id,
                        entry_type="reversal" if case == "negative_adjusted" else "adjustment",
                        status="available",
                        amount=Decimal("5.00"),
                        currency="NGN",
                        occurred_at=entry.occurred_at,
                        ledger_metadata={},
                    )
                )
                await session.commit()

        asyncio.run(adjust())
    elif case == "already_reserved":

        async def reserve():
            async with db() as session:
                batch = await create_payout_batch_draft(
                    session,
                    reason="Focused staff payout action",
                    currency="NGN",
                    actor_user_id=graph.admin.id,
                )
                await reserve_payout_batch(
                    session,
                    reason="Focused staff payout action",
                    batch_id=batch.id,
                    ledger_entry_ids=(entry.id,),
                    actor_user_id=graph.admin.id,
                )
                await session.commit()

        asyncio.run(reserve())
    elif case == "stale_assessment":
        execute(
            db,
            update(TripAnalytics)
            .where(TripAnalytics.trip_session_id == graph.trip.id)
            .values(formula_version="route_analytics_v0"),
        )
    elif case == "earlier_automatic":
        run(db, settings)
        (batch,) = fetch(db, PayoutBatch)

        async def release():
            async with db() as session:
                control = await session.get(PayoutAutomaticControl, 1)
                control.paused = True
                control.reason = "Synthetic pause"
                control.changed_by_user_id = graph.admin.id
                control.changed_at = RUN_AT
                await session.flush()
                result = await automatic.release_unsent_automatic_payments(
                    session,
                    reason="Move to manual",
                    actor_user_id=graph.admin.id,
                )
                control.paused = False
                await session.commit()
                return result

        assert asyncio.run(release())["released_count"] == 1
        assert entry_for(db, graph.trip.id).status == "available"
    result = run(db, settings, now=RUN_AT + timedelta(days=1))
    assert result["outcome"] == "completed"
    assert result["line_count"] == 0
    automatic_lines = fetch(
        db,
        PayoutBatchLine,
        PayoutBatchLine.ledger_entry_id == entry.id,
        PayoutBatchLine.reservation_active.is_(True),
        PayoutBatchLine.batch_id.in_(
            select(PayoutBatch.id).where(PayoutBatch.approval_mode == "automatic")
        ),
    )
    assert automatic_lines == []
    assert entry_for(db, graph.trip.id).status != "paid"
    (run_row,) = [row for row in fetch(db, PayoutAutomaticRun) if row.period_key == "2026-07-22"]
    if expected_reason is not None:
        assert run_row.exclusions == {
            expected_reason: {"count": 1, "amount": f"{entry.amount:.2f}"}
        }
    else:
        assert run_row.exclusions == {}


def test_open_dispute_alone_keeps_the_driver_manual(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-dispute")
    install_automatic(db)
    # A dispute on a different trip's flag, whose trip is already paid out.
    other = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, other, key="auto-dispute-other")

    async def dispute():
        async with db() as session:
            analytics = await session.scalar(
                select(TripAnalytics).where(TripAnalytics.trip_session_id == other.id)
            )
            flag = FraudFlag(
                trip_session_id=other.id,
                trip_analytics_id=analytics.id,
                assignment_id=graph.assignment.id,
                campaign_id=graph.campaign.id,
                driver_profile_id=graph.profile.id,
                vehicle_id=graph.vehicle.id,
                flag_type="impossible_speed",
                severity="low",
                status="open",
                description="Synthetic review evidence.",
                evidence={},
                detected_at=TRIP_START,
            )
            session.add(flag)
            await session.flush()
            session.add(
                FraudDispute(
                    fraud_flag_id=flag.id,
                    driver_profile_id=graph.profile.id,
                    submitted_by_user_id=graph.driver.id,
                    message="Synthetic dispute.",
                )
            )
            await session.commit()

    asyncio.run(dispute())
    result = run(db, settings)
    assert result["line_count"] == 0
    (run_row,) = fetch(db, PayoutAutomaticRun)
    # The open-driver dispute is filtered before the bounded candidate window.
    assert run_row.exclusions == {}
    assert entry_for(db, graph.trip.id).status == "available"


def test_first_payment_to_an_account_needs_a_person_then_later_ones_are_automatic(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    monkeypatch.setattr(automatic, "bank_account_paid_before", REAL_BANK_ACCOUNT_PAID_BEFORE)
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-firstpay")
    install_automatic(db)
    first = entry_for(db, graph.trip.id)
    assert run(db, settings)["line_count"] == 0
    (run_row,) = fetch(db, PayoutAutomaticRun)
    assert run_row.exclusions == {
        "new_bank_destination": {"count": 1, "amount": f"{first.amount:.2f}"}
    }

    async def person_reserves_first():
        async with db() as session:
            draft = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, (line,) = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                ledger_entry_ids=(first.id,),
                actor_user_id=graph.admin.id,
            )
            await session.commit()
            return line

    manual_line = asyncio.run(person_reserves_first())
    execute(
        db,
        update(PayoutBatchLine)
        .where(PayoutBatchLine.id == manual_line.id)
        .values(
            status="succeeded",
            reservation_active=False,
            provider_transfer_reference="manual-synthetic-first",
        ),
    )
    execute(
        db,
        update(EarningsLedgerEntry).where(EarningsLedgerEntry.id == first.id).values(status="paid"),
    )
    second = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1), minutes=120)
    drive(db, settings, second, minutes=120, key="auto-firstpay-2")
    release_all(db)
    assert run(db, settings, now=RUN_AT + timedelta(days=1))["line_count"] == 1
    (automatic_line,) = fetch(
        db, PayoutBatchLine, PayoutBatchLine.ledger_entry_id == entry_for(db, second.id).id
    )
    assert automatic_line.bank_account_version_id == manual_line.bank_account_version_id


# --- the cross-campaign week ceiling ----------------------------------------------


def second_campaign_trip(db, settings, graph, *, started_at):
    """The same driver works half an hour on a second campaign the same week."""
    trip = work(db, settings, second_campaign(db, settings, graph), started_at, 1800)
    release_all(db)
    return trip


def set_frozen_amount(db, trip, weekly_amount) -> None:
    """Model a job whose frozen weekly amount is not the week's other jobs'."""
    execute(
        db,
        update(AssignmentRuleBinding)
        .where(AssignmentRuleBinding.assignment_id == trip.assignment_id)
        .values(weekly_amount_naira=Decimal(weekly_amount)),
    )


def test_cross_campaign_week_above_the_weekly_amount_stays_manual(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-cross")
    install_automatic(db)
    second = second_campaign_trip(
        db, settings, graph, started_at=TRIP_START + timedelta(days=5, hours=5)
    )
    # Pricing never goes past the weekly amount: model a calculation that did.
    execute(
        db,
        update(PayoutCalculation)
        .where(PayoutCalculation.trip_session_id == second.id)
        .values(amount_by_day={"2026-07-25": "71100.01"}, final_payout=Decimal("71100.01")),
    )
    execute(
        db,
        update(EarningsLedgerEntry)
        .where(EarningsLedgerEntry.trip_session_id == second.id)
        .values(amount=Decimal("71100.01")),
    )
    result = run(db, settings)
    assert result["line_count"] == 0
    (run_row,) = fetch(db, PayoutAutomaticRun)
    assert run_row.exclusions["weekly_limit"]["count"] == 2
    (alert,) = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")
    assert alert.lagos_week_start == WEEK and alert.detail["ceiling"] == "72000.00"
    assert alert.detail["earned"] == "72000.01"
    notices = fetch(db, Notification, Notification.type_key == "payout_automatic_alert")
    assert {notice.recipient_user_id for notice in notices} >= {graph.admin.id}
    assert CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID not in {n.recipient_user_id for n in notices}
    # A second pass on another period does not duplicate the same alert.
    run(db, settings, now=RUN_AT + timedelta(days=1))
    assert len(fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")) == 1


def test_cross_campaign_week_within_the_weekly_amount_is_paid(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-within")
    install_automatic(db)
    second = second_campaign_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=2))
    total = entry_for(db, graph.trip.id).amount + entry_for(db, second.id).amount
    assert total == Decimal("1800.00")
    result = run(db, settings)
    assert (result["batch_count"], result["line_count"]) == (1, 2)
    (run_row,) = fetch(db, PayoutAutomaticRun)
    assert run_row.total_amount == total and run_row.exclusions == {}
    assert fetch(db, PayoutAutomaticAlert) == []


def test_cross_campaign_week_with_different_amounts_stays_manual(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-amounts")
    install_automatic(db)
    second = second_campaign_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=2))
    set_frozen_amount(db, second.trip, "90000.00")
    result = run(db, settings)
    assert result["line_count"] == 0
    (run_row,) = fetch(db, PayoutAutomaticRun)
    assert run_row.exclusions["weekly_limit"]["count"] == 2
    (alert,) = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")
    assert alert.detail["reason"] == "weekly_amounts_differ" and alert.detail["ceiling"] is None


def test_cash_guard_counts_automatic_lines_already_sent(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-cash")
    install_automatic(db)
    run(db, settings)  # pays the first trip automatically
    first_line = fetch(db, PayoutBatchLine)[0]
    # A later recompute lowers the week's earnings, then a new trip arrives: the
    # already-sent automatic cash still counts against the weekly amount.
    second = work(db, settings, graph, TRIP_START + timedelta(days=1), 7200)
    release_all(db)
    second_entry = entry_for(db, second.id)
    execute(
        db,
        update(PayoutBatchLine)
        .where(PayoutBatchLine.id == first_line.id)
        .values(amount=Decimal("72000.00") - second_entry.amount + Decimal("0.01")),
    )
    result = run(db, settings, now=RUN_AT + timedelta(days=1))
    assert result["line_count"] == 0
    alerts = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")
    assert alerts and alerts[0].ledger_entry_id == second_entry.id


def test_cash_guard_counts_manual_lines_paid_the_same_week(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-mcash")
    install_automatic(db)
    first = entry_for(db, graph.trip.id)

    async def manual_reserve():
        async with db() as session:
            draft = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                ledger_entry_ids=(first.id,),
                actor_user_id=graph.admin.id,
            )
            await session.commit()
            return lines[0]

    manual_line = asyncio.run(manual_reserve())
    second = work(db, settings, graph, TRIP_START + timedelta(days=1), 7200)
    release_all(db)
    second_entry = entry_for(db, second.id)
    # The first trip was paid by hand; a later recompute lowered the week, so the
    # cash already paid plus the new trip now exceeds the weekly amount.
    execute(
        db,
        update(PayoutBatchLine)
        .where(PayoutBatchLine.id == manual_line.id)
        .values(
            status="succeeded",
            reservation_active=False,
            provider_transfer_reference="manual-synthetic-ref",
            amount=Decimal("72000.00") - second_entry.amount + Decimal("0.01"),
        ),
    )
    execute(
        db,
        update(EarningsLedgerEntry).where(EarningsLedgerEntry.id == first.id).values(status="paid"),
    )
    result = run(db, settings)
    assert result["line_count"] == 0
    (run_row,) = fetch(db, PayoutAutomaticRun)
    assert run_row.exclusions["weekly_limit"]["count"] == 1
    (alert,) = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")
    assert alert.ledger_entry_id == second_entry.id
    assert alert.detail["already_paid_or_sending"] == (
        f"{Decimal('72000.00') - second_entry.amount + Decimal('0.01'):.2f}"
    )


# --- run limit -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("weekly_amount", "expected_total"),
    [
        ("8000000.00", Decimal("300000.00")),
        ("960000000000.00", Decimal("36000000000.00")),
    ],
    ids=["ordinary", "large-total"],
)
def test_daily_run_has_no_monetary_limit(
    postgis_db_sessionmaker, settings, weekly_amount, expected_total
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-no-limit", weekly_amount_naira=weekly_amount)
    install_automatic(db)
    extra = [
        add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=offset))
        for offset in (1, 2)
    ]
    for index, trip in enumerate(extra):
        drive(db, settings, trip, key=f"auto-no-limit-{index}")
    release_all(db)
    amounts = [entry_for(db, trip.id).amount for trip in (graph.trip, *extra)]
    assert sum(amounts) > Decimal("20000.00")  # Above the former synthetic run limit.
    result = run(db, settings)
    assert result["line_count"] == 3
    (run_row,) = fetch(db, PayoutAutomaticRun)
    assert run_row.total_amount == sum(amounts)
    (batch,) = fetch(db, PayoutBatch)
    assert batch.total_amount == sum(amounts)
    assert run_row.total_amount == expected_total
    assert not hasattr(run_row, "batch_limit")
    assert run(db, settings)["outcome"] == "already_ran"


# --- pause, release, claim authority --------------------------------------------------


def test_pause_blocks_submission_but_not_lookups_and_is_audited(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-pause")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    (intent,) = fetch(db, PayoutSubmissionIntent)

    async def pause(paused: bool, reason: str):
        async with db() as session:
            await automatic.set_automatic_payouts_paused(
                session, paused=paused, reason=reason, actor_user_id=graph.admin.id
            )
            await session.commit()

    asyncio.run(pause(True, "Bank holiday check"))
    with pytest.raises(AppError) as twice:
        asyncio.run(pause(True, "Again"))
    assert twice.value.code == "PAYOUT_AUTOMATIC_ALREADY_PAUSED"
    with pytest.raises(AppError) as short:
        asyncio.run(pause(False, "  "))
    assert short.value.code == "PAYOUT_AUTOMATIC_REASON_INVALID"
    # Paused: the SUBMIT claim is skipped with no provider effect.
    assert (
        asyncio.run(
            process_payout_submission_intent(
                db, intent_id=intent.id, adapter=fake, settings=settings
            )
        )
        == "skipped"
    )
    assert fake.calls == []
    # A claimed-but-expired intent is still looked up while paused.
    execute(
        db,
        update(PayoutSubmissionIntent)
        .where(PayoutSubmissionIntent.id == intent.id)
        .values(state="query_only"),
    )
    assert (
        asyncio.run(
            process_payout_submission_intent(
                db, intent_id=intent.id, adapter=fake, settings=settings
            )
        )
        == "pending"
    )
    asyncio.run(pause(False, "Checked with the bank"))
    assert (
        asyncio.run(
            process_payout_submission_intent(
                db, intent_id=intent.id, adapter=fake, settings=settings
            )
        )
        == "resolved"
    )
    audits = fetch(
        db,
        AuditEvent,
        AuditEvent.action.in_(("admin.payout_automatic.paused", "admin.payout_automatic.resumed")),
    )
    assert [
        (a.actor_user_id, a.event_metadata["reason"])
        for a in sorted(audits, key=lambda a: a.created_at)
    ] == [
        (graph.admin.id, "Bank holiday check"),
        (graph.admin.id, "Checked with the bank"),
    ]
    (control,) = fetch(db, PayoutAutomaticControl)
    assert control.changed_by_user_id == graph.admin.id and not control.paused


def test_paused_automatic_intents_do_not_starve_the_send_queue(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-qa")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    (automatic_intent,) = fetch(db, PayoutSubmissionIntent)
    # Another driver's earning goes through the normal manual path.
    other = build_manual_graph(db, "auto-qb")

    async def manual_submit():
        async with db() as session:
            other_entry_id = (await _seed_authority(session, other)).id
            checker = User(
                email=f"starve-checker-{uuid4().hex}@example.com",
                password_hash=other.admin.password_hash,
                full_name="Starve Checker",
                role="admin",
                staff_departments=["super_admin"],
                status="active",
            )
            session.add(checker)
            await session.flush()
            draft = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=other.admin.id,
            )
            await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                ledger_entry_ids=(other_entry_id,),
                actor_user_id=other.admin.id,
            )
            await approve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                actor_user_id=checker.id,
            )
            await submit_payout_batch(
                session, batch_id=draft.id, actor_user_id=other.admin.id, adapter=fake
            )
            await session.commit()

    asyncio.run(manual_submit())
    (manual_intent,) = [
        intent for intent in fetch(db, PayoutSubmissionIntent) if intent.id != automatic_intent.id
    ]

    def due(configured: Settings, limit: int = 100) -> tuple:
        async def go():
            async with db() as session:
                return await find_due_payout_submission_intent_ids(
                    session, limit=limit, settings=configured
                )

        return asyncio.run(go())

    # Running normally, both are due.
    assert set(due(settings)) == {automatic_intent.id, manual_intent.id}
    execute(
        db,
        update(PayoutAutomaticControl).values(
            paused=True,
            reason="Synthetic pause",
            changed_by_user_id=graph.admin.id,
            changed_at=RUN_AT,
        ),
    )
    # Paused: the unsendable automatic intent never takes the only place.
    assert due(settings, limit=1) == (manual_intent.id,)
    assert due(settings) == (manual_intent.id,)
    # Resume makes both unsent intents due again.
    execute(db, update(PayoutAutomaticControl).values(paused=False, reason="Synthetic resume"))
    assert set(due(settings)) == {automatic_intent.id, manual_intent.id}
    # A lookup on an automatic intent stays due even after another Pause.
    execute(db, update(PayoutAutomaticControl).values(paused=True, reason="Synthetic lookup pause"))
    execute(
        db,
        update(PayoutSubmissionIntent)
        .where(PayoutSubmissionIntent.id == automatic_intent.id)
        .values(state="query_only"),
    )
    assert set(due(settings)) == {automatic_intent.id, manual_intent.id}


def test_changed_actor_name_blocks_the_run(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    clean_graph(db, settings, "auto-rename")
    install_automatic(db)
    execute(
        db,
        update(User)
        .where(User.id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID)
        .values(full_name="Terrax Media Finance"),
    )
    assert run(db, settings) == {"outcome": "actor_invalid", "reason": "actor_changed"}
    assert fetch(db, PayoutBatch) == []
    (alert,) = fetch(db, PayoutAutomaticAlert)
    assert alert.kind == "run_failed" and alert.detail["reason"] == "actor_changed"


def test_release_requires_pause_and_only_cancels_untried_payments(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-release")
    install_automatic(db)
    run(db, settings)

    async def release():
        async with db() as session:
            result = await automatic.release_unsent_automatic_payments(
                session,
                reason="Moving to manual",
                actor_user_id=graph.admin.id,
            )
            await session.commit()
            return result

    with pytest.raises(AppError) as running:
        asyncio.run(release())
    assert running.value.code == "PAYOUT_AUTOMATIC_RELEASE_REQUIRES_PAUSE"
    execute(
        db,
        update(PayoutAutomaticControl).values(
            paused=True,
            reason="Synthetic release pause",
            changed_by_user_id=graph.admin.id,
            changed_at=RUN_AT,
        ),
    )
    result = asyncio.run(release())
    assert result["released_count"] == 1
    (line,) = fetch(db, PayoutBatchLine)
    assert line.status == "void" and line.reservation_active is False
    (batch,) = fetch(db, PayoutBatch)
    assert batch.status == "void"
    (intent,) = fetch(db, PayoutSubmissionIntent)
    assert intent.state == "cancelled"
    (audit,) = fetch(
        db, AuditEvent, AuditEvent.action == "admin.payout_automatic.released_to_manual"
    )
    assert audit.event_metadata == {"reason": "Moving to manual", "line_ids": [str(line.id)]}

    # The released earning is now a normal manual candidate.
    async def manual():
        async with db() as session:
            draft = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                ledger_entry_ids=(line.ledger_entry_id,),
                actor_user_id=graph.admin.id,
            )
            await session.commit()
            return lines

    assert len(asyncio.run(manual())) == 1


def test_tampered_actor_blocks_runs_and_submission_but_not_lookups(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-tamper")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    (intent,) = fetch(db, PayoutSubmissionIntent)
    execute(
        db,
        update(User).where(User.id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID).values(status="active"),
    )
    with pytest.raises(AppError) as refused:
        asyncio.run(
            process_payout_submission_intent(
                db, intent_id=intent.id, adapter=fake, settings=settings
            )
        )
    assert refused.value.code == "PAYOUT_AUTOMATIC_ACTOR_INVALID"
    assert fake.calls == []
    assert run(db, settings, now=RUN_AT + timedelta(days=1)) == {
        "outcome": "actor_invalid",
        "reason": "actor_changed",
    }
    execute(
        db,
        update(PayoutSubmissionIntent)
        .where(PayoutSubmissionIntent.id == intent.id)
        .values(state="query_only"),
    )
    claim = asyncio.run(
        claim_payout_submission_intent(db, intent_id=intent.id, adapter=fake, settings=settings)
    )
    assert claim is not None and claim.action.value == "query"
    del graph


@pytest.mark.parametrize("flag_status", ["dismissed", "open"])
def test_a_flag_after_batching_releases_the_never_sent_payment(
    postgis_db_sessionmaker, settings, flag_status
) -> None:
    """REQ-388 (D204): any flag on the trip breaks the automatic clean rule; a
    payment never attempted goes back, its pay still available, with no call."""
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, f"auto-late-{flag_status}")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    (intent,) = fetch(db, PayoutSubmissionIntent)
    add_flag(db, graph, flag_status=flag_status)
    outcome = asyncio.run(
        process_payout_submission_intent(db, intent_id=intent.id, adapter=fake, settings=settings)
    )
    assert outcome == "skipped"
    (stored,) = fetch(db, PayoutSubmissionIntent)
    (line,) = fetch(db, PayoutBatchLine)
    assert stored.state == "cancelled"
    assert (line.status, line.reservation_active) == ("void", False)
    assert entry_for(db, graph.trip.id).status == "available"
    assert fetch(db, PayoutSubmissionAttempt) == []
    assert fake.calls == []


def test_an_open_dispute_after_batching_keeps_the_payment_waiting(
    postgis_db_sessionmaker, settings
) -> None:
    """REQ-388 (D204): a driver's open dispute (on another trip) is not a flag on
    this trip, so the payment is refused as before and not released."""
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-late-dispute")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    (intent,) = fetch(db, PayoutSubmissionIntent)
    other = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, other, key="auto-late-dispute-other")

    async def dispute():
        async with db() as session:
            analytics = await session.scalar(
                select(TripAnalytics).where(TripAnalytics.trip_session_id == other.id)
            )
            flag = FraudFlag(
                trip_session_id=other.id,
                trip_analytics_id=analytics.id,
                assignment_id=graph.assignment.id,
                campaign_id=graph.campaign.id,
                driver_profile_id=graph.profile.id,
                vehicle_id=graph.vehicle.id,
                flag_type="impossible_speed",
                severity="low",
                status="open",
                description="Synthetic review evidence.",
                evidence={},
                detected_at=TRIP_START,
            )
            session.add(flag)
            await session.flush()
            session.add(
                FraudDispute(
                    fraud_flag_id=flag.id,
                    driver_profile_id=graph.profile.id,
                    submitted_by_user_id=graph.driver.id,
                    message="Synthetic dispute.",
                )
            )
            await session.commit()

    asyncio.run(dispute())
    with pytest.raises(AppError) as refused:
        asyncio.run(
            process_payout_submission_intent(
                db, intent_id=intent.id, adapter=fake, settings=settings
            )
        )
    assert refused.value.code == "PAYOUT_AUTOMATIC_NOT_CLEAN"
    (line,) = fetch(db, PayoutBatchLine)
    assert (line.status, line.reservation_active) == ("reserved", True)
    assert fake.calls == []


def test_an_automatic_payment_requested_by_a_person_is_a_changed_record(
    postgis_db_sessionmaker, settings
) -> None:
    """REQ-377: its own code, so it is reported and not read as staff losing access."""
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-requester")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    (intent,) = fetch(db, PayoutSubmissionIntent)
    execute(
        db,
        update(PayoutSubmissionIntent)
        .where(PayoutSubmissionIntent.id == intent.id)
        .values(requested_by_user_id=graph.admin.id),
    )
    with pytest.raises(AppError) as refused:
        asyncio.run(
            process_payout_submission_intent(
                db, intent_id=intent.id, adapter=fake, settings=settings
            )
        )
    assert refused.value.code == "PAYOUT_BATCH_AUTOMATIC_AUTHORITY_INVALID"
    assert fake.calls == []


# --- alerts ---------------------------------------------------------------------------------


def test_scanner_alerts_failures_duplicates_and_blocked_submissions_once(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-scan")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    (intent,) = fetch(db, PayoutSubmissionIntent)
    asyncio.run(
        process_payout_submission_intent(db, intent_id=intent.id, adapter=fake, settings=settings)
    )
    (line,) = fetch(db, PayoutBatchLine)
    payload = json.dumps(
        {
            "provider_transfer_reference": line.provider_transfer_reference,
            "provider_event_id": "evt-auto-failed",
            "outcome": "failed",
            "occurred_at": "2026-07-21T02:00:00Z",
        }
    ).encode()

    async def fail_and_scan():
        async with db() as session:
            await reconcile_payout_webhook(
                session, payload=payload, signature=fake.sign_webhook(payload), adapter=fake
            )
            await session.commit()
        async with db() as session:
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
                    observed_at=RUN_AT,
                )
            )
            session.add(
                AuditEvent(
                    actor_user_id=None,
                    action="worker.payout_submission.failed",
                    entity_type="payout_submission_intent",
                    entity_id=str(intent.id),
                    event_metadata={"error_code": "PAYOUT_AUTOMATIC_NOT_CLEAN"},
                )
            )
            await session.commit()
        created = []
        for _ in range(2):
            async with db() as session:
                created.append(await automatic.scan_automatic_payout_alerts(session))
                await session.commit()
        return created

    assert asyncio.run(fail_and_scan())[1] == 0
    kinds = sorted(alert.kind for alert in fetch(db, PayoutAutomaticAlert))
    assert kinds == ["duplicate_payment", "failed_payment"]
    # The worker audit was on a resolved intent, so no blocked alert; resolve one.
    alert = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "failed_payment")[0]

    async def resolve():
        async with db() as session:
            await automatic.resolve_automatic_payout_alert(
                session,
                alert_id=alert.id,
                note="Driver's bank details corrected",
                actor_user_id=graph.admin.id,
            )
            await session.commit()

    asyncio.run(resolve())
    (resolved,) = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.id == alert.id)
    assert resolved.resolved_by_user_id == graph.admin.id
    with pytest.raises(AppError) as again:
        asyncio.run(resolve())
    assert again.value.code == "PAYOUT_AUTOMATIC_ALERT_RESOLVED"


def test_new_duplicate_payment_is_alerted_past_the_scan_limit(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    clean_graph(db, settings, "auto-dupes")
    install_automatic(db)
    run(db, settings)
    (source,) = fetch(db, PayoutBatchLine)

    async def exercise():
        async with db() as session:
            for number in (1, 2):
                original = await session.get(EarningsLedgerEntry, source.ledger_entry_id)
                credit = EarningsLedgerEntry(
                    id=UUID(int=number),
                    driver_profile_id=original.driver_profile_id,
                    driver_user_id=original.driver_user_id,
                    campaign_id=original.campaign_id,
                    trip_session_id=original.trip_session_id,
                    vehicle_id=original.vehicle_id,
                    entry_type="adjustment",
                    status="paid",
                    amount=source.amount,
                    currency="NGN",
                    occurred_at=RUN_AT,
                    ledger_metadata={"lagos_day": "2026-07-20"},
                )
                session.add(credit)
                await session.flush()
                for index in (1, 2):
                    session.add(
                        PayoutBatchLine(
                            batch_id=source.batch_id,
                            ledger_entry_id=credit.id,
                            payee_version_id=source.payee_version_id,
                            bank_account_version_id=source.bank_account_version_id,
                            amount=source.amount,
                            currency="NGN",
                            instruction=source.instruction,
                            instruction_fingerprint=source.instruction_fingerprint,
                            idempotency_key=uuid4().hex + uuid4().hex,
                            status="succeeded",
                            reservation_active=False,
                            provider_transfer_reference=f"duplicate-{number}-{index}",
                        )
                    )
            await session.flush()
            counts = []
            for _ in range(3):
                counts.append(await automatic.scan_automatic_payout_alerts(session, limit=1))
            assert counts == [1, 1, 0]
            assert await session.scalar(select(func.count(PayoutAutomaticAlert.id))) == 2
            # Another actual success on an already-alerted credit is a new total.
            session.add(
                PayoutBatchLine(
                    batch_id=source.batch_id,
                    ledger_entry_id=UUID(int=1),
                    payee_version_id=source.payee_version_id,
                    bank_account_version_id=source.bank_account_version_id,
                    amount=source.amount,
                    currency="NGN",
                    instruction=source.instruction,
                    instruction_fingerprint=source.instruction_fingerprint,
                    idempotency_key=uuid4().hex + uuid4().hex,
                    status="succeeded",
                    reservation_active=False,
                    provider_transfer_reference="duplicate-1-3",
                )
            )
            await session.flush()
            assert await automatic.scan_automatic_payout_alerts(session, limit=1) == 1
            assert await automatic.scan_automatic_payout_alerts(session, limit=1) == 0

    asyncio.run(exercise())


def test_blocked_submission_raises_one_alert(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-blocked")
    install_automatic(db)
    run(db, settings)
    (intent,) = fetch(db, PayoutSubmissionIntent)

    other = build_manual_graph(db, "auto-manual-failure")

    async def audit_and_scan():
        async with db() as session:
            other_entry = await _seed_authority(session, other)
            checker = User(
                email=f"manual-failure-{uuid4().hex}@example.com",
                password_hash=other.admin.password_hash,
                full_name="Checker",
                role="admin",
                staff_departments=["super_admin"],
                status="active",
            )
            session.add(checker)
            await session.flush()
            draft = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=other.admin.id,
            )
            await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                ledger_entry_ids=(other_entry.id,),
                actor_user_id=other.admin.id,
            )
            await approve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                actor_user_id=checker.id,
            )
            await submit_payout_batch(
                session,
                batch_id=draft.id,
                actor_user_id=other.admin.id,
                adapter=FakeDisbursementAdapter(),
            )
            manual_intent = await session.scalar(
                select(PayoutSubmissionIntent).where(
                    PayoutSubmissionIntent.requested_by_user_id == other.admin.id
                )
            )
            for _ in range(7):
                session.add(
                    AuditEvent(
                        actor_user_id=None,
                        action="worker.payout_submission.failed",
                        entity_type="payout_submission_intent",
                        entity_id=str(manual_intent.id),
                        event_metadata={"error_code": "MANUAL_FAILURE"},
                    )
                )
            for _ in range(2):
                session.add(
                    AuditEvent(
                        actor_user_id=None,
                        action="worker.payout_submission.failed",
                        entity_type="payout_submission_intent",
                        entity_id=str(intent.id),
                        event_metadata={"error_code": "PAYOUT_AUTOMATIC_NOT_CLEAN"},
                        created_at=RUN_AT,
                    )
                )
            session.add(
                AuditEvent(
                    actor_user_id=None,
                    action="worker.payout_submission.failed",
                    entity_type="payout_submission_intent",
                    entity_id="not-a-uuid",
                    event_metadata={},
                )
            )
            await session.commit()
        async with db() as session:
            await automatic.scan_automatic_payout_alerts(session, limit=1)
            await session.commit()

    asyncio.run(audit_and_scan())
    (alert,) = fetch(db, PayoutAutomaticAlert)
    assert alert.kind == "submission_blocked"
    assert alert.detail["error_code"] == "PAYOUT_AUTOMATIC_NOT_CLEAN"

    async def context():
        async with db() as session:
            row = (await automatic.list_automatic_payout_alerts(session, alert_status="open"))[
                "items"
            ][0]
            line = await session.get(PayoutBatchLine, alert.line_id)
            assert row["driver_name"] == graph.driver.full_name
            assert (row["amount"], row["currency"], row["batch_id"]) == (
                line.amount,
                line.currency,
                line.batch_id,
            )

    asyncio.run(context())


# --- API -------------------------------------------------------------------------------------


def test_finance_api_status_pause_alerts_and_reconciliation(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-api")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    (intent,) = fetch(db, PayoutSubmissionIntent)
    asyncio.run(
        process_payout_submission_intent(db, intent_id=intent.id, adapter=fake, settings=settings)
    )
    headers = auth_headers(postgis_db_client, graph.admin.email)
    status = postgis_db_client.get("/api/v1/admin/payouts/automatic/status", headers=headers)
    assert status.status_code == 200
    body = status.json()
    assert body["frequency"] == "daily" and body["runnable"] is False
    assert "missing_settings" not in body and "batch_limit" not in body
    assert body["identity_ready"] is True and body["provider_ready"] is False
    assert body["last_run"]["line_count"] == 1
    paused = postgis_db_client.post(
        "/api/v1/admin/payouts/automatic/pause", headers=headers, json={"reason": "Month-end check"}
    )
    assert paused.status_code == 200 and paused.json()["paused"] is True
    assert paused.json()["pause_changed_by_name"] == graph.admin.full_name
    bad = postgis_db_client.post(
        "/api/v1/admin/payouts/automatic/resume", headers=headers, json={"reason": "x"}
    )
    assert bad.status_code == 422
    resumed = postgis_db_client.post(
        "/api/v1/admin/payouts/automatic/resume", headers=headers, json={"reason": "Done"}
    )
    assert resumed.status_code == 200 and resumed.json()["paused"] is False
    refused = postgis_db_client.post(
        "/api/v1/admin/payouts/automatic/release-unsent",
        headers=headers,
        json={"reason": "Move untried payments to manual"},
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "PAYOUT_AUTOMATIC_RELEASE_REQUIRES_PAUSE"
    paused = postgis_db_client.post(
        "/api/v1/admin/payouts/automatic/pause",
        headers=headers,
        json={"reason": "Move untried payments to manual"},
    )
    assert paused.status_code == 200 and paused.json()["paused"] is True
    released = postgis_db_client.post(
        "/api/v1/admin/payouts/automatic/release-unsent",
        headers=headers,
        json={"reason": "Move untried payments to manual"},
    )
    # While paused, already-sent payments remain untouched.
    assert released.status_code == 200 and released.json() == {
        "released_count": 0,
        "released_amount": "0.00",
    }
    alerts = postgis_db_client.get("/api/v1/admin/payouts/automatic/alerts", headers=headers)
    assert alerts.status_code == 200 and alerts.json()["total"] == 0
    today = automatic.lagos_day_for(datetime.now(UTC)).isoformat()
    recon = postgis_db_client.get(
        "/api/v1/admin/payouts/automatic/reconciliation",
        headers=headers,
        params={"day": today},
    )
    assert recon.status_code == 200
    data = recon.json()
    assert data["day"] == today
    assert [run_["line_count"] for run_ in data["runs"]] == [1]
    entry = entry_for(db, graph.trip.id)
    assert data["outcomes"] == [
        {"outcome": "submitted", "count": 1, "amount": f"{entry.amount:.2f}"}
    ]
    assert data["awaiting_provider_count"] == 1
    assert data["lines"][0]["driver_name"] == graph.driver.full_name
    sending = postgis_db_client.get(
        "/api/v1/admin/payout-lines", headers=headers, params={"state": "sending"}
    ).json()["items"]
    assert [(row["automatic"], row["by_name"]) for row in sending] == [(True, None)]
    empty = postgis_db_client.get(
        "/api/v1/admin/payouts/automatic/reconciliation",
        headers=headers,
        params={"day": "2026-01-01"},
    )
    assert empty.status_code == 200 and empty.json()["lines"] == []
    driver_headers = auth_headers(postgis_db_client, graph.driver.email)
    for path in ("status", "alerts", "reconciliation"):
        assert (
            postgis_db_client.get(
                f"/api/v1/admin/payouts/automatic/{path}", headers=driver_headers
            ).status_code
            == 403
        )


def test_automatic_audit_targets_resolve_to_the_driver(postgis_db_sessionmaker, settings) -> None:
    from app.services.audit_subjects import resolve_audit_subjects

    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-subject")
    install_automatic(db)
    run(db, settings)
    (run_row,) = fetch(db, PayoutAutomaticRun)
    (line,) = fetch(db, PayoutBatchLine)
    alerts = {}

    async def go():
        async with db() as session:
            for key, values in {
                "by_profile": {"driver_profile_id": graph.profile.id},
                "by_line": {"line_id": line.id},
            }.items():
                alert = PayoutAutomaticAlert(
                    kind="failed_payment", dedupe_key=f"subject-{key}", detail={}, **values
                )
                session.add(alert)
                await session.flush()
                alerts[key] = alert.id
            connection = await session.connection()
            results = {}
            for name, entity_type, entity_id in (
                ("run", "payout_automatic_run", run_row.id),
                ("alert_profile", "payout_automatic_alert", alerts["by_profile"]),
                ("alert_line", "payout_automatic_alert", alerts["by_line"]),
                ("control", "payout_automatic_control", 1),
            ):
                results[name] = await connection.run_sync(
                    lambda sync, entity_type=entity_type, entity_id=entity_id: (
                        resolve_audit_subjects(
                            sync,
                            actor_user_id=graph.admin.id,
                            entity_type=entity_type,
                            entity_id=str(entity_id),
                            action="synthetic.subject",
                            metadata={},
                        )
                    )
                )
            await session.rollback()
            return results

    results = asyncio.run(go())
    driver_target = [("actor", graph.admin.id, "resolved"), ("target", graph.driver.id, "resolved")]
    assert results["run"] == [("actor", graph.admin.id, "resolved")]
    assert results["alert_profile"] == driver_target
    assert results["alert_line"] == driver_target
    # The pause switch holds no personal data: only the actor is recorded.
    assert results["control"] == [("actor", graph.admin.id, "resolved")]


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


def test_no_pay_calculation_changed_by_a_run(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-nopay")
    install_automatic(db)
    before = [(c.id, c.final_payout, c.amount_by_day) for c in fetch(db, PayoutCalculation)]
    run(db, settings)
    after = [(c.id, c.final_payout, c.amount_by_day) for c in fetch(db, PayoutCalculation)]
    assert before == after
    assert entry_for(db, graph.trip.id).amount == before[0][1]


# --- PostgreSQL concurrency (plan review R2/AC6) ------------------------------------------


def test_postgres_concurrent_runs_pause_and_manual_reservation_serialize(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-race")
    install_automatic(db)
    entry = entry_for(db, graph.trip.id)
    configured = settings

    async def one_run():
        async with db() as session:
            result = await automatic.run_automatic_payouts(
                session, settings=configured, adapter=FakeDisbursementAdapter(), now=RUN_AT
            )
            await session.commit()
            return result["outcome"]

    async def pause():
        async with db() as session:
            await automatic.set_automatic_payouts_paused(
                session, paused=True, reason="Race pause", actor_user_id=graph.admin.id
            )
            await session.commit()
            return "paused"

    async def manual():
        async with db() as session:
            draft = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            try:
                await reserve_payout_batch(
                    session,
                    reason="Focused staff payout action",
                    batch_id=draft.id,
                    ledger_entry_ids=(entry.id,),
                    actor_user_id=graph.admin.id,
                )
                await session.commit()
                return "reserved"
            except AppError as error:
                await session.rollback()
                return error.code

    async def race():
        return await asyncio.wait_for(
            asyncio.gather(one_run(), one_run(), manual(), pause()), timeout=60
        )

    outcomes = asyncio.run(race())
    # No deadlock; exactly one active reservation for the entry, whoever won.
    active = fetch(
        db,
        PayoutBatchLine,
        PayoutBatchLine.ledger_entry_id == entry.id,
        PayoutBatchLine.reservation_active.is_(True),
    )
    assert len(active) == 1
    assert len(fetch(db, PayoutAutomaticRun)) <= 1
    assert outcomes[3] == "paused"
    assert set(outcomes[:2]) <= {"completed", "already_ran", "paused", "conflict"}


def test_postgres_claim_run_and_pause_do_not_deadlock(postgis_db_sessionmaker, settings) -> None:
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-race2")
    install_automatic(db)
    configured = settings
    fake = FakeDisbursementAdapter()
    run(db, configured, adapter=fake)
    (intent,) = fetch(db, PayoutSubmissionIntent)
    later = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, later, key="auto-race2-later")
    release_all(db)

    async def claim():
        return await process_payout_submission_intent(
            db, intent_id=intent.id, adapter=fake, settings=configured
        )

    async def next_run():
        async with db() as session:
            result = await automatic.run_automatic_payouts(
                session, settings=configured, adapter=fake, now=RUN_AT + timedelta(days=1)
            )
            await session.commit()
            return result["outcome"]

    async def pause():
        async with db() as session:
            await automatic.set_automatic_payouts_paused(
                session, paused=True, reason="Race pause", actor_user_id=graph.admin.id
            )
            await session.commit()
            return "paused"

    async def race():
        return await asyncio.wait_for(asyncio.gather(claim(), next_run(), pause()), timeout=60)

    claimed, ran, paused = asyncio.run(race())
    assert paused == "paused"
    assert claimed in {"resolved", "skipped"}
    assert ran in {"completed", "paused"}
    assert len(fake.calls) == (1 if claimed == "resolved" else 0)


def test_worker_job_scans_then_runs_with_the_context_adapter(
    postgis_db_sessionmaker, settings
) -> None:
    from app.jobs.automatic_payouts import sweep_automatic_payouts

    db = postgis_db_sessionmaker
    clean_graph(db, settings, "auto-job")
    install_automatic(db)
    configured = settings
    # The worker's default adapter is the disabled port: nothing is created.
    result = asyncio.run(sweep_automatic_payouts({"sessionmaker": db, "settings": configured}))
    assert result["outcome"] == "provider_unavailable" and result["alerts_created"] == 0
    assert fetch(db, PayoutBatch) == []
    result = asyncio.run(
        sweep_automatic_payouts(
            {
                "sessionmaker": db,
                "settings": configured,
                "disbursement_adapter": FakeDisbursementAdapter(),
            }
        )
    )
    assert result["outcome"] == "completed" and result["line_count"] == 1


def test_templates_do_not_require_automatic_payout_settings() -> None:
    from pathlib import Path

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


# --- W1-P: full earnings, day attribution, audit and fairness ------------------


def test_w1p_cross_week_cash_is_attributed_by_the_saved_amounts(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    graph = clean_graph(
        db,
        settings,
        "w1p-midnight",
        started_at=SUNDAY_NIGHT,
        ended_at=SUNDAY_NIGHT + timedelta(minutes=30),
    )
    install_automatic(db)
    result = run(db, settings)
    assert result["line_count"] == 1
    entry = entry_for(db, graph.trip.id)
    calc = fetch(db, PayoutCalculation, PayoutCalculation.id == entry.payout_calculation_id)[0]
    assert calc.amount_by_day == {"2026-07-26": "450.00", "2026-07-27": "450.00"}
    assert entry.amount == Decimal("900.00")

    async def cash():
        async with db() as session:
            return await automatic._cash_by_week(session, driver_profile_id=graph.profile.id)

    assert asyncio.run(cash()) == {
        WEEK: Decimal("450.00"),
        WEEK + timedelta(days=7): Decimal("450.00"),
    }


def test_w1p_alert_creation_audited_once_with_direct_subject(postgis_db_sessionmaker, settings):
    from app.models.audit import AuditEventSubjectResolution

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


def test_w1p_excluded_prefix_does_not_starve_later_candidate(
    postgis_db_sessionmaker, settings, monkeypatch
):
    db = postgis_db_sessionmaker
    old = clean_graph(db, settings, "w1p-excluded", payee=False)
    new = build_payout_graph(db, settings, "w1p-later")
    # Separate real routes keep the later driver genuinely clean: identical
    # synthetic tracks can legitimately be classified as cross-driver replay.
    add_pings(
        db,
        trip_id=new.trip.id,
        points=moving_points(new.trip.started_at, lon=3.45),
        idempotency_key=f"later-{new.trip.id}",
    )
    assert run_pipeline(db, new.trip.id, settings).overall == "completed"
    assert fetch(db, FraudFlag) == []
    release_all(db)
    add_payee(db, new)
    execute(
        db,
        update(EarningsLedgerEntry)
        .where(EarningsLedgerEntry.id == entry_for(db, old.trip.id).id)
        .values(occurred_at=TRIP_START - timedelta(days=1)),
    )
    install_automatic(db)
    monkeypatch.setattr(automatic, "MAX_CANDIDATES_PER_RUN", 1)
    # One admitted candidate place is independent of the scan-work bound.
    result = run(db, settings)
    assert result["line_count"] == 1
    (line,) = fetch(db, PayoutBatchLine)
    assert line.ledger_entry_id == entry_for(db, new.trip.id).id
    assert entry_for(db, old.trip.id).status == "available"


def test_w1p_cursor_progress_wrap_ties_and_rollback(postgis_db_sessionmaker, settings, monkeypatch):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-cursor", payee=False)
    later = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, later, key="w1p-cursor-later")
    release_all(db)
    install_automatic(db)
    monkeypatch.setattr(automatic, "MAX_ENTRIES_SCANNED_PER_RUN", 1)
    entries = [entry_for(db, trip.id) for trip in (graph.trip, later)]
    # Equal timestamps force the id tie-break; an all-excluded run still moves.
    execute(db, update(EarningsLedgerEntry).values(occurred_at=TRIP_START))
    ordered = sorted(entries, key=lambda row: row.id)
    assert run(db, settings)["line_count"] == 0
    assert fetch(db, PayoutAutomaticControl)[0].candidate_cursor_id == ordered[0].id
    assert run(db, settings, now=RUN_AT + timedelta(days=1))["line_count"] == 0
    assert fetch(db, PayoutAutomaticControl)[0].candidate_cursor_id == ordered[1].id
    add_payee(db, graph)

    async def rollback():
        async with db() as session:
            result = await automatic.run_automatic_payouts(
                session,
                settings=settings,
                adapter=FakeDisbursementAdapter(),
                now=RUN_AT + timedelta(days=2),
            )
            assert result["line_count"] == 1
            await session.rollback()

    asyncio.run(rollback())
    assert fetch(db, PayoutAutomaticControl)[0].candidate_cursor_id == ordered[1].id
    assert fetch(db, PayoutBatchLine) == []
    assert run(db, settings, now=RUN_AT + timedelta(days=2))["line_count"] == 1
    assert fetch(db, PayoutBatchLine)[0].ledger_entry_id == ordered[0].id
    assert run(db, settings, now=RUN_AT + timedelta(days=3))["line_count"] == 1
    assert {line.ledger_entry_id for line in fetch(db, PayoutBatchLine)} == {
        row.id for row in entries
    }


def test_w1p_sends_exact_earnings_without_fee_setup(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-exact")
    install_automatic(db)
    entry = entry_for(db, graph.trip.id)
    calc = fetch(db, PayoutCalculation)[0]
    binding = fetch(db, AssignmentRuleBinding)[0]
    frozen = (
        calc.final_payout,
        calc.inputs_fingerprint,
        calc.amount_by_day,
        binding.weekly_amount_naira,
    )
    assert entry.amount == Decimal("900.00")
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    intent = fetch(db, PayoutSubmissionIntent)[0]
    asyncio.run(
        process_payout_submission_intent(db, intent_id=intent.id, adapter=fake, settings=settings)
    )
    assert Decimal(fake.calls[0][1][0].instruction["amount"]) == entry.amount
    assert (
        asyncio.run(
            process_payout_submission_intent(
                db, intent_id=intent.id, adapter=fake, settings=settings
            )
        )
        == "skipped"
    )
    line = fetch(db, PayoutBatchLine)[0]
    payload = json.dumps(
        {
            "provider_transfer_reference": line.provider_transfer_reference,
            "provider_event_id": "w1p-full-paid",
            "outcome": "succeeded",
            "occurred_at": "2026-07-21T02:00:00Z",
        }
    ).encode()

    async def reconcile():
        async with db() as session:
            for _ in range(2):
                await reconcile_payout_webhook(
                    session, payload=payload, signature=fake.sign_webhook(payload), adapter=fake
                )
            await session.commit()

    asyncio.run(reconcile())
    paid = entry_for(db, graph.trip.id)
    assert (paid.status, paid.amount) == ("paid", entry.amount)
    assert fetch(db, PayoutBatchLine)[0].amount == entry.amount
    calc_after = fetch(db, PayoutCalculation)[0]
    binding_after = fetch(db, AssignmentRuleBinding)[0]
    assert (
        calc_after.final_payout,
        calc_after.inputs_fingerprint,
        calc_after.amount_by_day,
        binding_after.weekly_amount_naira,
    ) == frozen


def test_w1p_entries_sharing_a_week_charge_it_only_their_share(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    start = SUNDAY_NIGHT - timedelta(minutes=5)
    graph = clean_graph(
        db, settings, "w1p-two-weeks", started_at=start, ended_at=start + timedelta(minutes=30)
    )
    later = add_trip(db, settings, graph, started_at=start + timedelta(days=7), minutes=30)
    drive(db, settings, later, key="w1p-two-weeks-later")
    release_all(db)
    install_automatic(db)
    assert run(db, settings)["line_count"] == 2

    async def cash():
        async with db() as session:
            return await automatic._cash_by_week(session, driver_profile_id=graph.profile.id)

    # Both trips touch the middle week: ten minutes of the first, twenty of the later.
    assert asyncio.run(cash()) == {
        WEEK: Decimal("600.00"),
        WEEK + timedelta(days=7): Decimal("900.00"),
        WEEK + timedelta(days=14): Decimal("300.00"),
    }


@pytest.mark.parametrize(
    "bad_map",
    [{}, {"invalid-day": "1.00"}, {"2026-07-20": "not-money"}, {"2026-07-20": "-1.00"}],
)
def test_w1p_unknown_cash_allocation_keeps_later_earning_manual(
    postgis_db_sessionmaker, settings, bad_map
):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-bad-cash")
    install_automatic(db)
    run(db, settings)
    later = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, later, key="w1p-bad-cash-later")
    release_all(db)
    first = entry_for(db, graph.trip.id)
    execute(
        db,
        update(PayoutCalculation)
        .where(PayoutCalculation.id == first.payout_calculation_id)
        .values(amount_by_day=bad_map),
    )
    result = run(db, settings, now=RUN_AT + timedelta(days=1))
    assert result["line_count"] == 0
    (run_row,) = fetch(db, PayoutAutomaticRun, PayoutAutomaticRun.period_key == "2026-07-22")
    assert run_row.exclusions["cash_position_unavailable"]["count"] == 1
    assert entry_for(db, later.id).status == "available"
    (alert,) = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")
    assert alert.driver_profile_id == graph.profile.id
    assert alert.detail["reason"] == "cash_position_unavailable"
    assert any(row.payload.get("alert_id") == str(alert.id) for row in fetch(db, Notification))


def test_w1p_reconciliation_excludes_another_days_submitted_line(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    clean_graph(db, settings, "w1p-reconcile")
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    run(db, settings, adapter=fake)
    intent = fetch(db, PayoutSubmissionIntent)[0]
    asyncio.run(
        process_payout_submission_intent(db, intent_id=intent.id, adapter=fake, settings=settings)
    )
    batch = fetch(db, PayoutBatch)[0]
    execute(
        db,
        update(PayoutBatch)
        .where(PayoutBatch.id == batch.id)
        .values(created_at=RUN_AT - timedelta(days=1)),
    )

    async def reconciliation(day):
        async with db() as session:
            return await automatic.automatic_reconciliation_day(session, day=day)

    assert asyncio.run(reconciliation(DAY))["awaiting_provider_count"] == 1
    assert asyncio.run(reconciliation(DAY + timedelta(days=1)))["awaiting_provider_count"] == 0


def test_w1p_invalid_identity_alerts_progress_past_already_alerted_intents(
    postgis_db_sessionmaker, settings
):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-invalid")
    later = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, later, key="w1p-invalid-later")
    release_all(db)
    install_automatic(db)
    run(db, settings)
    execute(
        db,
        update(User)
        .where(User.id == CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID)
        .values(full_name="Changed identity"),
    )

    async def scan():
        async with db() as session:
            assert await find_due_payout_submission_intent_ids(session, settings=settings) == ()
            created = await automatic.scan_automatic_payout_alerts(session, limit=1)
            await session.commit()
            return created

    assert [asyncio.run(scan()) for _ in range(3)] == [1, 1, 0]
    assert (
        len(fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "submission_blocked")) == 2
    )
    assert fetch(db, PayoutSubmissionAttempt) == []

    async def contexts():
        async with db() as session:
            result = await automatic.list_automatic_payout_alerts(session, alert_status="open")
            assert result["total"] == 2
            for row in result["items"]:
                line = await session.get(PayoutBatchLine, row["line_id"])
                assert row["driver_name"] == graph.driver.full_name
                assert (row["amount"], row["currency"], row["batch_id"]) == (
                    line.amount,
                    line.currency,
                    line.batch_id,
                )

    asyncio.run(contexts())
    execute(db, update(PayoutSubmissionIntent).values(state="query_only"))

    async def due():
        async with db() as session:
            return await find_due_payout_submission_intent_ids(session, settings=settings)

    assert len(asyncio.run(due())) == 2


def test_w1p_alert_transaction_rollback_and_missing_actor(postgis_db_sessionmaker, monkeypatch):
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


def test_w1p_run_audit_stored_subject_is_actor_only(postgis_db_sessionmaker, settings):
    from app.models.audit import AuditEventSubjectResolution

    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-run-subject")
    install_automatic(db)
    run(db, settings)
    (audit,) = fetch(db, AuditEvent, AuditEvent.action == "system.payout_automatic_run.completed")
    (subject,) = fetch(
        db, AuditEventSubjectResolution, AuditEventSubjectResolution.audit_event_id == audit.id
    )
    assert (subject.role, subject.subject_user_id, subject.outcome) == (
        "actor",
        CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
        "resolved",
    )
    assert subject.subject_user_id != graph.driver.id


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


def test_w1p_concurrent_alert_attempts_create_one_audit(postgis_db_sessionmaker, settings):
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


@pytest.mark.parametrize("phase", ["run", "claim"])
@pytest.mark.parametrize("winner", ["dispute", "payout"])
def test_w1p_dispute_and_automatic_authorization_serialize_on_postgres(
    postgis_db_sessionmaker, settings, monkeypatch, phase, winner
):
    from sqlalchemy import text

    from app.services import disbursements, fraud_disputes
    from app.services.fraud_holds import lock_driver_fraud_scopes

    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-dispute-race")
    other = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, other, key="w1p-dispute-other")
    original_trip = graph.trip
    graph.trip = other
    flag = add_flag(db, graph, flag_status="open")
    graph.trip = original_trip
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    if phase == "claim":
        assert run(db, settings, adapter=fake)["line_count"] == 1
        intent_id = fetch(db, PayoutSubmissionIntent)[0].id

    async def scenario():
        waiting = asyncio.Event()
        ready = asyncio.Event()
        release = asyncio.Event()
        wait_pid = None

        def observed_driver_lock(waiter: bool):
            async def lock(session, driver_profile_ids):
                nonlocal wait_pid
                if waiter:
                    wait_pid = await session.scalar(text("SELECT pg_backend_pid()"))
                    waiting.set()
                return await lock_driver_fraud_scopes(session, driver_profile_ids)

            return lock

        # The real driver keys remain; hooks only expose the barrier and pid.
        payout_waits = winner == "dispute"
        monkeypatch.setattr(
            automatic, "lock_driver_fraud_scopes", observed_driver_lock(payout_waits)
        )
        monkeypatch.setattr(
            disbursements, "lock_driver_fraud_scopes", observed_driver_lock(payout_waits)
        )
        monkeypatch.setattr(
            fraud_disputes, "lock_driver_fraud_scopes", observed_driver_lock(not payout_waits)
        )

        async def assert_blocked(holder_pid, task):
            await asyncio.wait_for(waiting.wait(), timeout=10)
            async with db() as monitor:
                for _ in range(100):
                    blockers = await monitor.scalar(
                        text("SELECT pg_blocking_pids(:pid)"), {"pid": wait_pid}
                    )
                    if holder_pid in blockers:
                        assert not task.done()
                        return
                    await asyncio.sleep(0.01)
            raise AssertionError("Expected a real PostgreSQL advisory-lock wait")

        async def create_dispute():
            async with db() as session:
                result = await fraud_disputes.create_driver_dispute(
                    session,
                    flag_id=flag.id,
                    user_id=graph.driver.id,
                    message="Please review the other trip",
                )
                await session.commit()
                return result.dispute.id

        async def payout():
            if phase == "claim":
                try:
                    return await claim_payout_submission_intent(
                        db, intent_id=intent_id, adapter=fake, settings=settings
                    )
                except AppError as exc:
                    return exc.code
            async with db() as session:
                result = await automatic.run_automatic_payouts(
                    session, settings=settings, adapter=fake, now=RUN_AT
                )
                await session.commit()
                return result

        if winner == "dispute":
            async with db() as holder:
                await fraud_disputes.create_driver_dispute(
                    holder,
                    flag_id=flag.id,
                    user_id=graph.driver.id,
                    message="Please review the other trip",
                )
                holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
                task = asyncio.create_task(payout())
                await assert_blocked(holder_pid, task)
                await holder.commit()
            result = await asyncio.wait_for(task, timeout=20)
            if phase == "run":
                assert result["line_count"] == 0
            else:
                assert result == "PAYOUT_AUTOMATIC_NOT_CLEAN"
            assert fake.calls == []
        elif phase == "run":
            async with db() as holder:
                result = await automatic.run_automatic_payouts(
                    holder, settings=settings, adapter=fake, now=RUN_AT
                )
                holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
                task = asyncio.create_task(create_dispute())
                await assert_blocked(holder_pid, task)
                await holder.commit()
            assert result["line_count"] == 1
            await asyncio.wait_for(task, timeout=20)
            intent = await _w1p_intent_in_loop(db)
            assert intent is not None and intent.state == "pending"
            assert (
                await payout_claim_code(db, intent.id, fake, settings)
                == "PAYOUT_AUTOMATIC_NOT_CLEAN"
            )
        else:
            authority = automatic.automatic_final_clean_authority
            holder_pid = None

            async def authorization_barrier(session, **kwargs):
                nonlocal holder_pid
                result = await authority(session, **kwargs)
                holder_pid = await session.scalar(text("SELECT pg_backend_pid()"))
                ready.set()
                await asyncio.wait_for(release.wait(), timeout=20)
                return result

            monkeypatch.setattr(automatic, "automatic_final_clean_authority", authorization_barrier)
            payout_task = asyncio.create_task(payout())
            await asyncio.wait_for(ready.wait(), timeout=10)
            dispute_task = asyncio.create_task(create_dispute())
            await assert_blocked(holder_pid, dispute_task)
            release.set()
            claim = await asyncio.wait_for(payout_task, timeout=20)
            assert claim.action.value == "submit"
            await asyncio.wait_for(dispute_task, timeout=20)
            # A dispute after committed claim is outside this authorization boundary.
            assert fake.calls == []

    asyncio.run(scenario())


async def _w1p_intent_in_loop(db):
    async with db() as session:
        return await session.scalar(select(PayoutSubmissionIntent))


async def payout_claim_code(db, intent_id, fake, settings):
    try:
        await claim_payout_submission_intent(
            db, intent_id=intent_id, adapter=fake, settings=settings
        )
    except AppError as exc:
        return exc.code
    raise AssertionError("Submission should be refused")


@pytest.mark.parametrize(
    "over_ceiling,zero_pay_day", [(False, False), (True, False), (False, True)]
)
def test_w1p_paid_manual_correction_uses_trip_weeks_and_respects_ceiling(
    postgis_db_sessionmaker, settings, monkeypatch, over_ceiling, zero_pay_day
):
    db = postgis_db_sessionmaker
    monkeypatch.setattr(automatic, "bank_account_paid_before", REAL_BANK_ACCOUNT_PAID_BEFORE)
    graph = clean_graph(
        db,
        settings,
        "w1p-manual-correction",
        started_at=SUNDAY_NIGHT,
        ended_at=SUNDAY_NIGHT + timedelta(minutes=30),
    )
    install_automatic(db)
    later = add_trip(db, settings, graph, started_at=SUNDAY_NIGHT + timedelta(hours=3))
    drive(db, settings, later, key="w1p-manual-correction-later")
    release_all(db)
    later_entry = entry_for(db, later.id)
    correction_amount = Decimal("72000.00") - later_entry.amount
    correction_amount += Decimal("0.01") if over_ceiling else Decimal("-0.01")
    assert correction_amount > 0
    calculation = fetch(db, PayoutCalculation, PayoutCalculation.trip_session_id == graph.trip.id)[
        0
    ]
    assert len(calculation.amount_by_day) == 2
    fake = FakeDisbursementAdapter()

    async def submit_correction():
        async with db() as session:
            correction = await _seed_authority(session, graph, amount=str(correction_amount))
            assert correction.payout_calculation_id is None
            checker = User(
                email=f"correction-checker-{uuid4().hex}@example.com",
                password_hash=graph.admin.password_hash,
                full_name="Correction Checker",
                role="admin",
                staff_departments=["super_admin"],
                status="active",
            )
            session.add(checker)
            await session.flush()
            draft = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                ledger_entry_ids=(correction.id,),
                actor_user_id=graph.admin.id,
            )
            await approve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                actor_user_id=checker.id,
            )
            await submit_payout_batch(
                session, batch_id=draft.id, actor_user_id=graph.admin.id, adapter=fake
            )
            intent_id = await session.scalar(
                select(PayoutSubmissionIntent.id).where(
                    PayoutSubmissionIntent.payout_batch_line_id == lines[0].id
                )
            )
            await session.commit()
            return correction.id, intent_id

    correction_id, manual_intent_id = asyncio.run(submit_correction())
    _w1p_pay_intent(db, manual_intent_id, fake, settings, "manual-correction")
    correction = fetch(db, EarningsLedgerEntry, EarningsLedgerEntry.id == correction_id)[0]
    assert correction.status == "paid"
    if zero_pay_day:
        # A week the trip earned nothing in is still a week a correction can touch.
        allocation = dict(calculation.amount_by_day)
        allocation[min(allocation)] = "0.00"
        execute(
            db,
            update(PayoutCalculation)
            .where(PayoutCalculation.id == calculation.id)
            .values(amount_by_day=allocation),
        )

    async def cash():
        async with db() as session:
            return await automatic._cash_by_week(session, driver_profile_id=graph.profile.id)

    # Full correction on both weeks of its trip, even though trip B uses one.
    assert asyncio.run(cash()) == {
        WEEK: correction_amount,
        WEEK + timedelta(days=7): correction_amount,
    }
    result = run(db, settings, adapter=fake)
    if over_ceiling:
        assert result["line_count"] == 0
        assert entry_for(db, later.id).status == "available"
        (run_row,) = fetch(db, PayoutAutomaticRun)
        assert run_row.exclusions["weekly_limit"]["count"] == 1
        (alert,) = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")
        assert alert.detail["already_paid_or_sending"] == str(correction_amount)
        assert len(fake.calls) == 1
    else:
        assert result["line_count"] == 1
        automatic_intent = fetch(
            db, PayoutSubmissionIntent, PayoutSubmissionIntent.id != manual_intent_id
        )[0]
        _w1p_pay_intent(db, automatic_intent.id, fake, settings, "later-automatic")
        assert entry_for(db, later.id).status == "paid"
        assert Decimal(fake.calls[-1][1][0].instruction["amount"]) == later_entry.amount
        assert fetch(db, PayoutAutomaticAlert) == []


def test_a_correction_paid_alone_still_counts_after_its_hours_move(
    postgis_db_sessionmaker, settings
):
    """A trip across two weeks is mended by a correction a person pays alone; its
    hours then move. The next clean trip fits what the driver earned that week, but
    not with that payment, which may belong to either week: a person decides."""
    from payout_correction_fixtures import (
        correction_entries,
        create_order,
        drop_pings,
        seed_misposted_amount,
    )
    from payout_correction_fixtures import execute as apply_order

    db = postgis_db_sessionmaker
    graph = build_job(db, settings, "cash-moved")
    add_payee(db, graph)
    install_automatic(db)
    next_week = WEEK + timedelta(days=7)
    # Sunday 09:00 in Lagos for 40 hours: 15 in this week, 25 in the next.
    first = work(db, settings, graph, datetime(2026, 7, 26, 8, 0, tzinfo=UTC), 40 * 3600)
    seed_misposted_amount(db, first.id, "1000.00")
    apply_order(db, settings, create_order(db, settings, graph, week=WEEK).id, graph.admin.id)
    release_all(db)
    [mended] = correction_entries(db)
    assert mended.amount == Decimal("71000.00")
    pay_by_hand(db, graph, mended)

    drop_pings(db, first.trip, 0, 10 * 3600)
    apply_order(db, settings, create_order(db, settings, graph, week=WEEK).id, graph.admin.id)

    clean = work(db, settings, graph, datetime(2026, 7, 29, 8, 0, tzinfo=UTC), 20 * 3600)
    release_all(db)
    assert entry_for(db, clean.id).amount == Decimal("27000.00")
    result = run(db, settings, now=RUN_AT + timedelta(days=10))
    assert result["line_count"] == 0
    (alert,) = fetch(db, PayoutAutomaticAlert, PayoutAutomaticAlert.kind == "weekly_limit")
    assert alert.lagos_week_start == next_week
    assert (alert.detail["earned"], alert.detail["already_paid_or_sending"]) == (
        "72000.00",
        "71000.00",
    )


def _w1p_pay_intent(db, intent_id, fake, settings, event_id):
    async def pay():
        await process_payout_submission_intent(
            db, intent_id=intent_id, adapter=fake, settings=settings
        )
        async with db() as session:
            intent = await session.get(PayoutSubmissionIntent, intent_id)
            line = await session.get(PayoutBatchLine, intent.payout_batch_line_id)
            payload = json.dumps(
                {
                    "provider_transfer_reference": line.provider_transfer_reference,
                    "provider_event_id": event_id,
                    "outcome": "succeeded",
                    "occurred_at": "2026-07-21T06:00:00Z",
                }
            ).encode()
            await reconcile_payout_webhook(
                session, payload=payload, signature=fake.sign_webhook(payload), adapter=fake
            )
            await session.commit()

    asyncio.run(pay())


@pytest.mark.parametrize("phase", ["run", "claim"])
def test_w1p_dispute_reply_serializes_before_payout_check(
    postgis_db_sessionmaker, settings, monkeypatch, phase
):
    from sqlalchemy import text

    from app.services import disbursements, fraud_disputes
    from app.services.fraud_holds import lock_driver_fraud_scopes

    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "w1p-reply")
    other = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, other, key="w1p-reply-other")
    original_trip = graph.trip
    graph.trip = other
    flag = add_flag(db, graph, flag_status="open")
    graph.trip = original_trip
    install_automatic(db)
    fake = FakeDisbursementAdapter()
    if phase == "claim":
        run(db, settings)
        intent = fetch(db, PayoutSubmissionIntent)[0]

    async def scenario():
        async with db() as session:
            created = await fraud_disputes.create_driver_dispute(
                session, flag_id=flag.id, user_id=graph.driver.id, message="Please check"
            )
            dispute_id = created.dispute.id
            await session.commit()
        entered = asyncio.Event()
        payout_pid = None

        async def observed(session, driver_profile_ids):
            nonlocal payout_pid
            payout_pid = await session.scalar(text("SELECT pg_backend_pid()"))
            entered.set()
            return await lock_driver_fraud_scopes(session, driver_profile_ids)

        monkeypatch.setattr(automatic, "lock_driver_fraud_scopes", observed)
        monkeypatch.setattr(disbursements, "lock_driver_fraud_scopes", observed)

        async def payout():
            if phase == "claim":
                return await claim_payout_submission_intent(
                    db, intent_id=intent.id, adapter=fake, settings=settings
                )
            async with db() as session:
                result = await automatic.run_automatic_payouts(
                    session, settings=settings, adapter=fake, now=RUN_AT
                )
                await session.commit()
                return result

        async with db() as holder:
            await fraud_disputes.reply_to_dispute(
                holder,
                dispute_id=dispute_id,
                actor_user_id=graph.admin.id,
                reply="Reviewed the other trip",
            )
            holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
            task = asyncio.create_task(payout())
            if phase == "run":
                # The run's scan still sees the committed open dispute, so it
                # skips this driver without waiting (fail closed: paid later).
                result = await asyncio.wait_for(task, timeout=10)
                assert result["line_count"] == 0
                assert not entered.is_set()
                await holder.commit()
                assert fake.calls == []
                return
            await asyncio.wait_for(entered.wait(), timeout=10)
            async with db() as monitor:
                for _ in range(100):
                    blockers = await monitor.scalar(
                        text("SELECT pg_blocking_pids(:pid)"), {"pid": payout_pid}
                    )
                    if holder_pid in blockers:
                        assert not task.done()
                        break
                    await asyncio.sleep(0.01)
                else:
                    raise AssertionError("Payout did not wait for the real reply lock")
            await holder.commit()
        result = await asyncio.wait_for(task, timeout=20)
        assert result.action.value == "submit"
        assert fake.calls == []

    asyncio.run(scenario())


def test_automatic_alert_filters_preserve_manual_resolution_and_exact_totals(db_sessionmaker):
    from conftest import create_test_user

    from app.models.disbursement import PayoutAutomaticAlert
    from app.services.automatic_payouts import (
        list_automatic_payout_alerts,
        resolve_automatic_payout_alert,
    )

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
            await resolve_automatic_payout_alert(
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
                result = await list_automatic_payout_alerts(session, alert_status=state)
                assert {item["id"] for item in result["items"]} == set(expected)
                assert result["total"] == len(expected)
            result = await list_automatic_payout_alerts(
                session, alert_status="open", alert_id=alerts[0].id
            )
            assert result["items"] == [] and result["total"] == 0
            result = await list_automatic_payout_alerts(
                session, alert_status="resolved", alert_id=alerts[0].id, offset=1
            )
            assert result["items"] == [] and result["total"] == 1
            for limit, offset in ((0, 0), (101, 0), (1, -1)):
                with pytest.raises(AppError) as caught:
                    await list_automatic_payout_alerts(
                        session, alert_status="all", limit=limit, offset=offset
                    )
                assert caught.value.code == "PAYOUT_PAGE_INVALID"
            assert alerts[0].resolved_by_user_id == admin.id and alerts[1].resolved_at is None

    asyncio.run(scenario())


# --- the To pay read over preloaded facts (REQ-346 round 3 A13) ------------------


def to_pay_read(db):
    """(each payable entry's To pay reason, the To pay and Pay rows)."""
    from app.services import payout_operations

    async def read():
        async with db() as session:
            payable, _ = await payout_operations._payable_entries(session)
            every = await payout_operations.payable_driver_rows(session, manual=None)
            manual = await payout_operations.payable_driver_rows(session, manual=True)
            return {item.entry.id: item.reason for item in payable}, every, manual

    return asyncio.run(read())


def pay_by_hand(db, graph, entry) -> None:
    """A person pays the entry: its line succeeds, so its account was paid before."""

    async def reserve():
        async with db() as session:
            draft = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, (line,) = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=draft.id,
                ledger_entry_ids=(entry.id,),
                actor_user_id=graph.admin.id,
            )
            await session.commit()
            return line

    line = asyncio.run(reserve())
    execute(
        db,
        update(PayoutBatchLine)
        .where(PayoutBatchLine.id == line.id)
        .values(
            status="succeeded",
            reservation_active=False,
            provider_transfer_reference=f"by-hand-{entry.id}",
        ),
    )
    execute(
        db,
        update(EarningsLedgerEntry).where(EarningsLedgerEntry.id == entry.id).values(status="paid"),
    )


def test_to_pay_read_first_payment_to_an_account_is_to_pay(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "topay-new")
    install_automatic(db)
    entry = entry_for(db, graph.trip.id)
    reasons, every, manual = to_pay_read(db)
    assert reasons == {entry.id: "new_bank_account"}
    [row] = manual
    assert (row["kind"], row["reason"], row["new_bank_account"]) == (
        "to_pay",
        "new_bank_account",
        True,
    )
    assert row["ledger_entry_ids"] == [entry.id] and row["amount"] == entry.amount
    assert every == manual


def test_to_pay_read_a_clean_earning_to_a_paid_account_is_automatic(
    postgis_db_sessionmaker, settings
):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "topay-auto")
    install_automatic(db)
    pay_by_hand(db, graph, entry_for(db, graph.trip.id))
    later = add_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=1))
    drive(db, settings, later, key="topay-auto-2")
    release_all(db)
    entry = entry_for(db, later.id)
    reasons, every, manual = to_pay_read(db)
    assert reasons == {entry.id: None}
    [row] = every
    assert (row["kind"], row["reason"], row["new_bank_account"]) == ("automatic", None, False)
    # Automatic rows are not To pay.
    assert manual == []


def test_to_pay_read_a_flagged_trip_stays_to_pay(postgis_db_sessionmaker, settings):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "topay-flag")
    install_automatic(db)
    add_flag(db, graph)
    entry = entry_for(db, graph.trip.id)
    reasons, _, [row] = to_pay_read(db)
    assert reasons == {entry.id: "flagged"}
    assert (row["kind"], row["reason"]) == ("to_pay", "flagged")


def test_to_pay_read_an_adjusted_trip_stays_to_pay(postgis_db_sessionmaker, settings):
    """A trip with a later adjustment stays To pay; the adjustment itself is
    not weekly pay, and one in another currency is not in naira.
    Each driver row (one per currency) shows its first reason in order."""
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "topay-adj")
    install_automatic(db)
    entry = entry_for(db, graph.trip.id)

    async def adjust(currency):
        async with db() as session:
            row = EarningsLedgerEntry(
                driver_profile_id=entry.driver_profile_id,
                driver_user_id=entry.driver_user_id,
                campaign_id=entry.campaign_id,
                trip_session_id=entry.trip_session_id,
                vehicle_id=entry.vehicle_id,
                entry_type="adjustment",
                status="available",
                amount=Decimal("5.00"),
                currency=currency,
                occurred_at=entry.occurred_at,
                ledger_metadata={},
            )
            session.add(row)
            await session.commit()
            return row.id

    adjustment_id = asyncio.run(adjust("NGN"))
    dollars_id = asyncio.run(adjust("USD"))
    reasons, _, manual = to_pay_read(db)
    assert reasons == {
        entry.id: "adjusted",
        adjustment_id: "not_weekly_pay",
        dollars_id: "not_naira",
    }
    rows = {row["currency"]: row for row in manual}
    assert rows["NGN"]["reason"] == "adjusted"
    assert set(rows["NGN"]["ledger_entry_ids"]) == {entry.id, adjustment_id}
    assert (rows["USD"]["reason"], rows["USD"]["ledger_entry_ids"]) == ("not_naira", [dollars_id])


def test_to_pay_read_an_earning_released_from_an_automatic_payment_stays_to_pay(
    postgis_db_sessionmaker, settings
):
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "topay-released")
    install_automatic(db)
    entry = entry_for(db, graph.trip.id)
    assert run(db, settings)["line_count"] == 1

    async def release():
        async with db() as session:
            control = await session.get(PayoutAutomaticControl, 1)
            control.paused = True
            control.reason = "Synthetic pause"
            control.changed_by_user_id = graph.admin.id
            control.changed_at = RUN_AT
            await session.flush()
            result = await automatic.release_unsent_automatic_payments(
                session, reason="Move to manual", actor_user_id=graph.admin.id
            )
            control.paused = False
            await session.commit()
            return result

    assert asyncio.run(release())["released_count"] == 1
    reasons, _, [row] = to_pay_read(db)
    assert reasons == {entry.id: "released_earlier"}
    assert (row["kind"], row["reason"]) == ("to_pay", "released_earlier")


def test_to_pay_read_a_week_across_campaigns_with_different_amounts_is_to_pay(
    postgis_db_sessionmaker, settings
):
    """The week position is built from the preloaded rows: the first trip (already
    paid by a person) is on one weekly amount and the later trip, on another
    campaign, on a different one, so the later earning stays To pay."""
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "topay-amounts")
    install_automatic(db)
    pay_by_hand(db, graph, entry_for(db, graph.trip.id))
    later = second_campaign_trip(db, settings, graph, started_at=TRIP_START + timedelta(days=2))
    set_frozen_amount(db, later.trip, "90000.00")
    entry = entry_for(db, later.id)
    reasons, _, [row] = to_pay_read(db)
    assert reasons == {entry.id: "weekly_amounts_differ"}
    assert (row["reason"], row["new_bank_account"]) == ("weekly_amounts_differ", False)


def test_a_payee_without_a_checked_account_is_left_to_a_person(
    postgis_db_sessionmaker, settings
) -> None:
    """The run reads the payee's frozen bank authority; a payee with no
    checked account has none, so the earning is excluded as unverified."""
    db = postgis_db_sessionmaker
    graph = clean_graph(db, settings, "auto-noaccount", payee=False)
    install_automatic(db)
    # With no payee at all Pay would refuse it: neither To pay nor Pay lists it.
    assert to_pay_read(db) == ({}, [], [])

    async def payee_only():
        async with db() as session:
            await create_pilot_payee(
                session, driver_profile_id=graph.profile.id, actor_user_id=graph.admin.id
            )
            await session.commit()

    asyncio.run(payee_only())
    entry = entry_for(db, graph.trip.id)
    # Pay would refuse it too, so it is in neither To pay nor the Pay list.
    assert to_pay_read(db) == ({}, [], [])
    result = run(db, settings)
    assert result["line_count"] == 0
    (run_row,) = fetch(db, PayoutAutomaticRun)
    assert run_row.exclusions == {"payee_unverified": {"count": 1, "amount": f"{entry.amount:.2f}"}}
