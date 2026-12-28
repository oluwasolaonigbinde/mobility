"""Settled weeks of demo work, using frozen payout instructions and verified evidence."""

import hashlib
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from uuid import NAMESPACE_URL, uuid4, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import event, select

from app.adapters.disbursement.provider import (
    DisbursementInstruction,
    FakeDisbursementAdapter,
    VerifiedLineEvidence,
)
from app.models.disbursement import (
    PayoutBatch,
    PayoutBatchLine,
    PayoutLineEntry,
    PayoutSubmissionIntent,
)
from app.models.payee import Payee, PayeeBankAccount, PayeeBankAccountVersion, PayeeVersion
from app.models.payout import EarningsLedgerEntry, PayoutCalculation
from app.models.trip import TripSession
from app.seeds.history import initial_action_history
from app.services.disbursements import _apply_verified_line_evidence, queue_driver_payments
from app.services.earnings_release import release_pending_earnings_for_trip
from app.services.payout_selection import DriverPay, ReadyEntry, last_ended_week, trip_pay_week
from app.services.trip_processing import process_ended_trip


def workday_route(trip_key, car_offset=0.0):
    """Repeated delivery rounds inside the frozen Abuja target; no money override.

    Each car keeps its own nearby path: copied GPS across drivers is route replay.
    """
    from app.seeds.rich import _interpolate_corridor

    lap = _interpolate_corridor(
        ((9.012, 7.450), (9.070, 7.450), (9.070, 7.500), (9.012, 7.500), (9.012, 7.450)),
        61,
    )
    laps = 4 if trip_key == "demo-trip-0" else 5
    # Finish at the next delivery stop, rather than fabricating a closed loop.
    return [(lat + car_offset, lon - car_offset) for lat, lon in lap[:-1] * laps + [lap[1]]]


def workday_processing_time(trip):
    return trip.ended_at + timedelta(minutes=5) if trip.trip_metadata.get("full_workday") else None


async def settle_demo_driver_history(
    session, *, driver_profile_id, staff, settings, campaign_ids=None, protected_entry_ids=()
):
    """Pay each ended week of the driver's demo work with one transfer."""
    entries = (
        await session.scalars(
            select(EarningsLedgerEntry).where(
                EarningsLedgerEntry.driver_profile_id == driver_profile_id,
                EarningsLedgerEntry.entry_type == "trip_payout",
                EarningsLedgerEntry.status.in_(["pending", "available"]),
                *(
                    [EarningsLedgerEntry.campaign_id.in_(campaign_ids)]
                    if campaign_ids is not None
                    else []
                ),
                EarningsLedgerEntry.id.not_in(protected_entry_ids),
                ~select(PayoutLineEntry.line_id)
                .where(PayoutLineEntry.ledger_entry_id == EarningsLedgerEntry.id)
                .exists(),
            )
        )
    ).all()
    last_week = last_ended_week(datetime.now(UTC))
    by_week = {}
    for entry in entries:
        calculation = await session.get(PayoutCalculation, entry.payout_calculation_id)
        days = calculation.amount_by_day or {} if calculation else {}
        trip = await session.get(TripSession, entry.trip_session_id)
        if not days or trip_pay_week(trip) > last_week or entry.amount <= Decimal(0):
            continue
        if len(days) != 1:
            raise ValueError("The demo workday must not cross Lagos midnight")
        processing = await process_ended_trip(
            session, trip_id=trip.id, settings=settings, now=workday_processing_time(trip)
        )
        released = await release_pending_earnings_for_trip(
            session, trip_id=entry.trip_session_id, settings=settings
        )
        if entry.status != "available" or not released.assessment_current or released.hold_active:
            if campaign_ids is not None:
                continue
            from app.models.trip_analytics import FraudFlag

            flags = (
                await session.scalars(
                    select(FraudFlag.flag_type).where(
                        FraudFlag.trip_session_id == entry.trip_session_id
                    )
                )
            ).all()
            raise ValueError(
                f"Demo workday {next(iter(days))} release refused: {released}, "
                f"status={entry.status}, flags={flags}, processing={processing}"
            )
        by_week.setdefault(trip_pay_week(trip), []).append(entry)

    for week, week_entries in sorted(by_week.items()):
        await seed_transfer(
            session,
            # A later seed can find more pay in a week it has already paid.
            key=uuid5(
                NAMESPACE_URL,
                f"cardvert-driver-history:{driver_profile_id}:{week}"
                f":{min(entry.id for entry in week_entries)}",
            ),
            entries=week_entries,
            paid_at=pay_monday(week),
            maker=staff[4],
            checker=staff[0],
        )
    await session.flush()


def pay_monday(week: date) -> datetime:
    """When the pay of a week usually goes out: the Monday after it."""
    return datetime.combine(week + timedelta(days=7), time(2), ZoneInfo("Africa/Lagos")).astimezone(
        UTC
    )


async def seed_transfer(session, *, key, entries, paid_at, maker, checker, outcome="succeeded"):
    """One past transfer of these entries to their driver, made and confirmed by the
    real services and dated when it was paid."""
    driver_profile_id = entries[0].driver_profile_id
    payee = await session.scalar(select(Payee).where(Payee.subject_id == driver_profile_id))
    version = await session.scalar(
        select(PayeeVersion)
        .where(PayeeVersion.payee_id == payee.id)
        .order_by(PayeeVersion.version.desc())
    )
    account = await session.scalar(
        select(PayeeBankAccountVersion)
        .join(PayeeBankAccount)
        .where(PayeeBankAccount.payee_id == payee.id)
        .order_by(PayeeBankAccountVersion.version.desc())
    )
    pay = DriverPay(
        driver_profile_id=driver_profile_id,
        payee_subject_id=driver_profile_id,
        currency="NGN",
        fleet_name=None,
        payee_version=version,
        account_version=account,
        new_bank_account=False,
        refused_account=False,
        entries=tuple(
            [
                ReadyEntry(
                    entry, await session.get(TripSession, entry.trip_session_id), entry.amount
                )
                for entry in entries
            ]
        ),
        debts=(),
    )

    def date_new_line(_session, _context, _instances):
        for row in _session.new:
            if isinstance(row, PayoutBatchLine):
                row.created_at = paid_at

    # Historical transfers retain their actual maker/checker provenance. The
    # separate automatic scenario uses the real automatic approval service.
    with initial_action_history(session, paid_at):
        batch = PayoutBatch(
            id=key,
            status="reserved",
            currency="NGN",
            created_by_user_id=maker.id,
            approved_by_user_id=maker.id,
            approved_at=paid_at,
            created_at=paid_at,
        )
        event.listen(session.sync_session, "before_flush", date_new_line)
        try:
            [line] = await queue_driver_payments(
                session, batch=batch, pays=[pay], provider_name="fake"
            )
        finally:
            event.remove(session.sync_session, "before_flush", date_new_line)
        submission = await FakeDisbursementAdapter().submit_batch(
            batch_id=str(batch.id),
            instructions=(
                DisbursementInstruction(
                    line_id=str(line.id),
                    idempotency_key=line.idempotency_key,
                    instruction=line.instruction,
                    instruction_fingerprint=line.instruction_fingerprint,
                ),
            ),
        )
        reference = submission.line_references[str(line.id)]
        intent = await session.scalar(
            select(PayoutSubmissionIntent).where(
                PayoutSubmissionIntent.payout_batch_line_id == line.id
            )
        )
        intent.state = "claimed"
        intent.generation = 1
        intent.claim_token = uuid4()
        intent.claim_action = "submit"
        intent.claim_expires_at = paid_at + timedelta(minutes=5)
        await session.flush()
        intent.state = "resolved"
        intent.claim_token = intent.claim_action = intent.claim_expires_at = None
        intent.provider_submission_reference = submission.provider_reference
        intent.provider_transfer_reference = reference
        intent.resolved_at = paid_at
        batch.submitted_at = paid_at
        batch.status = "submitted"
        line.status = "submitted"
        line.provider_transfer_reference = reference
        await session.flush()

        # Date the initial reconciliation transition, never an existing final row.
        # The service still owns the outcome and the reservation release.
        def initial_reconciliation(_session, _context, _instances):
            if line in _session.dirty and line.status == outcome:
                line.reconciled_at = paid_at

        event.listen(session.sync_session, "before_flush", initial_reconciliation)
        try:
            await _apply_verified_line_evidence(
                session,
                evidence=VerifiedLineEvidence(
                    provider_transfer_reference=reference,
                    provider_event_id=f"DEMO-EVENT-{line.id.hex}",
                    outcome=outcome,
                    occurred_at=paid_at,
                    evidence_fingerprint=hashlib.sha256(line.id.bytes).hexdigest(),
                ),
                source="poll",
                reason="Checked driver's bank details",
                actor_user_id=checker.id,
            )
        finally:
            event.remove(session.sync_session, "before_flush", initial_reconciliation)
