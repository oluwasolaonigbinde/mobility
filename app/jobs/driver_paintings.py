"""Tell Operations when a driver earns a free car painting."""

from typing import Any

from app.services.driver_paintings import notify_earned_paintings


async def sweep_earned_paintings(ctx: dict[str, Any]) -> dict[str, int]:
    """A campaign ends by time passing, not by a write, so this runs on a schedule."""
    async with ctx["sessionmaker"]() as session:
        sent = await notify_earned_paintings(session)
        await session.commit()
    return {"milestones_noticed": sent}
