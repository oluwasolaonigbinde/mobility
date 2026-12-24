"""Payouts: common domain operations."""

import hashlib
import logging
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import overload
from uuid import UUID

from sqlalchemy import ColumnElement, and_, case, exists, func, or_, select, text, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.models.payout import (
    AssignmentRuleBinding,
    EarningsLedgerEntry,
    EarningsLedgerEntryType,
    PayoutCalculation,
)
from app.models.trip import TripSession, TripSessionStatus
from app.services.campaign_cancellations import campaign_financial_cutoff
from app.services.payout_eligibility import (
    LAGOS_TZ,
    EligibilityParams,
    lagos_week_utc_range,
)

logger = logging.getLogger(__name__)


DECIMAL_2 = Decimal("0.01")


ZERO = Decimal("0")


def is_manual_deduction(entry) -> bool:
    """An explicit staff deduction, separate from recomputed pay differentials."""
    metadata = entry.ledger_metadata or {}
    return entry.entry_type == EarningsLedgerEntryType.REVERSAL.value and bool(
        metadata.get("source_entry_id")
    )


RULE_REVISION_UNIQUE_CONSTRAINTS = (
    "uq_campaign_payout_rule_revisions_campaign_number",
    "uq_campaign_payout_rule_revisions_campaign_effective",
)


PAYOUT_SOURCE_FIELDS = ("campaign_id", "assignment_id", "driver_profile_id", "vehicle_id")


PAYOUT_CALCULATION_CONSTRAINTS = frozenset({"uq_payout_calculations_trip_formula_rule"})


LEDGER_ENTRY_CONSTRAINTS = frozenset(
    {
        "uq_earnings_ledger_entries_payout_calculation_id",
        "uq_earnings_ledger_entries_trip_payout_per_trip",
    }
)


def lagos_day_for(moment: datetime) -> date:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(LAGOS_TZ).date()


def lagos_day_utc_range(day: date) -> tuple[datetime, datetime]:
    day_start = datetime.combine(day, time.min, tzinfo=LAGOS_TZ)
    return day_start.astimezone(UTC), (day_start + timedelta(days=1)).astimezone(UTC)


def _aware_utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


async def payout_time_bounds(
    session: AsyncSession,
    *,
    trip: TripSession,
    window_end_at: datetime | None,
) -> tuple[datetime, datetime | None, datetime | None]:
    """Return the economic trip end, effective campaign end and frozen cutoff."""
    cutoff = await campaign_financial_cutoff(session, trip.campaign_id)
    assert trip.ended_at is not None
    trip_end = _aware_utc(trip.ended_at)
    economic_end = min(trip_end, cutoff) if cutoff is not None else trip_end
    economic_end = max(_aware_utc(trip.started_at), economic_end)
    effective_window_end = window_end_at
    if cutoff is not None and (
        effective_window_end is None or cutoff < _aware_utc(effective_window_end)
    ):
        effective_window_end = cutoff
    return economic_end, effective_window_end, cutoff


async def acquire_driver_week_locks(
    session: AsyncSession, driver_profile_id: UUID, weeks: list[date]
) -> None:
    """Transaction-scoped locks for reading a driver's paid time in these pay
    weeks and writing more, taken in week order after the trip and before the
    driver's money row. Must never be taken inside begin_nested(): a savepoint
    abort would release them."""
    for week in sorted(weeks):
        digest = hashlib.sha256(f"payweek:{driver_profile_id}:{week}".encode()).digest()
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:lock_key)"),
            {"lock_key": int.from_bytes(digest[:8], byteorder="big", signed=True)},
        )


def trip_touches_week(week: date) -> ColumnElement[bool]:
    """TripSession rows with any time in the pay week."""
    start, end = lagos_week_utc_range(week)
    return and_(
        TripSession.started_at < end,
        func.coalesce(TripSession.ended_at, TripSession.started_at) > start,
    )


def trip_can_still_earn() -> ColumnElement[bool]:
    """TripSession rows whose first pay is still to come: the trip may yet seal, or
    is sealed on verified evidence, and has frozen pay terms but no calculation.
    A trip finally judged incomplete, or one without terms, never earns."""
    return and_(
        or_(
            and_(
                TripSession.status == TripSessionStatus.ENDED.value,
                TripSession.evidence_adjudicated_at.is_(None),
            ),
            and_(
                TripSession.status == TripSessionStatus.SEALED.value,
                TripSession.evidence_manifest_verified_at.is_not(None),
            ),
        ),
        exists().where(AssignmentRuleBinding.assignment_id == TripSession.assignment_id),
        ~exists().where(PayoutCalculation.trip_session_id == TripSession.id),
    )


async def require_week_predecessors_priced(
    session: AsyncSession, *, trip: TripSession, weeks: list[date]
) -> None:
    """Refuse to price a trip while an earlier trip of the driver, on any campaign,
    can still earn pay in one of the same weeks. Callers hold every week's lock."""
    predecessor = await session.scalar(
        select(TripSession.id)
        .where(
            TripSession.driver_profile_id == trip.driver_profile_id,
            tuple_(TripSession.started_at, TripSession.id) < (trip.started_at, trip.id),
            or_(*(trip_touches_week(week) for week in weeks)),
            trip_can_still_earn(),
        )
        .order_by(TripSession.started_at, TripSession.id)
        .limit(1)
    )
    if predecessor is not None:
        raise AppError(
            "PAYOUT_WEEK_PREDECESSOR_UNPRICED",
            "An earlier trip of this driver in the same week must be priced first",
            status_code=status.HTTP_409_CONFLICT,
            details={"predecessor_trip_id": str(predecessor)},
        )


@dataclass(frozen=True)
class DriverCurrencyEarnings:
    currency: str
    pending_amount: Decimal
    available_amount: Decimal
    paid_amount: Decimal
    voided_amount: Decimal
    lifetime_earned_amount: Decimal
    released_available_amount: Decimal
    cash_paid_amount: Decimal
    batch_payable_amount: Decimal
    ledger_entry_count: int


@dataclass(frozen=True)
class DriverEarnings:
    driver_profile_id: UUID
    totals_by_currency: list[DriverCurrencyEarnings]


def signed_ledger_amount_expression():
    """Reversals subtract from the original trip; all other entries add."""
    return case(
        (
            EarningsLedgerEntry.entry_type == EarningsLedgerEntryType.REVERSAL.value,
            -EarningsLedgerEntry.amount,
        ),
        else_=EarningsLedgerEntry.amount,
    )


def utc_now() -> datetime:
    return datetime.now(UTC)


def rule_not_found() -> AppError:
    return AppError(
        "PAYOUT_RULE_NOT_FOUND",
        "Payout rule was not found",
        status_code=status.HTTP_404_NOT_FOUND,
    )


def payout_calculation_not_found() -> AppError:
    return AppError(
        "PAYOUT_CALCULATION_NOT_FOUND",
        "Payout calculation was not found",
        status_code=status.HTTP_404_NOT_FOUND,
    )


def impression_estimate_not_found() -> AppError:
    return AppError(
        "IMPRESSION_ESTIMATE_NOT_FOUND",
        "Impression estimate was not found for the trip",
        status_code=status.HTTP_404_NOT_FOUND,
    )


def invalid_rule_values(message: str) -> AppError:
    return AppError(
        "INVALID_PAYOUT_RULE",
        message,
        status_code=status.HTTP_400_BAD_REQUEST,
    )


def invalid_rule_revision(message: str) -> AppError:
    return AppError(
        "INVALID_PAYOUT_RULE_REVISION",
        message,
        status_code=status.HTTP_400_BAD_REQUEST,
    )


def rule_revision_conflict() -> AppError:
    return AppError(
        "PAYOUT_RULE_REVISION_CONFLICT",
        "A concurrent revision was created for this campaign; re-read the revision chain and retry",
        status_code=status.HTTP_409_CONFLICT,
    )


def payout_source_mismatch(mismatches: list[dict[str, str]]) -> AppError:
    return AppError(
        "PAYOUT_SOURCE_MISMATCH",
        "Trip, analytics, and impression estimate source fields must match",
        status_code=status.HTTP_400_BAD_REQUEST,
        details={"mismatches": mismatches},
    )


def correction_release_at_required() -> AppError:
    return AppError(
        "CORRECTION_RELEASE_AT_REQUIRED",
        "The projected correction contains positive deltas; execution requires"
        " an explicit release_at for the pending entries (Q22 — no default is"
        " invented)",
        status_code=status.HTTP_400_BAD_REQUEST,
    )


def week_amounts_differ() -> AppError:
    return AppError(
        "PAYOUT_WEEK_AMOUNTS_DIFFER",
        "This driver has two different weekly amounts in one week; a person must decide the pay",
        status_code=status.HTTP_409_CONFLICT,
    )


def payout_calculation_stale() -> AppError:
    return AppError(
        "PAYOUT_CALCULATION_STALE",
        "The payout calculation predates the current analytics or impression source",
        status_code=status.HTTP_409_CONFLICT,
    )


@overload
def validate_currency_code(value: str | None, *, fallback: str) -> str: ...


@overload
def validate_currency_code(value: str | None, *, fallback: None = None) -> str | None: ...


def validate_currency_code(value: str | None, *, fallback: str | None = None) -> str | None:
    if value is None:
        value = fallback
    if value is None:
        return None
    normalized = value.strip().upper()
    if len(normalized) != 3 or not normalized.isascii() or not normalized.isalpha():
        raise AppError(
            "INVALID_CURRENCY",
            "Currency must be a 3-letter code",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return normalized


def merge_payout_metadata(prefix: dict | None, authoritative: dict) -> dict:
    """Attach caller context without allowing it to replace payout evidence."""
    return {**(prefix or {}), **authoritative}


RESOLVED_ELIGIBILITY_PARAM_KEYS = frozenset(EligibilityParams.__dataclass_fields__)
