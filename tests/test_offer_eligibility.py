"""REQ-358 A6 (D187): Offer a job lists only what the offer write accepts.

The staff campaign list (`assignable=true`), the campaign artwork list
(`offerable=true`) and the offer write share one server rule
(`app/services/offer_eligibility.py`), applied before paging.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID

from database_guards import lift_guards
from sqlalchemy import delete, update
from starlette import status as http_status
from test_campaign_assignments import (
    admin_headers,
    assignment_payload,
    create_assignment_ready_graph,
)

from app.models.billing import BudgetCampaignTransition
from app.models.campaign import Campaign, CampaignCreative, CreativeStatus
from app.models.campaign_zone import CampaignZone
from app.models.payout import CampaignPayoutRuleRevision

FUTURE_START = datetime.now(UTC) + timedelta(days=10)
FUTURE_END = datetime.now(UTC) + timedelta(days=40)


def run(db, statement) -> None:
    async def go() -> None:
        async with db() as session:
            await lift_guards(session, statement.table)
            await session.execute(statement)
            await session.commit()

    asyncio.run(go())


def budget_pause(db, campaign_id) -> None:
    async def go() -> None:
        async with db() as session:
            await session.execute(
                update(Campaign).where(Campaign.id == campaign_id).values(status="paused")
            )
            session.add(
                BudgetCampaignTransition(
                    campaign_id=campaign_id,
                    action="pause",
                    prior_status="approved",
                    new_status="paused",
                    actor_user_id=None,
                    reason="Budget reached",
                    budget_amount=Decimal("1000.00"),
                    funding_fingerprint="0" * 64,
                    created_at=datetime.now(UTC),
                )
            )
            await session.commit()

    asyncio.run(go())


def offerable_ids(client) -> set[str]:
    response = client.get(
        "/api/v1/admin/campaigns",
        headers=admin_headers(client),
        params={"assignable": "true", "limit": 100},
    )
    assert response.status_code == http_status.HTTP_200_OK
    return {item["id"] for item in response.json()["items"]}


def artwork_ids(client, campaign_id) -> set[str]:
    response = client.get(
        f"/api/v1/admin/campaigns/{campaign_id}/creatives",
        headers=admin_headers(client),
        params={"offerable": "true", "limit": 100},
    )
    assert response.status_code == http_status.HTTP_200_OK
    return {item["id"] for item in response.json()["items"]}


def record_offerable(client, campaign_id) -> bool:
    """The campaign record's answer, which decides Find cars on its page."""
    response = client.get(f"/api/v1/admin/campaigns/{campaign_id}", headers=admin_headers(client))
    assert response.status_code == http_status.HTTP_200_OK
    return response.json()["offerable"]


def offer(client, campaign, profile, vehicle):
    return client.post(
        "/api/v1/admin/campaign-assignments",
        headers=admin_headers(client),
        json=assignment_payload(campaign, profile, vehicle),
    )


def test_an_approved_campaign_before_its_start_is_listed_and_takes_an_offer(
    db_client, db_sessionmaker
) -> None:
    _, campaign, _, profile, vehicle = create_assignment_ready_graph(
        db_sessionmaker, start_at=FUTURE_START, end_at=FUTURE_END
    )
    creative_id = campaign.campaign_metadata["_test_creative_id"]
    assert str(campaign.id) in offerable_ids(db_client)
    assert record_offerable(db_client, campaign.id) is True
    assert artwork_ids(db_client, campaign.id) == {creative_id}
    assert offer(db_client, campaign, profile, vehicle).status_code == http_status.HTTP_201_CREATED


def test_each_campaign_level_gap_is_left_out_of_the_list_and_refused(
    db_client, db_sessionmaker
) -> None:
    _, campaign, _, profile, vehicle = create_assignment_ready_graph(
        db_sessionmaker, start_at=FUTURE_START, end_at=FUTURE_END
    )
    creative_id = UUID(campaign.campaign_metadata["_test_creative_id"])
    assert str(campaign.id) in offerable_ids(db_client)

    def refused(code: str) -> None:
        assert str(campaign.id) not in offerable_ids(db_client), code
        assert record_offerable(db_client, campaign.id) is False, code
        response = offer(db_client, campaign, profile, vehicle)
        assert response.status_code == http_status.HTTP_409_CONFLICT, code
        assert response.json()["error"]["code"] == code

    # Artwork not approved: absent from both lists, refused.
    run(
        db_sessionmaker,
        update(CampaignCreative)
        .where(CampaignCreative.id == creative_id)
        .values(status=CreativeStatus.PENDING_REVIEW.value),
    )
    assert artwork_ids(db_client, campaign.id) == set()
    refused("APPROVED_CAMPAIGN_CREATIVE_REQUIRED")
    run(
        db_sessionmaker,
        update(CampaignCreative)
        .where(CampaignCreative.id == creative_id)
        .values(status=CreativeStatus.APPROVED.value),
    )

    # Paused by its budget: the campaign page shows no Find cars, and no offer is taken.
    budget_pause(db_sessionmaker, campaign.id)
    refused("CAMPAIGN_PAUSED_BY_BUDGET")
    run(
        db_sessionmaker,
        delete(BudgetCampaignTransition).where(BudgetCampaignTransition.campaign_id == campaign.id),
    )
    run(
        db_sessionmaker,
        update(Campaign).where(Campaign.id == campaign.id).values(status="approved"),
    )

    # No target area.
    run(db_sessionmaker, delete(CampaignZone).where(CampaignZone.campaign_id == campaign.id))
    refused("TARGET_AREA_REQUIRED")

    # No pay terms (checked before the area, so it is the reason given).
    run(
        db_sessionmaker,
        delete(CampaignPayoutRuleRevision).where(
            CampaignPayoutRuleRevision.campaign_id == campaign.id
        ),
    )
    refused("FROZEN_PAYOUT_TERMS_REQUIRED")
