"""List and resume online payment events that stopped after 20 failed tries (D209).

    python -m app.operations.payment_events list
    python -m app.operations.payment_events retry <event-id>

Run in the api container once the cause of the failures is fixed. `retry`
processes the event once, exactly as the worker does: success records the
receipt, its allocation (capped at what the invoice still owes) and the audit
rows; another failure adds one more failed attempt and the event stays stopped.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.db.session import get_engine
from app.jobs.payment_gateway import apply_payment_event_once
from app.models.billing import PaymentGatewayEvent
from app.services.billing.gateway import payment_event_failed_attempts, payment_event_is_stopped


async def stopped_payment_events(session: AsyncSession) -> list[tuple[UUID, str, str, int]]:
    """Stopped events, oldest first: id, provider reference, amount, failed tries."""
    rows = await session.execute(
        select(
            PaymentGatewayEvent.id,
            PaymentGatewayEvent.external_transaction_id,
            PaymentGatewayEvent.amount,
            PaymentGatewayEvent.currency,
            payment_event_failed_attempts(),
        )
        .where(payment_event_is_stopped())
        .order_by(PaymentGatewayEvent.received_at, PaymentGatewayEvent.id)
    )
    return [
        (event_id, reference, f"{currency} {amount:.2f}", int(failed))
        for event_id, reference, amount, currency, failed in rows
    ]


async def retry_stopped_event(
    sessionmaker: async_sessionmaker[AsyncSession], event_id: UUID
) -> dict[str, str | int]:
    async with sessionmaker() as session:
        stopped = await session.scalar(
            select(PaymentGatewayEvent.id).where(
                PaymentGatewayEvent.id == event_id, payment_event_is_stopped()
            )
        )
    if stopped is None:
        raise LookupError("That payment event is not stopped.")
    return await apply_payment_event_once({"sessionmaker": sessionmaker}, event_id)


def main(
    argv: list[str] | None = None,
    *,
    sessionmaker: async_sessionmaker[AsyncSession] | None = None,
    settings: Settings | None = None,
) -> int:
    parser = argparse.ArgumentParser(description="Stopped online payment events (D209).")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list", help="list stopped payment events")
    retry = commands.add_parser("retry", help="process one stopped payment event once")
    retry.add_argument("event_id", type=UUID)
    args = parser.parse_args(argv)
    settings = settings or get_settings()
    owns_engine = sessionmaker is None
    sessionmaker = sessionmaker or async_sessionmaker(get_engine(settings), expire_on_commit=False)

    async def run() -> int:
        try:
            if args.command == "list":
                async with sessionmaker() as session:
                    rows = await stopped_payment_events(session)
                for event_id, reference, amount, failed in rows:
                    print(f"{event_id}  {reference}  {amount}  {failed} failed tries")
                print(f"{len(rows)} stopped payment event(s).")
                return 0
            try:
                result = await retry_stopped_event(sessionmaker, args.event_id)
            except LookupError as exc:
                print(f"Not retried: {exc}", file=sys.stderr)
                return 1
            print(f"Payment event {args.event_id}: {result['outcome']}.")
            return 0 if result["outcome"] != "failed" else 1
        finally:
            if owns_engine:
                await get_engine(settings).dispose()

    return asyncio.run(run())


if __name__ == "__main__":
    raise SystemExit(main())
