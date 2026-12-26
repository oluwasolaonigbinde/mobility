"""REQ-346 round 2: record activity privacy, driver status rules, the login
check on offers and the automatic job start. Trips not reporting is checked in
test_staff_department_flows.py, where a trip runs."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from asyncpg.exceptions import LockNotAvailableError
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_campaign_creative,
    create_test_driver_profile,
    create_test_installation_evidence,
    create_test_organization,
    create_test_user,
    fetch_user_by_email,
)
from database_guards import lift_guards
from sqlalchemy import func, select, update
from sqlalchemy.exc import DBAPIError
from test_campaign_assignments import PASSWORD, assignment_payload, create_assignment_ready_graph
from test_installation_evidence import evidence_payload
from test_receipt_allocations import _accepted_terms

from app.core.staff_access import Capability
from app.models.audit import AuditEvent
from app.models.billing import CampaignLiabilityReservation, PaymentClass
from app.models.campaign import Campaign, CampaignStatus
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.driver_application import DriverApplication
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.models.user import User, UserRole, UserStatus
from app.schemas.campaign_assignments import CampaignAssignmentTransition
from app.services.audit import create_audit_event
from app.services.billing.authority import (
    record_approved_credit_authorization,
    record_production_start,
)
from app.services.campaign_assignments import (
    activate_admin_assignment,
    start_ready_assignment,
    start_ready_assignments,
)

SECRET = "Sensitive staff note 0123456789"


def _login(client, maker, departments: list[str]) -> dict[str, str]:
    user = create_test_user(
        maker,
        email=f"r2-{'-'.join(departments)}-{uuid4().hex[:6]}@example.com",
        password=PASSWORD,
        staff_departments=departments,
    )
    return auth_headers(client, user.email, PASSWORD)


def _audit(maker, **values) -> None:
    async def write() -> None:
        async with maker() as session:
            await create_audit_event(session, **values)
            await session.commit()

    asyncio.run(write())


def _activity(client, headers, record_type: str, record_id) -> dict:
    response = client.get(
        "/api/v1/admin/activity",
        headers=headers,
        params={"record_type": record_type, "record_id": str(record_id)},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_record_activity_is_typed_bound_and_allowlisted(db_client, db_sessionmaker) -> None:
    """R1/B10: typed fields only, bound through the record's own rows, no reveals."""
    client, maker = db_client, db_sessionmaker
    admin = create_test_user(maker, email="r2-activity-admin@example.com", password=PASSWORD)
    driver = create_test_user(maker, email="r2-activity-driver@example.com", role=UserRole.DRIVER)
    profile = create_test_driver_profile(maker, user_id=driver.id)
    advertiser = create_test_user(
        maker, email="r2-activity-adv@example.com", role=UserRole.ADVERTISER
    )
    organization, _ = create_test_organization(maker, owner_user_id=advertiser.id)
    other_org, _ = create_test_organization(maker, name="Other company")
    mine = create_test_campaign(
        maker, organization_id=organization.id, created_by_user_id=advertiser.id
    )
    theirs = create_test_campaign(
        maker, organization_id=other_org.id, created_by_user_id=advertiser.id
    )
    their_creative = create_test_campaign_creative(maker, campaign_id=theirs.id)

    _audit(
        maker,
        actor_user_id=admin.id,
        action="admin.driver_profile.updated",
        entity_type="driver_profile",
        entity_id=str(profile.id),
        metadata={"changed_fields": ["onboarding_status"], "status_after": "suspended"},
    )
    _audit(  # a reveal on the same driver never appears
        maker,
        actor_user_id=admin.id,
        action="admin.kyc.nin_read",
        entity_type="driver_profile",
        entity_id=str(profile.id),
        metadata={"purpose": SECRET},
    )
    _audit(  # an allowed action with free text and a non-token status
        maker,
        actor_user_id=admin.id,
        action="admin.campaign.rejected",
        entity_type="campaign",
        entity_id=str(mine.id),
        metadata={
            "status_before": "pending_review",
            "status_after": SECRET,
            "rejection_reason": SECRET,
        },
    )
    _audit(  # names my campaign in metadata, but the artwork belongs to theirs
        maker,
        actor_user_id=admin.id,
        action="admin.campaign_creative.approved",
        entity_type="campaign_creative",
        entity_id=str(their_creative.id),
        metadata={"campaign_id": str(mine.id), "status_after": "approved"},
    )
    _audit(
        maker,
        actor_user_id=admin.id,
        action="admin.advertiser_organization.created",
        entity_type="advertiser_organization",
        entity_id=str(organization.id),
        metadata={"name": SECRET},
    )
    for org, action in (  # an invite belongs to the company it was sent for
        (organization, "advertiser.login_invite.sent"),
        (other_org, "advertiser.login_invite.completed"),
    ):
        _audit(
            maker,
            actor_user_id=admin.id,
            action=action,
            entity_type="user",
            entity_id=str(advertiser.id),
            metadata={"organization_id": str(org.id)},
        )

    for departments in (["operations"], ["compliance"], ["finance"], ["customer_service"]):
        headers = _login(client, maker, departments)
        driver_rows = _activity(client, headers, "driver", profile.id)
        assert [row["action"] for row in driver_rows["items"]] == ["admin.driver_profile.updated"]
        assert driver_rows["items"][0]["details"]["status_after"] == "suspended"
        assert driver_rows["items"][0]["actor"]["kind"] == "staff"

        campaign_rows = _activity(client, headers, "campaign", mine.id)
        assert [row["action"] for row in campaign_rows["items"]] == ["admin.campaign.rejected"]
        details = campaign_rows["items"][0]["details"]
        assert details["status_before"] == "pending_review"
        assert details["status_after"] is None
        assert [
            row["action"] for row in _activity(client, headers, "campaign", theirs.id)["items"]
        ] == ["admin.campaign_creative.approved"]

        company = _activity(client, headers, "company", organization.id)
        # The company's own events plus its campaigns' campaign-level events.
        assert {row["action"] for row in company["items"]} == {
            "admin.advertiser_organization.created",
            "admin.campaign.rejected",
            "advertiser.login_invite.sent",
        }
        for body in (driver_rows, campaign_rows, company):
            assert SECRET not in str(body) and "0123456789" not in str(body)

        missing = client.get(
            "/api/v1/admin/activity",
            headers=headers,
            params={"record_type": "driver", "record_id": str(uuid4())},
        )
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "RECORD_NOT_FOUND"
    # The full log stays Super Admin only.
    assert (
        client.get(
            "/api/v1/admin/audit-events", headers=_login(client, maker, ["operations"])
        ).status_code
        == 403
    )


def test_suspend_only_an_approved_driver_and_restore_only_a_suspended_one(
    db_client, db_sessionmaker
) -> None:
    """B5: suspend needs an approved (active) driver; restore needs a suspended one."""
    client, maker = db_client, db_sessionmaker
    headers = _login(client, maker, ["compliance"])
    pending = create_test_driver_profile(
        maker, user_id=create_test_user(maker, email="r2-p@example.com", role=UserRole.DRIVER).id
    )
    active = create_test_driver_profile(
        maker,
        user_id=create_test_user(maker, email="r2-a@example.com", role=UserRole.DRIVER).id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
    )

    def patch(profile, status: str):
        return client.patch(
            f"/api/v1/admin/drivers/{profile.id}",
            headers=headers,
            json={"onboarding_status": status},
        )

    refused = patch(pending, "suspended")
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "DRIVER_SUSPEND_NOT_ALLOWED"
    suspended = patch(active, "suspended")
    assert suspended.status_code == 200, suspended.text
    assert suspended.json()["stage"] == "suspended"
    # D221: a restore returns the driver to Active whatever their documents;
    # with no usable car they need renewal and the work gates refuse jobs.
    restored = patch(active, "active")
    assert restored.status_code == 200, restored.text
    assert restored.json()["onboarding_status"] == "active"
    assert restored.json()["stage"] == "needs_renewal"
    assert restored.json()["work_blocks"] == ["no_approved_car"]


def test_only_a_driver_who_is_still_applying_can_be_turned_down(db_client, db_sessionmaker) -> None:
    """D5 (REQ-380, D187): "rejected" is set only on a driver in the applied
    stage, the one the screen offers "Don't approve" for."""
    client, maker = db_client, db_sessionmaker
    headers = _login(client, maker, ["compliance"])

    def profile(name: str, status: DriverOnboardingStatus, application: str | None):
        user = create_test_user(maker, email=f"r2-reject-{name}@example.com", role=UserRole.DRIVER)
        created = create_test_driver_profile(maker, user_id=user.id, onboarding_status=status)
        if application is not None:

            async def apply() -> None:
                async with maker() as session:
                    session.add(
                        DriverApplication(
                            user_id=user.id,
                            driver_profile_id=created.id,
                            status=application,
                            status_reference_sha256=name[0] * 64,
                            email=user.email,
                            full_name="Reject Applicant",
                            country_code="NG",
                        )
                    )
                    await session.commit()

            asyncio.run(apply())
        return created

    def reject(driver):
        return client.patch(
            f"/api/v1/admin/drivers/{driver.id}",
            headers=headers,
            json={"onboarding_status": "rejected"},
        )

    def status_of(driver) -> str:
        return client.get(f"/api/v1/admin/drivers/{driver.id}", headers=headers).json()[
            "onboarding_status"
        ]

    for name, status, application in (
        ("active", DriverOnboardingStatus.ACTIVE, None),
        ("suspended", DriverOnboardingStatus.SUSPENDED, None),
        ("approved", DriverOnboardingStatus.PENDING, "approved"),
    ):
        driver = profile(name, status, application)
        refused = reject(driver)
        assert refused.status_code == 409, (name, refused.text)
        assert refused.json()["error"]["code"] == "DRIVER_REJECT_NOT_ALLOWED"
        assert status_of(driver) == status.value

    # "Waiting" is never set by hand, so an approved or suspended driver
    # cannot be walked back to waiting and then turned down (REQ-380).
    for name, status in (
        ("walk-active", DriverOnboardingStatus.ACTIVE),
        ("walk-suspended", DriverOnboardingStatus.SUSPENDED),
    ):
        driver = profile(name, status, None)
        back = client.patch(
            f"/api/v1/admin/drivers/{driver.id}",
            headers=headers,
            json={"onboarding_status": "pending"},
        )
        assert back.status_code == 400, (name, back.text)
        assert back.json()["error"]["code"] == "INVALID_ONBOARDING_STATUS"
        assert reject(driver).status_code == 409
        assert status_of(driver) == status.value

    for name, status, application in (
        ("staff-added", DriverOnboardingStatus.PENDING, None),
        ("pending", DriverOnboardingStatus.PENDING, "pending"),
        ("suspended-applicant", DriverOnboardingStatus.SUSPENDED, "pending"),
    ):
        driver = profile(name, status, application)
        turned_down = reject(driver)
        assert turned_down.status_code == 200, (name, turned_down.text)
        assert status_of(driver) == "rejected"


def test_restore_returns_an_approved_driver_to_active_and_refuses_an_applicant(
    db_client, db_sessionmaker
) -> None:
    """D221 (was review F6): a suspended approved driver is restored to Active
    whatever their documents; a suspended profile whose application is still
    pending (not reachable through the app) cannot be restored."""
    client, maker = db_client, db_sessionmaker
    headers = _login(client, maker, ["compliance"])
    profiles = {}
    for application_status in ("approved", "pending"):
        user = create_test_user(
            maker, email=f"r2-restore-{application_status}@example.com", role=UserRole.DRIVER
        )
        profile = create_test_driver_profile(
            maker, user_id=user.id, onboarding_status=DriverOnboardingStatus.SUSPENDED
        )
        profiles[application_status] = profile

        async def apply(user=user, profile=profile, value=application_status) -> None:
            async with maker() as session:
                session.add(
                    DriverApplication(
                        user_id=user.id,
                        driver_profile_id=profile.id,
                        status=value,
                        status_reference_sha256=value[0] * 64,
                        email=user.email,
                        full_name="Restore Applicant",
                        country_code="NG",
                    )
                )
                await session.commit()

        asyncio.run(apply())

    def restore(profile):
        return client.patch(
            f"/api/v1/admin/drivers/{profile.id}",
            headers=headers,
            json={"onboarding_status": "active"},
        )

    async def stored(profile) -> tuple[str, str]:
        async with maker() as session:
            row = await session.get(DriverProfile, profile.id, populate_existing=True)
            application = await session.scalar(
                select(DriverApplication.status).where(
                    DriverApplication.driver_profile_id == profile.id
                )
            )
            return row.onboarding_status, application

    restored = restore(profiles["approved"])
    assert restored.status_code == 200, restored.text
    assert restored.json()["work_blocks"] == ["documents_not_approved", "no_approved_car"]
    assert asyncio.run(stored(profiles["approved"])) == ("active", "approved")

    refused = restore(profiles["pending"])
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "DRIVER_RESTORE_NOT_ALLOWED"
    assert asyncio.run(stored(profiles["pending"])) == ("suspended", "pending")


def test_activity_drops_values_outside_the_real_lists(db_client, db_sessionmaker) -> None:
    """Review F7: a status or reason that looks like a code but is not one of
    the real values for that action is dropped."""
    from app.services.record_activity import activity_details

    client, maker = db_client, db_sessionmaker
    admin = create_test_user(maker, email="r2-values-admin@example.com", password=PASSWORD)
    driver = create_test_user(maker, email="r2-values-driver@example.com", role=UserRole.DRIVER)
    profile = create_test_driver_profile(maker, user_id=driver.id)
    _audit(
        maker,
        actor_user_id=admin.id,
        action="admin.driver_profile.updated",
        entity_type="driver_profile",
        entity_id=str(profile.id),
        metadata={"status_before": "active", "status_after": "secret_case_note"},
    )
    rows = _activity(client, _login(client, maker, ["operations"]), "driver", profile.id)
    details = rows["items"][0]["details"]
    assert details["status_before"] == "active"
    assert details["status_after"] is None

    assert activity_details("admin.driver_vehicle.rejected", {"reason_code": "made_up_reason"}) == {
        "decision": "rejected"
    }
    assert activity_details("admin.driver_vehicle.rejected", {"reason_code": "not_roadworthy"}) == {
        "decision": "rejected",
        "reason_code": "not_roadworthy",
    }
    # An identity reason is not a car reason.
    assert "reason_code" not in activity_details(
        "admin.driver_vehicle.rejected", {"reason_code": "bank_account_mismatch"}
    )
    assert activity_details(
        "admin.campaign.rejected", {"status_before": "pending_review", "status_after": "finished"}
    ) == {"status_before": "pending_review"}


def test_offers_need_an_active_driver_login(db_client, db_sessionmaker) -> None:
    """B4: an invited, suspended or disabled login cannot be offered a job."""
    client, maker = db_client, db_sessionmaker
    _, campaign, driver, profile, vehicle = create_assignment_ready_graph(maker)
    headers = _login(client, maker, ["operations"])
    for login_status in (UserStatus.INVITED, UserStatus.SUSPENDED, UserStatus.DISABLED):

        async def set_status(value=login_status) -> None:
            async with maker() as session:
                await session.execute(
                    update(User).where(User.id == driver.id).values(status=value.value)
                )
                await session.commit()

        asyncio.run(set_status())
        offered = client.post(
            "/api/v1/admin/campaign-assignments",
            headers=headers,
            json=assignment_payload(campaign, profile, vehicle),
        )
        assert offered.status_code == 409, (login_status, offered.text)
        assert offered.json()["error"]["code"] == "DRIVER_LOGIN_NOT_ACTIVE"


def _fund(maker, *, campaign, admin, owner, now) -> None:
    async def fund() -> None:
        async with maker() as session:
            (await session.get(Campaign, campaign.id)).budget_amount = 1000000
            await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference=f"R2-{uuid4().hex[:6]}",
                amount="1000000.00",
                payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT,
            )
            await record_approved_credit_authorization(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                credit_limit="1000000.00",
                max_driver_liability="1000000.00",
                due_at=now + timedelta(days=3),
                credit_terms={"synthetic": True},
                reason="Round 2 sweep",
            )
            await record_production_start(session, campaign_id=campaign.id, actor_user_id=admin.id)
            await session.commit()

    asyncio.run(fund())


def _approved_job(client, maker, *, tag: str = "", plate: str = "ABC-123"):
    """An accepted job with approved photos on an approved campaign that starts
    in two hours (nothing can start yet)."""
    now = datetime.now(UTC)
    admin, campaign, driver, profile, vehicle = create_assignment_ready_graph(
        maker,
        campaign_status=CampaignStatus.DRAFT,
        start_at=now + timedelta(hours=2),
        end_at=now + timedelta(days=3),
        admin_email=f"admin{tag}@example.com",
        advertiser_email=f"advertiser{tag}@example.com",
        driver_email=f"driver{tag}@example.com",
        plate_number=plate,
    )
    owner = fetch_user_by_email(maker, f"advertiser{tag}@example.com")
    operations = _login(client, maker, ["operations"])
    compliance = _login(client, maker, ["compliance"])

    async def set_budget() -> None:
        async with maker() as session:
            (await session.get(Campaign, campaign.id)).budget_amount = 1000000
            await session.commit()

    asyncio.run(set_budget())
    submitted = client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/submit",
        headers=auth_headers(client, owner.email, PASSWORD),
    )
    assert submitted.status_code == 200, submitted.text
    reviewed = client.post(f"/api/v1/admin/campaigns/{campaign.id}/approve", headers=operations)
    assert reviewed.status_code == 200, reviewed.text
    offered = client.post(
        "/api/v1/admin/campaign-assignments",
        headers=operations,
        json=assignment_payload(campaign, profile, vehicle),
    )
    assert offered.status_code == 201, offered.text
    assignment_id = UUID(offered.json()["id"])
    driver_headers = auth_headers(client, driver.email, PASSWORD)
    accepted = client.post(
        f"/api/v1/driver/campaign-assignments/{assignment_id}/accept",
        headers=driver_headers,
        json={"metadata": {}},
    )
    assert accepted.status_code == 200, accepted.text
    photos = client.post(
        f"/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence",
        headers=driver_headers,
        json=evidence_payload(maker, driver_id=driver.id),
    )
    assert photos.status_code == 201, photos.text
    approved = client.post(
        f"/api/v1/admin/installation-evidence/{photos.json()['id']}/approve",
        headers=compliance,
        json={},
    )
    assert approved.status_code == 200, approved.text
    return SimpleNamespace(
        now=now,
        admin=admin,
        campaign=campaign,
        driver=driver,
        driver_headers=driver_headers,
        owner=owner,
        operations=operations,
        assignment_id=assignment_id,
    )


def _start_campaign_now(maker, campaign) -> None:
    async def start_now() -> None:
        async with maker() as session:
            await session.execute(
                update(Campaign)
                .where(Campaign.id == campaign.id)
                .values(start_at=datetime.now(UTC) - timedelta(minutes=1))
            )
            await session.commit()

    asyncio.run(start_now())


def test_jobs_start_automatically_once_and_a_blocked_start_leaves_nothing(
    db_client, db_sessionmaker, settings
) -> None:
    """B6/R2: photos approved before the start date; the sweep starts the job at
    the start date through the staff activation transaction, exactly once."""
    client, maker = db_client, db_sessionmaker
    job = _approved_job(client, maker)
    admin, campaign, owner, now = job.admin, job.campaign, job.owner, job.now
    operations, assignment_id = job.operations, job.assignment_id

    async def state() -> tuple[str, int]:
        async with maker() as session:
            job = await session.get(CampaignAssignment, assignment_id)
            count = await session.scalar(
                select(func.count()).select_from(CampaignLiabilityReservation)
            )
            return job.status, int(count or 0)

    def listed() -> int:
        response = client.get(
            "/api/v1/admin/campaign-assignments",
            headers=operations,
            params={"attention": "jobs_to_start"},
        )
        assert response.status_code == 200, response.text
        badge = client.get("/api/v1/admin/badge-summary", headers=operations).json()
        assert response.json()["total"] == badge["source_counts"]["jobs_to_start"]
        for row in response.json()["items"]:
            # The photo approval time, not the submission time (walk fault 17).
            assert datetime.fromisoformat(row["photos_approved_at"]) == asyncio.run(approved_at())
        return response.json()["total"]

    async def approved_at() -> datetime:
        async with maker() as session:
            return await session.scalar(
                select(InstallationEvidenceSubmission.reviewed_at).where(
                    InstallationEvidenceSubmission.assignment_id == assignment_id,
                    InstallationEvidenceSubmission.status == "approved",
                )
            )

    assert asyncio.run(state()) == ("accepted", 0)
    assert listed() == 0  # the campaign has not started

    _start_campaign_now(maker, campaign)
    assert listed() == 1
    # Not funded: the attempt is refused and rolls back fully.
    blocked = asyncio.run(start_ready_assignments(maker, settings=settings))
    assert blocked == {"started": 0, "blocked": 1, "busy": 0, "failed": 0}
    assert asyncio.run(state()) == ("accepted", 0)
    assert listed() == 1

    _fund(maker, campaign=campaign, admin=admin, owner=owner, now=now)

    async def race() -> list[object]:
        async def system() -> object:
            async with maker() as session:
                result = await start_ready_assignment(
                    session, assignment_id=assignment_id, settings=settings
                )
                await session.commit()
                return result is not None

        async def staff() -> object:
            async with maker() as session:
                try:
                    await activate_admin_assignment(
                        session,
                        admin_user_id=admin.id,
                        assignment_id=assignment_id,
                        payload=CampaignAssignmentTransition(),
                        capability=Capability.ASSIGNMENTS_MANAGE,
                        settings=settings,
                    )
                    await session.commit()
                    return True
                except Exception as error:  # noqa: BLE001 - either may lose
                    await session.rollback()
                    return error

        return list(await asyncio.gather(system(), staff()))

    outcomes = asyncio.run(race())
    assert True in outcomes, outcomes
    assert asyncio.run(state()) == ("active", 1)
    assert asyncio.run(start_ready_assignments(maker, settings=settings)) == {
        "started": 0,
        "blocked": 0,
        "busy": 0,
        "failed": 0,
    }
    assert asyncio.run(state()) == ("active", 1)
    assert listed() == 0

    # Whoever won the race, a later automatic attempt on the started job is skipped.
    async def again() -> object:
        async with maker() as session:
            return await start_ready_assignment(
                session, assignment_id=assignment_id, settings=settings
            )

    assert asyncio.run(again()) is None
    assert asyncio.run(state()) == ("active", 1)


def _jobs_to_start(client, headers) -> int:
    response = client.get(
        "/api/v1/admin/campaign-assignments",
        headers=headers,
        params={"attention": "jobs_to_start"},
    )
    assert response.status_code == 200, response.text
    badge = client.get("/api/v1/admin/badge-summary", headers=headers).json()
    assert response.json()["total"] == badge["source_counts"]["jobs_to_start"]
    return response.json()["total"]


def _set_login(maker, user, value: UserStatus) -> None:
    async def write() -> None:
        async with maker() as session:
            await session.execute(update(User).where(User.id == user.id).values(status=value.value))
            await session.commit()

    asyncio.run(write())


def test_sweep_checks_the_login_and_the_latest_approved_photos_then_starts_once(
    db_client, db_sessionmaker, settings
) -> None:
    """Review F1, F3 and follow-up B: a login suspended after acceptance blocks
    the start (no reservation) and shows as the blocker; replacement photos in
    review do not hide a job whose earlier photos are approved; once the login
    is back the sweep alone starts it with one reservation and one system
    activation event."""
    client, maker = db_client, db_sessionmaker
    job = _approved_job(client, maker)
    _start_campaign_now(maker, job.campaign)
    _fund(maker, campaign=job.campaign, admin=job.admin, owner=job.owner, now=job.now)
    replacement = client.post(
        f"/api/v1/driver/campaign-assignments/{job.assignment_id}/installation-evidence",
        headers=job.driver_headers,
        json=evidence_payload(maker, driver_id=job.driver.id),
    )
    assert replacement.status_code == 201, replacement.text
    assert replacement.json()["status"] == "pending_review"
    assert _jobs_to_start(client, job.operations) == 1

    async def state() -> tuple[str, int, int]:
        async with maker() as session:
            stored = await session.get(CampaignAssignment, job.assignment_id)
            reservations = await session.scalar(
                select(func.count()).select_from(CampaignLiabilityReservation)
            )
            events = await session.scalar(
                select(func.count(AuditEvent.id)).where(
                    AuditEvent.action == "system.campaign_assignment.activated",
                    AuditEvent.entity_id == str(job.assignment_id),
                )
            )
            return stored.status, int(reservations or 0), int(events or 0)

    _set_login(maker, job.driver, UserStatus.SUSPENDED)
    readiness = client.get(
        f"/api/v1/admin/campaign-assignments/{job.assignment_id}/readiness",
        headers=job.operations,
    )
    assert readiness.status_code == 200, readiness.text
    assert readiness.json()["blocker_code"] == "DRIVER_LOGIN_NOT_ACTIVE"
    assert asyncio.run(start_ready_assignments(maker, settings=settings)) == {
        "started": 0,
        "blocked": 1,
        "busy": 0,
        "failed": 0,
    }
    assert asyncio.run(state()) == ("accepted", 0, 0)
    assert _jobs_to_start(client, job.operations) == 1

    _set_login(maker, job.driver, UserStatus.ACTIVE)
    assert asyncio.run(start_ready_assignments(maker, settings=settings)) == {
        "started": 1,
        "blocked": 0,
        "busy": 0,
        "failed": 0,
    }
    assert asyncio.run(state()) == ("active", 1, 1)
    assert asyncio.run(start_ready_assignments(maker, settings=settings)) == {
        "started": 0,
        "blocked": 0,
        "busy": 0,
        "failed": 0,
    }
    assert asyncio.run(state()) == ("active", 1, 1)
    assert _jobs_to_start(client, job.operations) == 0


def test_sweep_pages_past_blocked_jobs_within_its_bound(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """Review F2: an older blocked job does not starve a newer ready one; the
    walk pages on in key order and stops at its per-run bound."""
    from app.services import campaign_assignments

    client, maker = db_client, db_sessionmaker
    blocked = _approved_job(client, maker, tag="-old", plate="OLD-111")
    ready = _approved_job(client, maker, tag="-new", plate="NEW-222")
    for job in (blocked, ready):
        _start_campaign_now(maker, job.campaign)
    _fund(maker, campaign=ready.campaign, admin=ready.admin, owner=ready.owner, now=ready.now)
    monkeypatch.setattr(campaign_assignments, "_SWEEP_PAGE", 1)
    monkeypatch.setattr(campaign_assignments, "_SWEEP_MAX_ATTEMPTS", 1)
    assert asyncio.run(start_ready_assignments(maker, settings=settings)) == {
        "started": 0,
        "blocked": 1,
        "busy": 0,
        "failed": 0,
    }
    monkeypatch.setattr(campaign_assignments, "_SWEEP_MAX_ATTEMPTS", 10)
    assert asyncio.run(start_ready_assignments(maker, settings=settings)) == {
        "started": 1,
        "blocked": 1,
        "busy": 0,
        "failed": 0,
    }

    async def statuses() -> list[str]:
        async with maker() as session:
            return [
                (await session.get(CampaignAssignment, job.assignment_id)).status
                for job in (blocked, ready)
            ]

    assert asyncio.run(statuses()) == ["accepted", "active"]


def _two_ready_jobs(client, maker):
    older = _approved_job(client, maker, tag="-old", plate="OLD-111")
    newer = _approved_job(client, maker, tag="-new", plate="NEW-222")
    for job in (older, newer):
        _start_campaign_now(maker, job.campaign)
        _fund(maker, campaign=job.campaign, admin=job.admin, owner=job.owner, now=job.now)
    return older, newer


def _job_statuses(maker, *jobs) -> list[str]:
    async def read() -> list[str]:
        async with maker() as session:
            return [
                (await session.get(CampaignAssignment, job.assignment_id)).status for job in jobs
            ]

    return asyncio.run(read())


@pytest.mark.parametrize(
    ("error", "counted", "reported"),
    [
        (RuntimeError("bug"), "failed", 1),
        (DBAPIError("select 1", {}, LockNotAvailableError()), "busy", 0),
    ],
)
def test_sweep_isolates_a_job_that_fails_unexpectedly(
    db_client, db_sessionmaker, settings, monkeypatch, error, counted, reported
) -> None:
    """REQ-382: an older job that raises something other than a refusal does
    not stop a newer ready job starting in the same run; it is counted, and
    reported unless it is lock contention."""
    from app.services import campaign_assignments, unexpected_errors

    client, maker = db_client, db_sessionmaker
    older, newer = _two_ready_jobs(client, maker)
    captured: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", captured.append)
    real_start = campaign_assignments.start_ready_assignment

    async def start(session, *, assignment_id, settings=None):
        if assignment_id == older.assignment_id:
            raise error
        return await real_start(session, assignment_id=assignment_id, settings=settings)

    monkeypatch.setattr(campaign_assignments, "start_ready_assignment", start)
    expected = {"started": 1, "blocked": 0, "busy": 0, "failed": 0, counted: 1}
    assert asyncio.run(start_ready_assignments(maker, settings=settings)) == expected
    assert _job_statuses(maker, older, newer) == ["accepted", "active"]
    assert captured == [error] * reported


def test_sweep_isolates_a_job_whose_commit_fails(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """REQ-382: a start whose commit fails is rolled back, counted as failed
    and not as started, and the next ready job still starts."""
    from app.services import campaign_assignments, unexpected_errors

    client, maker = db_client, db_sessionmaker
    older, newer = _two_ready_jobs(client, maker)
    captured: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", captured.append)
    real_start = campaign_assignments.start_ready_assignment
    error = RuntimeError("commit failed")

    async def start(session, *, assignment_id, settings=None):
        result = await real_start(session, assignment_id=assignment_id, settings=settings)
        if assignment_id == older.assignment_id:
            assert result is not None

            async def commit() -> None:
                raise error

            monkeypatch.setattr(session, "commit", commit)
        return result

    monkeypatch.setattr(campaign_assignments, "start_ready_assignment", start)
    assert asyncio.run(start_ready_assignments(maker, settings=settings)) == {
        "started": 1,
        "blocked": 0,
        "busy": 0,
        "failed": 1,
    }
    assert _job_statuses(maker, older, newer) == ["accepted", "active"]
    assert captured == [error]


def _seed_rows(maker, rows) -> None:
    async def write() -> None:
        async with maker() as session:
            for row in rows:
                session.add(row)
                await session.flush()
            await session.commit()

    asyncio.run(write())


def _vehicle_decision(car, *, by, state: str, valid_until=None, version: int = 1):
    """A vehicle submission, with an approved decision unless it is pending."""
    from app.models.kyc import VehicleEvidenceReviewDecision, VehicleEvidenceSubmission

    submission = VehicleEvidenceSubmission(
        id=uuid4(),
        vehicle_id=car.id,
        version=version,
        client_request_id=uuid4(),
        status=state,
        snapshot_trusted=True,
        plate_number_snapshot=car.plate_number,
        plate_number_normalized_snapshot=car.plate_number_normalized,
        plate_country_code_snapshot=car.plate_country_code,
        vehicle_type_snapshot=car.vehicle_type,
        make_snapshot=car.make,
        model_snapshot=car.model,
        year_snapshot=car.year,
        color_snapshot=car.color,
        created_by_user_id=by,
    )
    if state == "pending_review":
        return [submission]
    return [
        submission,
        VehicleEvidenceReviewDecision(
            submission_id=submission.id,
            sequence=1,
            client_request_id=uuid4(),
            request_fingerprint=uuid4().hex * 2,
            decision="approved",
            reason_code="complete_current_evidence",
            owner_match_confirmed=True,
            vehicle_identity_confirmed=True,
            roadworthy_confirmed=True,
            pilot_car_confirmed=True,
            documents_readable_confirmed=True,
            valid_until=valid_until,
            decided_by_user_id=by,
        ),
    ]


def _inactivity_flag(job):
    from app.models.assignment_activity import AssignmentActivityFlag

    now = datetime.now(UTC)
    return AssignmentActivityFlag(
        assignment_id=job.id,
        campaign_id=job.campaign_id,
        driver_profile_id=job.driver_profile_id,
        vehicle_id=job.vehicle_id,
        flag_type="inactivity",
        window_start=now - timedelta(days=8),
        window_end=now - timedelta(days=1),
        first_detected_at=now - timedelta(days=1),
        last_evaluated_at=now,
    )


def test_counts_lists_and_overview_agree_and_leave_out_work_waiting_elsewhere(
    db_client, db_sessionmaker
) -> None:
    """B1, B4, B7, B9, B12, R6: each count equals its list total and the
    Overview, and the neighbour that waits on someone else is in none of them."""
    from conftest import create_test_vehicle
    from test_budget_enforcement_w2_01e import accepted_terms, fund

    from app.models.billing import CommercialTerms
    from app.models.campaign import CreativeStatus
    from app.models.campaign_assignment import CampaignAssignmentStatus
    from app.models.vehicle import VehicleStatus
    from app.seeds.rich import ensure_budget_pauses

    client, maker = db_client, db_sessionmaker
    now = datetime.now(UTC)
    admin = create_test_user(maker, email="r2-b1-admin@example.com", password=PASSWORD)
    owner = create_test_user(maker, email="r2-b1-adv@example.com", role=UserRole.ADVERTISER)
    org, _ = create_test_organization(maker, owner_user_id=owner.id)

    def campaign(name, status, start, end):
        return create_test_campaign(
            maker,
            organization_id=org.id,
            created_by_user_id=owner.id,
            name=name,
            campaign_status=status,
            start_at=start,
            end_at=end,
        )

    open_ = campaign(
        "Open", CampaignStatus.ACTIVE, now - timedelta(days=3), now + timedelta(days=9)
    )
    ended = campaign(
        "Ended", CampaignStatus.ACTIVE, now - timedelta(days=9), now - timedelta(days=1)
    )
    cancelled = campaign(
        "Cancelled", CampaignStatus.CANCELLED, now - timedelta(days=3), now + timedelta(days=9)
    )

    on_hold = campaign(
        "On hold", CampaignStatus.PAUSED, now - timedelta(days=3), now + timedelta(days=9)
    )

    def driver(name, user_status=UserStatus.ACTIVE, car_status=VehicleStatus.ACTIVE):
        user = create_test_user(
            maker,
            email=f"r2-b1-{name}@example.com",
            full_name=f"Driver {name}",
            role=UserRole.DRIVER,
            user_status=user_status,
        )
        profile = create_test_driver_profile(
            maker, user_id=user.id, onboarding_status=DriverOnboardingStatus.ACTIVE
        )
        car = create_test_vehicle(
            maker,
            driver_profile_id=profile.id,
            plate_number=f"B1-{name[:6].upper()}",
            vehicle_status=car_status,
        )
        return profile, car

    def job(camp, profile, car, status, **dates):
        return create_test_campaign_assignment(
            maker,
            campaign_id=camp.id,
            driver_profile_id=profile.id,
            vehicle_id=car.id,
            assigned_by_user_id=admin.id,
            assignment_status=status,
            accepted_at=now - timedelta(days=2),
            **dates,
        )

    active = CampaignAssignmentStatus.ACTIVE
    working, working_car = driver("working")
    working_job = job(open_, working, working_car, active, activated_at=now - timedelta(days=2))
    # A paused campaign lets no trip start, so its car is not "not driving" (REQ-374).
    held, held_car = driver("held")
    held_job = job(on_hold, held, held_car, active, activated_at=now - timedelta(days=2))
    stale, stale_car = driver("stale")  # only active job is on the ended campaign
    stale_job = job(ended, stale, stale_car, active, activated_at=now - timedelta(days=5))
    installing, installing_car = driver("installing")
    installing_job = job(open_, installing, installing_car, CampaignAssignmentStatus.ACCEPTED)
    late, late_car = driver("late")
    late_job = job(ended, late, late_car, CampaignAssignmentStatus.ACCEPTED)
    finished, finished_car = driver("finished")
    finished_job = job(
        open_, finished, finished_car, CampaignAssignmentStatus.CANCELLED, cancelled_at=now
    )
    invited, invited_car = driver("invited", user_status=UserStatus.INVITED)
    for name, expires_at in (("offered", now + timedelta(days=1)), ("lapsed", now)):
        person, car = driver(name)  # one live offer, one already expired
        offer = create_test_campaign_assignment(
            maker,
            campaign_id=open_.id,
            driver_profile_id=person.id,
            vehicle_id=car.id,
            assigned_by_user_id=admin.id,
        )

        async def set_expiry(offer_id=offer.id, value=expires_at) -> None:
            async with maker() as session:
                await lift_guards(session, CampaignAssignment)
                await session.execute(
                    update(CampaignAssignment)
                    .where(CampaignAssignment.id == offer_id)
                    .values(expires_at=value)
                )
                await session.commit()

        asyncio.run(set_expiry())
    _, waiting_car = driver("carwait", car_status=VehicleStatus.PENDING)
    _, bare_car = driver("carbare", car_status=VehicleStatus.PENDING)  # no submission yet

    expired_at = now - timedelta(hours=1)
    _seed_rows(
        maker,
        [
            # An older approval with a later date never hides the current one's end.
            *_vehicle_decision(
                working_car, by=admin.id, state="approved", valid_until=now + timedelta(days=90)
            ),
            *_vehicle_decision(
                working_car, by=admin.id, state="approved", valid_until=expired_at, version=2
            ),
            # A cancelled job's car and flag are in neither attention list.
            *_vehicle_decision(finished_car, by=admin.id, state="approved", valid_until=expired_at),
            _inactivity_flag(finished_job),
            *_vehicle_decision(stale_car, by=admin.id, state="approved", valid_until=expired_at),
            *_vehicle_decision(waiting_car, by=admin.id, state="pending_review"),
            _inactivity_flag(working_job),
            _inactivity_flag(stale_job),
            _inactivity_flag(held_job),
        ],
    )
    for camp in (open_, cancelled, ended):
        create_test_campaign_creative(
            maker, campaign_id=camp.id, creative_status=CreativeStatus.PENDING_REVIEW
        )
    for assignment in (installing_job, late_job, finished_job):
        evidence = create_test_installation_evidence(
            maker, assignment_id=assignment.id, reviewed_by_user_id=admin.id
        )

        async def make_pending(evidence_id=evidence.id) -> None:
            async with maker() as session:
                await lift_guards(session, InstallationEvidenceSubmission)
                await session.execute(
                    update(InstallationEvidenceSubmission)
                    .where(InstallationEvidenceSubmission.id == evidence_id)
                    .values(
                        status="pending_review",
                        reviewed_by_user_id=None,
                        reviewed_at=None,
                        approved_until=None,
                    )
                )
                await session.commit()

        asyncio.run(make_pending())

    headers = auth_headers(client, admin.email, PASSWORD)
    badges = client.get("/api/v1/admin/badge-summary", headers=headers).json()["source_counts"]
    overview = client.get("/api/v1/admin/overview-summary", headers=headers).json()
    sources = {source["id"]: source["count"] for source in overview["sources"]}

    def total(path, **params):
        response = client.get(f"/api/v1/admin{path}", headers=headers, params=params)
        assert response.status_code == 200, (path, response.text)
        return response.json()

    cars = total("/vehicles", status="pending")
    artwork = total("/creatives/pending-review")
    photos = total("/installation-evidence/pending")
    assert badges["cars"] == sources["cars"] == cars["total"] == 1
    assert [row["id"] for row in cars["items"]] == [str(waiting_car.id)]
    assert str(bare_car.id) not in str(cars)
    assert badges["artwork"] == sources["artwork"] == artwork["total"] == 1
    assert badges["photos"] == sources["photos"] == photos["total"] == 1
    assert str(installing_job.id) in str(photos["items"])

    attention = {item["kind"]: item["count"] for item in overview["attention"]}
    for kind, figure in (
        ("inactive_car", "inactive_cars"),
        ("car_approval_expired", "expired_car_approvals"),
    ):
        listed = total("/campaign-assignments", attention=kind)
        assert listed["total"] == attention[figure] == 1, kind
        assert [row["id"] for row in listed["items"]] == [str(working_job.id)], kind
        ended = listed["items"][0]["car_approval_valid_until"]
        if kind == "car_approval_expired":
            assert datetime.fromisoformat(ended) == expired_at
        else:
            assert ended is None

    shown = total(f"/vehicles/{working_car.id}")["approval_valid_until"]
    assert datetime.fromisoformat(shown) == expired_at
    assert total("/operations-summary")["figures"]["offers_waiting"] == 1

    pipeline = overview["pipelines"]["drivers"]
    members = {}
    for stage in ("applied", "approved", "available", "on_a_job"):
        listed = total("/drivers", stage=stage, limit=100)
        assert listed["total"] == pipeline[stage], stage
        members[stage] = {row["id"] for row in listed["items"]}
    assert {str(working.id), str(installing.id)} <= members["on_a_job"]
    assert str(stale.id) in members["available"] and str(stale.id) not in members["on_a_job"]
    assert str(invited.id) in members["approved"]
    job = total(f"/drivers/{working.id}")["current_job"]
    assert (job["assignment_id"], job["vehicle_id"]) == (str(working_job.id), str(working_car.id))
    assert total(f"/drivers/{stale.id}")["current_job"] is None
    car_jobs = {
        row["id"]: row["current_job"] and row["current_job"]["assignment_id"]
        for row in total("/vehicles", limit=100)["items"]
    }
    assert car_jobs[str(working_car.id)] == str(working_job.id)
    assert car_jobs[str(stale_car.id)] is None

    recommended = total("/campaign-assignments/recommendations", campaign_id=str(open_.id))
    assert str(invited.id) not in {row["driver_profile_id"] for row in recommended["items"]}
    assert str(invited_car.id) not in str(recommended)

    # A budget pause recorded the way the seed records it: Finance cannot lift
    # it until the campaign's funding changes, then can (B9, R7).
    paused = campaign(
        "Paused", CampaignStatus.PAUSED, now - timedelta(days=1), now + timedelta(days=9)
    )

    async def pause() -> None:
        async with maker() as session:
            # The earlier paused campaign has served its check; only this one is seeded.
            (await session.get(Campaign, on_hold.id)).status = CampaignStatus.ACTIVE.value
            (await session.get(Campaign, paused.id)).budget_amount = 1000
            terms = await accepted_terms(session, campaign=paused, admin=admin, owner=owner)
            await fund(
                session,
                terms=terms,
                organization=org,
                admin=admin,
                reference="R2-PAUSE-1",
                amount="300.00",
            )
            await ensure_budget_pauses(session)
            await session.commit()

    async def pay_more() -> None:
        async with maker() as session:
            terms = await session.scalar(
                select(CommercialTerms).where(CommercialTerms.campaign_id == paused.id)
            )
            await fund(
                session,
                terms=terms,
                organization=org,
                admin=admin,
                reference="R2-PAUSE-2",
                amount="300.00",
            )
            await session.commit()

    def finance_waiting() -> int:
        counts = client.get("/api/v1/admin/badge-summary", headers=finance).json()["source_counts"]
        assert total("/campaigns", pause="budget")["total"] == counts["budget_paused"]
        return counts["budget_paused"]

    asyncio.run(pause())
    finance = _login(client, maker, ["finance"])
    restart = f"/api/v1/admin/campaigns/{paused.id}/budget-policy-resume"
    assert finance_waiting() == 1
    early = client.post(restart, headers=finance, json={"reason": "Restart"})
    assert early.status_code == 409, early.text
    assert early.json()["error"]["code"] == "BUDGET_RESUME_NOT_AUTHORIZED"
    asyncio.run(pay_more())
    lifted = client.post(restart, headers=finance, json={"reason": "Second payment received"})
    assert lifted.status_code == 200, lifted.text
    assert lifted.json()["new_status"] == "active"
    assert finance_waiting() == 0


def test_photo_decisions_refused_once_the_campaign_or_job_has_closed(
    db_client, db_sessionmaker
) -> None:
    """Walk fault 3: photos of a cancelled campaign or of a cancelled job take
    no decision, refused in plain words; start blockers read plainly too."""
    client, maker = db_client, db_sessionmaker
    headers = _login(client, maker, ["compliance"])
    admin, campaign, _, profile, vehicle = create_assignment_ready_graph(maker)
    _, other, _, other_profile, other_vehicle = create_assignment_ready_graph(
        maker,
        admin_email="photos-admin@example.com",
        advertiser_email="photos-advertiser@example.com",
        driver_email="photos-driver@example.com",
        plate_number="PHO-123",
    )

    def pending_photos(graph_campaign, graph_profile, graph_vehicle, job_status: str):
        job = create_test_campaign_assignment(
            maker,
            campaign_id=graph_campaign.id,
            driver_profile_id=graph_profile.id,
            vehicle_id=graph_vehicle.id,
            assigned_by_user_id=admin.id,
        )
        evidence = create_test_installation_evidence(
            maker, assignment_id=job.id, reviewed_by_user_id=admin.id
        )

        async def reopen() -> None:
            async with maker() as session:
                await lift_guards(session, CampaignAssignment)
                await session.execute(
                    update(CampaignAssignment)
                    .where(CampaignAssignment.id == job.id)
                    .values(status=job_status)
                )
                await lift_guards(session, InstallationEvidenceSubmission)
                await session.execute(
                    update(InstallationEvidenceSubmission)
                    .where(InstallationEvidenceSubmission.id == evidence.id)
                    .values(
                        status="pending_review",
                        reviewed_by_user_id=None,
                        reviewed_at=None,
                        approved_until=None,
                    )
                )
                await session.commit()

        asyncio.run(reopen())
        return evidence.id

    on_cancelled_campaign = pending_photos(campaign, profile, vehicle, "accepted")
    on_cancelled_job = pending_photos(other, other_profile, other_vehicle, "cancelled")

    async def cancel_campaign() -> None:
        async with maker() as session:
            await session.execute(
                update(Campaign).where(Campaign.id == campaign.id).values(status="cancelled")
            )
            await session.commit()

    asyncio.run(cancel_campaign())
    for evidence_id, code in (
        (on_cancelled_campaign, "CAMPAIGN_CANCELLED"),
        (on_cancelled_job, "JOB_NOT_OPEN"),
    ):
        refused = client.post(
            f"/api/v1/admin/installation-evidence/{evidence_id}/approve",
            headers=headers,
            json={},
        )
        assert refused.status_code == 409, refused.text
        assert refused.json()["error"]["code"] == code

    from app.core.errors import AppError
    from app.services.campaign_assignments import activation_blocker

    technical = AppError("INVALID_ASSIGNMENT_TRANSITION", "Only accepted or active ...")
    assert activation_blocker(uuid4(), technical).message == (
        "The driver has not accepted this job, so it cannot start."
    )
    unknown = AppError("SOMETHING_NEW", "internal detail")
    assert "internal detail" not in activation_blocker(uuid4(), unknown).message


def test_seeded_running_campaigns_get_the_review_a_job_start_needs(db_sessionmaker) -> None:
    """Old-build fault 3: a running seed campaign written without review history
    gets its submission and approval once; a second run writes nothing.
    Re-check 3: a non-seed campaign with no history and a seed campaign with
    other review history are both left untouched."""
    from app.models.campaign import CampaignReviewEvent
    from app.seeds.campaign_reviews import ensure_seeded_campaign_reviews
    from app.seeds.demo import demo_metadata
    from app.services.campaign_assignments import ensure_campaign_review_approved
    from app.services.campaigns import campaign_review_snapshot, campaign_review_snapshot_digest

    maker = db_sessionmaker
    _, campaign, _, _, _ = create_assignment_ready_graph(
        maker, campaign_status=CampaignStatus.ACTIVE
    )
    other = create_test_campaign(
        maker,
        organization_id=campaign.organization_id,
        created_by_user_id=campaign.created_by_user_id,
        name="Not seeded",
        campaign_status=CampaignStatus.ACTIVE,
    )
    submitted_only = create_test_campaign(
        maker,
        organization_id=campaign.organization_id,
        created_by_user_id=campaign.created_by_user_id,
        name="Seeded, submitted only",
        campaign_status=CampaignStatus.PAUSED,
        metadata=demo_metadata(),
    )

    async def mark_and_submit() -> None:
        async with maker() as session:
            await session.execute(
                update(Campaign)
                .where(Campaign.id == campaign.id)
                .values(campaign_metadata=demo_metadata())
            )
            row = await session.get(Campaign, submitted_only.id)
            assert row is not None
            snapshot = campaign_review_snapshot(row)
            session.add(
                CampaignReviewEvent(
                    campaign_id=row.id,
                    actor_user_id=row.created_by_user_id,
                    prior_status=CampaignStatus.DRAFT.value,
                    new_status=CampaignStatus.PENDING_REVIEW.value,
                    reviewed_snapshot=snapshot,
                    reviewed_snapshot_sha256=campaign_review_snapshot_digest(snapshot),
                )
            )
            await session.commit()

    async def repair() -> list:
        async with maker() as session:
            written = await ensure_seeded_campaign_reviews(session)
            await session.commit()
            return written

    async def approval():
        async with maker() as session:
            return await ensure_campaign_review_approved(session, campaign.id)

    async def events(campaign_id) -> list[str]:
        async with maker() as session:
            return list(
                await session.scalars(
                    select(CampaignReviewEvent.new_status).where(
                        CampaignReviewEvent.campaign_id == campaign_id
                    )
                )
            )

    asyncio.run(mark_and_submit())
    assert asyncio.run(repair()) == [campaign.id]
    assert asyncio.run(approval()).submission_event_id is not None
    assert asyncio.run(repair()) == []
    assert asyncio.run(events(other.id)) == []
    assert asyncio.run(events(submitted_only.id)) == ["pending_review"]


def test_car_approval_expiry_reaches_a_driver_without_an_application(db_sessionmaker) -> None:
    """Re-check 4: the expiry sweep decides on the profile when the driver has
    no application, as the manual car review does."""
    from app.jobs.vehicle_approvals import sweep_vehicle_approval_expiries
    from app.models.kyc import VehicleEvidenceReviewDecision, VehicleEvidenceSubmission
    from app.models.vehicle import Vehicle

    maker = db_sessionmaker
    admin, _, _, profile, car = create_assignment_ready_graph(maker)
    rows = _vehicle_decision(
        car, by=admin.id, state="approved", valid_until=datetime.now(UTC) - timedelta(hours=1)
    )
    _seed_rows(maker, rows)

    async def sweep():
        async with maker() as session:
            assert (
                await session.scalar(
                    select(func.count())
                    .select_from(DriverApplication)
                    .where(DriverApplication.driver_profile_id == profile.id)
                )
                == 0
            )
        expired = (await sweep_vehicle_approval_expiries({"sessionmaker": maker}))["expired"]
        async with maker() as session:
            decisions = list(
                await session.scalars(
                    select(VehicleEvidenceReviewDecision.decision)
                    .where(VehicleEvidenceReviewDecision.submission_id == rows[0].id)
                    .order_by(VehicleEvidenceReviewDecision.sequence)
                )
            )
            submission = await session.get(VehicleEvidenceSubmission, rows[0].id)
            vehicle = await session.get(Vehicle, car.id)
            audit = await session.scalar(
                select(AuditEvent).where(AuditEvent.action == "system.driver_vehicle.expired")
            )
            assert submission is not None and vehicle is not None and audit is not None
            return expired, decisions, submission.status, vehicle.status, audit.event_metadata

    expired, decisions, submission_status, vehicle_status, metadata = asyncio.run(sweep())
    assert (expired, decisions, submission_status) == (1, ["approved", "expired"], "expired")
    assert vehicle_status != "active"
    assert (metadata["application_id"], metadata["driver_profile_id"]) == (None, str(profile.id))


@pytest.mark.parametrize(
    ("error", "counted", "reported"),
    [
        (RuntimeError("bug"), "failed", 1),
        (DBAPIError("select 1", {}, LockNotAvailableError()), "busy", 0),
    ],
)
def test_car_approval_expiry_isolates_an_approval_that_fails(
    db_sessionmaker, monkeypatch, error, counted, reported
) -> None:
    """REQ-382: the oldest due approval failing part-way is rolled back whole,
    counted, and reported unless it is lock contention; the approval behind it
    still expires in the same run."""
    from app.jobs.vehicle_approvals import sweep_vehicle_approval_expiries
    from app.models.kyc import VehicleEvidenceReviewDecision, VehicleEvidenceSubmission
    from app.services import unexpected_errors, vehicle_onboarding

    maker = db_sessionmaker
    now = datetime.now(UTC)
    cars = []
    for tag, plate, hours in (("-old", "OLD-111", 2), ("-new", "NEW-222", 1)):
        admin, _, _, profile, car = create_assignment_ready_graph(
            maker,
            admin_email=f"admin{tag}@example.com",
            advertiser_email=f"advertiser{tag}@example.com",
            driver_email=f"driver{tag}@example.com",
            plate_number=plate,
        )
        rows = _vehicle_decision(
            car, by=admin.id, state="approved", valid_until=now - timedelta(hours=hours)
        )
        _seed_rows(maker, rows)
        cars.append((profile.id, rows[0].id))
    captured: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", captured.append)
    real_reconcile = vehicle_onboarding.reconcile_driver_work_eligibility

    async def reconcile(session, *, driver_profile_id, now):
        if driver_profile_id == cars[0][0]:
            # The expired decision and status are already written.
            await session.flush()
            raise error
        return await real_reconcile(session, driver_profile_id=driver_profile_id, now=now)

    monkeypatch.setattr(vehicle_onboarding, "reconcile_driver_work_eligibility", reconcile)

    async def sweep():
        result = await sweep_vehicle_approval_expiries({"sessionmaker": maker})
        async with maker() as session:
            state = []
            for _, submission_id in cars:
                decisions = list(
                    await session.scalars(
                        select(VehicleEvidenceReviewDecision.decision)
                        .where(VehicleEvidenceReviewDecision.submission_id == submission_id)
                        .order_by(VehicleEvidenceReviewDecision.sequence)
                    )
                )
                submission = await session.get(VehicleEvidenceSubmission, submission_id)
                assert submission is not None
                state.append((decisions, submission.status))
            audited = list(
                await session.scalars(
                    select(AuditEvent.entity_id).where(
                        AuditEvent.action == "system.driver_vehicle.expired"
                    )
                )
            )
            return result, state, audited

    result, state, audited = asyncio.run(sweep())
    assert result["duration_seconds"] >= 0
    del result["duration_seconds"]
    assert result == {"expired": 1, "busy": 0, "failed": 0, counted: 1}
    assert state == [(["approved"], "approved"), (["approved", "expired"], "expired")]
    assert audited == [str(cars[1][1])]
    assert captured == [error] * reported


def test_change_rows_carry_the_campaign_dates(db_client, db_sessionmaker) -> None:
    """Walk fault 22: change rows carry the campaign's dates."""
    client, maker = db_client, db_sessionmaker
    headers = _login(client, maker, ["operations"])
    _, campaign, _, _, _ = create_assignment_ready_graph(maker)

    from test_campaign_changes import _preview_and_confirm

    owner = auth_headers(client, "advertiser@example.com", PASSWORD)
    _, created = _preview_and_confirm(
        client,
        campaign_id=campaign.id,
        headers=owner,
        payload={
            "client_request_id": str(uuid4()),
            "reason": "Please change it",
            "end_at": (campaign.end_at + timedelta(days=1)).isoformat(),
        },
    )
    assert created.status_code == 201, created.text
    row = client.get(
        "/api/v1/admin/campaign-change-requests/pending",
        headers=headers,
        params={"status": "pending_admin"},
    ).json()["items"][0]
    assert datetime.fromisoformat(row["campaign_end_at"]) == campaign.end_at
    assert datetime.fromisoformat(row["campaign_start_at"]) == campaign.start_at
