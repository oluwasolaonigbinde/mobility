"""Finance's advertiser-money lists (REQ-346 round 3).

Each queue list is built from the work source's own clause, so a count equals
the list it opens: `to_invoice` and `to_fund` in SQL, `refunds_due` here in
Python (it needs each cancellation's refund position), as `contacts` is.
"""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.models.billing import (
    CommercialTerms,
    Invoice,
    InvoiceStatus,
    PaymentReceipt,
    ReceiptAllocation,
    ReceiptLifecycleEvent,
    ReceiptNonReceipt,
    RefundSettlement,
    SettlementDisposition,
)
from app.models.campaign import Campaign
from app.models.campaign_cancellation import (
    CampaignCancellation,
    CampaignCancellationDisposition,
    CampaignCancellationSettlementRevision,
)
from app.models.campaign_design_change import CampaignDesignChange
from app.models.organization import AdvertiserOrganization
from app.services.billing.invoices import configured_invoice_issuer, invoice_payment_status
from app.services.billing.queries import (
    counted_allocations_from,
    effective_invoice_obligation,
    refund_position_from,
    terms_money_held_clause,
)
from app.services.campaign_lifecycle import campaign_status_expression
from app.services.payouts.common import lagos_day_for
from app.services.staff_overview import lagos_month_utc_range, received_in_month_clause
from app.services.work_sources import to_fund_clause, to_fund_since, to_invoice_clause

ZERO = Decimal("0.00")
MONEY_QUEUES = ("to_invoice", "to_fund", "refunds_due")


def _page(limit: int, offset: int) -> None:
    if not 1 <= limit <= 100 or offset < 0:
        raise AppError("PAGE_INVALID", "Choose a valid result page", status_code=422)


def _escaped(term: str) -> str:
    return term.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def refunds_due_rows(session: AsyncSession) -> list[dict[str, Any]]:
    """Cancellations with a refund still due, or a credit settlement due and not
    yet recorded, oldest first. Overpayments are not listed (A8)."""
    rows = (
        await session.execute(
            select(CampaignCancellation, Campaign.name, AdvertiserOrganization.name)
            .join(Campaign, Campaign.id == CampaignCancellation.campaign_id)
            .join(
                AdvertiserOrganization,
                AdvertiserOrganization.id == CampaignCancellation.organization_id,
            )
            .where(
                CampaignCancellation.disposition.in_(
                    (
                        CampaignCancellationDisposition.CASH_REFUND_DUE.value,
                        CampaignCancellationDisposition.CREDIT_SETTLEMENT_DUE.value,
                    )
                )
            )
            .order_by(CampaignCancellation.created_at, CampaignCancellation.id)
        )
    ).all()
    if not rows:
        return []
    cancellation_ids = [row[0].id for row in rows]
    snapshots = dict(
        (
            await session.execute(
                select(
                    CampaignCancellationSettlementRevision.cancellation_id,
                    CampaignCancellationSettlementRevision.snapshot,
                ).where(
                    CampaignCancellationSettlementRevision.cancellation_id.in_(cancellation_ids),
                    CampaignCancellationSettlementRevision.revision_number == 1,
                )
            )
        )
        .tuples()
        .all()
    )
    refunds: dict[UUID | None, list[tuple[UUID | None, Decimal]]] = {}
    for cancellation_id, receipt_id, total in (
        await session.execute(
            select(
                RefundSettlement.cancellation_id,
                RefundSettlement.receipt_id,
                func.sum(RefundSettlement.amount),
            )
            .where(
                RefundSettlement.cancellation_id.in_(cancellation_ids),
                RefundSettlement.disposition == SettlementDisposition.REFUND_RECORDED,
            )
            .group_by(RefundSettlement.cancellation_id, RefundSettlement.receipt_id)
        )
    ).tuples():
        refunds.setdefault(cancellation_id, []).append((receipt_id, total))
    counted_by_id = {
        cancellation_id: counted_allocations_from(snapshot)
        for cancellation_id, snapshot in snapshots.items()
    }
    receipt_ids = {
        item["receipt_id"] for counted in counted_by_id.values() for item in counted or []
    } | {receipt_id for rows_ in refunds.values() for receipt_id, _ in rows_}
    not_received = (
        set(
            await session.scalars(
                select(ReceiptNonReceipt.receipt_id).where(
                    ReceiptNonReceipt.receipt_id.in_(receipt_ids)
                )
            )
        )
        if receipt_ids
        else set()
    )
    settled_campaigns = set(
        await session.scalars(
            select(RefundSettlement.campaign_id).where(
                RefundSettlement.campaign_id.in_({row[0].campaign_id for row in rows}),
                RefundSettlement.disposition
                == SettlementDisposition.CREDIT_SETTLEMENT_RECORDED.value,
            )
        )
    )
    items = []
    for cancellation, campaign_name, organization_name in rows:
        if cancellation.disposition == CampaignCancellationDisposition.CASH_REFUND_DUE.value:
            counted = counted_by_id.get(cancellation.id)
            if counted is None:
                continue
            position = refund_position_from(
                cancellation, counted, refunds.get(cancellation.id, []), not_received
            )
            if position["refund_still_due"] <= 0:
                continue
            kind, amount = "refund", position["refund_still_due"]
        else:
            if cancellation.campaign_id in settled_campaigns:
                continue
            kind, amount = "credit_settlement", None
        items.append(
            {
                "campaign_id": cancellation.campaign_id,
                "campaign_name": campaign_name,
                "organization_id": cancellation.organization_id,
                "organization_name": organization_name,
                "since": cancellation.created_at,
                "amount": amount,
                "currency": cancellation.currency,
                "kind": kind,
            }
        )
    return items


async def money_queue_rows(
    session: AsyncSession,
    *,
    queue: str,
    settings: Settings,
    organization_id: UUID | None = None,
    campaign_id: UUID | None = None,
    limit: int = 25,
    offset: int = 0,
) -> dict[str, Any]:
    """One list per campaign-level money queue, from the queue's own clause."""
    _page(limit, offset)
    extra: dict[str, Any] = {}
    if queue == "refunds_due":
        rows = await refunds_due_rows(session)
        if organization_id is not None:
            rows = [row for row in rows if row["organization_id"] == organization_id]
        if campaign_id is not None:
            rows = [row for row in rows if row["campaign_id"] == campaign_id]
        total = len(rows)
        items = rows[offset : offset + limit]
    elif queue in {"to_invoice", "to_fund"}:
        items, total = await _terms_queue_rows(
            session,
            queue=queue,
            organization_id=organization_id,
            campaign_id=campaign_id,
            limit=limit,
            offset=offset,
        )
        if queue == "to_invoice":
            extra["issuing_available"] = (
                await configured_invoice_issuer(session, settings) is not None
            )
    else:
        raise AppError("MONEY_QUEUE_INVALID", "Choose a money queue", status_code=422)
    return {"items": items, "total": total, "limit": limit, "offset": offset, **extra}


async def _terms_queue_rows(
    session: AsyncSession,
    *,
    queue: str,
    organization_id: UUID | None,
    campaign_id: UUID | None,
    limit: int,
    offset: int,
) -> tuple[list[dict[str, Any]], int]:
    """`to_invoice` or `to_fund` rows (CommercialTerms), oldest first."""
    clause, since = (
        (to_invoice_clause(), CommercialTerms.accepted_at)
        if queue == "to_invoice"
        else (to_fund_clause(), to_fund_since())
    )
    query = (
        select(
            CommercialTerms,
            Campaign.name,
            AdvertiserOrganization.name,
            since.label("since"),
        )
        .join(Campaign, Campaign.id == CommercialTerms.campaign_id)
        .join(AdvertiserOrganization, AdvertiserOrganization.id == CommercialTerms.organization_id)
        .where(clause)
    )
    if organization_id is not None:
        query = query.where(CommercialTerms.organization_id == organization_id)
    if campaign_id is not None:
        query = query.where(CommercialTerms.campaign_id == campaign_id)
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    result = (
        await session.execute(query.order_by(since, CommercialTerms.id).limit(limit).offset(offset))
    ).all()
    uncovered = (
        await _uncovered_cash(session, [row[0].id for row in result]) if queue == "to_fund" else {}
    )
    items = []
    for terms, campaign_name, organization_name, waiting_since in result:
        amount: Decimal | None = Decimal(terms.gross_amount)
        kind = None
        if queue == "to_fund":
            kind = "credit" if terms.payment_class == "approved_corporate_credit" else "prepaid"
            if kind == "prepaid":
                amount = uncovered.get(terms.id, ZERO)
        items.append(
            {
                "campaign_id": terms.campaign_id,
                "campaign_name": campaign_name,
                "organization_id": terms.organization_id,
                "organization_name": organization_name,
                "since": waiting_since,
                "amount": amount,
                "currency": terms.currency,
                "kind": kind,
                "commercial_terms_id": terms.id,
                "design_change_id": terms.design_change_id,
            }
        )
    return items, total


async def _uncovered_cash(session: AsyncSession, terms_ids: list[UUID]) -> dict[UUID, Decimal]:
    """Each page row's active payment not yet covered by its authority, in one read."""
    from app.services.work_sources import _uncovered_allocation

    if not terms_ids:
        return {}
    rows = await session.execute(
        _uncovered_allocation()
        .with_only_columns(CommercialTerms.id, func.coalesce(func.sum(ReceiptAllocation.amount), 0))
        .where(CommercialTerms.id.in_(terms_ids))
        .select_from(CommercialTerms)
        .group_by(CommercialTerms.id)
    )
    return {terms_id: Decimal(total or 0) for terms_id, total in rows.tuples()}


def invoice_state(invoice_status: str, payment_status: str) -> str:
    """An invoice's one staff state (REQ-358 A9): the Invoices list's rows and filter
    and the campaign Money tab's chip all take it from here."""
    if invoice_status == InvoiceStatus.VOID.value:
        return "void"
    return {
        "paid": "paid",
        "partially_paid": "part_paid",
        "unpaid": "owing",
        "cancelled": "cancelled",
    }[payment_status]


async def invoice_row(session: AsyncSession, invoice: Invoice) -> dict[str, Any]:
    campaign_name, organization_name, design_change_id = (
        await session.execute(
            select(Campaign.name, AdvertiserOrganization.name, CommercialTerms.design_change_id)
            .join(AdvertiserOrganization, AdvertiserOrganization.id == Campaign.organization_id)
            .join(CommercialTerms, CommercialTerms.campaign_id == Campaign.id)
            .where(CommercialTerms.id == invoice.commercial_terms_id)
        )
    ).one()
    # The amount after credit and debit notes: the one invoiced figure the
    # campaign's Invoiced and "owed by advertisers" use (REQ-359 K6).
    obligation = await effective_invoice_obligation(
        session, commercial_terms_id=invoice.commercial_terms_id
    )
    if invoice.status == InvoiceStatus.VOID.value:
        state, paid, outstanding = "void", ZERO, ZERO
    else:
        payment_status, paid = await invoice_payment_status(session, invoice)
        outstanding = max(obligation - paid, ZERO)
        state = invoice_state(invoice.status, payment_status)
        if state == "cancelled":
            outstanding = ZERO
    return {
        "id": invoice.id,
        "invoice_number": invoice.invoice_number,
        "organization_id": invoice.organization_id,
        "organization_name": organization_name,
        "campaign_id": invoice.campaign_id,
        "campaign_name": campaign_name,
        "design_change_id": design_change_id,
        "currency": invoice.currency,
        "net_amount": invoice.net_amount,
        "vat_amount": invoice.tax_amount,
        "gross_amount": invoice.gross_amount,
        "amount_after_notes": obligation,
        "issued_at": invoice.issued_at,
        "paid_amount": paid,
        "outstanding_amount": outstanding,
        "state": state,
    }


def _design_not_printed_clause() -> ColumnElement[bool]:
    """Money held for a new design whose printing never started, on a campaign cancelled
    or finished (Invoice rows joined to their Campaign)."""
    return and_(
        campaign_status_expression().in_(("cancelled", "finished")),
        exists().where(
            CommercialTerms.id == Invoice.commercial_terms_id,
            CampaignDesignChange.id == CommercialTerms.design_change_id,
            CampaignDesignChange.printing_started_at.is_(None),
            terms_money_held_clause(),
        ),
    )


async def invoice_rows(
    session: AsyncSession,
    *,
    state: str | None = None,
    organization_id: UUID | None = None,
    campaign_id: UUID | None = None,
    currency: str | None = None,
    search: str = "",
    limit: int = 25,
    offset: int = 0,
) -> dict[str, Any]:
    """Issued and void invoices, newest first. `state=owing` includes part paid;
    with `currency=NGN` its outstanding total equals the Overview's "owed by
    advertisers", which counts naira only. Both filters work before paging (the
    state on each row's state); `cancelled` also holds void ones, which staff see
    as Cancelled too. `state=design_not_printed` is the new designs with money held
    that can no longer be printed."""
    _page(limit, offset)
    query = (
        select(Invoice)
        .join(Campaign, Campaign.id == Invoice.campaign_id)
        .join(AdvertiserOrganization, AdvertiserOrganization.id == Invoice.organization_id)
        .where(Invoice.status.in_((InvoiceStatus.ISSUED.value, InvoiceStatus.VOID.value)))
    )
    if organization_id is not None:
        query = query.where(Invoice.organization_id == organization_id)
    if campaign_id is not None:
        query = query.where(Invoice.campaign_id == campaign_id)
    if currency is not None:
        query = query.where(Invoice.currency == currency)
    if search.strip():
        term = f"%{_escaped(search)}%"
        query = query.where(
            or_(
                Invoice.invoice_number.ilike(term, escape="\\"),
                Campaign.name.ilike(term, escape="\\"),
                AdvertiserOrganization.name.ilike(term, escape="\\"),
            )
        )
    query = query.order_by(Invoice.issued_at.desc().nulls_last(), Invoice.id.desc())
    if state == "design_not_printed":
        query = query.where(_design_not_printed_clause())
        state = None
    if state is None:
        total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
        invoices = (await session.scalars(query.limit(limit).offset(offset))).all()
        items = [await invoice_row(session, invoice) for invoice in invoices]
        return {"items": items, "total": total, "limit": limit, "offset": offset}
    wanted = {"owing": {"owing", "part_paid"}, "cancelled": {"cancelled", "void"}}.get(
        state, {state}
    )
    rows = [await invoice_row(session, invoice) for invoice in await session.scalars(query)]
    rows = [row for row in rows if row["state"] in wanted]
    return {
        "items": rows[offset : offset + limit],
        "total": len(rows),
        "limit": limit,
        "offset": offset,
    }


def _receipt_status(latest: str | None, not_received: bool) -> str:
    if not_received:
        return "not_received"
    return {"confirmed": "received", "reversed": "reversed"}.get(latest or "", "recorded")


async def receipt_rows(
    session: AsyncSession,
    *,
    month: str | None = None,
    organization_id: UUID | None = None,
    campaign_id: UUID | None = None,
    receipt_id: UUID | None = None,
    search: str = "",
    limit: int = 25,
    offset: int = 0,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Payments received, newest first. With `month`, exactly the Overview's
    "received this month" rule for that Lagos month; each row's `confirmed_at`
    is the time that rule reads. `receipt_id` with `campaign_id` finds one
    payment only if it is allocated to that campaign."""
    _page(limit, offset)
    query = select(PaymentReceipt, AdvertiserOrganization.name).join(
        AdvertiserOrganization, AdvertiserOrganization.id == PaymentReceipt.organization_id
    )
    if month is not None:
        today = lagos_day_for(now or datetime.now(UTC))
        if month == "last":
            today = today.replace(day=1) - timedelta(days=1)
        query = query.where(received_in_month_clause(*lagos_month_utc_range(today)))
    if organization_id is not None:
        query = query.where(PaymentReceipt.organization_id == organization_id)
    if receipt_id is not None:
        query = query.where(PaymentReceipt.id == receipt_id)
    if campaign_id is not None:
        query = query.where(
            select(ReceiptAllocation.id)
            .join(CommercialTerms, CommercialTerms.id == ReceiptAllocation.commercial_terms_id)
            .where(
                ReceiptAllocation.receipt_id == PaymentReceipt.id,
                CommercialTerms.campaign_id == campaign_id,
            )
            .correlate(PaymentReceipt)
            .exists()
        )
    if search.strip():
        query = query.where(AdvertiserOrganization.name.ilike(f"%{_escaped(search)}%", escape="\\"))
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    rows = (
        await session.execute(
            query.order_by(PaymentReceipt.observed_at.desc(), PaymentReceipt.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = []
    for receipt, organization_name in rows:
        latest = await session.scalar(
            select(ReceiptLifecycleEvent.status)
            .where(ReceiptLifecycleEvent.receipt_id == receipt.id)
            .order_by(ReceiptLifecycleEvent.sequence_number.desc())
            .limit(1)
        )
        confirmed_at = await session.scalar(
            select(func.max(ReceiptLifecycleEvent.occurred_at)).where(
                ReceiptLifecycleEvent.receipt_id == receipt.id,
                ReceiptLifecycleEvent.status == "confirmed",
            )
        )
        not_received = (
            await session.scalar(
                select(ReceiptNonReceipt.id).where(ReceiptNonReceipt.receipt_id == receipt.id)
            )
            is not None
        )
        campaigns = (
            await session.execute(
                select(Campaign.id, Campaign.name)
                .join(CommercialTerms, CommercialTerms.campaign_id == Campaign.id)
                .join(
                    ReceiptAllocation, ReceiptAllocation.commercial_terms_id == CommercialTerms.id
                )
                .where(ReceiptAllocation.receipt_id == receipt.id)
                .distinct()
                .order_by(Campaign.name, Campaign.id)
            )
        ).all()
        items.append(
            {
                "id": receipt.id,
                "observed_at": receipt.observed_at,
                "confirmed_at": confirmed_at,
                "organization_id": receipt.organization_id,
                "organization_name": organization_name,
                "campaigns": [{"id": row.id, "name": row.name} for row in campaigns],
                "method": "online" if receipt.method == "gateway" else "manual_transfer",
                "amount": receipt.amount,
                "currency": receipt.currency,
                "status": _receipt_status(latest, not_received),
            }
        )
    return {"items": items, "total": total, "limit": limit, "offset": offset}
