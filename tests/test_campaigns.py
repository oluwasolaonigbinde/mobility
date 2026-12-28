import asyncio
import hashlib
import json
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_zone,
    create_test_organization,
    create_test_user,
    fetch_audit_events,
    make_test_campaign_reviewable,
)
from sqlalchemy import func, select
from starlette import status as http_status

from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.billing import CommercialQuoteRequest
from app.models.campaign import Campaign, CampaignReviewEvent, CampaignStatus
from app.models.campaign_zone import CampaignZoneType
from app.models.organization import MembershipRole, MembershipStatus
from app.models.user import UserRole, UserStatus
from app.schemas.campaigns import CampaignUpdate
from app.services.campaigns import update_advertiser_campaign

PASSWORD = "long-secure-password"


@pytest.mark.parametrize("current_status", [CampaignStatus.DRAFT, CampaignStatus.REJECTED])
@pytest.mark.parametrize("target_status", list(CampaignStatus))
def test_generic_campaign_status_patch_is_a_noop_only_for_same_status(
    db_sessionmaker,
    current_status: CampaignStatus,
    target_status: CampaignStatus,
) -> None:
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker,
        email=f"status-{current_status.value}-{target_status.value}@example.com",
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status=current_status,
    )

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            before_review_events = int(
                await session.scalar(
                    select(func.count())
                    .select_from(CampaignReviewEvent)
                    .where(CampaignReviewEvent.campaign_id == campaign.id)
                )
                or 0
            )
            before_audit_events = int(
                await session.scalar(
                    select(func.count())
                    .select_from(AuditEvent)
                    .where(
                        AuditEvent.entity_type == "campaign",
                        AuditEvent.entity_id == str(campaign.id),
                    )
                )
                or 0
            )
            if target_status is current_status:
                updated, changed_fields = await update_advertiser_campaign(
                    session,
                    user_id=advertiser.id,
                    campaign_id=campaign.id,
                    payload=CampaignUpdate(status=target_status),
                )
                assert updated.status == current_status.value
                assert changed_fields == []
                await session.commit()
            else:
                with pytest.raises(AppError) as error:
                    await update_advertiser_campaign(
                        session,
                        user_id=advertiser.id,
                        campaign_id=campaign.id,
                        payload=CampaignUpdate(status=target_status),
                    )
                assert error.value.code == "CAMPAIGN_REVIEW_STATE_CONFLICT"
                await session.rollback()

        async with db_sessionmaker() as session:
            current = await session.get(type(campaign), campaign.id)
            assert current is not None and current.status == current_status.value
            assert (
                await session.scalar(
                    select(func.count())
                    .select_from(CampaignReviewEvent)
                    .where(CampaignReviewEvent.campaign_id == campaign.id)
                )
                == before_review_events
            )
            assert (
                await session.scalar(
                    select(func.count())
                    .select_from(AuditEvent)
                    .where(
                        AuditEvent.entity_type == "campaign",
                        AuditEvent.entity_id == str(campaign.id),
                    )
                )
                == before_audit_events
            )

    asyncio.run(scenario())


def create_advertiser_with_org(
    db_sessionmaker,
    *,
    email: str,
    role: MembershipRole = MembershipRole.ADVERTISER,
    membership_status: MembershipStatus = MembershipStatus.ACTIVE,
    currency: str = "NGN",
):
    advertiser = create_test_user(
        db_sessionmaker,
        email=email,
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(
        db_sessionmaker,
        owner_user_id=advertiser.id,
        membership_role=role,
        membership_status=membership_status,
        currency=currency,
    )
    return advertiser, organization


def campaign_payload(**overrides):
    payload = {
        "name": " Lagos Launch Campaign ",
        "description": " Brand campaign across shared ride vehicles. ",
        "status": "draft",
        "start_at": "2026-06-01T00:00:00Z",
        "end_at": "2026-06-30T23:59:59Z",
        "budget_amount": "500000.00",
        "daily_budget_amount": "25000.00",
        "metadata": {"channel": "vehicle"},
    }
    payload.update(overrides)
    return payload


def test_advertiser_owner_can_create_campaign_with_inferred_org_and_audit(
    db_client,
    db_sessionmaker,
) -> None:
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="owner@example.com",
        currency="usd",
    )

    response = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=auth_headers(db_client, "owner@example.com", PASSWORD),
        json=campaign_payload(currency=None),
    )

    assert response.status_code == http_status.HTTP_201_CREATED
    data = response.json()
    assert data["organization_id"] == str(organization.id)
    assert data["name"] == "Lagos Launch Campaign"
    assert data["description"] == "Brand campaign across shared ride vehicles."
    assert data["currency"] == "USD"
    assert data["budget_amount"] == "500000.00"
    assert data["daily_budget_amount"] == "25000.00"
    assert data["metadata"] == {"channel": "vehicle"}
    assert "created_by_user_id" not in data
    assert "password_hash" not in response.text
    del advertiser

    audit_events = fetch_audit_events(db_sessionmaker)
    assert [event.action for event in audit_events] == ["advertiser.campaign.created"]


def test_campaign_create_request_replay_converges_without_duplicate_or_rounding(
    db_client,
    db_sessionmaker,
) -> None:
    advertiser, _ = create_advertiser_with_org(
        db_sessionmaker,
        email="create-replay@example.com",
    )
    headers = auth_headers(db_client, advertiser.email, PASSWORD)
    request_id = str(uuid4())
    payload = campaign_payload(currency="ngn") | {
        "client_request_id": request_id,
        "start_at": "2026-10-01T08:15:00+01:00",
        "end_at": "2026-10-31T18:45:00+01:00",
        "budget_amount": "500000.19",
        "daily_budget_amount": "25000.07",
    }

    first = db_client.post("/api/v1/advertiser/campaigns", headers=headers, json=payload)
    replay = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=headers,
        json=payload,
    )
    stale = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=headers,
        json=payload | {"budget_amount": "500000.20"},
    )

    assert first.status_code == http_status.HTTP_201_CREATED, first.text
    assert replay.status_code == http_status.HTTP_201_CREATED, replay.text
    assert first.json()["id"] == replay.json()["id"] == request_id
    assert replay.json()["budget_amount"] == "500000.19"
    assert replay.json()["daily_budget_amount"] == "25000.07"
    assert stale.status_code == http_status.HTTP_409_CONFLICT
    assert stale.json()["error"]["code"] == "CAMPAIGN_CREATE_IDEMPOTENCY_CONFLICT"

    async def counts() -> tuple[int, int]:
        async with db_sessionmaker() as session:
            campaigns = await session.scalar(
                select(func.count()).select_from(Campaign).where(Campaign.id == UUID(request_id))
            )
            audits = await session.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(
                    AuditEvent.action == "advertiser.campaign.created",
                    AuditEvent.entity_id == request_id,
                )
            )
            return int(campaigns or 0), int(audits or 0)

    assert asyncio.run(counts()) == (1, 1)


def test_advertiser_manager_can_create_campaign(db_client, db_sessionmaker) -> None:
    _, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="manager@example.com",
        role=MembershipRole.ADVERTISER,
    )

    response = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=auth_headers(db_client, "manager@example.com", PASSWORD),
        json=campaign_payload(currency="ngn"),
    )

    assert response.status_code == http_status.HTTP_201_CREATED
    assert response.json()["organization_id"] == str(organization.id)
    assert response.json()["currency"] == "NGN"


def test_campaign_creation_and_generic_lifecycle_transitions_are_rejected(
    db_client, db_sessionmaker
) -> None:
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="commercial-activation@example.com",
    )
    headers = auth_headers(db_client, advertiser.email, PASSWORD)

    active_create = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=headers,
        json=campaign_payload(status="active"),
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
    )
    activate_without_terms = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=headers,
        json={"status": "active"},
    )

    assert active_create.status_code == http_status.HTTP_409_CONFLICT
    assert active_create.json()["error"]["code"] == "CAMPAIGN_REVIEW_STATE_CONFLICT"
    assert activate_without_terms.status_code == http_status.HTTP_409_CONFLICT
    assert activate_without_terms.json()["error"]["code"] == "CAMPAIGN_REVIEW_STATE_CONFLICT"


def test_inactive_advertiser_and_missing_membership_cannot_write_campaigns(
    db_client,
    db_sessionmaker,
) -> None:
    viewer, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="viewer@example.com",
        role=MembershipRole.ADVERTISER,
        membership_status=MembershipStatus.DISABLED,
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=viewer.id,
    )
    create_test_user(
        db_sessionmaker,
        email="no-org@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    create_advertiser_with_org(
        db_sessionmaker,
        email="invited-manager@example.com",
        role=MembershipRole.ADVERTISER,
        membership_status=MembershipStatus.INVITED,
    )

    viewer_create = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=auth_headers(db_client, "viewer@example.com", PASSWORD),
        json=campaign_payload(),
    )
    viewer_update = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=auth_headers(db_client, "viewer@example.com", PASSWORD),
        json={"name": "Updated"},
    )
    viewer_submit = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/submit",
        headers=auth_headers(db_client, "viewer@example.com", PASSWORD),
    )
    missing_org_create = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=auth_headers(db_client, "no-org@example.com", PASSWORD),
        json=campaign_payload(),
    )
    invited_manager_create = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=auth_headers(db_client, "invited-manager@example.com", PASSWORD),
        json=campaign_payload(),
    )

    assert viewer_create.status_code == http_status.HTTP_404_NOT_FOUND
    assert viewer_update.status_code == http_status.HTTP_404_NOT_FOUND
    assert viewer_submit.status_code == http_status.HTTP_404_NOT_FOUND
    assert viewer_create.json()["error"]["code"] == "ADVERTISER_ORGANIZATION_NOT_FOUND"
    assert viewer_update.json()["error"]["code"] == "ADVERTISER_ORGANIZATION_NOT_FOUND"
    assert viewer_submit.json()["error"]["code"] == "ADVERTISER_ORGANIZATION_NOT_FOUND"
    assert missing_org_create.status_code == http_status.HTTP_404_NOT_FOUND
    assert missing_org_create.json()["error"]["code"] == "ADVERTISER_ORGANIZATION_NOT_FOUND"
    assert invited_manager_create.status_code == http_status.HTTP_404_NOT_FOUND
    assert invited_manager_create.json()["error"]["code"] == "ADVERTISER_ORGANIZATION_NOT_FOUND"


def test_non_advertisers_and_unauthenticated_are_rejected_from_advertiser_campaigns(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    create_test_user(
        db_sessionmaker,
        email="driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )

    admin_response = db_client.get(
        "/api/v1/advertiser/campaigns",
        headers=auth_headers(db_client, "admin@example.com", PASSWORD),
    )
    driver_response = db_client.get(
        "/api/v1/advertiser/campaigns",
        headers=auth_headers(db_client, "driver@example.com", PASSWORD),
    )
    unauthenticated_response = db_client.get("/api/v1/advertiser/campaigns")

    assert admin_response.status_code == http_status.HTTP_403_FORBIDDEN
    assert driver_response.status_code == http_status.HTTP_403_FORBIDDEN
    assert unauthenticated_response.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert admin_response.json()["error"]["code"] == "FORBIDDEN_ROLE"
    assert driver_response.json()["error"]["code"] == "FORBIDDEN_ROLE"
    assert unauthenticated_response.json()["error"]["code"] == "AUTHENTICATION_REQUIRED"


def test_advertiser_campaign_list_read_and_update_are_tenant_scoped(
    db_client,
    db_sessionmaker,
) -> None:
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="advertiser@example.com",
    )
    other_advertiser, other_organization = create_advertiser_with_org(
        db_sessionmaker,
        email="other@example.com",
    )
    own_campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status=CampaignStatus.DRAFT,
    )
    other_campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=other_organization.id,
        created_by_user_id=other_advertiser.id,
        name="Other Org Campaign",
    )
    headers = auth_headers(db_client, "advertiser@example.com", PASSWORD)

    list_response = db_client.get("/api/v1/advertiser/campaigns", headers=headers)
    filtered_response = db_client.get(
        "/api/v1/advertiser/campaigns?status=draft&limit=1&offset=0",
        headers=headers,
    )
    own_response = db_client.get(f"/api/v1/advertiser/campaigns/{own_campaign.id}", headers=headers)
    other_response = db_client.get(
        f"/api/v1/advertiser/campaigns/{other_campaign.id}",
        headers=headers,
    )
    update_response = db_client.patch(
        f"/api/v1/advertiser/campaigns/{own_campaign.id}",
        headers=headers,
        json={"name": " Updated Campaign ", "metadata": {"phase": "hold"}},
    )
    other_update = db_client.patch(
        f"/api/v1/advertiser/campaigns/{other_campaign.id}",
        headers=headers,
        json={"name": "Nope"},
    )
    same_status_update = db_client.patch(
        f"/api/v1/advertiser/campaigns/{own_campaign.id}",
        headers=headers,
        json={"status": "draft"},
    )

    assert list_response.status_code == http_status.HTTP_200_OK
    assert list_response.json()["total"] == 1
    assert list_response.json()["items"][0]["id"] == str(own_campaign.id)
    assert filtered_response.status_code == http_status.HTTP_200_OK
    assert filtered_response.json()["total"] == 1
    assert filtered_response.json()["limit"] == 1
    assert own_response.status_code == http_status.HTTP_200_OK
    assert own_response.json()["id"] == str(own_campaign.id)
    assert other_response.status_code == http_status.HTTP_404_NOT_FOUND
    assert other_update.status_code == http_status.HTTP_404_NOT_FOUND
    assert update_response.status_code == http_status.HTTP_200_OK
    assert update_response.json()["name"] == "Updated Campaign"
    assert update_response.json()["status"] == "draft"
    assert update_response.json()["metadata"] == {"phase": "hold"}
    assert same_status_update.status_code == http_status.HTTP_200_OK
    assert same_status_update.json()["status"] == "draft"

    audit_events = fetch_audit_events(db_sessionmaker)
    assert [event.action for event in audit_events] == ["advertiser.campaign.updated"]


def test_campaign_create_validation_rejects_invalid_inputs(db_client, db_sessionmaker) -> None:
    create_advertiser_with_org(db_sessionmaker, email="advertiser@example.com")
    headers = auth_headers(db_client, "advertiser@example.com", PASSWORD)
    invalid_payloads = [
        campaign_payload(status="queued"),
        campaign_payload(name="   "),
        campaign_payload(budget_amount="-1.00"),
        campaign_payload(daily_budget_amount="600000.00"),
        campaign_payload(start_at="2026-07-01T00:00:00Z", end_at="2026-06-01T00:00:00Z"),
        campaign_payload(currency="NG"),
        campaign_payload(currency="N1N"),
        campaign_payload(metadata=["not", "object"]),
        campaign_payload(organization_id="00000000-0000-0000-0000-000000000000"),
        campaign_payload(zone_ids=[]),
    ]

    responses = [
        db_client.post("/api/v1/advertiser/campaigns", headers=headers, json=payload)
        for payload in invalid_payloads
    ]

    assert all(
        response.status_code == http_status.HTTP_422_UNPROCESSABLE_CONTENT for response in responses
    )
    assert {response.json()["error"]["code"] for response in responses} == {"VALIDATION_ERROR"}


def test_campaign_review_lifecycle_binds_immutable_submission_history_and_audits(
    db_client,
    db_sessionmaker,
) -> None:
    admin = create_test_user(db_sessionmaker, email="review-admin@example.com", password=PASSWORD)
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="review-manager@example.com",
        role=MembershipRole.ADVERTISER,
    )
    other_advertiser, other_organization = create_advertiser_with_org(
        db_sessionmaker,
        email="review-other@example.com",
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        name="Reviewable campaign",
        start_at=datetime(2099, 10, 1, 8, tzinfo=UTC),
        end_at=datetime(2099, 10, 31, 17, tzinfo=UTC),
    )
    make_test_campaign_reviewable(
        db_sessionmaker, campaign_id=campaign.id, created_by_user_id=advertiser.id
    )
    other_campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=other_organization.id,
        created_by_user_id=other_advertiser.id,
    )
    advertiser_headers = auth_headers(db_client, advertiser.email, PASSWORD)
    admin_headers = auth_headers(db_client, admin.email, PASSWORD)

    invalid_create = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=advertiser_headers,
        json=campaign_payload(status="pending_review"),
    )
    submitted = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/submit",
        headers=advertiser_headers,
    )
    frozen_update = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=advertiser_headers,
        json={"name": "Must not change"},
    )
    generic_schedule = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=advertiser_headers,
        json={"status": "scheduled"},
    )
    pending = db_client.get("/api/v1/admin/campaigns/pending-review", headers=admin_headers)
    blank_rejection = db_client.post(
        f"/api/v1/admin/campaigns/{campaign.id}/reject",
        headers=admin_headers,
        json={"reason": "   "},
    )
    rejected = db_client.post(
        f"/api/v1/admin/campaigns/{campaign.id}/reject",
        headers=admin_headers,
        json={"reason": "  Provide final dates.  "},
    )

    assert invalid_create.status_code == http_status.HTTP_409_CONFLICT
    assert invalid_create.json()["error"]["code"] == "CAMPAIGN_REVIEW_STATE_CONFLICT"
    assert submitted.status_code == http_status.HTTP_200_OK
    history = db_client.get(
        f"/api/v1/admin/campaigns/{campaign.id}/review-history", headers=admin_headers
    ).json()["items"]
    entered = [row["created_at"] for row in history if row["new_status"] == "pending_review"]
    assert [row["submitted_at"] for row in pending.json()["items"]] == entered
    assert submitted.json()["status"] == "pending_review"
    assert frozen_update.status_code == http_status.HTTP_409_CONFLICT
    assert frozen_update.json()["error"]["code"] == "CAMPAIGN_REVIEW_STATE_CONFLICT"
    assert generic_schedule.status_code == http_status.HTTP_422_UNPROCESSABLE_CONTENT
    assert generic_schedule.json()["error"]["code"] == "VALIDATION_ERROR"
    assert pending.status_code == http_status.HTTP_200_OK
    assert [item["id"] for item in pending.json()["items"]] == [str(campaign.id)]
    assert blank_rejection.status_code == http_status.HTTP_422_UNPROCESSABLE_CONTENT
    assert rejected.status_code == http_status.HTTP_200_OK
    assert rejected.json()["status"] == "rejected"

    rejected_history = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/review-history",
        headers=advertiser_headers,
    )
    assert rejected_history.status_code == http_status.HTTP_200_OK
    rejected_items = rejected_history.json()["items"]
    assert [item["new_status"] for item in rejected_items] == ["rejected", "pending_review"]
    first_submission = rejected_items[1]
    rejection = rejected_items[0]
    canonical_snapshot = json.dumps(
        first_submission["reviewed_snapshot"], sort_keys=True, separators=(",", ":")
    )
    assert (
        first_submission["reviewed_snapshot_sha256"]
        == hashlib.sha256(canonical_snapshot.encode("utf-8")).hexdigest()
    )
    assert rejection["submission_event_id"] == first_submission["id"]
    assert rejection["rejection_reason"] == "Provide final dates."
    assert first_submission["created_at"]
    # Advertisers see no staff user id (D199); the staff history keeps it.
    assert all("actor_user_id" not in item for item in rejected_items)
    assert all(row["actor_user_id"] for row in history)

    edited = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=advertiser_headers,
        json={"name": "Reviewable campaign v2"},
    )
    resubmitted = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/submit",
        headers=advertiser_headers,
    )
    approved = db_client.post(
        f"/api/v1/admin/campaigns/{campaign.id}/approve",
        headers=admin_headers,
    )
    duplicate_approval = db_client.post(
        f"/api/v1/admin/campaigns/{campaign.id}/approve",
        headers=admin_headers,
    )
    approved_update = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=advertiser_headers,
        json={"description": "Must remain frozen"},
    )
    admin_history = db_client.get(
        f"/api/v1/admin/campaigns/{campaign.id}/review-history",
        headers=admin_headers,
    )
    other_history = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/review-history",
        headers=auth_headers(db_client, other_advertiser.email, PASSWORD),
    )
    other_admin_history = db_client.get(
        f"/api/v1/admin/campaigns/{other_campaign.id}/review-history",
        headers=admin_headers,
    )

    assert edited.status_code == http_status.HTTP_200_OK
    assert resubmitted.status_code == http_status.HTTP_200_OK
    assert approved.status_code == http_status.HTTP_200_OK
    assert approved.json()["status"] == "approved"
    assert duplicate_approval.status_code == http_status.HTTP_409_CONFLICT
    assert duplicate_approval.json()["error"]["code"] == "CAMPAIGN_REVIEW_STATE_CONFLICT"
    assert approved_update.status_code == http_status.HTTP_409_CONFLICT
    assert admin_history.status_code == http_status.HTTP_200_OK
    history_items = admin_history.json()["items"]
    assert [item["new_status"] for item in history_items] == [
        "approved",
        "pending_review",
        "rejected",
        "pending_review",
    ]
    assert history_items[0]["submission_event_id"] == history_items[1]["id"]
    assert (
        history_items[1]["reviewed_snapshot_sha256"] != first_submission["reviewed_snapshot_sha256"]
    )
    assert other_history.status_code == http_status.HTTP_404_NOT_FOUND
    assert other_admin_history.status_code == http_status.HTTP_200_OK
    assert other_admin_history.json()["total"] == 0
    assert (
        db_client.get("/api/v1/admin/campaigns/pending-review", headers=admin_headers).json()[
            "total"
        ]
        == 0
    )

    audit_events = fetch_audit_events(db_sessionmaker)
    assert [event.action for event in audit_events] == [
        "advertiser.campaign.submitted_for_review",
        "admin.campaign.rejected",
        "advertiser.campaign.updated",
        "advertiser.campaign.submitted_for_review",
        "admin.campaign.approved",
        "commercial.quote_request.created",
    ]


def test_campaign_review_postgres_race_has_one_decision_and_one_conflict(
    postgis_db_sessionmaker,
) -> None:
    from sqlalchemy import func, select

    from app.core.errors import AppError
    from app.models.campaign import CampaignReviewEvent
    from app.services.campaigns import decide_campaign_review, submit_campaign_for_review

    admin = create_test_user(
        postgis_db_sessionmaker,
        email="review-race-admin@example.com",
        password=PASSWORD,
    )
    advertiser, organization = create_advertiser_with_org(
        postgis_db_sessionmaker,
        email="review-race-advertiser@example.com",
    )
    campaign = create_test_campaign(
        postgis_db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
    )
    make_test_campaign_reviewable(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        created_by_user_id=advertiser.id,
        end_at=datetime(2099, 1, 1, tzinfo=UTC),
    )

    async def scenario() -> tuple[list[str], int | None, int | None]:
        async with postgis_db_sessionmaker() as session:
            await submit_campaign_for_review(
                session,
                user_id=advertiser.id,
                campaign_id=campaign.id,
            )
            await session.commit()

        async def approve_once() -> str:
            async with postgis_db_sessionmaker() as session:
                try:
                    await decide_campaign_review(
                        session,
                        admin_user_id=admin.id,
                        campaign_id=campaign.id,
                        target_status=CampaignStatus.APPROVED,
                    )
                    await session.commit()
                    return "approved"
                except AppError as exc:
                    await session.rollback()
                    return exc.code

        outcomes = await asyncio.gather(approve_once(), approve_once())
        async with postgis_db_sessionmaker() as session:
            event_count = await session.scalar(
                select(func.count())
                .select_from(CampaignReviewEvent)
                .where(CampaignReviewEvent.campaign_id == campaign.id)
            )
            request_count = await session.scalar(
                select(func.count())
                .select_from(CommercialQuoteRequest)
                .where(CommercialQuoteRequest.campaign_id == campaign.id)
            )
        return outcomes, event_count, request_count

    outcomes, event_count, request_count = asyncio.run(scenario())

    assert sorted(outcomes) == ["CAMPAIGN_REVIEW_STATE_CONFLICT", "approved"]
    assert (event_count, request_count) == (2, 1)


def test_campaign_review_service_requires_active_admin_before_campaign_read(
    db_sessionmaker,
) -> None:
    from app.services.campaigns import decide_campaign_review, submit_campaign_for_review

    admin = create_test_user(
        db_sessionmaker,
        email="campaign-auth-admin@example.com",
    )
    disabled_admin = create_test_user(
        db_sessionmaker,
        email="campaign-auth-disabled@example.com",
        user_status=UserStatus.DISABLED,
    )
    driver = create_test_user(
        db_sessionmaker,
        email="campaign-auth-driver@example.com",
        role=UserRole.DRIVER,
    )
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="campaign-auth-advertiser@example.com",
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
    )
    make_test_campaign_reviewable(
        db_sessionmaker, campaign_id=campaign.id, created_by_user_id=advertiser.id
    )

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            await submit_campaign_for_review(
                session,
                user_id=advertiser.id,
                campaign_id=campaign.id,
            )
            await session.commit()

        for actor_user_id in (driver.id, advertiser.id, disabled_admin.id):
            async with db_sessionmaker() as session:
                with pytest.raises(AppError) as error:
                    await decide_campaign_review(
                        session,
                        admin_user_id=actor_user_id,
                        campaign_id=campaign.id,
                        target_status=CampaignStatus.APPROVED,
                    )
                assert error.value.code == "FORBIDDEN_ROLE"
                await session.rollback()

        async with db_sessionmaker() as session:
            approved = await decide_campaign_review(
                session,
                admin_user_id=admin.id,
                campaign_id=campaign.id,
                target_status=CampaignStatus.APPROVED,
            )
            assert approved.status == CampaignStatus.APPROVED.value
            await session.commit()

    asyncio.run(scenario())


def test_campaign_patch_validation_rejects_invalid_combined_state(
    db_client,
    db_sessionmaker,
) -> None:
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="advertiser@example.com",
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        budget_amount="100.00",
        daily_budget_amount="50.00",
    )
    headers = auth_headers(db_client, "advertiser@example.com", PASSWORD)

    null_name = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=headers,
        json={"name": None},
    )
    invalid_budget = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=headers,
        json={"daily_budget_amount": "150.00"},
    )
    invalid_total_budget = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=headers,
        json={"budget_amount": "40.00"},
    )
    date_campaign = db_client.post(
        "/api/v1/advertiser/campaigns",
        headers=headers,
        json=campaign_payload(
            name="Date Campaign",
            start_at="2026-06-01T00:00:00Z",
            end_at="2026-06-30T00:00:00Z",
        ),
    )
    assert date_campaign.status_code == http_status.HTTP_201_CREATED
    invalid_date = db_client.patch(
        f"/api/v1/advertiser/campaigns/{date_campaign.json()['id']}",
        headers=headers,
        json={"start_at": "2026-07-01T00:00:00Z"},
    )
    null_metadata = db_client.patch(
        f"/api/v1/advertiser/campaigns/{campaign.id}",
        headers=headers,
        json={"metadata": None},
    )

    assert null_name.status_code == http_status.HTTP_400_BAD_REQUEST
    assert invalid_budget.status_code == http_status.HTTP_400_BAD_REQUEST
    assert invalid_total_budget.status_code == http_status.HTTP_400_BAD_REQUEST
    assert invalid_date.status_code == http_status.HTTP_400_BAD_REQUEST
    assert null_metadata.status_code == http_status.HTTP_400_BAD_REQUEST
    assert null_name.json()["error"]["code"] == "INVALID_CAMPAIGN_UPDATE"
    assert invalid_budget.json()["error"]["code"] == "INVALID_CAMPAIGN_BUDGET"
    assert invalid_total_budget.json()["error"]["code"] == "INVALID_CAMPAIGN_BUDGET"
    assert invalid_date.json()["error"]["code"] == "INVALID_CAMPAIGN_DATES"
    assert null_metadata.json()["error"]["code"] == "INVALID_METADATA"


def test_admin_can_list_and_read_campaigns_across_organizations(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker,
        email="advertiser@example.com",
    )
    other_advertiser, other_organization = create_advertiser_with_org(
        db_sessionmaker,
        email="other@example.com",
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        name="First Campaign",
    )
    create_test_campaign(
        db_sessionmaker,
        organization_id=other_organization.id,
        created_by_user_id=other_advertiser.id,
        name="Second Campaign",
    )
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)

    list_response = db_client.get("/api/v1/admin/campaigns", headers=headers)
    filtered_response = db_client.get(
        f"/api/v1/admin/campaigns?organization_id={organization.id}",
        headers=headers,
    )
    get_response = db_client.get(f"/api/v1/admin/campaigns/{campaign.id}", headers=headers)
    advertiser_response = db_client.get(
        "/api/v1/admin/campaigns",
        headers=auth_headers(db_client, "advertiser@example.com", PASSWORD),
    )

    assert list_response.status_code == http_status.HTTP_200_OK
    assert list_response.json()["total"] == 2
    assert filtered_response.status_code == http_status.HTTP_200_OK
    assert filtered_response.json()["total"] == 1
    assert filtered_response.json()["items"][0]["organization"]["id"] == str(organization.id)
    assert get_response.status_code == http_status.HTTP_200_OK
    assert get_response.json()["organization"]["name"] == organization.name
    assert "password_hash" not in list_response.text
    assert "password_hash" not in get_response.text
    assert advertiser_response.status_code == http_status.HTTP_403_FORBIDDEN
    assert advertiser_response.json()["error"]["code"] == "FORBIDDEN_ROLE"


@pytest.mark.parametrize(
    ("dates", "budget", "zone_type", "missing"),
    [
        (False, "5000.00", CampaignZoneType.TARGET, ["dates"]),
        (True, None, CampaignZoneType.TARGET, ["total_budget"]),
        (True, "0.00", CampaignZoneType.TARGET, ["total_budget"]),
        (True, "5000.00", CampaignZoneType.EXCLUSION, ["target_area"]),
        (False, None, None, ["dates", "total_budget", "target_area"]),
    ],
)
def test_incomplete_campaign_cannot_be_submitted_for_review(
    db_client, db_sessionmaker, dates, budget, zone_type, missing
) -> None:
    """D38(d): review needs start and end dates, a total budget and a target area."""
    advertiser, organization = create_advertiser_with_org(
        db_sessionmaker, email="incomplete-review@example.com"
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        start_at=datetime(2026, 10, 1, 8, tzinfo=UTC) if dates else None,
        end_at=datetime(2026, 10, 31, 17, tzinfo=UTC) if dates else None,
        budget_amount=budget,
    )
    if zone_type is not None:
        create_test_campaign_zone(
            db_sessionmaker,
            campaign_id=campaign.id,
            created_by_user_id=advertiser.id,
            zone_type=zone_type,
        )
    headers = auth_headers(db_client, advertiser.email, PASSWORD)

    refused = db_client.post(f"/api/v1/advertiser/campaigns/{campaign.id}/submit", headers=headers)

    assert refused.status_code == http_status.HTTP_409_CONFLICT
    assert refused.json()["error"]["code"] == "CAMPAIGN_INCOMPLETE_FOR_REVIEW"
    assert refused.json()["error"]["details"] == {"missing": missing}
    current = db_client.get(f"/api/v1/advertiser/campaigns/{campaign.id}", headers=headers)
    assert current.json()["status"] == "draft"
    history = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/review-history", headers=headers
    )
    assert history.json()["total"] == 0
    assert fetch_audit_events(db_sessionmaker) == []

    make_test_campaign_reviewable(
        db_sessionmaker, campaign_id=campaign.id, created_by_user_id=advertiser.id
    )
    if budget == "0.00":
        db_client.patch(
            f"/api/v1/advertiser/campaigns/{campaign.id}",
            headers=headers,
            json={"budget_amount": "5000.00"},
        )
    submitted = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/submit", headers=headers
    )
    assert submitted.status_code == http_status.HTTP_200_OK
    assert submitted.json()["status"] == "pending_review"
