"""Payouts: a driver's weekly pay for hours in the campaign area (D230)."""

import math
from datetime import date, datetime
from decimal import Decimal
from fractions import Fraction
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.models.payout import AssignmentRuleBinding
from app.services.campaign_lifecycle import job_end_at
from app.services.payout_eligibility import (
    FULL_WEEK_SECONDS,
    PAYOUT_V5,
    EligibilityParams,
    lagos_week_start,
)
from app.services.payouts.common import DECIMAL_2
from app.services.provenance import stable_source_fingerprint


def week_pay(seconds: int, weekly_amount: Decimal) -> Decimal:
    """What ``seconds`` in the area earn in one week: the weekly amount for 40
    hours, a share of it for fewer, nothing extra for more. Half up to kobo."""
    share = Fraction(weekly_amount) * min(seconds, FULL_WEEK_SECONDS) / FULL_WEEK_SECONDS
    return (Decimal(math.floor(share * 100 + Fraction(1, 2))) / 100).quantize(DECIMAL_2)


def price_days(
    seconds_by_day: dict[str, int], *, seconds_before: dict[date, int], weekly_amount: Decimal
) -> dict[str, Decimal]:
    """A trip's pay on each of its days, as the rise in the driver's week pay.

    ``seconds_before`` is the driver's paid time of earlier trips by week. The
    rises of a week's days, and of its trips, add up to the week's pay exactly.
    """
    running = dict(seconds_before)
    amounts: dict[str, Decimal] = {}
    for day, seconds in sorted(seconds_by_day.items()):
        week = lagos_week_start(date.fromisoformat(day))
        before = running.get(week, 0)
        running[week] = before + seconds
        amounts[day] = week_pay(running[week], weekly_amount) - week_pay(before, weekly_amount)
    return amounts


def governing_values(binding: AssignmentRuleBinding, params: EligibilityParams) -> dict:
    """Every frozen input a trip's pay depends on (replay + fingerprint)."""
    return {
        "engine": PAYOUT_V5,
        "binding_id": binding.id,
        "revision_id": binding.revision_id,
        "weekly_amount_naira": str(binding.weekly_amount_naira),
        "eligibility_params": params.as_metadata(),
        "frozen_eligibility_params": binding.eligibility_params or {},
        "resolved_eligibility_params": binding.resolved_eligibility_params,
        "target_zone_ids": list(binding.premium_zone_ids or []),
        "target_zone_geometry_hash": binding.premium_zone_geometry_hash,
        "exclusion_zone_ids": list(binding.exclusion_zone_ids or []),
        "exclusion_zone_geometry_hash": binding.exclusion_zone_geometry_hash,
        "stationary_policy_marker": binding.stationary_policy_marker,
        "campaign_window_start_at": binding.campaign_window_start_at,
        "campaign_window_end_at": binding.campaign_window_end_at,
        "currency": binding.currency,
    }


def inputs_fingerprint(
    *, governing_values: dict, ping_fingerprint: str, window_end_at: datetime | None
) -> str:
    return stable_source_fingerprint(
        {
            "formula_version": PAYOUT_V5,
            "governing_values": governing_values,
            "ping_set_fingerprint": ping_fingerprint,
            "window_end_at": window_end_at,
        }
    )


async def binding_for_assignment(
    session: AsyncSession, assignment_id: UUID
) -> AssignmentRuleBinding:
    binding = await session.scalar(
        select(AssignmentRuleBinding).where(AssignmentRuleBinding.assignment_id == assignment_id)
    )
    if binding is None:
        raise AppError(
            "PAYOUT_BINDING_NOT_FOUND",
            "This trip has no frozen weekly pay terms",
            status_code=status.HTTP_409_CONFLICT,
        )
    return binding


async def paid_window(
    session: AsyncSession, binding: AssignmentRuleBinding, *, as_of: datetime
) -> tuple[datetime | None, datetime | None]:
    """The job's accepted start, and the end that stood at ``as_of``: a trip's own end, so
    a later extension or stop never changes what the trip is worth. Fails closed."""
    if not binding.campaign_window_frozen:
        raise AppError(
            "PAYOUT_BINDING_WINDOW_NOT_FROZEN",
            "The payout binding predates the accepted campaign-window freeze; resolve manually",
            status_code=status.HTTP_409_CONFLICT,
        )
    return binding.campaign_window_start_at, await job_end_at(session, binding, as_of=as_of)
