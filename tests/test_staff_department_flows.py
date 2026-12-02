"""REQ-346 B10: cross-department flows with single-department logins.

Each hand-over is done by the one department that owns it, refused to a
wrong department first, and checked against that department's work counts
(badge summary) and the Super Admin overview.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from conftest import auth_headers, create_test_driver_profile, create_test_user, fetch_user_by_email
from sqlalchemy import func, select
from test_campaign_assignments import PASSWORD, assignment_payload, create_assignment_ready_graph
from test_creative_reviews import _managed_draft
from test_driver_person_payee_onboarding import (
    NIN,
    _application,
    _current_access_token,
    _current_submission_id,
    _person_payee_payload,
    _register,
    _seed_clean_kyc_files,
)
from test_driver_vehicle_approval import _decision_path, _seed_vehicle_files, _vehicle_payload
from test_file_scanning import file_boundaries  # noqa: F401, F811
from test_installation_evidence import evidence_payload
from test_receipt_allocations import _accepted_terms
from test_stored_files import FakeStorageProvider

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.storage import ObjectMetadata
from app.api.v1.dependencies import get_storage_provider
from app.models.billing import CampaignLiabilityReservation, PaymentClass
from app.models.campaign import Campaign, CampaignStatus
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverOnboardingStatus
from app.models.kyc import DriverKycSubmission
from app.models.stored_file import StoredFile
from app.models.user import UserRole
from app.services.billing.authority import (
    record_approved_credit_authorization,
    record_production_start,
)
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_verified_bank_account_version,
    create_pilot_payee,
)

DEPARTMENTS = ("super_admin", "operations", "compliance", "finance", "customer_service")


def _logins(client, maker) -> dict[str, dict[str, str]]:
    headers = {}
    for department in DEPARTMENTS:
        user = create_test_user(
            maker,
            email=f"flow-{department}@example.com",
            password=PASSWORD,
            staff_departments=[department],
        )
        headers[department] = auth_headers(client, user.email, PASSWORD)
    return headers


def _refused(response) -> None:
    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "FORBIDDEN_DEPARTMENT"


def _waiting(client, headers) -> dict[str, int]:
    response = client.get("/api/v1/admin/badge-summary", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["source_counts"]


def _overview(client, headers) -> dict:
    response = client.get("/api/v1/admin/overview-summary", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _bank_check_list(client, headers) -> list[str]:
    """Application ids the Bank checks list shows, plain and with staff-added
    people included; each must equal the bank_checks count."""
    ids = []
    for params, key in (({}, "items"), ({"include_staff_added": "true"}, "applicants")):
        response = client.get(
            "/api/v1/admin/driver-applications",
            headers=headers,
            params={**params, "bank_check_waiting": "true"},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["total"] == _waiting(client, headers)["bank_checks"]
        ids.extend(str(item["id"]) for item in body[key])
    return ids


def _other_drivers_bank_version(maker) -> UUID:
    """A real verified bank account version that belongs to a different driver."""
    owner = fetch_user_by_email(maker, "flow-super_admin@example.com")
    driver = create_test_user(maker, email="other-payee@example.com", role=UserRole.DRIVER)
    profile = create_test_driver_profile(
        maker, user_id=driver.id, onboarding_status=DriverOnboardingStatus.ACTIVE
    )

    async def create() -> UUID:
        async with maker() as session:
            payee, _ = await create_pilot_payee(
                session, driver_profile_id=profile.id, actor_user_id=owner.id
            )
            version = await add_verified_bank_account_version(
                session,
                payee_id=payee.id,
                details=VerifiedBankAccountDetails(
                    account_name="Other Payee", account_number="0987654321", bank_code="058"
                ),
                verification_reference=f"other-payee-{uuid4().hex}",
                actor_user_id=owner.id,
                crypto=EnvelopeCryptoProvider(keys={1: b"e" * 32}, active_key_version=1),
            )
            await session.commit()
            return version.id

    return asyncio.run(create())


def _seed_storage(client, maker, file_ids) -> None:
    storage = client.app.dependency_overrides.get(get_storage_provider)
    if storage is None:
        provider = FakeStorageProvider()
        client.app.dependency_overrides[get_storage_provider] = lambda: provider
        storage = client.app.dependency_overrides[get_storage_provider]

    async def seed() -> None:
        async with maker() as session:
            for file_id in file_ids:
                stored = await session.get(StoredFile, file_id)
                storage().objects[stored.storage_key] = ObjectMetadata(
                    object_key=stored.storage_key,
                    size_bytes=stored.size_bytes,
                    content_type=stored.actual_content_type or stored.content_type,
                    checksum_sha256=stored.checksum_sha256,
                )

    asyncio.run(seed())


def test_driver_onboarding_passes_finance_then_compliance(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    staff = _logins(client, maker)
    token, _ = _register(client, maker, settings, suffix="flow")
    email = "person-payee-flow@example.com"
    application = _application(maker, email=email)
    person_files = _seed_clean_kyc_files(maker, email=email)
    submitted = client.post(
        "/api/v1/auth/driver-onboarding/person-payee",
        json=_person_payee_payload(token, person_files, client),
    )
    assert submitted.status_code == 201, submitted.text
    assert _waiting(client, staff["finance"]) == {
        "bank_checks": 1,
        "quotes": 0,
        "batches": 0,
        "payment_alerts": 0,
        "corrections": 0,
        "budget_paused": 0,
    }
    assert _waiting(client, staff["compliance"])["applications"] == 1
    assert _overview(client, staff["super_admin"])["pipelines"]["drivers"]["applied"] == 1
    # A staff-added profile with no application is never waiting for a bank check.
    added = create_test_user(maker, email="staff-added@example.com", role=UserRole.DRIVER)
    create_test_driver_profile(
        maker, user_id=added.id, onboarding_status=DriverOnboardingStatus.PENDING
    )
    assert _bank_check_list(client, staff["finance"]) == [str(application.id)] * 2

    async def current() -> DriverKycSubmission:
        async with maker() as session:
            return await session.scalar(
                select(DriverKycSubmission)
                .where(DriverKycSubmission.driver_profile_id == application.driver_profile_id)
                .order_by(DriverKycSubmission.version.desc())
            )

    submission = asyncio.run(current())
    version = submission.bank_account_version_id
    verify = f"/api/v1/admin/payees/bank-account-versions/{version}/payout-verification"
    body = {"verification_reference": f"flow-provider-check-{version.hex}"}

    # Finance's bank check.
    _refused(client.post(verify, headers=staff["compliance"], json=body))
    checked = client.post(verify, headers=staff["finance"], json=body)
    assert checked.status_code == 200, checked.text
    assert _waiting(client, staff["finance"])["bank_checks"] == 0
    assert _bank_check_list(client, staff["finance"]) == []  # already verified

    # Compliance reads identity and bank details for the decision (R7).
    reveal_purpose = {"purpose": "person_payee_approval"}
    nin_path = f"/api/v1/admin/kyc/submissions/{submission.id}/nin/reveal"
    bank_path = f"/api/v1/admin/payees/bank-account-versions/{version}/reveal"
    _refused(client.post(nin_path, headers=staff["finance"], json=reveal_purpose))
    _refused(client.post(nin_path, headers=staff["operations"], json=reveal_purpose))
    nin = client.post(nin_path, headers=staff["compliance"], json=reveal_purpose)
    account = client.post(bank_path, headers=staff["compliance"], json=reveal_purpose)
    assert nin.status_code == account.status_code == 200, (nin.text, account.text)
    assert nin.json()["nin"] == NIN
    # M5: Compliance's bank reveal is only for the pending decision's exact version.
    _refused(client.post(bank_path, headers=staff["compliance"], json={"purpose": "payout_review"}))
    other_version = _other_drivers_bank_version(maker)
    _refused(
        client.post(
            f"/api/v1/admin/payees/bank-account-versions/{other_version}/reveal",
            headers=staff["compliance"],
            json=reveal_purpose,
        )
    )
    _seed_storage(client, maker, person_files.values())
    for file_id in person_files.values():
        download = {"purpose": "kyc_review", "reason": f"person_payee_approval:{submission.id}"}
        path = f"/api/v1/admin/files/{file_id}/download"
        _refused(client.post(path, headers=staff["operations"], json=download))
        assert client.post(path, headers=staff["compliance"], json=download).status_code == 200

    decision_path = f"/api/v1/admin/driver-applications/{application.id}/person-payee-decision"
    decision = {
        "submission_id": _current_submission_id(maker, application.driver_profile_id),
        "client_request_id": str(uuid4()),
        "decision": "approved",
        "reason_code": "complete_current_evidence",
        "identity_match_confirmed": True,
        "bank_account_match_confirmed": True,
        "documents_readable_confirmed": True,
    }
    _refused(client.post(decision_path, headers=staff["finance"], json=decision))
    _refused(client.post(decision_path, headers=staff["operations"], json=decision))
    decided = client.post(decision_path, headers=staff["compliance"], json=decision)
    assert decided.status_code == 200, decided.text
    # M5: once decided the submission is no longer pending, so no reveal; Finance still may.
    _refused(client.post(bank_path, headers=staff["compliance"], json=reveal_purpose))
    assert client.post(bank_path, headers=staff["finance"], json=reveal_purpose).status_code == 200

    # Ordinary reads never carry the raw NIN, the full account number or a file link.
    reads = (
        ("/api/v1/admin/driver-applications", {}),
        ("/api/v1/admin/driver-applications", {"include_staff_added": "true"}),
        (f"/api/v1/admin/driver-applications/{application.id}", {}),
        (f"/api/v1/admin/drivers/{application.driver_profile_id}", {}),
        (f"/api/v1/admin/drivers/{application.driver_profile_id}/documents", {}),
    )
    for department in ("operations", "compliance", "finance", "customer_service"):
        for path, params in reads:
            response = client.get(path, headers=staff[department], params=params)
            assert response.status_code == 200, (department, path, response.text)
            text = response.text
            assert NIN not in text, (department, path)
            assert "0123456789" not in text, (department, path)
            assert "/download" not in text and "://" not in text, (department, path)

    # The car: Compliance again, never Operations.
    vehicle_files = _seed_vehicle_files(maker, application=application, suffix="flow")
    car = client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(_current_access_token(maker, settings, application), vehicle_files),
    )
    assert car.status_code == 201, car.text
    car = car.json()
    assert _waiting(client, staff["compliance"])["cars"] == 1
    _seed_storage(client, maker, vehicle_files.values())
    for file_id in vehicle_files.values():
        response = client.post(
            f"/api/v1/admin/files/{file_id}/download",
            headers=staff["compliance"],
            json={"purpose": "kyc_review", "reason": f"vehicle_approval:{car['submission_id']}"},
        )
        assert response.status_code == 200, response.text
    car_decision = {
        "client_request_id": str(uuid4()),
        "decision": "approved",
        "reason_code": "complete_current_evidence",
        "owner_match_confirmed": True,
        "vehicle_identity_confirmed": True,
        "roadworthy_confirmed": True,
        "pilot_car_confirmed": True,
        "documents_readable_confirmed": True,
        "valid_until": "2099-01-01T00:00:00Z",
    }
    car_path = _decision_path(application.id, car["vehicle_id"], car["submission_id"])
    _refused(client.post(car_path, headers=staff["operations"], json=car_decision))
    approved = client.post(car_path, headers=staff["compliance"], json=car_decision)
    assert approved.status_code == 200, approved.text

    compliance_waiting = _waiting(client, staff["compliance"])
    assert compliance_waiting["applications"] == compliance_waiting["cars"] == 0
    drivers = _overview(client, staff["super_admin"])["pipelines"]["drivers"]
    # Only the staff-added person (no application yet) is still applying.
    assert drivers["applied"] == 1 and drivers["approved"] == 1

    # Operations sends the account setup; Compliance cannot.
    setup = f"/api/v1/admin/driver-applications/{application.id}/account-setup"
    _refused(client.post(setup, headers=staff["compliance"], json={}))
    sent = client.post(setup, headers=staff["operations"], json={"client_request_id": str(uuid4())})
    assert sent.status_code == 201, sent.text
    assert sent.json()["application_id"] == str(application.id)


def test_operations_offers_and_compliance_photo_approval_starts_the_job(
    db_client, db_sessionmaker, settings
) -> None:
    """D116 with a Compliance-only login: the photo approval starts the job and
    reserves the liability through the nested activation recheck (R7)."""
    client, maker = db_client, db_sessionmaker
    now = datetime.now(UTC)
    admin, campaign, driver, profile, vehicle = create_assignment_ready_graph(
        maker,
        campaign_status=CampaignStatus.DRAFT,
        start_at=now - timedelta(hours=1),
        end_at=now + timedelta(days=2),
    )
    staff = _logins(client, maker)
    owner = fetch_user_by_email(maker, "advertiser@example.com")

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
    assert _waiting(client, staff["operations"])["campaigns"] == 1

    approve = f"/api/v1/admin/campaigns/{campaign.id}/approve"
    _refused(client.post(approve, headers=staff["compliance"]))
    _refused(client.post(approve, headers=staff["finance"]))
    assert client.post(approve, headers=staff["operations"]).status_code == 200
    assert _waiting(client, staff["operations"])["campaigns"] == 0

    offer = assignment_payload(campaign, profile, vehicle)
    _refused(
        client.post("/api/v1/admin/campaign-assignments", headers=staff["finance"], json=offer)
    )
    _refused(
        client.post("/api/v1/admin/campaign-assignments", headers=staff["compliance"], json=offer)
    )
    offered = client.post(
        "/api/v1/admin/campaign-assignments", headers=staff["operations"], json=offer
    )
    assert offered.status_code == 201, offered.text
    assignment_id = UUID(offered.json()["id"])
    accepted = client.post(
        f"/api/v1/driver/campaign-assignments/{assignment_id}/accept",
        headers=auth_headers(client, driver.email, PASSWORD),
        json={"metadata": {}},
    )
    assert accepted.status_code == 200, accepted.text

    async def fund() -> None:
        async with maker() as session:
            await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="FLOW-PHOTO",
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
                approved_by_user_id=admin.id,
                credit_terms={"synthetic": True},
                reason="Department flow",
            )
            await record_production_start(session, campaign_id=campaign.id, actor_user_id=admin.id)
            await session.commit()

    asyncio.run(fund())
    photos = client.post(
        f"/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence",
        headers=auth_headers(client, driver.email, PASSWORD),
        json=evidence_payload(maker, driver_id=driver.id),
    )
    assert photos.status_code == 201, photos.text
    assert _waiting(client, staff["compliance"])["photos"] == 1
    assert _overview(client, staff["super_admin"])["figures"]["cars_on_jobs"] == 0

    photo_path = f"/api/v1/admin/installation-evidence/{photos.json()['id']}/approve"
    _refused(client.post(photo_path, headers=staff["operations"], json={}))
    _refused(client.post(photo_path, headers=staff["finance"], json={}))
    approval = client.post(photo_path, headers=staff["compliance"], json={})
    assert approval.status_code == 200, approval.text
    assert approval.json()["activation"]["ready"] is True, approval.json()

    async def started() -> tuple[str, int]:
        async with maker() as session:
            job = await session.get(CampaignAssignment, assignment_id)
            reservations = await session.scalar(
                select(func.count()).select_from(CampaignLiabilityReservation)
            )
            return job.status, int(reservations)

    assert asyncio.run(started()) == ("active", 1)
    assert _waiting(client, staff["compliance"])["photos"] == 0
    overview = _overview(client, staff["super_admin"])
    assert overview["figures"]["cars_on_jobs"] == 1
    assert overview["pipelines"]["drivers"]["on_a_job"] == 1

    # Operations cancels the campaign (the cancelled outcome); Finance cannot.
    cancel = f"/api/v1/admin/campaigns/{campaign.id}/cancel"
    reason = {"client_request_id": str(uuid4()), "reason": "Advertiser withdrew the campaign"}
    _refused(client.post(cancel, headers=staff["finance"], json=reason))
    _refused(client.post(cancel, headers=staff["customer_service"], json=reason))
    cancelled = client.post(cancel, headers=staff["operations"], json=reason)
    assert cancelled.status_code == 201, cancelled.text


def test_customer_service_creates_the_company_and_compliance_owns_the_artwork(
    db_client,
    db_sessionmaker,
    file_boundaries,  # noqa: F811
) -> None:
    client, maker = db_client, db_sessionmaker
    staff = _logins(client, maker)
    company = {"name": "Flow Foods Ltd", "email": "ap@flowfoods.example"}
    organizations = "/api/v1/admin/advertiser-organizations"
    _refused(client.post(organizations, headers=staff["finance"], json=company))
    _refused(client.post(organizations, headers=staff["operations"], json=company))
    created = client.post(organizations, headers=staff["customer_service"], json=company)
    assert created.status_code in (200, 201), created.text

    advertiser, campaign, creative, _ = _managed_draft(client, maker, file_boundaries)
    submitted = client.post(
        f"/api/v1/advertiser/campaigns/{campaign.id}/creatives/{creative['id']}/submit",
        headers=auth_headers(client, advertiser.email, PASSWORD),
    )
    assert submitted.status_code == 200, submitted.text
    assert _waiting(client, staff["compliance"])["artwork"] == 1
    approve = f"/api/v1/admin/creatives/{creative['id']}/approve"
    _refused(client.post(approve, headers=staff["operations"]))
    _refused(client.post(approve, headers=staff["customer_service"]))
    approved = client.post(approve, headers=staff["compliance"])
    assert approved.status_code == 200, approved.text
    assert _waiting(client, staff["compliance"])["artwork"] == 0
