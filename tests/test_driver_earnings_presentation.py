import asyncio
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4
from zoneinfo import ZoneInfo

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


@pytest.mark.parametrize(
    "state,paid_at,expected_paid",
    [
        ("succeeded", datetime(2026, 10, 9, 20, tzinfo=UTC), True),
        ("reserved", None, False),
        ("failed", None, False),
        ("submitted", None, False),
    ],
)
def test_payment_date_requires_succeeded_line_evidence(monkeypatch, state, paid_at, expected_paid):
    entry = SimpleNamespace(
        id=uuid4(),
        driver_profile_id=uuid4(),
        currency="NGN",
        status="paid",
        amount=Decimal("10.00"),
        entry_type="trip_payout",
    )
    response = DriverEarningsLedgerEntryRead.model_construct(
        work_days=[], paid_at=None, paying_tonight=False, payment_on_hold=False
    )
    line = SimpleNamespace(
        ledger_entry_id=entry.id, status=state, reconciled_at=paid_at, amount=entry.amount
    )
    session = SimpleNamespace(
        execute=AsyncMock(return_value=SimpleNamespace(all=lambda: [(line, None, None)])),
    )
    monkeypatch.setattr(
        presentation,
        "automatic_payout_status",
        AsyncMock(return_value={"runnable": False, "frequency": "daily"}),
    )
    monkeypatch.setattr(presentation, "build_disbursement_adapter", lambda settings: None)
    worked = {entry.id: {date(2026, 10, 9): entry.amount}}
    monkeypatch.setattr(presentation, "worked_days", AsyncMock(return_value=worked))
    asyncio.run(presentation.enrich_driver_ledger(session, [entry], [response], None))
    assert bool(response.paid_at) is expected_paid
    assert response.paying_tonight is False


@pytest.mark.parametrize(
    "runnable,frequency,line_status,batch_mode,period,tonight",
    [
        (True, "daily", "reserved", "automatic", "today", True),
        (False, "daily", "reserved", "automatic", "today", False),
        (True, "weekly", "reserved", "automatic", "today", False),
        (True, "daily", "failed", "automatic", "today", False),
        (True, "daily", "reserved", "manual", "today", False),
        (True, "daily", "reserved", "automatic", "yesterday", False),
    ],
)
def test_tonight_requires_current_automatic_schedule_and_runtime(
    monkeypatch,
    runnable,
    frequency,
    line_status,
    batch_mode,
    period,
    tonight,
    clean_reason=None,
):
    entry = SimpleNamespace(
        id=uuid4(),
        driver_profile_id=uuid4(),
        currency="NGN",
        status="available",
        amount=Decimal("10.00"),
        entry_type="trip_payout",
    )
    line = SimpleNamespace(
        ledger_entry_id=entry.id,
        status=line_status,
        reconciled_at=None,
        amount=entry.amount,
        reservation_active=True,
    )
    batch = SimpleNamespace(
        approval_mode=batch_mode, approved_at=datetime.now(UTC), status="reserved"
    )
    run = SimpleNamespace(
        period_key=datetime.now(UTC).astimezone(ZoneInfo("Africa/Lagos")).date().isoformat()
        if period == "today"
        else "2000-01-01"
    )
    session = SimpleNamespace(
        execute=AsyncMock(return_value=SimpleNamespace(all=lambda: [(line, batch, run)])),
        scalar=AsyncMock(return_value=None),
    )
    response = DriverEarningsLedgerEntryRead.model_construct(
        work_days=[], paid_at=None, paying_tonight=False, payment_on_hold=False
    )
    monkeypatch.setattr(
        presentation,
        "automatic_payout_status",
        AsyncMock(return_value={"runnable": runnable, "frequency": frequency}),
    )
    monkeypatch.setattr(presentation, "build_disbursement_adapter", lambda settings: None)
    worked = {entry.id: {date(2026, 10, 9): entry.amount}}
    monkeypatch.setattr(presentation, "worked_days", AsyncMock(return_value=worked))
    monkeypatch.setattr(
        presentation, "_clean_reason", AsyncMock(return_value=(clean_reason, {}, None))
    )
    asyncio.run(presentation.enrich_driver_ledger(session, [entry], [response], None))
    assert response.paying_tonight is tonight


@pytest.mark.parametrize("reason", ["new_bank_destination", "fraud_hold", "assessment_not_current"])
def test_new_clean_check_can_withhold_tonight(monkeypatch, reason):
    test_tonight_requires_current_automatic_schedule_and_runtime(
        monkeypatch, True, "daily", "reserved", "automatic", "today", False, reason
    )
