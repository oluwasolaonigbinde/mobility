import asyncio
from decimal import Decimal

import pytest
from conftest import create_test_campaign, create_test_organization, create_test_user
from sqlalchemy import func, select, update

import app.services.billing.budget as budget
import app.services.unexpected_errors as unexpected_errors
from app.jobs.budget_enforcement import sweep_campaign_budget_enforcement
from app.models.campaign import Campaign, CampaignStatus
from app.services.billing.budget import (
    enforce_campaign_budget,
    sweep_campaign_budgets,
)
from app.services.payout_rule_serialization import campaign_terms_lock_key


def _campaign(
    db_sessionmaker,
    suffix: str,
    *,
    budget_amount: str | None = "1000.00",
    daily_budget_amount: str | None = "100.00",
):
    admin = create_test_user(db_sessionmaker, email=f"budget-admin-{suffix}@example.com")
    organization, _ = create_test_organization(
        db_sessionmaker,
        owner_user_id=admin.id,
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
        campaign_status=CampaignStatus.ACTIVE,
        budget_amount=budget_amount,
        daily_budget_amount=daily_budget_amount,
    )
    return campaign


@pytest.mark.parametrize(
    "booked,budget,agreed,state",
    [
        ("1000", "1000", "1000", "within_budget"),
        ("1075", "1000", "1075", "within_budget"),
        ("799.99", "1000", "500", "within_budget"),
        ("800", "1000", "500", "alert_threshold"),
        ("950", "1000", "500", "urgent_threshold"),
        ("1000", "1000", "500", "urgent_threshold"),
        ("1000.01", "1000", "500", "pause_threshold"),
        ("0.0095", "0.01", None, "urgent_threshold"),
    ],
)
def test_fixed_d104_thresholds(booked, budget, agreed, state):
    from app.services.billing.budget import budget_state

    assert (
        budget_state(
            booked=Decimal(booked),
            budget=Decimal(budget),
            agreed=Decimal(agreed) if agreed else None,
        )
        == state
    )


def test_read_check_is_current_without_stored_evaluations(db_sessionmaker):
    from app.models.billing import BudgetCampaignTransition

    campaign = _campaign(db_sessionmaker, "direct")

    async def exercise():
        async with db_sessionmaker() as session:
            first = await enforce_campaign_budget(session, campaign_id=campaign.id)
            second = await enforce_campaign_budget(session, campaign_id=campaign.id)
            assert first.state == second.state == "within_budget"
            assert first.billing_spend_amount == 0
            assert (
                await session.scalar(select(func.count()).select_from(BudgetCampaignTransition))
                == 0
            )

    asyncio.run(exercise())


def test_sweep_ignores_daily_only_budgets(db_sessionmaker):
    campaign = _campaign(db_sessionmaker, "total")
    _campaign(db_sessionmaker, "daily", budget_amount=None)

    checks = asyncio.run(sweep_campaign_budgets(db_sessionmaker))
    assert [check.campaign_id for check in checks] == [campaign.id]


def _renamed(db_sessionmaker, *campaigns) -> list[str]:
    async def read() -> list[str]:
        async with db_sessionmaker() as session:
            return [
                await session.scalar(select(Campaign.name).where(Campaign.id == campaign.id))
                for campaign in campaigns
            ]

    return asyncio.run(read())


def test_sweep_releases_each_campaign_lock_at_its_own_commit(db_sessionmaker, monkeypatch):
    """REQ-382: while the second campaign is being checked, the first one's
    check is committed and its lock is free for other work."""
    first, second = sorted(
        (_campaign(db_sessionmaker, "lock-a"), _campaign(db_sessionmaker, "lock-b")),
        key=lambda campaign: campaign.id,
    )
    real_enforce = budget.enforce_campaign_budget
    first_campaign_free: list[bool] = []

    async def enforce(session, *, campaign_id):
        if campaign_id == second.id:
            async with db_sessionmaker() as other:
                first_campaign_free.append(
                    await other.scalar(
                        select(func.pg_try_advisory_xact_lock(campaign_terms_lock_key(first.id)))
                    )
                )
        return await real_enforce(session, campaign_id=campaign_id)

    monkeypatch.setattr(budget, "enforce_campaign_budget", enforce)
    result = asyncio.run(sweep_campaign_budget_enforcement({"sessionmaker": db_sessionmaker}))

    assert first_campaign_free == [True]
    assert (result["evaluated"], result["failed"]) == (2, 0)


def test_sweep_counts_only_committed_checks_and_isolates_a_failed_commit(
    db_sessionmaker, monkeypatch
):
    """REQ-382: a campaign whose commit fails is rolled back, reported and not
    counted; the campaign after it is still checked and saved."""
    failing, healthy = sorted(
        (_campaign(db_sessionmaker, "commit-a"), _campaign(db_sessionmaker, "commit-b")),
        key=lambda campaign: campaign.id,
    )
    captured: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", captured.append)
    real_enforce = budget.enforce_campaign_budget
    error = RuntimeError("commit failed")

    async def enforce(session, *, campaign_id):
        check = await real_enforce(session, campaign_id=campaign_id)
        # A visible write in the campaign's own transaction.
        await session.execute(
            update(Campaign).where(Campaign.id == campaign_id).values(name="Checked by the sweep")
        )
        if campaign_id == failing.id:

            async def commit() -> None:
                raise error

            monkeypatch.setattr(session, "commit", commit)
        return check

    monkeypatch.setattr(budget, "enforce_campaign_budget", enforce)
    result = asyncio.run(sweep_campaign_budget_enforcement({"sessionmaker": db_sessionmaker}))

    assert (result["evaluated"], result["failed"]) == (1, 1)
    assert captured == [error]
    assert _renamed(db_sessionmaker, failing, healthy) == [failing.name, "Checked by the sweep"]
