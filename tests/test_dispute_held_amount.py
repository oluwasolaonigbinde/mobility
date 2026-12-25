"""Money review fix 5: a dispute row's `held_amount` is the trip's unpaid pay
from the canonical trip money position (cash paid and recovery offsets
included), never below zero; None while the trip earned nothing."""

import asyncio
from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

from payout_fixtures import receive_webhook, sent_payment
from sqlalchemy import select
from test_mny03a_earnings_release import build_graph

from app.adapters.disbursement import FakeDisbursementAdapter
from app.models.fraud_dispute import FraudDispute
from app.models.payout import EarningsLedgerEntry
from app.models.trip_analytics import FraudFlag
from app.services.fraud_disputes import dispute_row_details

NOW = datetime(2026, 8, 23, 11, 0, tzinfo=UTC)


def test_held_amount_is_the_unpaid_position_and_never_negative(db_sessionmaker):
    graph = build_graph(db_sessionmaker, f"dispute-held-{uuid4().hex[:8]}")
    adapter = FakeDisbursementAdapter()

    async def held(session, dispute):
        return (await dispute_row_details(session, [dispute]))[dispute.id]["held_amount"]

    async def exercise():
        async with db_sessionmaker() as session:
            flag = FraudFlag(
                trip_session_id=graph.trip.id,
                trip_analytics_id=graph.analytics.id,
                assignment_id=graph.assignment.id,
                campaign_id=graph.campaign.id,
                driver_profile_id=graph.profile.id,
                vehicle_id=graph.vehicle.id,
                flag_type="impossible_speed",
                severity="high",
                status="open",
                description="Synthetic evidence.",
                evidence={},
                detected_at=NOW,
            )
            session.add(flag)
            await session.flush()
            dispute = FraudDispute(
                fraud_flag_id=flag.id,
                driver_profile_id=graph.profile.id,
                submitted_by_user_id=graph.driver.id,
                message="Please review",
                status="open",
            )
            session.add(dispute)
            await session.flush()
            existing = list(
                await session.scalars(
                    select(EarningsLedgerEntry.id).where(
                        EarningsLedgerEntry.trip_session_id == graph.trip.id
                    )
                )
            )
            assert existing == []
            assert await held(session, dispute) is None
            # Both answered while the trip is paid; raised again afterwards.
            flag.status = "dismissed"
            flag.reviewed_by_user_id = graph.admin.id
            flag.reviewed_at = NOW
            flag.resolution_note = "Synthetic review"
            dispute.status = "replied"
            dispute.replied_by_user_id = graph.admin.id
            dispute.replied_at = NOW
            dispute.reply_text = "Synthetic reply"
            await session.flush()

            _, line, entry = await sent_payment(session, graph, adapter)
            # Paid out in full: nothing left to hold.
            await receive_webhook(session, adapter, line, "succeeded")
            await session.refresh(dispute)
            await session.refresh(flag)
            flag.status = "open"
            flag.reviewed_by_user_id = flag.reviewed_at = flag.resolution_note = None
            dispute.status = "open"
            dispute.replied_by_user_id = dispute.replied_at = dispute.reply_text = None
            await session.flush()
            assert await held(session, dispute) == Decimal("0.00")
            # A later deduction on the paid trip is a debt, never a negative hold.
            session.add(
                EarningsLedgerEntry(
                    driver_profile_id=graph.profile.id,
                    driver_user_id=graph.driver.id,
                    campaign_id=graph.campaign.id,
                    trip_session_id=graph.trip.id,
                    vehicle_id=graph.vehicle.id,
                    entry_type="reversal",
                    status="available",
                    amount=Decimal("30.00"),
                    currency="NGN",
                    occurred_at=NOW,
                    ledger_metadata={},
                )
            )
            await session.flush()
            assert await held(session, dispute) == Decimal("0.00")
            # New unpaid pay on the trip is what the hold keeps back.
            session.add(
                EarningsLedgerEntry(
                    driver_profile_id=graph.profile.id,
                    driver_user_id=graph.driver.id,
                    campaign_id=graph.campaign.id,
                    trip_session_id=graph.trip.id,
                    vehicle_id=graph.vehicle.id,
                    entry_type="adjustment",
                    status="available",
                    amount=Decimal("45.00"),
                    currency="NGN",
                    occurred_at=NOW,
                    ledger_metadata={},
                )
            )
            await session.flush()
            assert await held(session, dispute) == Decimal("15.00")
            assert entry.trip_session_id == graph.trip.id
            await session.rollback()

    asyncio.run(exercise())
