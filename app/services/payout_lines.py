"""Stored transfers of a trip: finding and locking them, voiding unsent ones, and the
paid label of the pay in them (D231).

A transfer holds many trips, so everything that changes a trip's money locks the trips
of the transfers it may touch first (`lock_payout_trips`), then the transfers
(`lock_trip_payments`), then the driver's money.
"""

from collections.abc import Collection, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutBatchLineStatus,
    PayoutBatchStatus,
    PayoutLineEntry,
    PayoutSubmissionAttempt,
    PayoutSubmissionIntent,
    PayoutSubmissionIntentState,
    PayoutVoidReason,
)
from app.models.payout import (
    EarningsLedgerEntry,
    EarningsLedgerEntryStatus,
    EarningsLedgerEntryType,
)
from app.services.audit import create_audit_event
from app.services.fraud_holds import lock_fraud_hold_scopes
from app.services.payout_balances import ZERO, trip_money_positions


@dataclass(frozen=True)
class LockedPayments:
    """Whole batches, locked: every line, its intent and the entries it pays."""

    batches: dict[UUID, PayoutBatch]
    lines: dict[UUID, PayoutBatchLine]
    # The rest is by line id.
    intents: dict[UUID, PayoutSubmissionIntent]
    parts: dict[UUID, list[PayoutLineEntry]]
    trips: dict[UUID, set[UUID]]
    # A send or a lookup was claimed for it at least once, so a call may have been made.
    attempted: set[UUID]

    def batch_lines(self, batch_id: UUID) -> list[PayoutBatchLine]:
        return [line for line in self.lines.values() if line.batch_id == batch_id]

    def unsent(self, trip_ids: Collection[UUID] | None = None) -> list[PayoutBatchLine]:
        """The lines nothing was ever sent for (those holding one of the trips)."""
        return [
            line
            for line in self.lines.values()
            if line.status == PayoutBatchLineStatus.RESERVED.value
            and line.id not in self.attempted
            and (trip_ids is None or not self.trips[line.id].isdisjoint(trip_ids))
        ]


async def lock_payout_trips(session: AsyncSession, trip_ids: Iterable[UUID]) -> None:
    """Lock these trips and every trip that shares a waiting transfer with one of them.
    When a new trip appeared while waiting, the locks are given back and taken again in
    order."""
    given = set(trip_ids)
    waiting_lines = (
        select(PayoutLineEntry.line_id)
        .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutLineEntry.ledger_entry_id)
        .where(EarningsLedgerEntry.trip_session_id.in_(given), PayoutLineEntry.active.is_(True))
    )
    sharing = (
        select(EarningsLedgerEntry.trip_session_id)
        .join(PayoutLineEntry, PayoutLineEntry.ledger_entry_id == EarningsLedgerEntry.id)
        .where(PayoutLineEntry.line_id.in_(waiting_lines))
    )

    async def affected() -> set[UUID]:
        return given | {trip_id for trip_id in await session.scalars(sharing) if trip_id}

    wanted = await affected()
    while True:
        savepoint = await session.begin_nested()
        await lock_fraud_hold_scopes(session, wanted)
        found = await affected()
        if found <= wanted:
            await savepoint.commit()
            return
        await savepoint.rollback()
        wanted = found


async def lock_trip_payments(session: AsyncSession, trip_ids: Collection[UUID]) -> LockedPayments:
    """Every batch that ever paid one of these trips. Callers hold `lock_payout_trips`."""
    return await lock_batches(
        session,
        await session.scalars(
            select(PayoutBatchLine.batch_id)
            .join(PayoutLineEntry, PayoutLineEntry.line_id == PayoutBatchLine.id)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutLineEntry.ledger_entry_id)
            .where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
        ),
    )


async def lock_batches(session: AsyncSession, batch_ids: Iterable[UUID]) -> LockedPayments:
    batches = {
        batch.id: batch
        for batch in await session.scalars(
            select(PayoutBatch)
            .where(PayoutBatch.id.in_(set(batch_ids)))
            .order_by(PayoutBatch.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }
    lines = {
        line.id: line
        for line in await session.scalars(
            select(PayoutBatchLine)
            .where(PayoutBatchLine.batch_id.in_(batches))
            .order_by(PayoutBatchLine.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }
    intents = {
        intent.payout_batch_line_id: intent
        for intent in await session.scalars(
            select(PayoutSubmissionIntent)
            .where(PayoutSubmissionIntent.payout_batch_line_id.in_(lines))
            .order_by(PayoutSubmissionIntent.payout_batch_line_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }
    parts: dict[UUID, list[PayoutLineEntry]] = {line_id: [] for line_id in lines}
    trips: dict[UUID, set[UUID]] = {line_id: set() for line_id in lines}
    for part, trip_id in (
        await session.execute(
            select(PayoutLineEntry, EarningsLedgerEntry.trip_session_id)
            .join(EarningsLedgerEntry, EarningsLedgerEntry.id == PayoutLineEntry.ledger_entry_id)
            .where(PayoutLineEntry.line_id.in_(lines))
            .order_by(PayoutLineEntry.ledger_entry_id)
        )
    ).tuples():
        assert trip_id is not None  # Only a trip's pay is ever put in a line.
        parts[part.line_id].append(part)
        trips[part.line_id].add(trip_id)
    attempted = set(
        await session.scalars(
            select(PayoutSubmissionIntent.payout_batch_line_id)
            .join(
                PayoutSubmissionAttempt,
                PayoutSubmissionAttempt.intent_id == PayoutSubmissionIntent.id,
            )
            .where(PayoutSubmissionIntent.payout_batch_line_id.in_(lines))
        )
    )
    return LockedPayments(batches, lines, intents, parts, trips, attempted)


def derive_batch_status(lines: Iterable[PayoutBatchLine]) -> str:
    statuses = {line.status for line in lines}
    if statuses == {PayoutBatchLineStatus.SUCCEEDED}:
        return PayoutBatchStatus.COMPLETED.value
    if statuses == {PayoutBatchLineStatus.FAILED}:
        return PayoutBatchStatus.FAILED.value
    if PayoutBatchLineStatus.SUBMITTED in statuses:
        return PayoutBatchStatus.SUBMITTED.value
    if statuses == {PayoutBatchLineStatus.VOID}:
        return PayoutBatchStatus.VOID.value
    return PayoutBatchStatus.RECONCILED.value


async def void_lines(
    session: AsyncSession,
    payments: LockedPayments,
    lines: Collection[PayoutBatchLine],
    reason: PayoutVoidReason,
    *,
    action: str = "worker.payout_submission.cancelled",
    actor_user_id: UUID | None = None,
    detail: dict[str, object] | None = None,
) -> None:
    """Void whole lines nothing was sent for; their pay can be sent again at once. The
    caller took them from `payments.unsent`, or holds the provider's word (D184)."""
    now = datetime.now(UTC)
    by_batch: dict[UUID, list[str]] = {}
    for line in lines:
        intent = payments.intents[line.id]
        intent.state = PayoutSubmissionIntentState.CANCELLED.value
        intent.resolved_at = now
        line.status = PayoutBatchLineStatus.VOID.value
        line.void_reason = reason.value
        line.reservation_active = False
        line.reconciled_at = now
        by_batch.setdefault(line.batch_id, []).append(str(line.id))
    for batch_id, line_ids in by_batch.items():
        payments.batches[batch_id].status = derive_batch_status(payments.batch_lines(batch_id))
        await create_audit_event(
            session,
            actor_user_id=actor_user_id,
            action=action,
            entity_type="payout_batch",
            entity_id=str(batch_id),
            metadata={"reason": reason.value, "line_ids": line_ids, **(detail or {})},
        )
    await session.flush()


async def relabel_trips(session: AsyncSession, trip_ids: Collection[UUID]) -> None:
    """Set each released entry's status from what its trip is owed: `available` while a
    part of what is left falls on it, `paid` once its trip is settled. A label only;
    what can be sent never reads it. Callers hold the driver's money."""
    entries = list(
        await session.scalars(
            select(EarningsLedgerEntry)
            .where(EarningsLedgerEntry.trip_session_id.in_(trip_ids))
            .order_by(EarningsLedgerEntry.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    cash: dict[UUID, Decimal] = {
        entry_id: amount
        for entry_id, amount in (
            await session.execute(
                select(PayoutLineEntry.ledger_entry_id, func.sum(PayoutLineEntry.amount))
                .join(PayoutBatchLine, PayoutBatchLine.id == PayoutLineEntry.line_id)
                .where(
                    PayoutLineEntry.ledger_entry_id.in_([entry.id for entry in entries]),
                    PayoutBatchLine.status == PayoutBatchLineStatus.SUCCEEDED.value,
                )
                .group_by(PayoutLineEntry.ledger_entry_id)
            )
        ).tuples()
    }
    positions = await trip_money_positions(session, entries)
    left = {scope: position.unpaid_authority for scope, position in positions.items()}
    # What is left falls on the entries that got the least cash themselves.
    for entry in sorted(entries, key=lambda item: (cash.get(item.id, ZERO), item.id)):
        if entry.entry_type == EarningsLedgerEntryType.REVERSAL.value or entry.status not in {
            EarningsLedgerEntryStatus.AVAILABLE.value,
            EarningsLedgerEntryStatus.PAID.value,
        }:
            continue
        assert entry.trip_session_id is not None  # Read by its trip.
        scope = (entry.trip_session_id, entry.currency)
        share = min(entry.amount, left[scope])
        left[scope] -= share
        entry.status = (
            EarningsLedgerEntryStatus.AVAILABLE.value
            if share > 0 or positions[scope].settled <= 0
            else EarningsLedgerEntryStatus.PAID.value
        )
    await session.flush()
