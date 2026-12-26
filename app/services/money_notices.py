"""What an advertiser is told when money arrives, is added, bounces or goes back: the same
words in the app and by email."""

from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.billing import CommercialTerms, RefundSettlement
from app.models.campaign import Campaign
from app.models.notification import NotificationType
from app.services.billing.common import money_label
from app.services.billing.queries import amount_owed
from app.services.campaign_lifecycle import campaign_running
from app.services.notifications import create_advertiser_business_notifications


async def tell_advertiser_what_is_owed(
    session: AsyncSession,
    *,
    terms: CommercialTerms,
    type_key: NotificationType,
    event_id: UUID,
    amount: Decimal,
) -> None:
    """The payment, note or bounced payment, and what its invoice still needs."""
    owed = await amount_owed(session, terms)
    campaign = await session.get_one(Campaign, terms.campaign_id)
    await create_advertiser_business_notifications(
        session,
        advertiser_organization_id=terms.organization_id,
        type_key=type_key,
        event_key=f"{type_key}:v1:{event_id}",
        payload={
            "campaign_id": str(terms.campaign_id),
            "amount": f"{amount:.2f}",
            "owed_amount": f"{owed:.2f}",
            "currency": terms.currency,
            "new_design": terms.design_change_id is not None,
            "trips_stopped": bool(owed)
            and terms.design_change_id is None
            and campaign_running(campaign),
        },
    )


async def tell_advertiser_of_refund(
    session: AsyncSession, *, refund: RefundSettlement, organization_id: UUID, due: Decimal
) -> None:
    """The money sent back, and what of the refund is still to come."""
    await create_advertiser_business_notifications(
        session,
        advertiser_organization_id=organization_id,
        type_key=NotificationType.REFUND_SENT,
        event_key=f"{NotificationType.REFUND_SENT}:v1:{refund.id}",
        payload={
            "campaign_id": str(refund.campaign_id),
            "amount": f"{refund.amount:.2f}",
            "due_amount": f"{due:.2f}",
            "currency": refund.currency,
        },
    )


def _amounts(payload: dict[str, Any], *keys: str) -> list[str]:
    """The payload's amounts as they are read, "" for zero."""
    amounts = [Decimal(payload[key]) for key in keys]
    return [money_label(item, payload["currency"]) if item else "" for item in amounts]


def _now_to_pay(payload: dict[str, Any], owed: str) -> str:
    stopped = " Cars can't start new trips until it is paid." if payload["trips_stopped"] else ""
    return f"{owed} is now to pay.{stopped}"


def _invoice(payload: dict[str, Any]) -> str:
    return "the invoice for your new design" if payload["new_design"] else "your invoice"


def _payment_received(payload: dict[str, Any]) -> str:
    if "amount" not in payload:
        return "We received a payment for your campaign. Open it to see what is still to pay."
    design = " for your new design" if payload["new_design"] else ""
    received, owed = _amounts(payload, "amount", "owed_amount")
    paid = "Your new design" if design else "Your campaign"
    rest = f"{owed} is still to pay." if owed else f"{paid} is now paid in full."
    return f"We received {received}{design}. {rest}"


def _charge_added(payload: dict[str, Any]) -> str:
    added, owed = _amounts(payload, "amount", "owed_amount")
    return f"Terrax Media added {added} to {_invoice(payload)}. {_now_to_pay(payload, owed)}"


def _charge_reduced(payload: dict[str, Any]) -> str:
    taken_off, owed = _amounts(payload, "amount", "owed_amount")
    rest = f"{owed} is still to pay." if owed else "Nothing is left to pay."
    return f"Terrax Media took {taken_off} off {_invoice(payload)}. {rest}"


def _payment_bounced(payload: dict[str, Any]) -> str:
    what = " for your new design" if payload["new_design"] else ""
    paid, owed = _amounts(payload, "amount", "owed_amount")
    return f"Your payment of {paid}{what} didn't reach us. {_now_to_pay(payload, owed)}"


def _cancelled(payload: dict[str, Any]) -> str:
    if "refund_amount" not in payload:
        return "Your campaign has been cancelled."
    (refund,) = _amounts(payload, "refund_amount")
    return f"Your campaign has been cancelled. Terrax Media will return {refund} to you."


def _refund_sent(payload: dict[str, Any]) -> str:
    refund, due = _amounts(payload, "amount", "due_amount")
    rest = f" {due} of your refund is still to come." if due else ""
    return f"Terrax Media returned {refund} to you for your cancelled campaign.{rest}"


MONEY_NOTICES = {
    NotificationType.FUNDING_CONFIRMED: ("Payment received", _payment_received),
    NotificationType.INVOICE_CHARGE_ADDED: ("Extra charge on your invoice", _charge_added),
    NotificationType.INVOICE_CHARGE_REDUCED: ("Your invoice went down", _charge_reduced),
    NotificationType.PAYMENT_NOT_RECEIVED: ("Payment didn't arrive", _payment_bounced),
    NotificationType.CAMPAIGN_CANCELLED: ("Campaign cancelled", _cancelled),
    NotificationType.REFUND_SENT: ("Refund sent", _refund_sent),
}
