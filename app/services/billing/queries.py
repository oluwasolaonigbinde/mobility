"""Billing: queries domain operations."""

from collections.abc import Sequence
from datetime import datetime
from decimal import Decimal
from itertools import groupby
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, String, and_, cast, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from starlette import status

from app.core.errors import AppError
from app.models.billing import (
    CampaignFinancialAuthorization,
    CommercialTerms,
    FinancialAuthorizationAllocation,
    Invoice,
    InvoiceCorrection,
    PaymentGatewayEvent,
    PaymentReceipt,
    ReceiptAllocation,
    ReceiptLifecycleEvent,
    ReceiptLifecycleStatus,
    ReceiptNonReceipt,
    RefundSettlement,
    SettlementDisposition,
)
from app.models.campaign_cancellation import (
    CampaignCancellation,
    CampaignCancellationDisposition,
    CampaignCancellationSettlementRevision,
)
from app.models.user import User, UserRole, UserStatus
from app.services.billing.common import _stored_aware_utc, signed_note
from app.services.campaigns import get_required_advertiser_context

# REQ-325a (P1): after these cancellations nothing more can be owed, so no payment is taken.
NO_PAYMENT_DISPOSITIONS = frozenset(
    {
        CampaignCancellationDisposition.CASH_REFUND_DUE.value,
        CampaignCancellationDisposition.NO_SETTLEMENT.value,
    }
)


async def cancellation_refuses_payment(session: AsyncSession, campaign_id: UUID) -> str | None:
    """Return the refusing cancellation disposition, or None when payments are accepted."""
    disposition = await session.scalar(
        select(CampaignCancellation.disposition).where(
            CampaignCancellation.campaign_id == campaign_id
        )
    )
    return disposition if disposition in NO_PAYMENT_DISPOSITIONS else None


async def refuse_payment_after_cancellation(session: AsyncSession, campaign_id: UUID) -> None:
    if await cancellation_refuses_payment(session, campaign_id) is not None:
        raise AppError(
            "CAMPAIGN_CANCELLED_NO_PAYMENT",
            "This campaign was cancelled and takes no further payment",
            status_code=status.HTTP_409_CONFLICT,
        )


async def not_received_receipt_ids(session: AsyncSession, receipt_ids) -> set[UUID]:
    ids = set(receipt_ids)
    if not ids:
        return set()
    return set(
        await session.scalars(
            select(ReceiptNonReceipt.receipt_id).where(ReceiptNonReceipt.receipt_id.in_(ids))
        )
    )


async def _snapshot_counted_allocations(
    session: AsyncSession, cancellation: CampaignCancellation
) -> list[dict] | None:
    """The revision-1 counted allocations, or None for a snapshot that predates them."""
    snapshot = await session.scalar(
        select(CampaignCancellationSettlementRevision.snapshot).where(
            CampaignCancellationSettlementRevision.cancellation_id == cancellation.id,
            CampaignCancellationSettlementRevision.revision_number == 1,
        )
    )
    return counted_allocations_from(snapshot)


def counted_allocations_from(snapshot: dict | None) -> list[dict] | None:
    if snapshot is None or "counted_allocations" not in snapshot:
        return None
    return [
        {
            "allocation_id": UUID(item["allocation_id"]),
            "receipt_id": UUID(item["receipt_id"]),
            "amount": Decimal(item["amount"]),
        }
        for item in snapshot["counted_allocations"]
    ]


async def cancellation_counted_allocations(
    session: AsyncSession, cancellation: CampaignCancellation
) -> list[dict]:
    """The allocations frozen into ``refundable_amount`` by the revision-1 snapshot."""
    counted = await _snapshot_counted_allocations(session, cancellation)
    if counted is None:
        raise AppError(
            "CANCELLATION_SNAPSHOT_INCOMPLETE",
            "The cancellation snapshot does not record its counted allocations",
            status_code=status.HTTP_409_CONFLICT,
        )
    return counted


async def cancellation_refund_position(
    session: AsyncSession,
    cancellation: CampaignCancellation,
    *,
    counted: list[dict] | None = None,
) -> dict[str, Decimal]:
    """REQ-325b: one refund position shared by refund recording and the closeout read."""
    if counted is None:
        counted = await cancellation_counted_allocations(session, cancellation)
    refunds = (
        await session.execute(
            select(RefundSettlement.receipt_id, func.sum(RefundSettlement.amount))
            .where(
                RefundSettlement.cancellation_id == cancellation.id,
                RefundSettlement.disposition == SettlementDisposition.REFUND_RECORDED,
            )
            .group_by(RefundSettlement.receipt_id)
        )
    ).all()
    not_received = await not_received_receipt_ids(
        session, {item["receipt_id"] for item in counted} | {row[0] for row in refunds}
    )
    return refund_position_from(cancellation, counted, refunds, not_received)


def refund_position_from(
    cancellation: CampaignCancellation,
    counted: list[dict],
    refunds: Sequence[Any],
    not_received: set[UUID],
) -> dict[str, Decimal]:
    """The refund position from loaded facts: ``refunds`` holds (receipt_id,
    total recorded refund) pairs, one per receipt of this cancellation."""
    zero = Decimal("0.00")
    not_received_counted = sum(
        (item["amount"] for item in counted if item["receipt_id"] in not_received), zero
    )
    refunded_received = sum(
        (Decimal(total) for receipt_id, total in refunds if receipt_id not in not_received), zero
    )
    owed_back = sum(
        (Decimal(total) for receipt_id, total in refunds if receipt_id in not_received), zero
    )
    refundable = Decimal(cancellation.refundable_amount)
    return {
        "refundable_amount": refundable,
        "not_received_counted": not_received_counted,
        "refunded_received": refunded_received,
        "refund_still_due": max(zero, refundable - not_received_counted - refunded_received),
        "owed_back": owed_back,
    }


async def cancellation_refundable_payments(
    session: AsyncSession,
    cancellation: CampaignCancellation,
    *,
    counted: list[dict],
    position: dict[str, Decimal],
) -> list[dict]:
    """Each counted payment's `refund_due`: the most `record_refund_settlement`
    accepts for it now. It applies the write's limits on the same facts: the
    payment's counted amount, its allocation to the terms and its own amount
    (each less refunds already recorded against it), the cancellation's
    refundable amount less its refunds, and `refund_still_due`. Payments not
    received and payments with nothing left are left out."""
    zero = Decimal("0.00")
    if cancellation.disposition != CampaignCancellationDisposition.CASH_REFUND_DUE.value:
        return []
    counted_by_receipt: dict[UUID, Decimal] = {}
    for item in counted:
        counted_by_receipt[item["receipt_id"]] = (
            counted_by_receipt.get(item["receipt_id"], zero) + item["amount"]
        )
    receipt_ids = set(counted_by_receipt) - await not_received_receipt_ids(
        session, set(counted_by_receipt)
    )
    if not receipt_ids:
        return []
    refunds = (
        await session.execute(
            select(
                RefundSettlement.receipt_id,
                RefundSettlement.cancellation_id,
                RefundSettlement.commercial_terms_id,
                func.sum(RefundSettlement.amount),
            )
            .where(
                RefundSettlement.disposition == SettlementDisposition.REFUND_RECORDED,
                (RefundSettlement.receipt_id.in_(receipt_ids))
                | (RefundSettlement.cancellation_id == cancellation.id),
            )
            .group_by(
                RefundSettlement.receipt_id,
                RefundSettlement.cancellation_id,
                RefundSettlement.commercial_terms_id,
            )
        )
    ).all()
    allocated: dict[UUID, Decimal] = {
        receipt_id: Decimal(amount)
        for receipt_id, amount in (
            await session.execute(
                select(ReceiptAllocation.receipt_id, ReceiptAllocation.amount).where(
                    ReceiptAllocation.receipt_id.in_(receipt_ids),
                    ReceiptAllocation.commercial_terms_id == cancellation.commercial_terms_id,
                )
            )
        ).tuples()
    }
    receipt_amounts: dict[UUID, Decimal] = {
        receipt_id: Decimal(amount)
        for receipt_id, amount in (
            await session.execute(
                select(PaymentReceipt.id, PaymentReceipt.amount).where(
                    PaymentReceipt.id.in_(receipt_ids)
                )
            )
        ).tuples()
    }
    # A payment not yet reversed that also funds other terms: recording its
    # refund reverses all of it, so the one-step dialog leaves it out.
    reversed_ids = set(
        await session.scalars(
            select(ReceiptLifecycleEvent.receipt_id).where(
                ReceiptLifecycleEvent.receipt_id.in_(receipt_ids),
                ReceiptLifecycleEvent.status == ReceiptLifecycleStatus.REVERSED,
            )
        )
    )
    shared_ids = set(
        await session.scalars(
            select(ReceiptAllocation.receipt_id).where(
                ReceiptAllocation.receipt_id.in_(receipt_ids),
                ReceiptAllocation.commercial_terms_id != cancellation.commercial_terms_id,
            )
        )
    )
    cancellation_left = Decimal(cancellation.refundable_amount) - sum(
        (Decimal(total) for _, owner, _, total in refunds if owner == cancellation.id), zero
    )
    payments = []
    for receipt_id in sorted(receipt_ids, key=str):
        if receipt_id not in allocated:
            continue

        def refunded(*, under_cancellation=False, under_terms=False, rid=receipt_id) -> Decimal:
            return sum(
                (
                    Decimal(total)
                    for receipt, owner, terms_id, total in refunds
                    if receipt == rid
                    and (not under_cancellation or owner == cancellation.id)
                    and (not under_terms or terms_id == cancellation.commercial_terms_id)
                ),
                zero,
            )

        due = min(
            counted_by_receipt[receipt_id] - refunded(under_cancellation=True),
            allocated[receipt_id] - refunded(under_terms=True),
            receipt_amounts[receipt_id] - refunded(),
            cancellation_left,
            position["refund_still_due"],
        )
        if due > 0:
            payments.append(
                {
                    "receipt_id": receipt_id,
                    "refund_due": due,
                    "split": receipt_id in shared_ids and receipt_id not in reversed_ids,
                }
            )
    return payments


async def campaign_settlement_position(
    session: AsyncSession, *, campaign_id: UUID, limit: int, offset: int
) -> dict:
    cancellation = await session.scalar(
        select(CampaignCancellation).where(CampaignCancellation.campaign_id == campaign_id)
    )
    cancellation_read = None
    if cancellation is not None:
        # An older snapshot without counted allocations leaves the refund position unknown.
        counted = await _snapshot_counted_allocations(session, cancellation)
        position = (
            await cancellation_refund_position(session, cancellation, counted=counted)
            if counted is not None
            else None
        )
        cancellation_read = {
            "cutoff_at": cancellation.cutoff_at,
            "disposition": cancellation.disposition,
            "currency": cancellation.currency,
            "refundable_amount": cancellation.refundable_amount,
            "refund_still_due": position["refund_still_due"] if position else None,
            "owed_back": position["owed_back"] if position else None,
            "payments": (
                await cancellation_refundable_payments(
                    session, cancellation, counted=counted, position=position
                )
                if counted is not None and position is not None
                else []
            ),
        }
    query = select(RefundSettlement).where(RefundSettlement.campaign_id == campaign_id)
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    settlements = (
        await session.scalars(
            query.order_by(RefundSettlement.recorded_at.desc(), RefundSettlement.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return {
        "cancellation": cancellation_read,
        "settlements": [
            {
                "id": item.id,
                "disposition": item.disposition,
                "currency": item.currency,
                "amount": item.amount,
                "recorded_at": item.recorded_at,
            }
            for item in settlements
        ],
        "settlements_total": total,
    }


async def unapplied_gateway_receipts(session: AsyncSession, *, campaign_id: UUID) -> list[dict]:
    """The part of each online payment for this campaign that went to no invoice: paid
    after a cancellation, or more than was owed.

    Staff return it outside Cardvert. A payment with no part applied is then reversed, and
    stays listed; one partly applied is not, since that would undo the applied part too.
    """
    applied = (
        select(func.coalesce(func.sum(ReceiptAllocation.amount), 0))
        .where(ReceiptAllocation.receipt_id == PaymentReceipt.id)
        .correlate(PaymentReceipt)
        .scalar_subquery()
    )
    receipts = await session.execute(
        select(PaymentReceipt, applied)
        .join(
            ReceiptLifecycleEvent,
            (ReceiptLifecycleEvent.receipt_id == PaymentReceipt.id)
            & (ReceiptLifecycleEvent.status == ReceiptLifecycleStatus.CONFIRMED),
        )
        .join(
            PaymentGatewayEvent, PaymentGatewayEvent.id == ReceiptLifecycleEvent.provider_event_id
        )
        .join(
            CommercialTerms,
            cast(CommercialTerms.id, String)
            == func.lower(PaymentGatewayEvent.commercial_terms_reference),
        )
        .where(
            CommercialTerms.campaign_id == campaign_id,
            CommercialTerms.organization_id == PaymentReceipt.organization_id,
            applied < PaymentReceipt.amount,
        )
        .order_by(PaymentReceipt.observed_at, PaymentReceipt.id)
    )
    return [
        {
            "receipt_id": receipt.id,
            "amount": receipt.amount - applied_amount,
            "currency": receipt.currency,
            "observed_at": receipt.observed_at,
            "status": await _receipt_status(session, receipt.id),
            "partly_applied": applied_amount > 0,
        }
        for receipt, applied_amount in receipts.tuples()
    ]


def terms_money_held_clause() -> ColumnElement[bool]:
    """Cleared money held for these terms (CommercialTerms rows): a payment applied to
    them, or an online payment for them, applied or not, that was not given back."""

    def reversed_(receipt_id) -> ColumnElement[bool]:
        event = aliased(ReceiptLifecycleEvent)
        return exists().where(
            event.receipt_id == receipt_id, event.status == ReceiptLifecycleStatus.REVERSED
        )

    applied = exists().where(
        ReceiptAllocation.commercial_terms_id == CommercialTerms.id,
        ~reversed_(ReceiptAllocation.receipt_id),
    )
    given_back = exists().where(
        ReceiptLifecycleEvent.provider_event_id == PaymentGatewayEvent.id,
        reversed_(ReceiptLifecycleEvent.receipt_id),
    )
    paid_online = exists().where(
        PaymentGatewayEvent.event_type == "payment_confirmed",
        func.lower(PaymentGatewayEvent.commercial_terms_reference)
        == cast(CommercialTerms.id, String),
        ~given_back,
    )
    return or_(applied, paid_online)


async def _receipt_status(session: AsyncSession, receipt_id: UUID) -> str | None:
    return await session.scalar(
        select(ReceiptLifecycleEvent.status)
        .where(ReceiptLifecycleEvent.receipt_id == receipt_id)
        .order_by(ReceiptLifecycleEvent.sequence_number.desc())
        .limit(1)
    )


async def billing_history(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    organization_id: UUID | None = None,
) -> list[dict]:
    actor = await session.get(User, actor_user_id)
    if actor is None or actor.status != UserStatus.ACTIVE:
        raise AppError(
            "BILLING_HISTORY_NOT_FOUND", "Billing history was not found", status_code=404
        )
    if actor.role == UserRole.ADMIN:
        if organization_id is None:
            raise AppError(
                "ORGANIZATION_REQUIRED",
                "organization_id is required for an administrator",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        scoped_organization_id = organization_id
    else:
        organization, _ = await get_required_advertiser_context(
            session, actor_user_id, require_write=False
        )
        if organization_id is not None and organization.id != organization_id:
            raise AppError(
                "BILLING_HISTORY_NOT_FOUND", "Billing history was not found", status_code=404
            )
        scoped_organization_id = organization.id
    receipts = list(
        await session.scalars(
            select(PaymentReceipt)
            .where(PaymentReceipt.organization_id == scoped_organization_id)
            .order_by(PaymentReceipt.observed_at.desc(), PaymentReceipt.id.desc())
        )
    )
    history: list[dict] = []
    for receipt in receipts:
        events = list(
            await session.scalars(
                select(ReceiptLifecycleEvent)
                .where(ReceiptLifecycleEvent.receipt_id == receipt.id)
                .order_by(ReceiptLifecycleEvent.sequence_number)
            )
        )
        allocations = list(
            await session.scalars(
                select(ReceiptAllocation).where(ReceiptAllocation.receipt_id == receipt.id)
            )
        )
        non_receipt = await session.scalar(
            select(ReceiptNonReceipt).where(ReceiptNonReceipt.receipt_id == receipt.id)
        )
        # REQ-325b: refunds paid against money that never arrived are owed back.
        owed_back = (
            Decimal(
                await session.scalar(
                    select(func.coalesce(func.sum(RefundSettlement.amount), 0)).where(
                        RefundSettlement.receipt_id == receipt.id,
                        RefundSettlement.disposition == SettlementDisposition.REFUND_RECORDED,
                    )
                )
                or 0
            )
            if non_receipt is not None
            else Decimal("0.00")
        )
        history.append(
            {
                "receipt": receipt,
                "events": events,
                "allocations": allocations,
                "current_status": events[-1].status if events else None,
                "not_received": non_receipt is not None,
                "not_received_reason": non_receipt.reason if non_receipt is not None else None,
                "owed_back_amount": owed_back.quantize(Decimal("0.01")),
            }
        )
    return history


async def _commercial_terms_for_campaign(
    session: AsyncSession,
    campaign_id: UUID,
    *,
    design_change_id: UUID | None = None,
    lock: bool = False,
) -> CommercialTerms | None:
    """The campaign's own terms, or those of one of its design changes."""
    statement = select(CommercialTerms).where(
        CommercialTerms.campaign_id == campaign_id,
        CommercialTerms.design_change_id == design_change_id,
    )
    if lock:
        statement = statement.with_for_update()
    return await session.scalar(statement)


def _active_receipt_predicate(receipt_table):
    return (
        exists().where(
            ReceiptLifecycleEvent.receipt_id == receipt_table.c.id,
            ReceiptLifecycleEvent.status == ReceiptLifecycleStatus.CONFIRMED,
        ),
        ~exists().where(
            ReceiptLifecycleEvent.receipt_id == receipt_table.c.id,
            ReceiptLifecycleEvent.status == ReceiptLifecycleStatus.REVERSED,
        ),
    )


def approval_in_force_clause() -> ColumnElement[bool]:
    """A CampaignFinancialAuthorization row that is its campaign's newest approval and has
    no reversed payment behind it. An earlier approval never takes over, and a payment
    made since does not bring this one back: Finance approves again (D239)."""
    newer = aliased(CampaignFinancialAuthorization)
    newest = (
        select(newer.id)
        .where(
            newer.campaign_id == CampaignFinancialAuthorization.campaign_id,
            newer.effective_from <= func.clock_timestamp(),
        )
        .order_by(newer.effective_from.desc(), newer.revision_number.desc())
        .limit(1)
        .correlate(CampaignFinancialAuthorization)
        .scalar_subquery()
    )
    payment_reversed = (
        exists()
        .where(
            FinancialAuthorizationAllocation.authorization_id == CampaignFinancialAuthorization.id,
            ReceiptAllocation.id == FinancialAuthorizationAllocation.receipt_allocation_id,
            ReceiptLifecycleEvent.receipt_id == ReceiptAllocation.receipt_id,
            ReceiptLifecycleEvent.status == ReceiptLifecycleStatus.REVERSED,
        )
        .correlate(CampaignFinancialAuthorization)
    )
    return and_(CampaignFinancialAuthorization.id == newest, ~payment_reversed)


async def _active_cash_allocations(
    session: AsyncSession, commercial_terms_id: UUID
) -> list[ReceiptAllocation]:
    receipt = PaymentReceipt.__table__.alias("financial_authority_receipt")
    confirmed, not_reversed = _active_receipt_predicate(receipt)
    return list(
        await session.scalars(
            select(ReceiptAllocation)
            .join(receipt, receipt.c.id == ReceiptAllocation.receipt_id)
            .where(
                ReceiptAllocation.commercial_terms_id == commercial_terms_id,
                confirmed,
                not_reversed,
            )
            .order_by(ReceiptAllocation.allocated_at, ReceiptAllocation.id)
        )
    )


async def paid_amount(session: AsyncSession, commercial_terms_id: UUID) -> Decimal:
    """Confirmed payments, not reversed, put towards these terms."""
    return sum(
        (
            Decimal(row.amount)
            for row in await _active_cash_allocations(session, commercial_terms_id)
        ),
        Decimal("0.00"),
    )


async def amount_owed(session: AsyncSession, terms: CommercialTerms) -> Decimal:
    """What the advertiser must still pay on one invoice, the campaign's own or a new
    design's: nothing once a cancellation or a design that won't be printed closed it."""
    from app.services.design_changes import design_wont_print

    if await cancellation_refuses_payment(
        session, terms.campaign_id
    ) is not None or await design_wont_print(session, terms.design_change_id):
        return Decimal("0.00")
    price = await effective_invoice_obligation(session, commercial_terms_id=terms.id)
    return max(price - await paid_amount(session, terms.id), Decimal("0.00"))


async def cancellation_refund(
    session: AsyncSession, campaign_id: UUID
) -> tuple[Decimal, Decimal] | None:
    """What a cancelled campaign's advertiser still gets back, and what was returned; none
    unless the cancellation recorded a refund due."""
    cancellation = await session.scalar(
        select(CampaignCancellation).where(
            CampaignCancellation.campaign_id == campaign_id,
            CampaignCancellation.disposition
            == CampaignCancellationDisposition.CASH_REFUND_DUE.value,
        )
    )
    if cancellation is None:
        return None
    position = await cancellation_refund_position(session, cancellation)
    return position["refund_still_due"], position["refunded_received"]


async def adjusted_invoice_obligation(session: AsyncSession, invoice_id: UUID) -> Decimal:
    invoice = await session.get(Invoice, invoice_id)
    if invoice is None:
        raise AppError("INVOICE_NOT_FOUND", "Invoice was not found", status_code=404)
    return await effective_invoice_obligation(
        session, commercial_terms_id=invoice.commercial_terms_id
    )


async def effective_invoice_obligation(
    session: AsyncSession, *, commercial_terms_id: UUID
) -> Decimal:
    terms = await session.get(CommercialTerms, commercial_terms_id)
    if terms is None:
        raise AppError(
            "COMMERCIAL_TERMS_NOT_FOUND", "Commercial terms were not found", status_code=404
        )
    price, changes = await _price_and_changes(session, terms)
    return price + sum((change for _, change in changes), Decimal("0.00"))


async def _price_and_changes(
    session: AsyncSession, terms: CommercialTerms
) -> tuple[Decimal, list[tuple[datetime, Decimal]]]:
    """The price first invoiced, the accepted one while there is no invoice, and when each
    credit or debit note changed it by how much."""
    invoice = await session.scalar(select(Invoice).where(Invoice.commercial_terms_id == terms.id))
    if invoice is None:
        return Decimal(terms.gross_amount), []
    notes = await session.scalars(
        select(InvoiceCorrection).where(InvoiceCorrection.invoice_id == invoice.id)
    )
    return Decimal(invoice.gross_amount), [
        (
            _stored_aware_utc(note.created_at),
            signed_note(note.correction_type, Decimal(note.gross_amount)),
        )
        for note in notes
    ]


async def last_paid_in_full(
    session: AsyncSession, terms: CommercialTerms
) -> tuple[datetime | None, bool]:
    """When the price last paid in full became so, and whether nothing is owed now: the first
    moment when the payments received by then covered both the price of that moment and the
    price last paid. So a debit note counts from its payment, and one taken back by a credit
    note never. What came at one moment counts together. Reversed payments never count. A
    price of zero is not paid."""
    price, changes = await _price_and_changes(session, terms)
    steps = [(at, Decimal("0.00"), change) for at, change in changes] + [
        (_stored_aware_utc(row.allocated_at), Decimal(row.amount), Decimal("0.00"))
        for row in await _active_cash_allocations(session, terms.id)
    ]
    paid, covered, moments = Decimal("0.00"), False, []
    for at, together in groupby(sorted(steps), key=lambda step: step[0]):
        for _, payment, change in together:
            paid, price = paid + payment, price + change
        covered = paid >= price > 0
        if covered:
            moments.append((at, paid, price))
    if not moments:
        return None, False
    last_price = moments[-1][2]
    return next(at for at, paid_by_then, _ in moments if paid_by_then >= last_price), covered


async def paid_in_full_since(session: AsyncSession, terms: CommercialTerms) -> datetime | None:
    """The same, only while nothing is owed. `work_sources._paid_in_full` and
    `work_sources.paid_in_full_at` are its SQL twins."""
    since, covered = await last_paid_in_full(session, terms)
    return since if covered else None
