import asyncio
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

from conftest import fetch_earnings_ledger_entries
from database_guards import lift_guards
from payout_fixtures import TRIP_START, moving_points
from sqlalchemy import delete, select
from test_trip_processing import add_pings

from app.models.payout import (
    AssignmentRuleBinding,
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
    PayoutCorrectionOrder,
)
from app.models.trip import LocationPing
from app.services.payout_corrections import (
    approve_correction_order,
    create_correction_order,
    project_driver_week,
)
from app.services.payout_eligibility import lagos_week_start
from app.services.payouts.common import lagos_day_for

RELEASE_AT = datetime(2026, 9, 1, 12, 0, tzinfo=UTC)


def service(db_sessionmaker, coro_factory):
    async def run():
        async with db_sessionmaker() as session:
            result = await coro_factory(session)
            await session.commit()
            return result

    return asyncio.run(run())


def rewrite(db_sessionmaker, statement) -> None:
    """Change what is stored directly, past the database's own protection."""

    async def write(session):
        await lift_guards(session, statement.table)
        await session.execute(statement)

    service(db_sessionmaker, write)


def graph_week(graph) -> date:
    return lagos_week_start(lagos_day_for(graph.trip.started_at if graph.trip else TRIP_START))


def project(db_sessionmaker, settings, graph, *, week=None):
    return service(
        db_sessionmaker,
        lambda session: project_driver_week(
            session,
            driver_profile_id=graph.profile.id,
            week=week or graph_week(graph),
            settings=settings,
        ),
    )


def create_order(db_sessionmaker, settings, graph, *, week=None, reason="test correction"):
    return service(
        db_sessionmaker,
        lambda session: create_correction_order(
            session,
            driver_profile_id=graph.profile.id,
            week=week or graph_week(graph),
            reason=reason,
            created_by_user_id=graph.admin.id,
            settings=settings,
        ),
    )


def execute(db_sessionmaker, settings, order_id, actor_id, *, release_at=RELEASE_AT):
    return service(
        db_sessionmaker,
        lambda session: approve_correction_order(
            session,
            reason="Approve checked correction",
            order_id=order_id,
            actor_user_id=actor_id,
            release_at=release_at,
            request_metadata={"source": "test"},
            settings=settings,
        ),
    )


def reload_order(db_sessionmaker, order_id) -> PayoutCorrectionOrder:
    async def fetch():
        async with db_sessionmaker() as session:
            return await session.get(PayoutCorrectionOrder, order_id)

    return asyncio.run(fetch())


def seed_misposted_amount(db_sessionmaker, trip_id, amount) -> None:
    """Model a historical posting defect without changing accepted pay terms.

    Setup only, never an application correction path.
    """

    async def run() -> None:
        async with db_sessionmaker() as session:
            await lift_guards(session, EarningsLedgerEntry)
            entry = await session.scalar(
                select(EarningsLedgerEntry).where(
                    EarningsLedgerEntry.trip_session_id == trip_id,
                    EarningsLedgerEntry.entry_type == EarningsLedgerEntryType.TRIP_PAYOUT.value,
                )
            )
            entry.amount = Decimal(amount)
            await session.commit()

    asyncio.run(run())


def drop_pings(db_sessionmaker, trip, first_second: int, last_second: int) -> None:
    """Test-only evidence change: the trip loses its GPS between two offsets."""

    async def run() -> None:
        async with db_sessionmaker() as session:
            await lift_guards(session, LocationPing)
            await session.execute(
                delete(LocationPing).where(
                    LocationPing.trip_session_id == trip.id,
                    LocationPing.recorded_at.between(
                        trip.started_at + timedelta(seconds=first_second),
                        trip.started_at + timedelta(seconds=last_second),
                    ),
                )
            )
            await session.commit()

    asyncio.run(run())


def void_trip_payout(db_sessionmaker, trip_id) -> None:
    set_trip_payout_status(db_sessionmaker, trip_id, EarningsLedgerEntryStatus.VOIDED.value)


def set_trip_payout_status(db_sessionmaker, trip_id, status_value: str) -> None:
    async def run() -> None:
        async with db_sessionmaker() as session:
            await lift_guards(session, EarningsLedgerEntry)
            entry = await session.scalar(
                select(EarningsLedgerEntry).where(
                    EarningsLedgerEntry.trip_session_id == trip_id,
                    EarningsLedgerEntry.entry_type == EarningsLedgerEntryType.TRIP_PAYOUT.value,
                )
            )
            entry.status = status_value
            await session.commit()

    asyncio.run(run())


def drift_inputs(db_sessionmaker, graph) -> None:
    """Cheapest real input drift (PR12): a new ping batch on the week's trip
    changes the trip's current ping-set fingerprint."""
    add_pings(
        db_sessionmaker,
        trip_id=graph.trip.id,
        points=moving_points(graph.trip.started_at + timedelta(minutes=5), minutes=5),
        idempotency_key=f"drift-{uuid4()}",
    )


def correction_entries(db_sessionmaker) -> list[EarningsLedgerEntry]:
    return [
        entry
        for entry in fetch_earnings_ledger_entries(db_sessionmaker)
        if (entry.ledger_metadata or {}).get("correction_order_id")
    ]


def mark_binding_unresolved(db_sessionmaker, assignment_id) -> None:
    async def run() -> None:
        async with db_sessionmaker() as session:
            await lift_guards(session, AssignmentRuleBinding)
            binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == assignment_id
                )
            )
            binding.stationary_policy_marker = "ext-rm2-fail-closed"
            await session.commit()

    asyncio.run(run())
