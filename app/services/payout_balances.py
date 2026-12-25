"""Computed trip worth, verified cash and final recovery offsets."""

from collections.abc import Collection
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID

from sqlalchemy import ColumnElement, Select, func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.disbursement import (
    PayoutBatchLine,
    PayoutLineEntry,
    PayoutRecoveryOffset,
    PayoutSubmissionIntent,
)
from app.models.driver import DriverProfile
from app.models.fleet import Fleet
from app.models.payout import AssignmentRuleBinding, EarningsLedgerEntry
from app.models.trip import TripSession

ZERO = Decimal("0.00")


@dataclass(frozen=True)
class TripMoneyPosition:
    unpaid_authority: Decimal = ZERO
    earned_net: Decimal = ZERO
    not_released: Decimal = ZERO
    reserved: Decimal = ZERO
    in_flight: Decimal = ZERO
    cash_paid: Decimal = ZERO
    batch_payable: Decimal = ZERO
    offsets_funded: Decimal = ZERO
    offsets_received: Decimal = ZERO

    @property
    def debt(self) -> Decimal:
        return max(self.settled - self.earned_net, ZERO)

    @property
    def settled(self) -> Decimal:
        return self.cash_paid + self.offsets_funded - self.offsets_received


def job_payee() -> ColumnElement[UUID]:
    """Who a job's pay belongs to (AssignmentRuleBinding rows joined to their trips): the
    fleet its driver accepted it in, or else the driver. It is the payee's subject (D235)."""
    return func.coalesce(AssignmentRuleBinding.fleet_id, TripSession.driver_profile_id)


def entries_with_payee() -> Select[tuple[EarningsLedgerEntry, UUID]]:
    """Pay entries, each with its job's payee. Pay whose job has no recorded terms belongs
    to nobody we know, so it is left out."""
    return (
        select(EarningsLedgerEntry, job_payee())
        .join(TripSession, TripSession.id == EarningsLedgerEntry.trip_session_id)
        .join(
            AssignmentRuleBinding, AssignmentRuleBinding.assignment_id == TripSession.assignment_id
        )
    )


@dataclass(frozen=True)
class DriverMoneyBalance:
    driver_profile_id: UUID
    currency: str
    earned_net: Decimal
    not_released: Decimal
    reserved: Decimal
    in_flight: Decimal
    cash_paid: Decimal
    batch_payable: Decimal


async def lock_driver_money_scope(
    session: AsyncSession, *, driver_profile_id: UUID
) -> DriverProfile:
    """Keep cash, adjustments and reservations serialized on the driver's row.

    ``FOR NO KEY UPDATE``: trip processing holds a foreign-key share on this row
    before it waits for the pay week, so a full ``FOR UPDATE`` could deadlock."""
    profile = await session.scalar(
        select(DriverProfile)
        .where(DriverProfile.id == driver_profile_id)
        .with_for_update(key_share=True)
    )
    if profile is None:
        raise ValueError("Driver profile was not found")
    return profile


def _trip_awards(entries):
    """Trip worth is recomputed pay less explicit deductions, floored at zero."""
    from app.services.payouts.common import is_manual_deduction

    earned = ZERO
    manual_deductions = ZERO
    released = ZERO
    negatives = ZERO
    for entry in entries:
        if entry.status == "voided":
            continue
        if entry.entry_type == "reversal":
            negatives += entry.amount
            if is_manual_deduction(entry):
                manual_deductions += entry.amount
            else:
                earned -= entry.amount
        else:
            earned += entry.amount
            if entry.status in {"available", "paid"}:
                released += entry.amount
    return max(earned - manual_deductions, ZERO), released, negatives


def may_be_at_the_bank(line_status: str, intent_state: str | None) -> bool:
    return line_status == "submitted" or intent_state in {"claimed", "query_only"}


def trip_cash_position(
    entries, payments, *, offsets_funded=ZERO, offsets_received=ZERO
) -> TripMoneyPosition:
    """`payments`: (amount, line status, line reserved, intent state) of each part of
    a line that pays one of the trip's entries."""
    earned, released, negatives = _trip_awards(entries)
    paid = ZERO
    reserved = ZERO
    in_flight = ZERO
    for amount, line_status, active, intent_state in payments:
        if line_status == "succeeded":
            # Count every real transfer, including an eventual duplicate success.
            paid += amount
        elif active:
            if may_be_at_the_bank(line_status, intent_state):
                in_flight += amount
            else:
                reserved += amount
    position = TripMoneyPosition(
        cash_paid=paid, offsets_funded=offsets_funded, offsets_received=offsets_received
    )
    released_net = max(min(released - negatives, earned), ZERO)
    remaining = max(released_net - position.settled, ZERO)
    payable = max(remaining - reserved - in_flight, ZERO)
    return TripMoneyPosition(
        earned_net=earned,
        not_released=earned - released_net,
        unpaid_authority=remaining,
        reserved=reserved,
        in_flight=in_flight,
        cash_paid=paid,
        batch_payable=payable,
        offsets_funded=offsets_funded,
        offsets_received=offsets_received,
    )


async def trip_money_positions(
    session: AsyncSession, entries
) -> dict[tuple[UUID, str], TripMoneyPosition]:
    if not entries:
        return {}
    rows = (
        await session.execute(
            select(
                PayoutLineEntry.ledger_entry_id,
                PayoutLineEntry.amount,
                PayoutBatchLine.status,
                PayoutBatchLine.reservation_active,
                PayoutSubmissionIntent.state,
            )
            .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
            .outerjoin(
                PayoutSubmissionIntent,
                PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id,
            )
            .where(PayoutLineEntry.ledger_entry_id.in_([entry.id for entry in entries]))
        )
    ).all()
    by_trip = {}
    trip_by_entry = {}
    for entry in entries:
        by_trip.setdefault((entry.trip_session_id, entry.currency), []).append(entry)
        trip_by_entry[entry.id] = (entry.trip_session_id, entry.currency)
    payments_by_trip = {}
    for entry_id, *payment in rows:
        payments_by_trip.setdefault(trip_by_entry[entry_id], []).append(payment)
    offsets = (
        await session.execute(
            select(PayoutRecoveryOffset, EarningsLedgerEntry.trip_session_id)
            .join(
                EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutRecoveryOffset.funding_entry_id
            )
            .where(
                EarningsLedgerEntry.status != "voided",
                or_(
                    PayoutRecoveryOffset.source_trip_id.in_([scope[0] for scope in by_trip]),
                    PayoutRecoveryOffset.funding_entry_id.in_(trip_by_entry),
                ),
            )
        )
    ).all()
    funded, received = {}, {}
    for offset, funding_trip in offsets:
        source_scope = (offset.source_trip_id, offset.currency)
        funding_scope = (funding_trip, offset.currency)
        received[source_scope] = received.get(source_scope, ZERO) + offset.amount
        funded[funding_scope] = funded.get(funding_scope, ZERO) + offset.amount
    return {
        trip_id: trip_cash_position(
            trip_entries,
            payments_by_trip.get(trip_id, []),
            offsets_funded=funded.get(trip_id, ZERO),
            offsets_received=received.get(trip_id, ZERO),
        )
        for trip_id, trip_entries in by_trip.items()
    }


async def driver_money_balance(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    currency: str,
    campaign_id: UUID | None = None,
) -> DriverMoneyBalance:
    normalized = currency.strip().upper()
    query = select(EarningsLedgerEntry).where(
        EarningsLedgerEntry.driver_profile_id == driver_profile_id,
        EarningsLedgerEntry.currency == normalized,
    )
    if campaign_id is not None:
        query = query.where(EarningsLedgerEntry.campaign_id == campaign_id)
    positions = (
        await trip_money_positions(session, list((await session.scalars(query)).all()))
    ).values()
    return DriverMoneyBalance(
        driver_profile_id=driver_profile_id,
        currency=normalized,
        **{
            field: sum((getattr(position, field) for position in positions), ZERO)
            for field in DriverMoneyBalance.__dataclass_fields__
            if field not in {"driver_profile_id", "currency"}
        },
    )


async def driver_debts(
    session: AsyncSession, scopes: set[tuple[UUID, str]]
) -> dict[tuple[UUID, UUID, str], list[tuple[UUID, Decimal]]]:
    """What is owed back out of each (driver, currency)'s pay, by the payee who was
    overpaid (`job_payee`), then by trip and oldest trip first (the order recovery takes
    it in), for many drivers in three reads."""
    if not scopes:
        return {}
    rows = (
        await session.execute(
            entries_with_payee()
            .where(
                tuple_(EarningsLedgerEntry.driver_profile_id, EarningsLedgerEntry.currency).in_(
                    scopes
                )
            )
            .order_by(EarningsLedgerEntry.occurred_at, EarningsLedgerEntry.id)
        )
    ).tuples()
    entries = []
    owners = {}
    for entry, payee in rows:
        entries.append(entry)
        owners[entry.trip_session_id] = (entry.driver_profile_id, payee)
    debts: dict[tuple[UUID, UUID, str], list[tuple[UUID, Decimal]]] = {}
    for (trip_id, currency), position in (await trip_money_positions(session, entries)).items():
        if position.debt > ZERO:
            debts.setdefault((*owners[trip_id], currency), []).append((trip_id, position.debt))
    return debts


async def driver_overpaid(
    session: AsyncSession, *, driver_profile_id: UUID, currency: str
) -> list[dict]:
    """What each payee of the driver's jobs was overpaid: a fleet by name, or None for the
    driver."""
    debts = await driver_debts(session, {(driver_profile_id, currency)})
    fleets = {
        fleet_id: name
        for fleet_id, name in (
            await session.execute(
                select(Fleet.id, Fleet.name).where(Fleet.id.in_({payee for _, payee, _ in debts}))
            )
        ).tuples()
    }
    return [
        {"paid_to": fleets.get(payee), "amount": sum((amount for _, amount in trips), ZERO)}
        for (_, payee, _), trips in debts.items()
    ]


async def drivers_owed_own_pay(session: AsyncSession, driver_ids: Collection[UUID]) -> set[UUID]:
    """The drivers who still have pay of their own to come, a failed payment's included."""
    entries = list(
        await session.scalars(
            entries_with_payee().where(
                EarningsLedgerEntry.driver_profile_id.in_(driver_ids),
                AssignmentRuleBinding.fleet_id.is_(None),
            )
        )
    )
    positions = await trip_money_positions(session, entries)
    owed = {
        scope for scope, position in positions.items() if position.earned_net > position.settled
    }
    return {
        entry.driver_profile_id
        for entry in entries
        if (entry.trip_session_id, entry.currency) in owed
    }
