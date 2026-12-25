import asyncio
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.schemas.payouts import DriverEarningsLedgerEntryRead
from app.services import driver_earnings_presentation as presentation
from app.services.payouts.ledger import worked_days

CALCULATION_ID = uuid4()


@pytest.mark.parametrize(
    "calculation_id,metadata,amount,days",
    [
        (CALCULATION_ID, {}, "10.01", {date(2026, 10, 9): "5.00", date(2026, 10, 10): "5.01"}),
        # Parts that do not add up to the entry are never shown.
        (CALCULATION_ID, {}, "11.00", {}),
        # A correction or deduction belongs to its recorded days, not its creation time.
        (
            None,
            {"amount_by_day": {"2026-10-07": "3.00", "2026-10-08": "-1.00"}},
            "2.00",
            {date(2026, 10, 7): "3.00", date(2026, 10, 8): "-1.00"},
        ),
        (None, {"lagos_day": "2026-10-08"}, "2.00", {date(2026, 10, 8): "2.00"}),
        (None, {}, "2.00", {}),
    ],
)
def test_worked_days_use_the_stored_allocation(calculation_id, metadata, amount, days):
    entry = SimpleNamespace(
        id=uuid4(),
        payout_calculation_id=calculation_id,
        ledger_metadata=metadata,
        amount=Decimal(amount),
    )
    stored = Mock()
    stored.tuples().all.return_value = [
        (CALCULATION_ID, {"2026-10-09": "5.00", "2026-10-10": "5.01"})
    ]
    session = SimpleNamespace(execute=AsyncMock(return_value=stored))
    assert asyncio.run(worked_days(session, [entry])) == {
        entry.id: {day: Decimal(value) for day, value in days.items()}
    }


PAID_AT = datetime(2026, 10, 9, 20, tzinfo=UTC)


@pytest.mark.parametrize(
    "states,paid_at,being_sent,returned",
    [
        ([], None, False, False),
        (["reserved"], None, True, False),
        # Under review: only what the bank may have is on its way.
        (["reserved", "held"], None, False, False),
        (["submitted", "held"], None, True, False),
        (["claimed", "held"], None, True, False),
        (["submitted"], None, True, False),
        (["succeeded"], PAID_AT, False, False),
        (["failed"], None, False, True),
        # A new payment after a failed one is on its way, not returned.
        (["failed", "reserved"], None, True, False),
        # A later payment of the rest does not hide what arrived.
        (["succeeded", "submitted"], PAID_AT, True, False),
    ],
)
def test_an_entry_shows_how_its_payments_stand(monkeypatch, states, paid_at, being_sent, returned):
    entry = SimpleNamespace(id=uuid4(), trip_session_id=uuid4())
    held = "held" in states
    states = [state for state in states if state != "held"]
    response = DriverEarningsLedgerEntryRead.model_construct()
    payments = [
        SimpleNamespace(
            id=uuid4(),
            status="reserved" if state == "claimed" else state,
            reconciled_at=PAID_AT if state in {"succeeded", "failed"} else None,
            reservation_active=state in {"reserved", "claimed", "submitted"},
        )
        for state in states
    ]
    rows = Mock()
    rows.tuples.return_value = [
        (entry.id, payment, "claimed" if state == "claimed" else "pending")
        for state, payment in zip(states, payments, strict=True)
    ]
    session = SimpleNamespace(
        execute=AsyncMock(return_value=rows),
        scalars=AsyncMock(return_value=[entry.trip_session_id] if held else []),
    )
    worked = {entry.id: {date(2026, 10, 9): Decimal("10.00")}}
    monkeypatch.setattr(presentation, "worked_days", AsyncMock(return_value=worked))
    asyncio.run(presentation.enrich_driver_ledger(session, [entry], [response]))
    assert (response.paid_at, response.being_sent, response.payment_returned) == (
        paid_at,
        being_sent,
        returned,
    )
