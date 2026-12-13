"""REQ-388: a payment for which no send was ever attempted goes back to To pay
when its trip is flagged (P-c, D204); the other payments of its Pay are still
sent. A payment ever attempted keeps its frozen account and reference and
resolves the existing way."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import func, select, update
from test_mny03a_earnings_release import NOW as GRAPH_NOW
from test_mny03a_earnings_release import build_graph, create_flag, seed_assessment_authority
from test_payout_reconciliation import _admins, _submitted_batch
from test_r21_final_authorization_postgresql import _prepare_cross_trip_batch
from test_r22_conservation_postgresql import NOW, _poll

from app.adapters.disbursement import (
    FakeDisbursementAdapter,
    ProviderLookup,
    ProviderLookupStatus,
)
from app.core.errors import AppError
from app.jobs.disbursements import sweep_disbursement_intents
from app.models.audit import AuditEvent
from app.models.disbursement import (
    PayoutBatchLine,
    PayoutSubmissionAttempt,
    PayoutSubmissionIntent,
)
from app.models.payout import EarningsLedgerEntry
from app.models.trip_analytics import FraudFlag
from app.services.disbursements import (
    claim_payout_submission_intent,
    process_payout_submission_intent,
    retry_failed_payout_line,
)
from app.services.payout_adjustments import record_negative_adjustment
from app.services.payout_operations import payout_line_rows


class LostAnswers(FakeDisbursementAdapter):
    """The provider takes the transfer but its answer is lost for the named lines."""

    def __init__(self) -> None:
        super().__init__()
        self.lose_answer_for: set[str] = set()

    async def submit_batch(self, *, batch_id, instructions):
        receipt = await super().submit_batch(batch_id=batch_id, instructions=instructions)
        if {item.line_id for item in instructions} & self.lose_answer_for:
            raise TimeoutError("provider accepted the transfer but the response was lost")
        return receipt


async def _by_trip(sessionmaker, intent_ids, graphs):
    """{graph index: (intent id, line id, ledger entry id, idempotency key)}."""
    found = {}
    async with sessionmaker() as session:
        for intent_id in intent_ids:
            intent = await session.get(PayoutSubmissionIntent, intent_id)
            line = await session.get(PayoutBatchLine, intent.payout_batch_line_id)
            entry = await session.get(EarningsLedgerEntry, line.ledger_entry_id)
            index = next(i for i, g in enumerate(graphs) if g.trip.id == entry.trip_session_id)
            found[index] = (intent.id, line.id, entry.id, intent.idempotency_key)
    return found


async def _state(sessionmaker, intent_id):
    async with sessionmaker() as session:
        intent = await session.get(PayoutSubmissionIntent, intent_id)
        line = await session.get(PayoutBatchLine, intent.payout_batch_line_id)
        entry = await session.get(EarningsLedgerEntry, line.ledger_entry_id)
        attempts = await session.scalar(
            select(func.count(PayoutSubmissionAttempt.id)).where(
                PayoutSubmissionAttempt.intent_id == intent_id
            )
        )
        return intent.state, line.status, line.reservation_active, entry.status, attempts


async def _flag(sessionmaker, graph):
    """An open review flag on the graph's trip (as `create_flag`, inside a running loop)."""
    async with sessionmaker() as session:
        session.add(
            FraudFlag(
                trip_session_id=graph.trip.id,
                trip_analytics_id=graph.analytics.id,
                assignment_id=graph.assignment.id,
                campaign_id=graph.campaign.id,
                driver_profile_id=graph.profile.id,
                vehicle_id=graph.vehicle.id,
                flag_type="impossible_speed",
                severity="high",
                status="open",
                description="Synthetic review evidence.",
                evidence={"test": True},
                detected_at=GRAPH_NOW,
            )
        )
        await session.commit()


async def _audit(sessionmaker, action):
    async with sessionmaker() as session:
        return list(await session.scalars(select(AuditEvent).where(AuditEvent.action == action)))


def _two_driver_pay(db, settings, tag):
    graphs = tuple(build_graph(db, f"{tag}-{index}-{uuid4().hex[:6]}") for index in range(2))
    for graph in graphs:
        seed_assessment_authority(db, graph, settings)
    return graphs


def test_a_flagged_never_attempted_payment_goes_back_and_the_rest_is_sent(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graphs = _two_driver_pay(db, settings, "req388-flag")
    adapter = FakeDisbursementAdapter()
    ctx = {"sessionmaker": db, "disbursement_adapter": adapter, "settings": settings}

    async def exercise():
        _, intent_ids = await _prepare_cross_trip_batch(db, graphs, adapter)
        ids = await _by_trip(db, intent_ids, graphs)
        await _flag(db, graphs[0])
        first = await sweep_disbursement_intents(ctx)
        second = await sweep_disbursement_intents(ctx)
        return (
            ids,
            first,
            second,
            await _state(db, ids[0][0]),
            await _state(db, ids[1][0]),
            await _audit(db, "worker.payout_submission.cancelled"),
            await _audit(db, "worker.payout_submission.failed"),
        )

    ids, first, second, held, clean, cancelled, failed = asyncio.run(exercise())
    assert first == {"selected": 2, "processed": 2, "failed": 0}
    assert second == {"selected": 0, "processed": 0, "failed": 0}
    assert [item[1][0].line_id for item in adapter.calls] == [str(ids[1][1])]
    assert held == ("cancelled", "void", False, "available", 0)
    assert clean[:3] == ("resolved", "submitted", True)
    [row] = cancelled
    assert row.event_metadata["reason"] == "trip_held"
    assert row.event_metadata["line_ids"] == [str(ids[0][1])]
    assert failed == []


def test_an_attempted_payment_then_flagged_is_kept_and_holds_back_nobody(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graphs = _two_driver_pay(db, settings, "req388-attempted")
    adapter = LostAnswers()
    ctx = {"sessionmaker": db, "disbursement_adapter": adapter, "settings": settings}

    async def exercise():
        _, intent_ids = await _prepare_cross_trip_batch(db, graphs, adapter)
        ids = await _by_trip(db, intent_ids, graphs)
        adapter.lose_answer_for = {str(ids[0][1])}
        lost = await process_payout_submission_intent(db, intent_id=ids[0][0], adapter=adapter)
        adapter.set_lookup_result(
            idempotency_key=ids[0][3], result=ProviderLookup(status=ProviderLookupStatus.NOT_FOUND)
        )
        await _flag(db, graphs[0])
        first = await sweep_disbursement_intents(ctx)
        after_lookup = await _state(db, ids[0][0])
        second = await sweep_disbursement_intents(ctx)
        return (
            ids,
            lost,
            first,
            after_lookup,
            second,
            await _state(db, ids[0][0]),
            await _state(db, ids[1][0]),
            await _audit(db, "worker.payout_submission.cancelled"),
        )

    ids, lost, first, after_lookup, second, held, clean, cancelled = asyncio.run(exercise())
    assert lost == "query_only"
    # The sweep looks A up (nothing found) and sends B.
    assert first == {"selected": 2, "processed": 2, "failed": 0}
    assert after_lookup[:3] == ("pending", "reserved", True)
    # A is refused on its own; nothing is cancelled.
    assert second == {"selected": 1, "processed": 0, "failed": 1}
    assert held[:4] == ("pending", "reserved", True, "available")
    assert clean[:3] == ("resolved", "submitted", True)
    assert [item[1][0].line_id for item in adapter.calls] == [str(ids[0][1]), str(ids[1][1])]
    assert cancelled == []


def test_claimed_payment_itself_flagged_is_released_without_a_call(
    postgis_db_sessionmaker, settings
) -> None:
    db = postgis_db_sessionmaker
    graphs = _two_driver_pay(db, settings, "req388-self")
    adapter = FakeDisbursementAdapter()

    async def exercise():
        _, intent_ids = await _prepare_cross_trip_batch(db, graphs, adapter)
        ids = await _by_trip(db, intent_ids, graphs)
        await _flag(db, graphs[0])
        outcome = await process_payout_submission_intent(db, intent_id=ids[0][0], adapter=adapter)
        return outcome, await _state(db, ids[0][0]), await _state(db, ids[1][0])

    outcome, held, other = asyncio.run(exercise())
    assert outcome == "skipped"
    assert held == ("cancelled", "void", False, "available", 0)
    assert other == ("pending", "reserved", True, "available", 0)
    assert adapter.calls == []


def test_a_stale_amount_on_one_trip_refuses_that_payment_only(
    postgis_db_sessionmaker, settings
) -> None:
    """Addendum test 1: Finance lowers one trip's pay after its send was
    claimed; a lookup returns that payment to pending. The clean payment of the
    other trip goes out exactly once; the stale one is refused every time."""
    db = postgis_db_sessionmaker
    graphs = _two_driver_pay(db, settings, "req388-stale")
    adapter = FakeDisbursementAdapter()

    async def exercise():
        _, intent_ids = await _prepare_cross_trip_batch(db, graphs, adapter)
        ids = await _by_trip(db, intent_ids, graphs)
        stale, clean = ids[0][0], ids[1][0]
        claim = await claim_payout_submission_intent(db, intent_id=stale, adapter=adapter)
        assert claim is not None and claim.action == "submit"
        async with db() as session:
            await record_negative_adjustment(
                session,
                source_entry_id=ids[0][2],
                request_id=uuid4(),
                amount=Decimal("20.00"),
                currency="NGN",
                reason="Correction after the send was claimed",
                actor_user_id=graphs[0].admin.id,
            )
            await session.execute(
                update(PayoutSubmissionIntent)
                .where(PayoutSubmissionIntent.id == stale)
                .values(claim_expires_at=datetime.now(UTC) - timedelta(seconds=1))
            )
            await session.commit()
        # The worker died before calling the provider: the lookup finds nothing.
        assert await process_payout_submission_intent(db, intent_id=stale, adapter=adapter) == (
            "pending"
        )
        codes = []
        outcomes = []
        for _ in range(2):
            for intent_id in (stale, clean):
                try:
                    outcomes.append(
                        await process_payout_submission_intent(
                            db, intent_id=intent_id, adapter=adapter
                        )
                    )
                except AppError as exc:
                    codes.append(exc.code)
        return ids, codes, outcomes, await _state(db, stale)

    ids, codes, outcomes, stale_state = asyncio.run(exercise())
    assert codes == ["PAYOUT_TRIP_AMOUNT_CHANGED", "PAYOUT_TRIP_AMOUNT_CHANGED"]
    assert outcomes == ["resolved", "skipped"]
    assert [item[1][0].line_id for item in adapter.calls] == [str(ids[1][1])]
    assert stale_state[:3] == ("pending", "reserved", True)


def test_a_released_retry_leaves_the_failed_payment_waiting_again(db_sessionmaker) -> None:
    """Plan R2.2: a Retry released before it is sent puts the original failed
    payment back on Failed payments."""
    graph = build_graph(db_sessionmaker, f"req388-retry-{uuid4().hex[:8]}")
    checker, reconciler = _admins(db_sessionmaker, "req388-retry")
    adapter = FakeDisbursementAdapter()

    async def fail_and_retry():
        async with db_sessionmaker() as session:
            _, [line], _ = await _submitted_batch(session, graph, checker, adapter)
            await _poll(
                session,
                adapter=adapter,
                line=line,
                reconciler_id=reconciler.id,
                outcome="failed",
                event=f"req388-retry-failed-{uuid4().hex}",
                occurred_at=NOW,
            )
            await session.commit()
            _, [child] = await retry_failed_payout_line(
                session, line_id=line.id, actor_user_id=graph.admin.id, adapter=adapter
            )
            child_id = child.id
            await session.commit()
            intent_id = await session.scalar(
                select(PayoutSubmissionIntent.id).where(
                    PayoutSubmissionIntent.payout_batch_line_id == child_id
                )
            )
            failed = (await payout_line_rows(session, state="failed"))["items"]
            return line.id, intent_id, failed

    original_id, intent_id, before = asyncio.run(fail_and_retry())
    assert before == []
    create_flag(db_sessionmaker, graph)

    async def send():
        outcome = await process_payout_submission_intent(
            db_sessionmaker, intent_id=intent_id, adapter=adapter
        )
        async with db_sessionmaker() as session:
            failed = (await payout_line_rows(session, state="failed"))["items"]
        return outcome, await _state(db_sessionmaker, intent_id), failed

    outcome, released, failed = asyncio.run(send())
    assert outcome == "skipped"
    assert released[:3] == ("cancelled", "void", False)
    assert [row["id"] for row in failed] == [original_id]
    assert len(adapter.calls) == 1
