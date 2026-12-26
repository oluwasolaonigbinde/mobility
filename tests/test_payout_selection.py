"""The To pay rows and the payment lists: exact, paged, read-only and cheap."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from database_guards import guards_lifted
from payout_fixtures import (
    _copy,
    fetch,
    in_session,
    lines,
    provider_says,
    seed_debt,
    seed_released_pay,
    sent_payment,
)
from sqlalchemy import event, func, select, update
from test_mny03a_earnings_release import build_graph

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.disbursement import FakeDisbursementAdapter
from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.disbursement import PayoutBatch, PayoutBatchLine, PayoutSubmissionIntent
from app.models.fraud_assessment import FraudAssessment
from app.models.payee import Payee, PayeeBankAccountVersion
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_verified_bank_account_version,
    read_verified_bank_account,
)
from app.services.payout_operations import (
    eligible_driver_rows,
    payable_driver_rows,
    payout_line_rows,
)
from app.services.payouts.common import lagos_day_for


def new_graph(db, tag):
    return build_graph(db, f"{tag}-{uuid4().hex[:8]}")


def test_payable_rows_are_net_paged_and_do_not_decrypt_or_write(db_sessionmaker) -> None:
    graph = new_graph(db_sessionmaker, "view")

    async def exercise(session):
        credit = await seed_released_pay(session, graph, amount="100.07")
        session.add(_copy(credit, currency="USD", amount=Decimal("0.03")))
        session.add(
            _copy(
                credit,
                entry_type="reversal",
                amount=Decimal("20.02"),
                ledger_metadata={"source_entry_id": str(credit.id)},
            )
        )
        await session.flush()
        before = await session.scalar(select(func.count(AuditEvent.id)))
        page = await eligible_driver_rows(session, manual=False, limit=100)
        assert {row["currency"]: row["amount"] for row in page["items"]} == {
            "NGN": Decimal("80.05"),
            "USD": Decimal("0.03"),
        }
        assert {row["driver_name"] for row in page["items"]} == {graph.driver.full_name}
        assert "account_number" not in repr(page) and "0123456789" not in repr(page)
        assert await session.scalar(select(func.count(AuditEvent.id))) == before
        assert (await eligible_driver_rows(session, manual=False, offset=100))["items"] == []
        assert (await eligible_driver_rows(session, manual=False, search="%"))["total"] == 0
        named = await eligible_driver_rows(session, manual=False, search=graph.driver.full_name)
        assert named["total"] == 2
        assert (credit.status, credit.amount) == ("available", Decimal("100.07"))

    in_session(db_sessionmaker, exercise)


def test_pay_owed_back_shows_the_net_amount_pay_will_send(db_sessionmaker) -> None:
    graph = new_graph(db_sessionmaker, "net")

    async def exercise(session):
        await seed_debt(session, graph, payable="100.07", deduction="25.03")
        return await payable_driver_rows(session, manual=False)

    [row] = in_session(db_sessionmaker, exercise)
    assert row["amount"] == Decimal("75.04")


@pytest.mark.parametrize("cause", ["check_out_of_date", "nothing_left"])
def test_pay_that_cannot_be_sent_is_on_no_list(db_sessionmaker, cause) -> None:
    graph = new_graph(db_sessionmaker, "none")

    async def exercise(session):
        entry = await seed_released_pay(session, graph)
        assert len(await payable_driver_rows(session, manual=False)) == 1
        if cause == "nothing_left":
            session.add(_copy(entry, entry_type="reversal"))
            await session.flush()
        else:
            await session.execute(update(FraudAssessment).values(inputs_fingerprint="0" * 64))
        assert await payable_driver_rows(session, manual=False) == []

    in_session(db_sessionmaker, exercise)


def test_the_to_pay_read_runs_a_constant_number_of_queries(db_sessionmaker) -> None:
    """Item 12: the To pay read (badge count, eligible list) loads its facts in
    batches, so its query count does not grow with entries or drivers."""
    db = db_sessionmaker

    def add_drivers():
        graphs = [new_graph(db, "bound") for _ in range(2)]

        async def seed(session):
            for graph in graphs:
                first = await seed_released_pay(session, graph, amount="10.00")
                session.add_all([_copy(first, amount=Decimal("1.00")) for _ in range(7)])

        in_session(db, seed)

    async def measure(session):
        statements = []

        def count(*args):
            statements.append(args[2])

        engine = session.bind.sync_engine
        event.listen(engine, "before_cursor_execute", count)
        try:
            rows = await payable_driver_rows(session, manual=False)
            await payable_driver_rows(session)
        finally:
            event.remove(engine, "before_cursor_execute", count)
        return len(statements), [row["amount"] for row in rows]

    add_drivers()
    small, amounts = in_session(db, measure)
    assert amounts == [Decimal("17.00")] * 2
    add_drivers()
    large, amounts = in_session(db, measure)
    assert amounts == [Decimal("17.00")] * 4
    assert large == small <= 60


def test_payment_lines_read_sending_without_internal_states(db_sessionmaker) -> None:
    db = db_sessionmaker
    graphs = [new_graph(db, "sending") for _ in range(2)]

    async def exercise(session):
        for graph in graphs:
            await sent_payment(session, graph, FakeDisbursementAdapter())
        # Query-only is an allowed stored unknown state, never failure or cash.
        async with guards_lifted(session, PayoutSubmissionIntent):
            await session.execute(
                update(PayoutSubmissionIntent).values(
                    state="query_only", provider_transfer_reference=None, resolved_at=None
                )
            )
        sending = await payout_line_rows(session, state="sending")
        assert sending["total"] == 2
        assert {row["status"] for row in sending["items"]} == {"sending"}
        assert {row["by_name"] for row in sending["items"]} == {
            graph.admin.full_name for graph in graphs
        }
        assert all(row["sent_at"] is not None for row in sending["items"])
        assert "query_only" not in repr(sending) and "provider_unknown" not in repr(sending)
        assert len((await payout_line_rows(session, state="sending", limit=1))["items"]) == 1
        assert (await payout_line_rows(session, state="sending", offset=5))["items"] == []
        for state in ("paid", "failed"):
            assert (await payout_line_rows(session, state=state))["total"] == 0
        with pytest.raises(AppError):
            await payout_line_rows(session, state="draft")
        with pytest.raises(AppError):
            await payout_line_rows(session, state="sending", limit=101)

    in_session(db, exercise)


def test_payment_lines_filter_by_month_driver_name_and_stuck(db_sessionmaker) -> None:
    """Paid this month and last month by the confirmation time, a sending
    payment is stuck only an hour after Pay, and the driver filter and name
    search narrow the list (wildcards are literal)."""
    db = db_sessionmaker
    fake = FakeDisbursementAdapter()
    first, second = new_graph(db, "paid"), new_graph(db, "waiting")

    async def seed(session):
        return [(await sent_payment(session, graph, fake))[1].id for graph in (first, second)]

    paid, sending = in_session(db, seed)
    provider_says(db, fake, paid, "succeeded")

    def ids(**filters):
        page = in_session(db, lambda s: payout_line_rows(s, **filters))
        return [row["id"] for row in page["items"]]

    [line] = fetch(db, PayoutBatchLine, PayoutBatchLine.id == paid)
    confirmed = line.reconciled_at
    next_month = (lagos_day_for(confirmed).replace(day=28) + timedelta(days=4)).replace(day=2)
    later = datetime(next_month.year, next_month.month, 2, 12, tzinfo=UTC)
    assert ids(state="paid", month="this", now=confirmed) == [paid]
    assert ids(state="paid", month="last", now=later) == [paid]
    assert ids(state="paid", month="last", now=confirmed) == []

    [batch] = fetch(db, PayoutBatch, PayoutBatch.id == lines(db)[1].batch_id)
    assert ids(state="stuck", now=batch.approved_at + timedelta(hours=2)) == [sending]
    assert ids(state="stuck", now=batch.approved_at) == []

    assert ids(state="sending", driver_profile_id=second.profile.id) == [sending]
    assert ids(state="sending", driver_profile_id=first.profile.id) == []
    assert ids(state="sending", search=second.driver.full_name.split()[0].lower()) == [sending]
    assert ids(state="sending", search="%_") == []


def test_approval_bank_reveal_refuses_stale_version_before_decryption(db_sessionmaker) -> None:
    graph = new_graph(db_sessionmaker, "bank")
    crypto = EnvelopeCryptoProvider(keys={1: b"e" * 32}, active_key_version=1)

    async def exercise(session):
        await seed_released_pay(session, graph)
        payee = await session.scalar(select(Payee).where(Payee.subject_id == graph.profile.id))
        old = await session.scalar(select(PayeeBankAccountVersion))
        latest = await add_verified_bank_account_version(
            session,
            payee_id=payee.id,
            details=VerifiedBankAccountDetails(
                account_name="Ada Batch", account_number="9876543210", bank_code="058"
            ),
            verification_reference=f"current-{uuid4()}",
            actor_user_id=graph.admin.id,
            crypto=crypto,
        )

        async def read(version, purpose):
            account = await read_verified_bank_account(
                session,
                bank_account_version_id=version.id,
                actor_user_id=graph.admin.id,
                crypto=crypto,
                purpose=purpose,
            )
            return account.account_number

        with pytest.raises(AppError) as error:
            await read(old, "person_payee_approval")
        assert error.value.code == "BANK_ACCOUNT_VERSION_STALE"
        assert await read(latest, "person_payee_approval") == "9876543210"
        assert await read(old, "payout_reconciliation") == "0123456789"

    in_session(db_sessionmaker, exercise)
