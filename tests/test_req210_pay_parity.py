"""Frozen demo pay and ledger snapshot.

Any change to seeded pay amounts or ledger status fails here. The exact hashes
cover trip identity, amounts and ledger status.
"""

import asyncio
import hashlib
import json
from collections import Counter
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import select
from test_seed_demo import seed_demo_graph
from test_seed_demo import seed_private_storage as seed_private_storage

from app.models.campaign import Campaign
from app.models.driver import DriverProfile
from app.models.payout import EarningsLedgerEntry, PayoutCalculation
from app.models.trip import TripSession
from app.models.user import User
from app.seeds import demo, rich


def _digest(rows: list) -> str:
    return hashlib.sha256(
        json.dumps(rows, separators=(",", ":"), ensure_ascii=True).encode()
    ).hexdigest()


def _trip_identity(name, email, start, end, metadata) -> list[str]:
    key = metadata["seed_trip_key"]
    if key.startswith("report-route:"):
        prefix, _random_source_trip_id, driver_index, leg = key.split(":")
        key = f"{prefix}:{driver_index}:{leg}"
    return [name, email, start.isoformat(), end.isoformat(), key]


def test_seed_pay_and_ledger_match_reviewed_fixture(
    postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    now = datetime(2026, 10, 20, 12, tzinfo=UTC)
    monkeypatch.setenv("F7_SEED_MAX_TRIPS_PER_DAY", "1")
    monkeypatch.setattr(demo, "utc_now", lambda: now)
    monkeypatch.setattr(rich, "utc_now", lambda: now)

    async def fixed_cancellation_clock(_session):
        return now

    # Refund seed facts are also dated by the frozen seed clock. Otherwise this
    # exact historical baseline ages out of its 24-hour window on a later day.
    monkeypatch.setattr(
        "app.services.campaign_cancellations.database_clock", fixed_cancellation_clock
    )
    # The seeded extra-week change requests are checked against the same frozen
    # clock: on the real date the 20 October campaigns have already ended.
    monkeypatch.setattr("app.services.campaign_changes.database_clock", fixed_cancellation_clock)
    # D220: the seeded quotation request checks its campaign is still running
    # against the same frozen clock.
    monkeypatch.setattr("app.services.billing.quotes.database_clock", fixed_cancellation_clock)
    seed_demo_graph(postgis_db_sessionmaker, settings)

    async def read_money():
        async with postgis_db_sessionmaker() as session:
            trips = (
                await session.execute(
                    select(
                        TripSession.id,
                        Campaign.name,
                        User.email,
                        TripSession.started_at,
                        TripSession.ended_at,
                        TripSession.trip_metadata,
                    )
                    .join(Campaign, Campaign.id == TripSession.campaign_id)
                    .join(DriverProfile, DriverProfile.id == TripSession.driver_profile_id)
                    .join(User, User.id == DriverProfile.user_id)
                    .where(TripSession.id.in_(select(PayoutCalculation.trip_session_id)))
                )
            ).all()
            identities = {
                trip_id: _trip_identity(name, email, start, end, metadata)
                for trip_id, name, email, start, end, metadata in trips
            }
            calculations = sorted(
                [
                    *identities[row.trip_session_id],
                    str(row.gross_payout),
                    str(row.final_payout),
                    row.currency,
                ]
                for row in (await session.scalars(select(PayoutCalculation))).all()
            )
            ledger = sorted(
                [
                    *identities[row.trip_session_id],
                    row.entry_type,
                    row.status,
                    str(row.amount),
                    row.currency,
                ]
                for row in (await session.scalars(select(EarningsLedgerEntry))).all()
            )
            return calculations, ledger

    calculations, ledger = asyncio.run(read_money())
    paid = {tuple(row[:5]): row[6] for row in calculations if Decimal(row[6])}
    assert {tuple(row[:5]): row[7] for row in ledger} == paid
    assert len(ledger) == len(paid)
    assert (len(calculations), len(ledger)) == (295, 288)
    assert (
        _digest(calculations) == "aa996d8bdc7f8a4ce8a560ede8cd045edcfa00e48177c828ef0f11e3df68b7bd"
    )
    assert _digest(ledger) == "3934843f4ae58daac78c14d278563526a7a711425637f6ee53fe0e3bc834d0f6"
    assert sum(Decimal(row[7]) for row in ledger) == Decimal("386977.50")
    assert Counter(row[6] for row in ledger) == {"available": 162, "paid": 121, "pending": 5}
