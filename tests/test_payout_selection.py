import asyncio
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import func, select
from test_mny03a_earnings_release import build_graph
from test_payout_batches import _seed_authority

from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.disbursement import PayoutBatch, PayoutBatchLine
from app.services.disbursements import create_payout_batch_draft, reserve_payout_batch


@pytest.mark.parametrize("fixture_name", ["db_sessionmaker", "postgis_db_sessionmaker"])
def test_draft_identity_and_exact_reservation_recover_lost_responses(request, fixture_name):
    db_sessionmaker = request.getfixturevalue(fixture_name)
    graph = build_graph(db_sessionmaker, f"selection-{uuid4().hex[:8]}")

    async def exercise():
        request_id = uuid4()
        async with db_sessionmaker() as session:
            entry = await _seed_authority(session, graph, amount="100.07")
            batch = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
                request_id=request_id,
            )
            await session.commit()
            entry_id = entry.id
            assert batch.id == request_id
        async with db_sessionmaker() as session:
            replay = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="ngn",
                actor_user_id=graph.admin.id,
                request_id=request_id,
            )
            assert replay.id == request_id
            _, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=request_id,
                ledger_entry_ids=(entry_id,),
                actor_user_id=graph.admin.id,
            )
            line_id = lines[0].id
            await session.commit()
        async with db_sessionmaker() as session:
            batch, replay_lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=request_id,
                ledger_entry_ids=(entry_id,),
                actor_user_id=graph.admin.id,
            )
            assert replay_lines[0].id == line_id
            assert batch.total_amount == Decimal("100.07")
            assert (
                await session.scalar(
                    select(func.count(PayoutBatchLine.id)).where(
                        PayoutBatchLine.batch_id == request_id
                    )
                )
                == 1
            )
            for action in ("created", "reserved"):
                assert (
                    await session.scalar(
                        select(func.count(AuditEvent.id)).where(
                            AuditEvent.entity_id == str(request_id),
                            AuditEvent.action == f"admin.payout_batch.{action}",
                        )
                    )
                    == 1
                )
            with pytest.raises(AppError):
                await create_payout_batch_draft(
                    session,
                    reason="Focused staff payout action",
                    currency="USD",
                    actor_user_id=graph.admin.id,
                    request_id=request_id,
                )
            with pytest.raises(AppError):
                await reserve_payout_batch(
                    session,
                    reason="Focused staff payout action",
                    batch_id=request_id,
                    ledger_entry_ids=(uuid4(),),
                    actor_user_id=graph.admin.id,
                )
            assert (
                await session.scalar(select(PayoutBatch.id).where(PayoutBatch.id == request_id))
                == request_id
            )

    asyncio.run(exercise())


@pytest.mark.parametrize("fixture_name", ["db_sessionmaker", "postgis_db_sessionmaker"])
def test_payable_rows_are_net_paged_and_do_not_decrypt_or_write(request, fixture_name):
    from app.models.payout import EarningsLedgerEntry
    from app.services.payout_operations import eligible_driver_rows

    sessions = request.getfixturevalue(fixture_name)
    graph = build_graph(sessions, f"selection-view-{uuid4().hex[:8]}")

    async def exercise():
        async with sessions() as session:
            credit = await _seed_authority(session, graph, amount="100.07")

            def entry(amount, currency, kind="adjustment"):
                return EarningsLedgerEntry(
                    driver_profile_id=graph.profile.id,
                    driver_user_id=graph.driver.id,
                    campaign_id=graph.campaign.id,
                    trip_session_id=graph.trip.id,
                    vehicle_id=graph.vehicle.id,
                    entry_type=kind,
                    status="available",
                    amount=Decimal(amount),
                    currency=currency,
                    occurred_at=graph.trip.ended_at,
                    ledger_metadata={"lagos_day": "2026-08-21"},
                )

            session.add(entry("0.03", "USD"))
            session.add(entry("20.02", "NGN", "reversal"))
            await session.commit()
            before = await session.scalar(select(func.count(AuditEvent.id)))
            page = await eligible_driver_rows(session, manual=False, limit=100)
            [row] = [
                row
                for row in page["items"]
                if row["driver_profile_id"] == graph.profile.id and row["currency"] == "NGN"
            ]
            assert row["driver_name"] == graph.driver.full_name
            assert row["ledger_entry_ids"] == [credit.id]
            assert row["amount"] == Decimal("80.05")
            assert "account_number" not in repr(page)
            assert "0123456789" not in repr(page)
            assert await session.scalar(select(func.count(AuditEvent.id))) == before
            assert (await eligible_driver_rows(session, manual=False, offset=100))["items"] == []
            assert (await eligible_driver_rows(session, manual=False, search="%"))["total"] == 0
            named = await eligible_driver_rows(session, manual=False, search=graph.driver.full_name)
            assert any(item["ledger_entry_ids"] == [credit.id] for item in named["items"])
            assert credit.status == "available"
            assert credit.amount == Decimal("100.07")

    asyncio.run(exercise())


def test_concurrent_draft_retry_has_one_durable_winner(postgis_db_sessionmaker):
    sessions = postgis_db_sessionmaker
    graph = build_graph(sessions, f"draft-race-{uuid4().hex[:8]}")
    request_id = uuid4()

    async def exercise():
        async def create():
            async with sessions() as session:
                batch = await create_payout_batch_draft(
                    session,
                    reason="Focused staff payout action",
                    currency="NGN",
                    actor_user_id=graph.admin.id,
                    request_id=request_id,
                )
                await session.commit()
                return batch.id

        assert await asyncio.gather(create(), create()) == [request_id, request_id]
        async with sessions() as session:
            assert await session.scalar(select(func.count(PayoutBatch.id))) == 1
            assert (
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "admin.payout_batch.created"
                    )
                )
                == 1
            )

    asyncio.run(exercise())


@pytest.mark.parametrize("fixture_name", ["db_sessionmaker", "postgis_db_sessionmaker"])
def test_payment_lines_read_sending_without_internal_states(request, fixture_name):
    from test_payout_reconciliation import _admins

    from app.adapters.disbursement import FakeDisbursementAdapter
    from app.models.disbursement import PayoutSubmissionIntent
    from app.services.disbursements import approve_payout_batch, submit_payout_batch
    from app.services.payout_operations import payout_line_rows

    sessions = request.getfixturevalue(fixture_name)
    graph = build_graph(sessions, f"batch-view-{uuid4().hex[:8]}")
    checker, _ = _admins(sessions, "batch-view")

    async def exercise():
        async with sessions() as session:
            entries = [
                await _seed_authority(session, graph, amount="0.10"),
                await _seed_authority(session, graph, amount="0.20"),
            ]
            batch = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            _, lines = await reserve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=batch.id,
                ledger_entry_ids=tuple(entry.id for entry in entries),
                actor_user_id=graph.admin.id,
            )
            await approve_payout_batch(
                session,
                reason="Focused staff payout action",
                batch_id=batch.id,
                actor_user_id=checker.id,
            )
            await submit_payout_batch(
                session,
                batch_id=batch.id,
                actor_user_id=graph.admin.id,
                adapter=FakeDisbursementAdapter(),
            )
            sending = await payout_line_rows(session, state="sending")
            assert sending["total"] == 2
            assert {row["amount"] for row in sending["items"]} == {
                Decimal("0.10"),
                Decimal("0.20"),
            }
            assert {row["status"] for row in sending["items"]} == {"sending"}
            assert {row["by_name"] for row in sending["items"]} == {checker.full_name}
            assert all(row["sent_at"] is not None for row in sending["items"])
            assert (await payout_line_rows(session, state="paid"))["total"] == 0
            assert (await payout_line_rows(session, state="failed"))["total"] == 0
            intent = await session.scalar(
                select(PayoutSubmissionIntent).where(
                    PayoutSubmissionIntent.payout_batch_line_id == lines[0].id
                )
            )
            # Query-only is an allowed persisted unknown state, never failure or cash.
            from sqlalchemy import update

            await session.execute(
                update(PayoutSubmissionIntent)
                .where(PayoutSubmissionIntent.id == intent.id)
                .values(state="query_only")
            )
            changed = await payout_line_rows(session, state="sending", limit=1)
            assert changed["total"] == 2
            assert len(changed["items"]) == 1
            assert "query_only" not in repr(changed)
            assert "provider_unknown" not in repr(changed)
            assert all(entry.status == "available" for entry in entries)
            assert (await payout_line_rows(session, state="sending", offset=5))["items"] == []
            with pytest.raises(AppError):
                await payout_line_rows(session, state="draft")
            with pytest.raises(AppError):
                await payout_line_rows(session, state="sending", limit=101)

    asyncio.run(exercise())


@pytest.mark.parametrize("fixture_name", ["db_sessionmaker", "postgis_db_sessionmaker"])
def test_approval_bank_reveal_refuses_stale_version_before_decryption(request, fixture_name):
    db_sessionmaker = request.getfixturevalue(fixture_name)
    from app.adapters.crypto import EnvelopeCryptoProvider
    from app.models.payee import Payee, PayeeBankAccountVersion
    from app.services.payees import (
        VerifiedBankAccountDetails,
        add_verified_bank_account_version,
        read_verified_bank_account,
    )

    graph = build_graph(db_sessionmaker, f"bank-current-{uuid4().hex[:8]}")
    crypto = EnvelopeCryptoProvider(keys={1: b"e" * 32}, active_key_version=1)

    async def exercise():
        async with db_sessionmaker() as session:
            await _seed_authority(session, graph)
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
            with pytest.raises(AppError) as error:
                await read_verified_bank_account(
                    session,
                    bank_account_version_id=old.id,
                    actor_user_id=graph.admin.id,
                    crypto=crypto,
                    purpose="person_payee_approval",
                )
            assert error.value.code == "BANK_ACCOUNT_VERSION_STALE"
            current = await read_verified_bank_account(
                session,
                bank_account_version_id=latest.id,
                actor_user_id=graph.admin.id,
                crypto=crypto,
                purpose="person_payee_approval",
            )
            assert current.account_number == "9876543210"
            historical = await read_verified_bank_account(
                session,
                bank_account_version_id=old.id,
                actor_user_id=graph.admin.id,
                crypto=crypto,
                purpose="payout_reconciliation",
            )
            assert historical.account_number == "0123456789"

    asyncio.run(exercise())


def test_selection_and_reservation_deny_stale_assessment(db_sessionmaker):
    from app.models.fraud_assessment import FraudAssessment
    from app.services.payout_operations import payable_driver_rows

    graph = build_graph(db_sessionmaker, f"stale-select-{uuid4().hex[:8]}")

    async def exercise():
        async with db_sessionmaker() as session:
            entry = await _seed_authority(session, graph)
            batch = await create_payout_batch_draft(
                session,
                reason="Focused staff payout action",
                currency="NGN",
                actor_user_id=graph.admin.id,
            )
            assessment = await session.scalar(
                select(FraudAssessment).where(FraudAssessment.trip_session_id == graph.trip.id)
            )
            assessment.inputs_fingerprint = "0" * 64
            await session.flush()
            assert await payable_driver_rows(session, manual=None) == []
            with pytest.raises(AppError) as error:
                await reserve_payout_batch(
                    session,
                    reason="Focused staff payout action",
                    batch_id=batch.id,
                    ledger_entry_ids=(entry.id,),
                    actor_user_id=graph.admin.id,
                )
            assert error.value.code == "PAYOUT_ASSESSMENT_NOT_CURRENT"
            assert await session.scalar(select(func.count(PayoutBatchLine.id))) == 0

    asyncio.run(exercise())


def test_a_driver_row_carries_at_most_the_pay_limit_oldest_first(db_sessionmaker, monkeypatch):
    """Money review fix 2: one Pay takes at most PAY_ENTRY_LIMIT entries (the
    request schema says so) and a driver row never carries more; the oldest
    go first and the rest form the row after that pay."""
    from datetime import timedelta

    import pydantic

    from app.models.payout import EarningsLedgerEntry
    from app.schemas.disbursements import PAY_ENTRY_LIMIT, PayoutPay
    from app.services import payout_operations

    assert PAY_ENTRY_LIMIT == 200
    body = {"request_id": str(uuid4()), "expected_total": "1.00", "currency": "NGN"}
    PayoutPay(**body, ledger_entry_ids=[uuid4() for _ in range(PAY_ENTRY_LIMIT)])
    with pytest.raises(pydantic.ValidationError):
        PayoutPay(**body, ledger_entry_ids=[uuid4() for _ in range(PAY_ENTRY_LIMIT + 1)])

    graph = build_graph(db_sessionmaker, f"pay-limit-{uuid4().hex[:8]}")
    monkeypatch.setattr(payout_operations, "PAY_ENTRY_LIMIT", 2)

    async def exercise():
        async with db_sessionmaker() as session:
            first = await _seed_authority(session, graph, amount="10.00")
            first.occurred_at = graph.trip.ended_at - timedelta(minutes=3)
            later = []
            for minutes in (2, 1):
                entry = EarningsLedgerEntry(
                    driver_profile_id=graph.profile.id,
                    driver_user_id=graph.driver.id,
                    campaign_id=graph.campaign.id,
                    trip_session_id=graph.trip.id,
                    vehicle_id=graph.vehicle.id,
                    entry_type="adjustment",
                    status="available",
                    amount=Decimal("10.00"),
                    currency="NGN",
                    occurred_at=graph.trip.ended_at - timedelta(minutes=minutes),
                    ledger_metadata={"lagos_day": "2026-08-21"},
                )
                session.add(entry)
                later.append(entry)
            await session.commit()
            rows = await payout_operations.payable_driver_rows(session, manual=None)
            [row] = [item for item in rows if item["driver_profile_id"] == graph.profile.id]
            assert set(row["ledger_entry_ids"]) == {first.id, later[0].id}
            assert row["amount"] == Decimal("20.00")

    asyncio.run(exercise())


def test_the_to_pay_read_runs_a_constant_number_of_queries(db_sessionmaker):
    """Item 12: the To pay read (badge count, eligible list) loads its facts in
    batches, so its query count does not grow with entries or drivers."""
    from datetime import timedelta

    from sqlalchemy import event

    from app.models.payout import EarningsLedgerEntry
    from app.services.payout_operations import payable_driver_rows

    tag = uuid4().hex[:8]
    graphs = [build_graph(db_sessionmaker, f"bound-{tag}-{index}") for index in range(4)]

    async def seed(graph):
        async with db_sessionmaker() as session:
            await _seed_authority(session, graph, amount="10.00")
            for minutes in range(1, 8):
                session.add(
                    EarningsLedgerEntry(
                        driver_profile_id=graph.profile.id,
                        driver_user_id=graph.driver.id,
                        campaign_id=graph.campaign.id,
                        trip_session_id=graph.trip.id,
                        vehicle_id=graph.vehicle.id,
                        entry_type="adjustment",
                        status="available",
                        amount=Decimal("1.00"),
                        currency="NGN",
                        occurred_at=graph.trip.ended_at - timedelta(minutes=minutes),
                        ledger_metadata={"lagos_day": "2026-08-21"},
                    )
                )
            await session.commit()

    async def measure():
        async with db_sessionmaker() as session:
            engine = session.bind.sync_engine
            statements: list[str] = []

            def count(conn, cursor, statement, *args):
                statements.append(statement)

            event.listen(engine, "before_cursor_execute", count)
            try:
                rows = await payable_driver_rows(session, manual=None)
                manual = await payable_driver_rows(session, manual=True)
            finally:
                event.remove(engine, "before_cursor_execute", count)
            ours = {graph.profile.id for graph in graphs}
            entries = sum(
                len(row["ledger_entry_ids"]) for row in rows if row["driver_profile_id"] in ours
            )
            return len(statements), entries, len(manual)

    async def exercise():
        for graph in graphs[:2]:
            await seed(graph)
        small, small_entries, _ = await measure()
        for graph in graphs[2:]:
            await seed(graph)
        large, large_entries, _ = await measure()
        assert (small_entries, large_entries) == (16, 32)
        assert large == small
        assert large <= 60

    asyncio.run(exercise())


def test_a_capped_row_quotes_what_pay_sends_for_exactly_its_entries(db_sessionmaker, monkeypatch):
    """Money re-check correction A: the row is chosen first (oldest, up to the
    limit) and its amount is worked out for exactly those entries in Pay's
    order. Here the trip has ₦90 left across an older ₦100 credit and a newer
    ₦50 adjustment that sorts first by id; the limit keeps only the credit,
    and a ₦30 recovery debt comes off: the row says ₦60 and Pay sends ₦60."""
    from datetime import timedelta
    from uuid import UUID

    from test_payout_recoveries import seed_debt

    from app.adapters.disbursement import FakeDisbursementAdapter
    from app.models.payout import EarningsLedgerEntry
    from app.services import payout_operations
    from app.services.disbursements import pay_driver_entries

    graph = build_graph(db_sessionmaker, f"capped-row-{uuid4().hex[:8]}")
    monkeypatch.setattr(payout_operations, "PAY_ENTRY_LIMIT", 1)

    async def seed():
        async with db_sessionmaker() as session:
            credit, _ = await seed_debt(session, graph, payable="100.00", deduction="30.00")
            common = {
                "driver_profile_id": graph.profile.id,
                "driver_user_id": graph.driver.id,
                "campaign_id": graph.campaign.id,
                "trip_session_id": graph.trip.id,
                "vehicle_id": graph.vehicle.id,
                "status": "available",
                "currency": "NGN",
                "occurred_at": credit.occurred_at + timedelta(minutes=1),
                "ledger_metadata": {"lagos_day": "2026-08-21", "source_entry_id": str(credit.id)},
            }
            # Sorts before the credit by id, though it is newer.
            session.add(
                EarningsLedgerEntry(
                    id=UUID(f"00000000-0000-4000-8000-{uuid4().hex[:12]}"),
                    entry_type="adjustment",
                    amount=Decimal("50.00"),
                    **common,
                )
            )
            session.add(
                EarningsLedgerEntry(entry_type="reversal", amount=Decimal("60.00"), **common)
            )
            await session.commit()
            return credit.id

    credit_id = asyncio.run(seed())

    async def row():
        async with db_sessionmaker() as session:
            rows = await payout_operations.payable_driver_rows(session, manual=None)
            [mine] = [item for item in rows if item["driver_profile_id"] == graph.profile.id]
            return mine

    mine = asyncio.run(row())
    assert mine["ledger_entry_ids"] == [credit_id]
    assert mine["amount"] == Decimal("60.00")

    async def pay():
        async with db_sessionmaker() as session:
            result = await pay_driver_entries(
                session,
                request_id=uuid4(),
                ledger_entry_ids=tuple(mine["ledger_entry_ids"]),
                expected_total=mine["amount"],
                currency="NGN",
                actor_user_id=graph.admin.id,
                adapter=FakeDisbursementAdapter(),
            )
            await session.commit()
            return result

    async def pay_twice_listed():
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as refused:
                await pay_driver_entries(
                    session,
                    request_id=uuid4(),
                    ledger_entry_ids=(credit_id, credit_id),
                    expected_total=Decimal("120.00"),
                    currency="NGN",
                    actor_user_id=graph.admin.id,
                    adapter=FakeDisbursementAdapter(),
                )
            return refused.value.code

    # The same entry twice is refused before anything is saved.
    assert asyncio.run(pay_twice_listed()) == "PAYOUT_BATCH_ENTRIES_INVALID"
    paid = asyncio.run(pay())
    assert (paid["queued"], paid["total_amount"]) == (True, Decimal("60.00"))


def test_payment_lines_filter_by_month_driver_name_and_stuck(db_sessionmaker):
    """Paid this month and last month by the confirmation time, a sending
    payment is stuck only an hour after Pay, and the driver filter and name
    search narrow the list (wildcards are literal)."""
    from datetime import UTC, datetime, timedelta

    from test_payout_reconciliation import _admins, _submitted_batch
    from test_r22_conservation_postgresql import NOW, _poll

    from app.adapters.disbursement import FakeDisbursementAdapter
    from app.services.payout_operations import payout_line_rows
    from app.services.payouts.common import lagos_day_for

    graph = build_graph(db_sessionmaker, f"lines-filter-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db_sessionmaker, "lines-filter")
    adapter = FakeDisbursementAdapter()

    async def ids(session, **filters):
        return [row["id"] for row in (await payout_line_rows(session, **filters))["items"]]

    async def exercise():
        async with db_sessionmaker() as session:
            batch, lines, _ = await _submitted_batch(
                session, graph, checker, adapter, line_count=2, amount="10.00"
            )
            paid, sending = lines
            await _poll(
                session,
                adapter=adapter,
                line=paid,
                reconciler_id=reconciler.id,
                outcome="succeeded",
                event=f"lines-filter-{uuid4().hex}",
                occurred_at=NOW,
            )
            await session.commit()
            await session.refresh(paid)
            assert paid.status == "succeeded" and paid.reconciled_at is not None
            confirmed = paid.reconciled_at
            day = lagos_day_for(confirmed)
            next_month = (day.replace(day=28) + timedelta(days=4)).replace(day=1)
            later = datetime(next_month.year, next_month.month, 2, 12, tzinfo=UTC)
            assert await ids(session, state="paid", month="this", now=confirmed) == [paid.id]
            assert await ids(session, state="paid", month="last", now=later) == [paid.id]
            assert await ids(session, state="paid", month="last", now=confirmed) == []

            assert batch.approved_at is not None
            assert await ids(
                session, state="stuck", now=batch.approved_at + timedelta(hours=2)
            ) == [sending.id]
            assert await ids(session, state="stuck", now=batch.approved_at) == []

            assert await ids(session, state="sending", driver_profile_id=graph.profile.id) == [
                sending.id
            ]
            assert await ids(session, state="sending", driver_profile_id=uuid4()) == []
            first_name = graph.driver.full_name.split()[0]
            assert await ids(session, state="sending", search=first_name.lower()) == [sending.id]
            assert await ids(session, state="sending", search="%_") == []

    asyncio.run(exercise())


def test_an_entry_whose_trip_has_nothing_left_to_pay_is_not_listed(db_sessionmaker):
    """A later reversal takes the trip's whole payable amount: Pay would send
    nothing for the entry, so it is in neither To pay nor the Pay list."""
    from app.models.payout import EarningsLedgerEntry
    from app.services.payout_operations import payable_driver_rows

    graph = build_graph(db_sessionmaker, f"nothing-left-{uuid4().hex[:8]}")

    async def exercise():
        async with db_sessionmaker() as session:
            entry = await _seed_authority(session, graph, amount="10.00")

            async def mine():
                rows = await payable_driver_rows(session, manual=None)
                return [row for row in rows if row["driver_profile_id"] == graph.profile.id]

            [row] = await mine()
            assert row["ledger_entry_ids"] == [entry.id]
            session.add(
                EarningsLedgerEntry(
                    driver_profile_id=graph.profile.id,
                    driver_user_id=graph.driver.id,
                    campaign_id=graph.campaign.id,
                    trip_session_id=graph.trip.id,
                    vehicle_id=graph.vehicle.id,
                    entry_type="reversal",
                    status="available",
                    amount=Decimal("10.00"),
                    currency="NGN",
                    occurred_at=entry.occurred_at,
                    ledger_metadata={"source_entry_id": str(entry.id)},
                )
            )
            await session.flush()
            assert await mine() == []

    asyncio.run(exercise())
