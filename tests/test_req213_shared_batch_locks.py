"""REQ-213: a correction waits for every batch before it locks any driver's money."""

import asyncio
from decimal import Decimal
from uuid import uuid4

import pytest
from payout_correction_fixtures import RELEASE_AT, create_order, seed_misposted_amount
from payout_fixtures import (
    clean_graph,
    fetch,
    lines,
    pay,
    provider_says,
    receive_webhook,
    send_due,
)
from sqlalchemy import text

from app.adapters.disbursement import FakeDisbursementAdapter
from app.models.disbursement import PayoutBatchLine
from app.services import disbursements, payout_corrections
from app.services.payouts import corrections


def test_a_correction_waits_for_a_batch_shared_with_another_driver_before_any_driver_lock(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    db = postgis_db_sessionmaker
    graphs = [
        clean_graph(
            db, settings, f"shared-{uuid4().hex[:6]}", weekly_amount_naira=Decimal("80000.00")
        )
        for _ in range(2)
    ]
    # One Pay for both. The corrected driver's payment failed; the other's is on its way.
    answered, corrected = graphs
    seed_misposted_amount(db, corrected.trip.id, "1200.00")
    pay(db, *graphs)
    fake = FakeDisbursementAdapter()
    send_due(db, settings, fake)
    by_driver = {line.driver: line.id for line in lines(db)}
    provider_says(db, fake, by_driver[corrected.profile.id], "failed")
    [line] = fetch(db, PayoutBatchLine, PayoutBatchLine.id == by_driver[answered.profile.id])
    order = create_order(db, settings, corrected)

    async def race():
        batch_held, release, driver_locked = (asyncio.Event() for _ in range(3))
        lock_money = disbursements.lock_driver_money_scope
        pids = {}

        async def answer_holds_the_batch(session, **kwargs):
            pids["answer"] = await session.scalar(text("SELECT pg_backend_pid()"))
            batch_held.set()
            await release.wait()
            return await lock_money(session, **kwargs)

        async def correction_locks_money(session, **kwargs):
            driver_locked.set()
            return await lock_money(session, **kwargs)

        monkeypatch.setattr(disbursements, "lock_driver_money_scope", answer_holds_the_batch)
        monkeypatch.setattr(corrections, "lock_driver_money_scope", correction_locks_money)

        async def answer():
            async with db() as session:
                await receive_webhook(session, fake, line, "succeeded")
                await session.commit()

        async def correct():
            async with db() as session:
                pids["correction"] = await session.scalar(text("SELECT pg_backend_pid()"))
                _, changed = await payout_corrections.approve_correction_order(
                    session,
                    order_id=order.id,
                    actor_user_id=corrected.admin.id,
                    reason="Apply verified week correction",
                    release_at=RELEASE_AT,
                    request_metadata={},
                    settings=settings,
                )
                await session.commit()
                return changed

        answering = asyncio.create_task(answer())
        await asyncio.wait_for(batch_held.wait(), 30)
        correcting = asyncio.create_task(correct())

        async def correction_waits_for_the_batch():
            blocked = text("SELECT :leader = ANY(pg_blocking_pids(:follower))")
            async with db() as observer:
                while "correction" not in pids or not await observer.scalar(
                    blocked, {"leader": pids["answer"], "follower": pids["correction"]}
                ):
                    if correcting.done():
                        await correcting  # Surface a real error.
                        pytest.fail("The correction finished without waiting for the batch")
                    await asyncio.sleep(0.05)

        try:
            await asyncio.wait_for(correction_waits_for_the_batch(), 30)
            assert not driver_locked.is_set()
        finally:
            release.set()
        _, changed = await asyncio.wait_for(asyncio.gather(answering, correcting), 30)
        assert changed is True and driver_locked.is_set()

    asyncio.run(race())
    assert {row.driver: row.status for row in lines(db)} == {
        answered.profile.id: "succeeded",
        corrected.profile.id: "failed",
    }
