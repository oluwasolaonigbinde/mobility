"""What an advertiser is told when money arrives, is added, bounces or goes back: the same
words in the app and by email."""

from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.billing import CommercialTerms
from app.models.notification import NotificationType
from app.services.billing.common import money_label
from app.services.billing.queries import amount_owed
from app.services.notifications import create_advertiser_business_notifications


async def tell_advertiser_what_is_owed(
    session: AsyncSession,
    *,
    terms: CommercialTerms,
    type_key: NotificationType,
    event_id: UUID,
    amount: Decimal,
) -> None:
    """The payment or charge, and what its invoice still needs. A charge or a bounced payment
    that leaves nothing to pay is not worth a notice."""
    owed = await amount_owed(session, terms)
    if not owed and type_key != NotificationType.FUNDING_CONFIRMED:
        return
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
        },
    )


def _amounts(payload: dict[str, Any], *keys: str) -> list[str]:
    """The payload's amounts as they are read, "" for zero."""
    amounts = [Decimal(payload[key]) for key in keys]
    return [money_label(item, payload["currency"]) if item else "" for item in amounts]


def _payment_received(payload: dict[str, Any]) -> str:
    if "amount" not in payload:
        return "We received a payment for your campaign. Open it to see what is still to pay."
    design = " for your new design" if payload["new_design"] else ""
    received, owed = _amounts(payload, "amount", "owed_amount")
    paid = "Your new design" if design else "Your campaign"
    rest = f"{owed} is still to pay." if owed else f"{paid} is now paid in full."
    return f"We received {received}{design}. {rest}"


def _charge_added(payload: dict[str, Any]) -> str:
    invoice = "the invoice for your new design" if payload["new_design"] else "your invoice"
    added, owed = _amounts(payload, "amount", "owed_amount")
    return f"Terrax Media added {added} to {invoice}. {owed} is now to pay."


def _payment_bounced(payload: dict[str, Any]) -> str:
    what = " for your new design" if payload["new_design"] else ""
    paid, owed = _amounts(payload, "amount", "owed_amount")
    return f"Your payment of {paid}{what} didn't reach us. {owed} is now to pay."


def _cancelled(payload: dict[str, Any]) -> str:
    if "refund_amount" not in payload:
        return "Your campaign has been cancelled."
    (refund,) = _amounts(payload, "refund_amount")
    return f"Your campaign has been cancelled. Terrax Media will return {refund} to you."


MONEY_NOTICES = {
    NotificationType.FUNDING_CONFIRMED: ("Payment received", _payment_received),
    NotificationType.INVOICE_CHARGE_ADDED: ("Extra charge on your invoice", _charge_added),
    NotificationType.PAYMENT_NOT_RECEIVED: ("Payment didn't arrive", _payment_bounced),
    NotificationType.CAMPAIGN_CANCELLED: ("Campaign cancelled", _cancelled),
}
