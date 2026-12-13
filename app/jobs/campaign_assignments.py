"""Background lifecycle jobs for campaign assignments: offer expiry and the
automatic start of ready jobs."""

from time import monotonic
from typing import Any

from app.core.errors import LOCK_NOT_AVAILABLE
from app.db.integrity import database_sqlstate
from app.services.campaign_assignments import (
    due_assignment_offer_ids,
    expire_assignment_offer,
    start_ready_assignments,
)
from app.services.unexpected_errors import report_unexpected


async def sweep_campaign_assignment_expiries(ctx: dict[str, Any]) -> dict[str, int | float]:
    """Expire due offers, each in its own transaction.

    One offer that fails or waits on a lock is rolled back, counted and
    reported, and the next run tries it again; the others still expire. An
    offer counts as expired only after its commit, and every transition is
    idempotent."""
    started = monotonic()
    sessionmaker = ctx["sessionmaker"]
    expired = busy = failed = 0
    async with sessionmaker() as session:
        assignment_ids = await due_assignment_offer_ids(session)
    for assignment_id in assignment_ids:
        async with sessionmaker() as session:
            try:
                changed = await expire_assignment_offer(session, assignment_id)
                await session.commit()
            except Exception as exc:
                await session.rollback()
                if database_sqlstate(exc) == LOCK_NOT_AVAILABLE:
                    busy += 1
                else:
                    failed += 1
                report_unexpected(exc)
                continue
            expired += changed
    return {
        "expired": expired,
        "busy": busy,
        "failed": failed,
        "duration_seconds": monotonic() - started,
    }


async def sweep_ready_assignment_starts(ctx: dict[str, Any]) -> dict[str, int | float]:
    """Start accepted jobs whose campaign has started and whose photos are
    approved; blocked ones stay in Operations' jobs to start with their reason."""
    started = monotonic()
    result = await start_ready_assignments(ctx["sessionmaker"], settings=ctx.get("settings"))
    return {**result, "duration_seconds": monotonic() - started}
