import asyncio
from datetime import UTC, datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_campaign_payout_revision,
    create_test_driver_profile,
    create_test_organization,
    create_test_user,
    create_test_vehicle,
    fetch_audit_events,
)
from sqlalchemy import func, select

from app.models.audit import AuditEvent
from app.models.billing import AcceptanceMethod, PaymentClass, QuoteRequestSource
from app.models.campaign import Campaign, CampaignStatus
from app.models.campaign_assignment import CampaignAssignmentStatus
from app.models.campaign_change import CampaignChangeRequest, CampaignChangeRevision
from app.models.driver import DriverOnboardingStatus
from app.models.payout import AssignmentRuleBinding
from app.models.user import UserRole
from app.models.vehicle import VehicleStatus
from app.schemas.campaign_changes import CampaignChangeCreate, CampaignChangePreviewCreate
from app.services.billing.authority import (
    record_approved_credit_authorization,
    reserved_campaign_liability_total,
)
from app.services.billing.quotes import (
    accept_quotation_revision,
    record_quotation_revision,
    request_custom_quote,
)
from app.services.campaign_changes import (
    decide_campaign_change,
    preview_campaign_change,
    request_campaign_change,
    resolve_campaign_change_snapshot,
)

PASSWORD = "long-secure-password"


def _preview_and_confirm(db_client, *, campaign_id, headers, payload):
    preview = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign_id}/change-preview",
        headers=headers,
        json={key: value for key, value in payload.items() if key != "client_request_id"},
    )
    assert preview.status_code == 200, preview.text
    return preview, db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign_id}/change-requests",
        headers=headers,
        json={
            **payload,
            "source_sha256": preview.json()["source_sha256"],
            "preview_sha256": preview.json()["preview_sha256"],
        },
    )


async def _service_confirmation_payload(
    session,
    *,
    advertiser_id,
    campaign_id,
    client_request_id,
    **proposal,
) -> CampaignChangeCreate:
    preview = await preview_campaign_change(
        session,
        actor_user_id=advertiser_id,
        campaign_id=campaign_id,
        payload=CampaignChangePreviewCreate(**proposal),
    )
    return CampaignChangeCreate(
        client_request_id=client_request_id,
        source_sha256=preview.source_sha256,
        preview_sha256=preview.preview_sha256,
        **proposal,
    )


def test_change_preview_is_exact_and_creates_no_campaign_request_revision_or_audit_write(
    db_client,
    db_sessionmaker,
) -> None:
    _, advertiser, campaign = change_graph(db_sessionmaker, "preview-read-only")
    headers = auth_headers(db_client, advertiser.email, PASSWORD)

    async def counts_and_campaign():
        async with db_sessionmaker() as session:
            return (
                int(await session.scalar(select(func.count()).select_from(Campaign)) or 0),
                int(
                    await session.scalar(select(func.count()).select_from(CampaignChangeRequest))
                    or 0
                ),
                int(
                    await session.scalar(select(func.count()).select_from(CampaignChangeRevision))
                    or 0
                ),
                int(await session.scalar(select(func.count()).select_from(AuditEvent)) or 0),
                str((await session.get(Campaign, campaign.id)).budget_amount),
            )

    before = asyncio.run(counts_and_campaign())
    preview = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/change-preview",
        headers=headers,
        json={
            "budget_amount": "1200.00",
            "reason": "Preview without writing",
        },
    )

    assert preview.status_code == 200, preview.text
    assert preview.json()["before"]["budget_amount"] == "1000.00"
    assert preview.json()["after"]["budget_amount"] == "1200.00"
    assert preview.json()["currency"] == "NGN"
    assert preview.json()["classifications"] == ["expansion"]
    assert not {
        "requested_liability_amount",
        "available_liability_amount",
        "impact_preview",
        "reserved_liability_amount",
    }.intersection(preview.json())
    assert preview.json()["outcome"] == "apply_now"
    assert len(preview.json()["source_sha256"]) == 64
    assert len(preview.json()["preview_sha256"]) == 64
    assert asyncio.run(counts_and_campaign()) == before


def test_change_confirmation_rejects_stale_preview_and_duplicate_converges(
    db_client,
    db_sessionmaker,
) -> None:
    _, advertiser, campaign = change_graph(db_sessionmaker, "confirm-contract")
    headers = auth_headers(db_client, advertiser.email, PASSWORD)
    payload = {
        "client_request_id": str(uuid4()),
        "budget_amount": "1200.00",
        "reason": "Confirmed exact preview",
    }
    preview = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/change-preview",
        headers=headers,
        json={key: value for key, value in payload.items() if key != "client_request_id"},
    )
    assert preview.status_code == 200

    async def change_source() -> None:
        async with db_sessionmaker() as session:
            current = await session.get(Campaign, campaign.id)
            current.daily_budget_amount = 90
            await session.commit()

    asyncio.run(change_source())
    stale = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/change-requests",
        headers=headers,
        json={
            **payload,
            "source_sha256": preview.json()["source_sha256"],
            "preview_sha256": preview.json()["preview_sha256"],
        },
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "CAMPAIGN_CHANGE_STALE"

    payload["client_request_id"] = str(uuid4())
    fresh_preview, first = _preview_and_confirm(
        db_client, campaign_id=campaign.id, headers=headers, payload=payload
    )
    replay = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/change-requests",
        headers=headers,
        json={
            **payload,
            "source_sha256": fresh_preview.json()["source_sha256"],
            "preview_sha256": fresh_preview.json()["preview_sha256"],
        },
    )
    assert first.status_code == replay.status_code == 201
    assert first.json()["id"] == replay.json()["id"]

    async def effect_counts():
        async with db_sessionmaker() as session:
            return (
                int(
                    await session.scalar(select(func.count()).select_from(CampaignChangeRequest))
                    or 0
                ),
                int(
                    await session.scalar(select(func.count()).select_from(CampaignChangeRevision))
                    or 0
                ),
                int(
                    await session.scalar(
                        select(func.count())
                        .select_from(AuditEvent)
                        .where(AuditEvent.action == "campaign.change.applied")
                    )
                    or 0
                ),
            )

    assert asyncio.run(effect_counts()) == (1, 1, 1)


def change_graph(db_sessionmaker, suffix: str):
    admin = create_test_user(
        db_sessionmaker,
        email=f"change-admin-{suffix}@example.com",
        password=PASSWORD,
    )
    advertiser = create_test_user(
        db_sessionmaker,
        email=f"change-advertiser-{suffix}@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=advertiser.id)
    now = datetime.now(UTC)
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status=CampaignStatus.ACTIVE,
        start_at=now - timedelta(days=1),
        end_at=now + timedelta(days=10),
        budget_amount="1000.00",
        daily_budget_amount="100.00",
    )
    return admin, advertiser, campaign


def test_safe_budget_expansion_applies_immediately_and_retry_converges(
    db_client,
    db_sessionmaker,
) -> None:
    _, advertiser, campaign = change_graph(db_sessionmaker, "safe")
    request_id = uuid4()
    payload = {
        "client_request_id": str(request_id),
        "budget_amount": "1200.00",
        "reason": "Add approved media spend without changing driver scope",
    }
    headers = auth_headers(db_client, advertiser.email, PASSWORD)
    preview, created = _preview_and_confirm(
        db_client, campaign_id=campaign.id, headers=headers, payload=payload
    )
    replay = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/change-requests",
        headers=headers,
        json={
            **payload,
            "source_sha256": preview.json()["source_sha256"],
            "preview_sha256": preview.json()["preview_sha256"],
        },
    )

    assert created.status_code == 201, created.text
    assert replay.status_code == 201
    assert created.json()["id"] == replay.json()["id"]
    assert created.json()["status"] == "applied"
    assert created.json()["classifications"] == ["expansion"]
    assert not {
        "requested_liability_amount",
        "available_liability_amount",
        "impact_preview",
        "reserved_liability_amount",
    }.intersection(created.json())

    async def current_budget():
        async with db_sessionmaker() as session:
            current = await session.get(Campaign, campaign.id)
            return str(current.budget_amount)

    assert asyncio.run(current_budget()) == "1200.00"
    assert [event.action for event in fetch_audit_events(db_sessionmaker)].count(
        "campaign.change.applied"
    ) == 1


def test_reduction_and_date_change_require_reasoned_admin_decision_and_stale_fails(
    db_client,
    db_sessionmaker,
) -> None:
    admin, advertiser, campaign = change_graph(db_sessionmaker, "review")
    proposed_end = datetime.now(UTC) + timedelta(days=5)
    headers = auth_headers(db_client, advertiser.email, PASSWORD)
    _, created = _preview_and_confirm(
        db_client,
        campaign_id=campaign.id,
        headers=headers,
        payload={
            "client_request_id": str(uuid4()),
            "budget_amount": "900.00",
            "end_at": proposed_end.isoformat(),
            "reason": "Reduce scope after advertiser request",
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["status"] == "pending_admin"
    assert created.json()["classifications"] == ["date_change", "reduction"]

    approved = db_client.post(
        f"/api/v1/admin/campaign-change-requests/{created.json()['id']}/approve",
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={"reason": "Approved reduction with preserved accepted history"},
    )
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "applied"
    assert approved.json()["review_reason"] == (
        "Approved reduction with preserved accepted history"
    )
    assert approved.json()["reviewed_by_user_id"] == str(admin.id)
    # The advertiser's own list carries no staff user id (D198).
    [listed] = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/change-requests", headers=headers
    ).json()["items"]
    assert listed["review_reason"] == "Approved reduction with preserved accepted history"
    assert "reviewed_by_user_id" not in listed
    assert "reviewed_by_user_id" not in created.json()

    _, stale = _preview_and_confirm(
        db_client,
        campaign_id=campaign.id,
        headers=headers,
        payload={
            "client_request_id": str(uuid4()),
            "daily_budget_amount": "80.00",
            "reason": "Second reduction",
        },
    )
    assert stale.status_code == 201

    async def concurrent_change():
        async with db_sessionmaker() as session:
            current = await session.get(Campaign, campaign.id)
            current.budget_amount = 850
            await session.commit()

    asyncio.run(concurrent_change())
    stale_decision = db_client.post(
        f"/api/v1/admin/campaign-change-requests/{stale.json()['id']}/approve",
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={"reason": "Attempt stale approval"},
    )
    assert stale_decision.status_code == 409
    assert stale_decision.json()["error"]["code"] == "CAMPAIGN_CHANGE_STALE"


def test_campaign_change_retry_conflict_and_tenant_isolation(
    db_client,
    db_sessionmaker,
) -> None:
    _, advertiser, campaign = change_graph(db_sessionmaker, "tenant-a")
    _, other, _ = change_graph(db_sessionmaker, "tenant-b")
    request_id = uuid4()
    headers = auth_headers(db_client, advertiser.email, PASSWORD)
    first_payload = {
        "client_request_id": str(request_id),
        "budget_amount": "1100.00",
        "reason": "First payload",
    }
    _, first = _preview_and_confirm(
        db_client, campaign_id=campaign.id, headers=headers, payload=first_payload
    )
    _, conflict = _preview_and_confirm(
        db_client,
        campaign_id=campaign.id,
        headers=headers,
        payload={
            "client_request_id": str(request_id),
            "budget_amount": "1300.00",
            "reason": "Changed payload",
        },
    )
    isolated = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/change-requests",
        headers=auth_headers(db_client, other.email, PASSWORD),
    )

    assert first.status_code == 201
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "CAMPAIGN_CHANGE_RETRY_CONFLICT"
    assert isolated.status_code == 404
    assert isolated.json()["error"]["code"] == "CAMPAIGN_NOT_FOUND"


def test_approving_a_change_whose_end_has_passed_is_refused(db_client, db_sessionmaker) -> None:
    """B6: approval rechecks the proposed dates against the clock."""
    admin, advertiser, campaign = change_graph(db_sessionmaker, "passed-end")
    headers = auth_headers(db_client, advertiser.email, PASSWORD)
    _, requested = _preview_and_confirm(
        db_client,
        campaign_id=campaign.id,
        headers=headers,
        payload={
            "client_request_id": str(uuid4()),
            "end_at": (datetime.now(UTC) + timedelta(days=5)).isoformat(),
            "reason": "End sooner",
        },
    )
    assert requested.status_code == 201, requested.text
    assert requested.json()["status"] == "pending_admin"
    request_id = UUID(requested.json()["id"])

    async def let_the_end_pass() -> None:
        # As if staff decided after the asked-for end; still after the start.
        async with db_sessionmaker() as session:
            request = await session.get(CampaignChangeRequest, request_id)
            assert request is not None
            passed = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
            request.proposed_changes = {**request.proposed_changes, "end_at": passed}
            await session.commit()

    asyncio.run(let_the_end_pass())
    approved = db_client.post(
        f"/api/v1/admin/campaign-change-requests/{request_id}/approve",
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={"reason": "Approve late"},
    )
    assert approved.status_code == 400, approved.text
    assert approved.json()["error"]["code"] == "CAMPAIGN_CHANGE_RETROACTIVE_DATE"

    async def stored():
        async with db_sessionmaker() as session:
            request = await session.get(CampaignChangeRequest, request_id)
            current = await session.get(Campaign, campaign.id)
            assert request is not None and current is not None
            return request.status, current.end_at

    assert asyncio.run(stored()) == ("pending_admin", campaign.end_at)


def test_campaign_change_rejects_retroactive_date_and_resolves_effective_revision(
    db_client,
    db_sessionmaker,
) -> None:
    admin, advertiser, campaign = change_graph(db_sessionmaker, "effective")
    headers = auth_headers(db_client, advertiser.email, PASSWORD)
    retroactive = db_client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/change-preview",
        headers=headers,
        json={
            "end_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat(),
            "reason": "Attempt retroactive end date",
        },
    )
    assert retroactive.status_code == 400
    assert retroactive.json()["error"]["code"] == "CAMPAIGN_CHANGE_RETROACTIVE_DATE"

    original_budget = str(campaign.budget_amount)
    _, requested = _preview_and_confirm(
        db_client,
        campaign_id=campaign.id,
        headers=headers,
        payload={
            "client_request_id": str(uuid4()),
            "budget_amount": "800.00",
            "reason": "Effective revision test",
        },
    )
    assert requested.status_code == 201
    approved = db_client.post(
        f"/api/v1/admin/campaign-change-requests/{requested.json()['id']}/approve",
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={"reason": "Approve effective revision test"},
    )
    assert approved.status_code == 200

    async def resolve():
        async with db_sessionmaker() as session:
            before = await resolve_campaign_change_snapshot(
                session,
                campaign_id=campaign.id,
                effective_at=campaign.created_at,
            )
            after = await resolve_campaign_change_snapshot(
                session,
                campaign_id=campaign.id,
                effective_at=datetime.now(UTC) + timedelta(minutes=1),
            )
            return before, after

    before, after = asyncio.run(resolve())
    assert before["budget_amount"] == original_budget
    assert after["budget_amount"] == "800.00"


def test_earlier_future_start_is_classified_as_an_expansion(
    db_client,
    db_sessionmaker,
) -> None:
    advertiser = create_test_user(
        db_sessionmaker,
        email="change-advertiser-start-expansion@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=advertiser.id)
    now = datetime.now(UTC)
    current_start = now + timedelta(days=5)
    proposed_start = (current_start - timedelta(minutes=30)).astimezone(
        timezone(timedelta(hours=1))
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status=CampaignStatus.APPROVED,
        start_at=current_start,
        end_at=now + timedelta(days=10),
        budget_amount="1000.00",
        daily_budget_amount="100.00",
    )
    _, response = _preview_and_confirm(
        db_client,
        campaign_id=campaign.id,
        headers=auth_headers(db_client, advertiser.email, PASSWORD),
        payload={
            "client_request_id": str(uuid4()),
            # The local clock text is later, but the represented instant is
            # thirty minutes earlier. Classification must compare instants.
            "start_at": proposed_start.isoformat(),
            "reason": "Open one additional future campaign day",
        },
    )

    assert response.status_code == 201, response.text
    assert response.json()["classifications"] == ["date_change", "expansion"]
    assert response.json()["status"] == "pending_admin"


def test_funding_and_change_approval_serialize_without_overauthorization_pg(
    postgis_db_sessionmaker,
) -> None:
    admin, advertiser, campaign = change_graph(postgis_db_sessionmaker, "funding-race")
    driver = create_test_user(
        postgis_db_sessionmaker,
        email="change-driver-funding-race@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    profile = create_test_driver_profile(
        postgis_db_sessionmaker,
        user_id=driver.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
    )
    vehicle = create_test_vehicle(
        postgis_db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number="CHG-001",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    payout_revision = create_test_campaign_payout_revision(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        created_by_user_id=admin.id,
    )
    assignment = create_test_campaign_assignment(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        assigned_by_user_id=admin.id,
        assignment_status=CampaignAssignmentStatus.ACCEPTED,
        accepted_at=datetime.now(UTC),
    )

    async def seed_authority() -> None:
        async with postgis_db_sessionmaker() as session:
            session.add(
                AssignmentRuleBinding(
                    assignment_id=assignment.id,
                    revision_id=payout_revision.id,
                    daily_rate_naira="12000.00",
                    daily_target_miles="70.00",
                    shortfall_strategy="proportional",
                    minimum_miles="0.00",
                    outside_area_weight="0.00",
                    currency="NGN",
                    eligibility_params={},
                    resolved_eligibility_params={},
                    formula_version="payout_v4",
                    premium_zone_ids=[],
                    premium_zone_geometry_hash="0" * 64,
                    premium_zone_geometry_wkts=[],
                    exclusion_zone_ids=[],
                    exclusion_zone_geometry_hash="0" * 64,
                    exclusion_zone_geometry_wkts=[],
                    stationary_policy_marker="ext-rm2-fail-closed",
                    campaign_window_start_at=campaign.start_at,
                    campaign_window_end_at=campaign.end_at,
                    campaign_window_frozen=True,
                )
            )
            quote = await request_custom_quote(
                session,
                campaign_id=campaign.id,
                actor_user_id=advertiser.id,
                source=QuoteRequestSource.IN_PLATFORM,
                request_details={"synthetic_test": True},
            )
            revision = await record_quotation_revision(
                session,
                quote_request_id=quote.id,
                actor_user_id=admin.id,
                quote_reference="CHANGE-RACE",
                currency="NGN",
                line_items=[
                    {
                        "code": "TEST",
                        "description": "Synthetic change authority",
                        "kind": "media",
                        "amount": "100000.00",
                    }
                ],
                production_scope={"vehicle_count": 1},
                payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT,
                payment_terms={"synthetic_test": True},
                tax_rate="0",
            )
            await accept_quotation_revision(
                session,
                quotation_revision_id=revision.id,
                actor_user_id=advertiser.id,
                acceptance_method=AcceptanceMethod.IN_PLATFORM,
            )
            await record_approved_credit_authorization(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                credit_limit="10000.00",
                max_driver_liability="10000.00",
                due_at=datetime.now(UTC) + timedelta(days=30),
                credit_terms={"synthetic_test": True, "revision": 1},
                reason="Initial synthetic authority",
            )
            await session.commit()

    asyncio.run(seed_authority())
    requested_end = campaign.end_at + timedelta(days=1)

    async def create_change() -> CampaignChangeRequest:
        async with postgis_db_sessionmaker() as session:
            payload = await _service_confirmation_payload(
                session,
                advertiser_id=advertiser.id,
                campaign_id=campaign.id,
                client_request_id=uuid4(),
                end_at=requested_end,
                reason="One funded additional service day",
            )
            request = await request_campaign_change(
                session,
                actor_user_id=advertiser.id,
                campaign_id=campaign.id,
                payload=payload,
            )
            await session.commit()
            return request

    created = asyncio.run(create_change())
    assert created.requested_liability_amount == 12000
    change_request_id = UUID(str(created.id))

    async def record_pending_and_replays() -> None:
        async with postgis_db_sessionmaker() as session:
            pending = await decide_campaign_change(
                session,
                actor_user_id=admin.id,
                request_id=change_request_id,
                approve=True,
                reason="Approve funded additional day",
            )
            assert pending.status == "pending_funding"
            await session.commit()
        async with postgis_db_sessionmaker() as session:
            replay = await decide_campaign_change(
                session,
                actor_user_id=admin.id,
                request_id=change_request_id,
                approve=True,
                reason="Approve funded additional day",
            )
            assert replay.status == "pending_funding"
            await session.commit()
        async with postgis_db_sessionmaker() as session:
            # D182: a re-apply while the change waits for funding is allowed with
            # any reason, and the first review stays recorded.
            retried = await decide_campaign_change(
                session,
                actor_user_id=admin.id,
                request_id=change_request_id,
                approve=True,
                reason="Changed retry reason",
            )
            assert retried.status == "pending_funding"
            assert retried.review_reason == "Approve funded additional day"
            await session.commit()

    asyncio.run(record_pending_and_replays())
    assert [event.action for event in fetch_audit_events(postgis_db_sessionmaker)].count(
        "admin.campaign_change.pending_funding"
    ) == 1

    start = asyncio.Event()

    async def fund() -> None:
        await start.wait()
        async with postgis_db_sessionmaker() as session:
            await record_approved_credit_authorization(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                credit_limit="20000.00",
                max_driver_liability="20000.00",
                due_at=datetime.now(UTC) + timedelta(days=30),
                credit_terms={"synthetic_test": True, "revision": 2},
                reason="Fund the additional day",
            )
            await session.commit()

    async def approve() -> None:
        await start.wait()
        async with postgis_db_sessionmaker() as session:
            await decide_campaign_change(
                session,
                actor_user_id=admin.id,
                request_id=change_request_id,
                approve=True,
                reason="Approve funded additional day",
            )
            await session.commit()

    async def race_and_converge():
        tasks = [asyncio.create_task(fund()), asyncio.create_task(approve())]
        start.set()
        await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
        async with postgis_db_sessionmaker() as session:
            request = await session.get(CampaignChangeRequest, change_request_id)
            assert request is not None
            if request.status == "pending_funding":
                await decide_campaign_change(
                    session,
                    actor_user_id=admin.id,
                    request_id=request.id,
                    approve=True,
                    reason="Approve funded additional day",
                )
                await session.commit()
            request = await session.get(CampaignChangeRequest, change_request_id)
            reserved = await reserved_campaign_liability_total(session, campaign_id=campaign.id)
            binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == assignment.id
                )
            )
            current_campaign = await session.get(Campaign, campaign.id)
            binding_count = await session.scalar(
                select(func.count(AssignmentRuleBinding.id)).where(
                    AssignmentRuleBinding.assignment_id == assignment.id
                )
            )
            return request, reserved, binding, current_campaign, int(binding_count or 0)

    request, reserved, binding, current_campaign, binding_count = asyncio.run(race_and_converge())
    assert request.status == "applied"
    assert request.authorization_id is not None
    assert reserved == 12000
    assert binding is not None
    assert current_campaign is not None
    assert current_campaign.end_at == requested_end
    assert binding.campaign_window_end_at == campaign.end_at
    assert binding.campaign_window_end_at != requested_end
    assert binding_count == 1


@pytest.mark.parametrize("rollback", [False, True])
def test_postgres_campaign_change_and_disclosure_snapshot_do_not_deadlock(
    postgis_db_sessionmaker,
    monkeypatch,
    rollback,
):
    from sqlalchemy import text

    from app.services import campaign_changes
    from app.services.disclosure import lock_trip_disclosure_snapshot

    _, advertiser, campaign = change_graph(postgis_db_sessionmaker, "snapshot-overlap")

    async def confirmed_payload():
        async with postgis_db_sessionmaker() as session:
            return await _service_confirmation_payload(
                session,
                advertiser_id=advertiser.id,
                campaign_id=campaign.id,
                client_request_id=uuid4(),
                budget_amount="1200.00",
                reason="Reviewed extra budget",
            )

    payload = asyncio.run(confirmed_payload())

    async def run():
        locked, reader_started = asyncio.Event(), asyncio.Event()
        original = campaign_changes._locked_campaign
        reader_pid = None

        async def hold_writer(session, campaign_id, **kwargs):
            result = await original(session, campaign_id, **kwargs)
            locked.set()
            await reader_started.wait()
            async with postgis_db_sessionmaker() as observer:
                for _ in range(300):
                    blocked = await observer.scalar(
                        text("SELECT cardinality(pg_blocking_pids(:pid)) > 0"),
                        {"pid": reader_pid},
                    )
                    if blocked:
                        break
                    await asyncio.sleep(0.01)
                assert blocked, "snapshot must overlap and wait on the writer"
            return result

        monkeypatch.setattr(campaign_changes, "_locked_campaign", hold_writer)

        async def writer():
            async with postgis_db_sessionmaker() as session:
                result = await request_campaign_change(
                    session, actor_user_id=advertiser.id, campaign_id=campaign.id, payload=payload
                )
                if rollback:
                    await session.rollback()
                else:
                    await session.commit()
                return result.id

        async def reader():
            nonlocal reader_pid
            await locked.wait()
            async with postgis_db_sessionmaker() as session:
                reader_pid = await session.scalar(text("SELECT pg_backend_pid()"))
                reader_started.set()
                await lock_trip_disclosure_snapshot(
                    session, tenant_id=campaign.organization_id, campaign_id=campaign.id
                )
                amount = (await session.get(Campaign, campaign.id)).budget_amount
                await session.commit()
                return amount

        request_id, amount = await asyncio.wait_for(asyncio.gather(writer(), reader()), 15)
        assert str(amount) == ("1000.00" if rollback else "1200.00")
        monkeypatch.setattr(campaign_changes, "_locked_campaign", original)
        async with postgis_db_sessionmaker() as session:
            retry = await request_campaign_change(
                session, actor_user_id=advertiser.id, campaign_id=campaign.id, payload=payload
            )
            await session.commit()
            if not rollback:
                assert retry.id == request_id
            count = await session.scalar(select(func.count()).select_from(CampaignChangeRequest))
            assert count == 1

    asyncio.run(run())
    events = [event.action for event in fetch_audit_events(postgis_db_sessionmaker)]
    assert events.count("advertiser.campaign_change.requested") == 1
    assert events.count("campaign.change.applied") == 1


@pytest.mark.parametrize("issuance", [False, True])
def test_postgres_campaign_change_waits_for_an_existing_disclosure_snapshot(
    postgis_db_sessionmaker,
    issuance,
):
    from sqlalchemy import text

    from app.services.disclosure import lock_trip_disclosure_snapshot
    from app.services.payout_rule_serialization import acquire_campaign_terms_lock

    _, advertiser, campaign = change_graph(postgis_db_sessionmaker, "snapshot-first")

    async def confirmed_payload():
        async with postgis_db_sessionmaker() as session:
            return await _service_confirmation_payload(
                session,
                advertiser_id=advertiser.id,
                campaign_id=campaign.id,
                client_request_id=uuid4(),
                budget_amount="1200.00",
                reason="Extra approved budget",
            )

    payload = asyncio.run(confirmed_payload())

    async def run():
        started = asyncio.Event()
        writer_pid = None

        async def writer():
            nonlocal writer_pid
            async with postgis_db_sessionmaker() as session:
                writer_pid = await session.scalar(text("SELECT pg_backend_pid()"))
                started.set()
                result = await request_campaign_change(
                    session, actor_user_id=advertiser.id, campaign_id=campaign.id, payload=payload
                )
                await session.commit()
                return result.status

        async with postgis_db_sessionmaker() as reader:
            if issuance:
                await acquire_campaign_terms_lock(reader, campaign.id)
            else:
                await lock_trip_disclosure_snapshot(
                    reader, tenant_id=campaign.organization_id, campaign_id=campaign.id
                )
            task = asyncio.create_task(writer())
            try:
                await asyncio.wait_for(started.wait(), 5)
                for _ in range(300):
                    blocked = await reader.scalar(
                        text("SELECT cardinality(pg_blocking_pids(:pid)) > 0"), {"pid": writer_pid}
                    )
                    if blocked:
                        break
                    await asyncio.sleep(0.01)
                assert blocked
                if issuance:
                    await lock_trip_disclosure_snapshot(
                        reader, tenant_id=campaign.organization_id, campaign_id=campaign.id
                    )
                assert str((await reader.get(Campaign, campaign.id)).budget_amount) == "1000.00"
                await reader.commit()
                assert await asyncio.wait_for(task, 10) == "applied"
            finally:
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        async with postgis_db_sessionmaker() as session:
            assert str((await session.get(Campaign, campaign.id)).budget_amount) == "1200.00"

    asyncio.run(run())
