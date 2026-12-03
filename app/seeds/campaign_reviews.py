"""Review history for seeded running campaigns (REQ-346 walk, old-build fault 3).

Starting a job needs the campaign's approved review, bound to the submission it
decided. Campaigns the seed writes directly as approved, active or paused had
none, so a new job could be offered, accepted and photographed but never
started. This step writes that submission and approval for each such campaign,
once. It touches only campaigns the seed wrote (marked `demo` with a seed
version) that have no review history at all; any other campaign, or one with
any review event, is left alone, so the step is safe to run again on an
already seeded database:

    ALLOW_DEMO_SEED=true python -m app.seeds.campaign_reviews

The demo seed runs the same step at its end.
"""

import asyncio
import sys
from datetime import timedelta
from uuid import UUID

from sqlalchemy import and_, case, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.core.errors import AppError
from app.db.session import get_engine
from app.models.campaign import Campaign, CampaignReviewEvent, CampaignStatus
from app.models.user import User, UserRole, UserStatus
from app.services.campaigns import campaign_review_snapshot, campaign_review_snapshot_digest

# The seeded Operations reviewer; any active staff login stands in without it.
SEED_REVIEWER_EMAIL = "ibrahim.danjuma@terraxmedia.com"
RUNNING = (CampaignStatus.APPROVED.value, CampaignStatus.ACTIVE.value, CampaignStatus.PAUSED.value)


def seed_campaign_clause():
    """Campaigns the demo or rich seed wrote: both mark them `demo` with their
    seed version."""
    from app.seeds.demo import SEED_VERSION
    from app.seeds.rich import F7_SEED_VERSION

    return and_(
        Campaign.campaign_metadata["demo"].as_boolean().is_(True),
        Campaign.campaign_metadata["seed_version"].as_string().in_((SEED_VERSION, F7_SEED_VERSION)),
    )


async def ensure_seeded_campaign_reviews(session: AsyncSession) -> list[UUID]:
    """Give every approved, active or paused seed campaign with no review
    history a submission and its approval. Returns the campaigns written."""
    reviewed = (
        select(CampaignReviewEvent.id)
        .where(CampaignReviewEvent.campaign_id == Campaign.id)
        .exists()
    )
    campaigns = list(
        await session.scalars(
            select(Campaign)
            .where(Campaign.status.in_(RUNNING), seed_campaign_clause(), ~reviewed)
            .order_by(Campaign.created_at, Campaign.id)
            .with_for_update()
        )
    )
    if not campaigns:
        return []
    reviewer = await session.scalar(
        select(User.id)
        .where(User.role == UserRole.ADMIN.value, User.status == UserStatus.ACTIVE.value)
        .order_by(case((User.email == SEED_REVIEWER_EMAIL, 0), else_=1), User.created_at)
        .limit(1)
    )
    if reviewer is None:
        raise RuntimeError("No active staff login to record the seeded campaign reviews")
    for campaign in campaigns:
        snapshot = campaign_review_snapshot(campaign)
        submitted = CampaignReviewEvent(
            campaign_id=campaign.id,
            actor_user_id=campaign.created_by_user_id,
            prior_status=CampaignStatus.DRAFT.value,
            new_status=CampaignStatus.PENDING_REVIEW.value,
            reviewed_snapshot=snapshot,
            reviewed_snapshot_sha256=campaign_review_snapshot_digest(snapshot),
            created_at=campaign.created_at,
        )
        session.add(submitted)
        await session.flush()
        session.add(
            CampaignReviewEvent(
                campaign_id=campaign.id,
                actor_user_id=reviewer,
                prior_status=CampaignStatus.PENDING_REVIEW.value,
                new_status=CampaignStatus.APPROVED.value,
                submission_event_id=submitted.id,
                created_at=campaign.created_at + timedelta(hours=1),
            )
        )
    await session.flush()
    return [campaign.id for campaign in campaigns]


async def _repair() -> int:
    from app.seeds.demo import ensure_seed_allowed

    settings = get_settings()
    ensure_seed_allowed(settings)
    sessionmaker = async_sessionmaker(get_engine(settings), expire_on_commit=False)
    async with sessionmaker() as session:
        written = await ensure_seeded_campaign_reviews(session)
        await session.commit()
    print(f"Campaign reviews written for {len(written)} campaign(s).")
    return 0


def main() -> int:
    try:
        return asyncio.run(_repair())
    except AppError as exc:
        print(f"{exc.code}: {exc.message}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
