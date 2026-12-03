"""REQ-346 B10: cross-department flows with single-department logins.

Each hand-over is done by the one department that owns it, refused to a
wrong department first, and checked against that department's work counts
(badge summary) and the Super Admin overview.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from conftest import auth_headers, create_test_driver_profile, create_test_user, fetch_user_by_email
from sqlalchemy import select, update
from test_campaign_assignments import PASSWORD
from test_campaign_changes import _preview_and_confirm
from test_campaign_creatives import creative_payload
from test_campaign_zones import zone_payload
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
from test_file_scanning import confirm_png, file_boundaries, scan_file  # noqa: F401, F811
from test_installation_evidence import evidence_payload
from test_req232_advertiser_invites import token_rows
from test_stored_files import FakeStorageProvider

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.storage import ObjectMetadata
from app.api.v1.dependencies import get_storage_provider
from app.models.billing import CampaignLiabilityReservation
from app.models.campaign_assignment import CampaignAssignment
from app.models.disbursement import PayoutAutomaticAlert
from app.models.driver import DriverOnboardingStatus
from app.models.driver_application import DriverAccountSetupToken
from app.models.kyc import DriverKycSubmission
from app.models.stored_file import StoredFile
from app.models.trip import LocationPingBatch, TripSession
from app.models.user import UserRole
from app.services.driver_account_setup import synthetic_driver_account_setup_token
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


LISTS = {
    "people": ("/drivers", {"review": "person"}),
    "cars": ("/vehicles", {"status": "pending"}),
    "artwork": ("/creatives/pending-review", {}),
    "photos": ("/installation-evidence/pending", {}),
    "campaigns": ("/campaigns/pending-review", {}),
    "quotes": ("/quote-requests/open", {}),
    "changes": ("/campaign-change-requests/pending", {"status": "pending_admin"}),
    "changes_funding": ("/campaign-change-requests/pending", {"status": "pending_funding"}),
}


def _agree(client, staff, department: str, source: str, expected: int) -> None:
    """The owner's badge count, the list it opens and the Overview all agree."""
    path, params = LISTS[source]
    listed = client.get(f"/api/v1/admin{path}", headers=staff[department], params=params)
    assert listed.status_code == 200, (source, listed.text)
    overview = {
        row["id"]: row["count"] for row in _overview(client, staff["super_admin"])["sources"]
    }
    found = (listed.json()["total"], _waiting(client, staff[department])[source], overview[source])
    assert found == (expected,) * 3, (source, found)


def _bank_check_list(client, headers) -> list[str]:
    """Driver profile ids the Bank checks list shows; its total must equal the
    bank_checks count (REQ-346 round 2: one list for applicants and renewals)."""
    # The exact queries the screens send: the work queue's, and the Drivers
    # page's with its default tab (walk fault 9: the API honours `review`).
    queue = {"review": "bank_check", "limit": 25, "offset": 0}
    response = client.get("/api/v1/admin/drivers", headers=headers, params=queue)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == _waiting(client, headers)["bank_checks"]
    page = client.get(
        "/api/v1/admin/drivers", headers=headers, params={"stage": "applied", **queue}
    ).json()
    assert [item["id"] for item in page["items"]] == [item["id"] for item in body["items"]]
    return [str(item["id"]) for item in body["items"]]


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


def _onboard_driver(client, maker, settings, staff, *, staff_added=False) -> SimpleNamespace:
    """One driver from application to a working login: Finance's bank check,
    Compliance's person and car decisions (asking for changes first), the set-up
    link sent by the approval, then the driver's own password. With
    `staff_added`, Operations adds the driver, which starts the same
    application Apply does; the driver then finishes it themselves."""
    email = "person-payee-flow@example.com"
    if staff_added:
        from app.api.v1.dependencies import get_registration_rate_limiter
        from app.core.config import get_settings
        from app.core.rate_limit import InMemoryRegistrationRateLimiter

        client.app.dependency_overrides[get_settings] = lambda: settings
        client.app.dependency_overrides[get_registration_rate_limiter] = (
            InMemoryRegistrationRateLimiter
        )
        details = {
            "email": email,
            "full_name": "Person Payee Driver",
            "service_city": "Abuja",
            "country_code": "NG",
        }
        _refused(client.post("/api/v1/admin/drivers", headers=staff["finance"], json=details))
        _refused(client.post("/api/v1/admin/drivers", headers=staff["compliance"], json=details))
        added = client.post("/api/v1/admin/drivers", headers=staff["operations"], json=details)
        assert added.status_code == 201, added.text
        assert (added.json()["stage"], added.json()["login_status"]) == ("applied", "invited")
        application = _application(maker, email=email)
        token = _current_access_token(maker, settings, application)
    else:
        token, _ = _register(client, maker, settings, suffix="flow")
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
        "changes_funding": 0,
    }
    # Waiting on Finance's bank check, so not yet on Compliance's people list.
    assert _waiting(client, staff["compliance"])["people"] == 0
    assert _overview(client, staff["super_admin"])["pipelines"]["drivers"]["applied"] == 1
    # A staff-added profile with no application is never waiting for a bank check.
    added = create_test_user(maker, email="staff-added@example.com", role=UserRole.DRIVER)
    create_test_driver_profile(
        maker, user_id=added.id, onboarding_status=DriverOnboardingStatus.PENDING
    )
    assert _bank_check_list(client, staff["finance"]) == [str(application.driver_profile_id)]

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
    people = client.get(
        "/api/v1/admin/drivers", headers=staff["compliance"], params={"review": "person"}
    )
    assert people.status_code == 200, people.text
    assert people.json()["total"] == _waiting(client, staff["compliance"])["people"] == 1
    assert people.json()["items"][0]["id"] == str(application.driver_profile_id)
    assert people.json()["items"][0]["waiting_since"] is not None

    # Compliance asks for changes with the real payloads (B13, R4): the person
    # leaves Reviews, the applicant resubmits, and they come back (after
    # Finance checks the newly entered bank details).
    person_path = (
        f"/api/v1/admin/drivers/{application.driver_profile_id}/documents/person-payee-decision"
    )
    vehicle_files = _seed_vehicle_files(maker, application=application, suffix="flow")
    early_car = client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(_current_access_token(maker, settings, application), vehicle_files),
    )
    assert early_car.status_code == 409, early_car.text  # one stage at a time
    assert early_car.json()["error"]["code"] == "PERSON_PAYEE_APPROVAL_REQUIRED"
    for reason in ("identity_mismatch", "bank_account_mismatch"):
        asked = client.post(
            person_path,
            headers=staff["compliance"],
            json={
                "submission_id": _current_submission_id(maker, application.driver_profile_id),
                "client_request_id": str(uuid4()),
                "decision": "rejected",
                "reason_code": reason,
                "identity_match_confirmed": False,
                "bank_account_match_confirmed": False,
                "documents_readable_confirmed": False,
            },
        )
        assert asked.status_code == 200, (reason, asked.text)
        assert _waiting(client, staff["compliance"])["people"] == 0, reason
        assert (
            client.get(
                "/api/v1/admin/drivers", headers=staff["compliance"], params={"review": "person"}
            ).json()["total"]
            == 0
        )
        resubmitted = client.post(
            "/api/v1/auth/driver-onboarding/person-payee",
            json=_person_payee_payload(
                _current_access_token(maker, settings, application), person_files, client
            ),
        )
        assert resubmitted.status_code == 201, (reason, resubmitted.text)
        renewed = asyncio.run(current()).bank_account_version_id
        # Every resubmission enters the bank details again, so Finance checks the
        # new version before Compliance sees the person.
        assert renewed != version
        assert _bank_check_list(client, staff["finance"]) == [str(application.driver_profile_id)]
        assert _waiting(client, staff["compliance"])["people"] == 0
        rechecked = client.post(
            f"/api/v1/admin/payees/bank-account-versions/{renewed}/payout-verification",
            headers=staff["finance"],
            json={"verification_reference": f"flow-provider-check-{renewed.hex}"},
        )
        assert rechecked.status_code == 200, rechecked.text
        version = renewed
        people = client.get(
            "/api/v1/admin/drivers", headers=staff["compliance"], params={"review": "person"}
        )
        assert people.json()["total"] == _waiting(client, staff["compliance"])["people"] == 1
    submission = asyncio.run(current())
    assert submission.bank_account_version_id == version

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

    decision_path = (
        f"/api/v1/admin/drivers/{application.driver_profile_id}/documents/person-payee-decision"
    )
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
    car = client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(_current_access_token(maker, settings, application), vehicle_files),
    )
    assert car.status_code == 201, car.text
    car = car.json()
    # A car-only review item: the approved person is not waiting again.
    assert _waiting(client, staff["compliance"])["cars"] == 1
    assert _waiting(client, staff["compliance"])["people"] == 0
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
        # No end date is sent: it is the end of the earliest document expiry day.
        "document_reviews": {
            kind: {"status": "accepted", "expires_on": "2099-06-30" if index else "2099-09-30"}
            for index, kind in enumerate(vehicle_files)
        },
    }
    car_path = _decision_path(
        application.driver_profile_id, car["vehicle_id"], car["submission_id"]
    )
    _refused(client.post(car_path, headers=staff["operations"], json=car_decision))
    approved = client.post(car_path, headers=staff["compliance"], json=car_decision)
    assert approved.status_code == 200, approved.text
    # A second decision on the decided car or person is refused (R4).
    again = client.post(
        car_path,
        headers=staff["compliance"],
        json={**car_decision, "client_request_id": str(uuid4())},
    )
    assert again.status_code == 409, again.text
    person_again = client.post(
        decision_path,
        headers=staff["compliance"],
        json={**decision, "client_request_id": str(uuid4())},
    )
    assert person_again.status_code == 409, person_again.text

    approved_car = client.get(
        f"/api/v1/admin/vehicles/{car['vehicle_id']}", headers=staff["operations"]
    ).json()
    # Approved through the earliest expiry day: its last moment, Lagos time,
    # so the date shown is the date entered (walk fault 12).
    ends = datetime.fromisoformat(approved_car["approval_valid_until"]).astimezone(
        ZoneInfo("Africa/Lagos")
    )
    assert (ends.date().isoformat(), ends.time().isoformat()) == ("2099-06-30", "23:59:59.999999")
    compliance_waiting = _waiting(client, staff["compliance"])
    assert compliance_waiting["people"] == compliance_waiting["cars"] == 0
    drivers = _overview(client, staff["super_admin"])["pipelines"]["drivers"]
    # Only the staff-added person (no application yet) is still applying.
    assert drivers["applied"] == 1 and drivers["approved"] == 1

    # The approval, under a Compliance-only login, sent the setup link (B3).
    row = client.get(
        f"/api/v1/admin/drivers/{application.driver_profile_id}", headers=staff["compliance"]
    ).json()
    assert (row["stage"], row["login_status"]) == ("approved", "invited")
    assert row["application_id"] == str(application.id)
    assert row["account_setup"]["state"] == "sent"

    # Operations may send it again; Compliance cannot.
    setup = f"/api/v1/admin/driver-applications/{application.id}/account-setup"
    _refused(client.post(setup, headers=staff["compliance"], json={}))
    sent = client.post(setup, headers=staff["operations"], json={"client_request_id": str(uuid4())})
    assert sent.status_code == 201, sent.text
    assert sent.json()["application_id"] == str(application.id)

    async def setup_token() -> str:
        async with maker() as session:
            row = await session.get(DriverAccountSetupToken, UUID(sent.json()["id"]))
            return synthetic_driver_account_setup_token(
                row, settings, synthetic_test_authority=True
            )

    completed = client.post(
        "/api/v1/auth/driver-account-setup/complete",
        json={"token": asyncio.run(setup_token()), "new_password": PASSWORD},
    )
    assert completed.status_code == 200, completed.text
    row = client.get(
        f"/api/v1/admin/drivers/{application.driver_profile_id}", headers=staff["operations"]
    ).json()
    assert (row["stage"], row["login_status"]) == ("available", "active")
    assert row["account_setup"]["state"] == "used"

    # Every department reads the driver's typed activity (B10); no reveal,
    # file read, NIN or bank detail is in it.
    for department in ("operations", "compliance", "finance", "customer_service"):
        activity = client.get(
            "/api/v1/admin/activity",
            headers=staff[department],
            params={"record_type": "driver", "record_id": str(application.driver_profile_id)},
        )
        assert activity.status_code == 200, (department, activity.text)
        actions = {item["action"] for item in activity.json()["items"]}
        assert {
            "admin.driver_person_payee.approved",
            "admin.driver_vehicle.approved",
            "admin.driver_application.approved",
            "driver_account_setup.sent_on_approval",
            "admin.driver_account_setup.initiated",
            "auth.driver_account_setup.completed",
            "admin.bank_account.payout_verified",
        } <= actions, (department, actions)
        assert (
            "admin.driver_application.created" if staff_added else "auth.driver_application.created"
        ) in actions
        assert not actions & {"admin.kyc.nin_read", "admin.bank_account.read", "stored_file.read"}
        assert NIN not in activity.text and "0123456789" not in activity.text
        assert "/download" not in activity.text
    return SimpleNamespace(
        user_id=application.user_id,
        profile_id=application.driver_profile_id,
        vehicle_id=car["vehicle_id"],
        headers=auth_headers(client, email, PASSWORD),
    )


def _running_campaign(client, maker, settings, staff, boundaries) -> SimpleNamespace:
    """One company and its campaign, created, reviewed, priced, funded and in
    production through the routes of the departments that own each step."""
    storage, scanner = boundaries
    email = "ap@flowfoods.example"
    company = {"name": "Flow Foods Ltd", "email": email}
    organizations = "/api/v1/admin/advertiser-organizations"
    _refused(client.post(organizations, headers=staff["finance"], json=company))
    _refused(client.post(organizations, headers=staff["operations"], json=company))
    created = client.post(organizations, headers=staff["customer_service"], json=company)
    assert created.status_code == 201, created.text

    async def invite_token() -> str:
        async with maker() as session:
            return (await token_rows(session, settings))[2]

    joined = client.post(
        "/api/v1/auth/advertiser-invite/complete",
        json={"token": asyncio.run(invite_token()), "new_password": PASSWORD},
    )
    assert joined.status_code == 200, joined.text
    owner = auth_headers(client, email, PASSWORD)

    def post(path: str, headers, expected: int = 200, /, **body) -> dict:
        response = client.post(f"/api/v1{path}", headers=headers, json=body)
        assert response.status_code == expected, (path, response.text)
        return response.json()

    now = datetime.now(UTC)
    campaign = post(
        "/advertiser/campaigns",
        owner,
        201,
        name="Flow Foods launch",
        start_at=(now - timedelta(hours=1)).isoformat(),
        end_at=(now + timedelta(days=2)).isoformat(),
        budget_amount="1000000.00",
    )
    assert campaign["organization_id"] == created.json()["organization"]["id"]
    own, admin = f"/advertiser/campaigns/{campaign['id']}", f"/admin/campaigns/{campaign['id']}"
    post(f"{own}/zones", owner, 201, **zone_payload())

    # Artwork: Compliance's, never Operations'.
    stored = confirm_png(client, storage, email)
    scan_file(maker, stored["id"], storage, scanner)
    creative = post(f"{own}/creatives", owner, 201, **creative_payload(stored["id"]))
    post(f"{own}/creatives/{creative['id']}/submit", owner)
    _agree(client, staff, "compliance", "artwork", 1)
    approve = f"/api/v1/admin/creatives/{creative['id']}/approve"
    _refused(client.post(approve, headers=staff["operations"]))
    _refused(client.post(approve, headers=staff["customer_service"]))
    _agree(client, staff, "compliance", "artwork", 1)
    assert client.post(approve, headers=staff["compliance"]).status_code == 200
    _agree(client, staff, "compliance", "artwork", 0)

    # The campaign review: Operations'.
    post(f"{own}/submit", owner)
    _agree(client, staff, "operations", "campaigns", 1)
    _refused(client.post(f"/api/v1{admin}/approve", headers=staff["compliance"]))
    _refused(client.post(f"/api/v1{admin}/approve", headers=staff["finance"]))
    _agree(client, staff, "operations", "campaigns", 1)
    post(f"{admin}/approve", staff["operations"])
    _agree(client, staff, "operations", "campaigns", 0)

    # Pay terms, price and funding: Finance's.
    pay_terms = {
        "effective_from": (datetime.now(UTC) + timedelta(seconds=1)).isoformat(),
        "daily_rate_naira": "12000.00",
        "daily_target_miles": "70.000",
        "reason": "Agreed day rate",
    }
    terms_path = f"{admin}/payout-v4-revisions"
    _refused(client.post(f"/api/v1{terms_path}", headers=staff["operations"], json=pay_terms))
    post(terms_path, staff["finance"], 201, **pay_terms)
    request = post(f"{own}/quote-request", owner, 201, request_details={"cars": 1})
    _agree(client, staff, "finance", "quotes", 1)
    quote = {
        "quote_reference": "FLOW-1",
        "currency": "NGN",
        "line_items": [
            {"code": "MEDIA", "description": "Media", "kind": "media", "amount": "1000000.00"}
        ],
        "production_scope": {"vehicle_count": 1},
        "payment_class": "approved_corporate_credit",
        "payment_terms": {"net_days": 30},
        "tax_rate": "0",
    }
    quote_path = f"/admin/quote-requests/{request['id']}/revisions"
    _refused(client.post(f"/api/v1{quote_path}", headers=staff["operations"], json=quote))
    _agree(client, staff, "finance", "quotes", 1)
    quoted = post(quote_path, staff["finance"], 201, **quote)
    _agree(client, staff, "finance", "quotes", 0)
    post(f"/advertiser/quotations/{quoted['id']}/accept", owner)

    def can_start() -> bool:
        commercial = client.get(f"/api/v1{admin}/commercial", headers=staff["operations"])
        assert commercial.status_code == 200, commercial.text
        return commercial.json()["production_can_start"]

    result = SimpleNamespace(
        id=UUID(campaign["id"]),
        organization_id=campaign["organization_id"],
        end_at=now + timedelta(days=2),
        creative_id=creative["id"],
        owner=owner,
    )
    production = f"{admin}/production-start"
    assert can_start() is False
    early = client.post(f"/api/v1{production}", headers=staff["operations"], json={})
    assert early.status_code == 409, early.text
    _refused(_credit(client, maker, staff["operations"], result.id, "100000.00"))
    funded = _credit(client, maker, staff["finance"], result.id, "100000.00")
    assert funded.status_code == 200, funded.text
    assert can_start() is True

    # Production: Operations'.
    _refused(client.post(f"/api/v1{production}", headers=staff["finance"], json={}))
    assert can_start() is True
    post(production, staff["operations"])
    assert can_start() is False  # already started
    return result


def _credit(client, maker, headers, campaign_id, amount: str):
    """Finance's funding approval, through its route."""
    return client.post(
        f"/api/v1/admin/campaigns/{campaign_id}/financial-authority",
        headers=headers,
        json={
            "authority_type": "approved_credit",
            "credit_limit": amount,
            "max_driver_liability": amount,
            "due_at": (datetime.now(UTC) + timedelta(days=30)).isoformat(),
            "approved_by_user_id": str(fetch_user_by_email(maker, "flow-finance@example.com").id),
            "credit_terms": {"net_days": 30},
            "reason": "Credit approved for this campaign",
        },
    )


def _start_job(client, maker, staff, campaign, driver) -> UUID:
    """Offer, acceptance and photos; the Compliance-only photo approval starts
    the job and reserves its liability (D116, R7)."""
    offer = {
        "campaign_id": str(campaign.id),
        "driver_profile_id": str(driver.profile_id),
        "vehicle_id": str(driver.vehicle_id),
        "creative_id": campaign.creative_id,
        "expires_at": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
    }
    offers = "/api/v1/admin/campaign-assignments"
    _refused(client.post(offers, headers=staff["finance"], json=offer))
    _refused(client.post(offers, headers=staff["compliance"], json=offer))
    offered = client.post(offers, headers=staff["operations"], json=offer)
    assert offered.status_code == 201, offered.text
    assignment_id = UUID(offered.json()["id"])
    job = f"/api/v1/driver/campaign-assignments/{assignment_id}"
    accepted = client.post(f"{job}/accept", headers=driver.headers, json={"metadata": {}})
    assert accepted.status_code == 200, accepted.text
    photos = client.post(
        f"{job}/installation-evidence",
        headers=driver.headers,
        json=evidence_payload(maker, driver_id=driver.user_id),
    )
    assert photos.status_code == 201, photos.text
    _agree(client, staff, "compliance", "photos", 1)
    assert _overview(client, staff["super_admin"])["figures"]["cars_on_jobs"] == 0

    photo_path = f"/api/v1/admin/installation-evidence/{photos.json()['id']}/approve"
    _refused(client.post(photo_path, headers=staff["operations"], json={}))
    _refused(client.post(photo_path, headers=staff["finance"], json={}))
    assert _job_state(maker, assignment_id) == ("accepted", [])
    approval = client.post(photo_path, headers=staff["compliance"], json={})
    assert approval.status_code == 200, approval.text
    assert approval.json()["activation"]["ready"] is True, approval.json()
    assert _job_state(maker, assignment_id) == ("active", ["reserved"])
    _agree(client, staff, "compliance", "photos", 0)
    overview = _overview(client, staff["super_admin"])
    assert overview["figures"]["cars_on_jobs"] == 1
    assert overview["pipelines"]["drivers"]["on_a_job"] == 1
    return assignment_id


def _job_state(maker, assignment_id) -> tuple[str, list[str]]:
    """The job's status and its liability reservations' statuses."""

    async def read() -> tuple[str, list[str]]:
        async with maker() as session:
            job = await session.get(CampaignAssignment, assignment_id)
            reservations = await session.scalars(
                select(CampaignLiabilityReservation.status).where(
                    CampaignLiabilityReservation.assignment_id == assignment_id
                )
            )
            return job.status, list(reservations)

    return asyncio.run(read())


def test_one_driver_from_application_to_a_first_trip_and_a_cancelled_job(
    db_client,
    db_sessionmaker,
    settings,
    file_boundaries,  # noqa: F811
) -> None:
    """B13, driver journey: the same driver, car and job throughout."""
    client, maker = db_client, db_sessionmaker
    staff = _logins(client, maker)
    driver = _onboard_driver(client, maker, settings, staff)
    campaign = _running_campaign(client, maker, settings, staff, file_boundaries)
    assignment_id = _start_job(client, maker, staff, campaign, driver)

    # The campaign row shows it ready, with the job counted (B12).
    rows = client.get(
        "/api/v1/admin/campaigns", headers=staff["operations"], params={"assignable": "true"}
    ).json()["items"]
    row = next(item for item in rows if item["id"] == str(campaign.id))
    assert row["readiness"] == {
        "artwork_approved": True,
        "pay_terms_published": True,
        "funded": True,
        "production_started": True,
    }
    assert row["job_counts"] == {"offered": 0, "accepted": 0, "active": 1}

    # First trip: a location ping makes the car count as driven today, and the
    # Operations summary agrees with the Overview (B12, B13).
    trip = client.post(
        "/api/v1/driver/trips/start",
        headers=driver.headers,
        json={"assignment_id": str(assignment_id), "evidence_protocol_version": 2},
    )
    assert trip.status_code == 201, trip.text
    ping = client.post(
        f"/api/v1/driver/trips/{trip.json()['id']}/pings",
        headers=driver.headers,
        json={
            "idempotency_key": str(uuid4()),
            "batch_sequence": 0,
            "pings": [
                {
                    "recorded_at": datetime.now(UTC).isoformat(timespec="milliseconds"),
                    "lat": 6.45,
                    "lon": 3.39,
                    "accuracy_m": 12.5,
                    "sequence_number": 1,
                }
            ],
        },
    )
    assert ping.status_code in (200, 201), ping.text
    summary = client.get("/api/v1/admin/operations-summary", headers=staff["operations"])
    assert summary.status_code == 200, summary.text
    overview = _overview(client, staff["super_admin"])
    figures = summary.json()["figures"]
    assert figures["cars_drove_today"] == overview["figures"]["cars_drove_today"] == 1
    assert figures["cars_on_jobs"] == overview["figures"]["cars_on_jobs"] == 1
    assert figures["active_campaigns"] == overview["figures"]["active_campaigns"]
    assert figures["drivers_available"] == overview["pipelines"]["drivers"]["available"]
    assert figures["offers_waiting"] == 0

    # The trip goes quiet for an hour: it is on Trips not reporting, and the
    # Operations tracking alert carries the same live count (B11).
    async def go_quiet() -> None:
        async with maker() as session:
            hour_ago = datetime.now(UTC) - timedelta(hours=1)
            trip_id = UUID(trip.json()["id"])
            await session.execute(
                update(TripSession).where(TripSession.id == trip_id).values(started_at=hour_ago)
            )
            await session.execute(
                update(LocationPingBatch)
                .where(LocationPingBatch.trip_session_id == trip_id)
                .values(received_at=hour_ago)
            )
            session.add(
                PayoutAutomaticAlert(
                    kind="business_health",
                    dedupe_key=uuid4().hex,
                    detail={"check": "stale_trips", "count": 1},
                )
            )
            await session.commit()

    asyncio.run(go_quiet())
    quiet = client.get(
        "/api/v1/admin/trips", headers=staff["operations"], params={"attention": "not_reporting"}
    )
    assert quiet.status_code == 200, quiet.text
    assert [row["id"] for row in quiet.json()["items"]] == [trip.json()["id"]]
    assert quiet.json()["items"][0]["last_location_at"] is not None
    alerts = client.get(
        "/api/v1/admin/payouts/automatic/alerts",
        headers=staff["operations"],
        params={"department": "operations"},
    ).json()["items"]
    assert [(item["list"], item["live_count"]) for item in alerts] == [("trips_not_reporting", 1)]

    # Operations cancels that same job; Finance and Compliance cannot.
    cancel = f"/api/v1/admin/campaign-assignments/{assignment_id}/cancel"
    reason = {"reason": "The car is off the road"}
    _refused(client.post(cancel, headers=staff["finance"], json=reason))
    _refused(client.post(cancel, headers=staff["compliance"], json=reason))
    assert _job_state(maker, assignment_id) == ("active", ["reserved"])
    cancelled = client.post(cancel, headers=staff["operations"], json=reason)
    assert cancelled.status_code == 200, cancelled.text
    assert _job_state(maker, assignment_id)[0] == "cancelled"
    overview = _overview(client, staff["super_admin"])
    assert overview["figures"]["cars_on_jobs"] == 0
    assert overview["pipelines"]["drivers"]["on_a_job"] == 0
    row = client.get(f"/api/v1/admin/drivers/{driver.profile_id}", headers=staff["operations"])
    assert row.json()["stage"] == "available"
    # Activity says a started job was cancelled, not an offer withdrawn (fault 20).
    activity = client.get(
        "/api/v1/admin/activity",
        headers=staff["operations"],
        params={"record_type": "campaign", "record_id": str(campaign.id)},
    ).json()["items"]
    assert [
        (item["action"], item["details"]["status_before"])
        for item in activity
        if item["action"].endswith(("assignment.withdrawn", "assignment.cancelled"))
    ] == [("admin.campaign_assignment.cancelled", "active")]


def test_one_company_from_creation_to_a_funded_change_and_cancellation(
    db_client,
    db_sessionmaker,
    settings,
    file_boundaries,  # noqa: F811
) -> None:
    """B13, company journey (and B8): the same campaign throughout, with an
    onboarded driver working on it. That driver was added by Operations and
    finished their own application (D62 as narrowed in round 2)."""
    client, maker = db_client, db_sessionmaker
    staff = _logins(client, maker)
    driver = _onboard_driver(client, maker, settings, staff, staff_added=True)
    campaign = _running_campaign(client, maker, settings, staff, file_boundaries)
    _start_job(client, maker, staff, campaign, driver)

    def change(**values) -> str:
        _, created = _preview_and_confirm(
            client,
            campaign_id=campaign.id,
            headers=campaign.owner,
            payload={"client_request_id": str(uuid4()), "reason": "Please change it", **values},
        )
        assert created.status_code == 201, created.text
        assert created.json()["status"] == "pending_admin", created.text
        return f"/api/v1/admin/campaign-change-requests/{created.json()['id']}/approve"

    # Ten more days cost more driver pay than the approved credit covers.
    approve = change(end_at=(campaign.end_at + timedelta(days=10)).isoformat())
    body = {"reason": "Approve the extra days"}
    _agree(client, staff, "operations", "changes", 1)
    _refused(client.post(approve, headers=staff["finance"], json=body))
    _agree(client, staff, "operations", "changes", 1)
    first = client.post(approve, headers=staff["operations"], json=body)
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "pending_funding"
    _agree(client, staff, "operations", "changes", 0)
    _agree(client, staff, "finance", "changes_funding", 1)
    funded = _credit(client, maker, staff["finance"], campaign.id, "500000.00")
    assert funded.status_code == 200, funded.text
    colleague = create_test_user(
        maker,
        email="flow-operations-2@example.com",
        password=PASSWORD,
        staff_departments=["operations"],
    )
    second = auth_headers(client, colleague.email, PASSWORD)
    reapplied = client.post(approve, headers=second, json={"reason": "Funded; apply it"})
    assert reapplied.status_code == 200, reapplied.text
    assert reapplied.json()["status"] == "applied"
    _agree(client, staff, "finance", "changes_funding", 0)

    # Operations cancels the campaign with a change still waiting on it.
    late = change(end_at=(campaign.end_at + timedelta(days=5)).isoformat())
    _agree(client, staff, "operations", "changes", 1)
    cancel = f"/api/v1/admin/campaigns/{campaign.id}/cancel"
    reason = {"client_request_id": str(uuid4()), "reason": "Advertiser withdrew the campaign"}
    _refused(client.post(cancel, headers=staff["finance"], json=reason))
    _refused(client.post(cancel, headers=staff["customer_service"], json=reason))
    _agree(client, staff, "operations", "changes", 1)
    cancelled = client.post(cancel, headers=staff["operations"], json=reason)
    assert cancelled.status_code == 201, cancelled.text
    refused = client.post(late, headers=second, json={"reason": "Too late"})
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "CAMPAIGN_CANCELLED"
    # Nothing about it waits on any department.
    for department in DEPARTMENTS:
        waiting = {key: n for key, n in _waiting(client, staff[department]).items() if n}
        assert waiting == {}, department
    assert not any(source["count"] for source in _overview(client, staff["super_admin"])["sources"])

    # Every department reads the campaign's typed activity; the written reason
    # never appears (R1).
    for department in ("operations", "compliance", "finance", "customer_service"):
        activity = client.get(
            "/api/v1/admin/activity",
            headers=staff[department],
            params={"record_type": "campaign", "record_id": str(campaign.id)},
        )
        assert activity.status_code == 200, (department, activity.text)
        actions = {item["action"] for item in activity.json()["items"]}
        assert {
            "advertiser.campaign.submitted_for_review",
            "admin.campaign.approved",
            "admin.campaign_assignment.created",
            "driver.campaign_assignment.accepted",
            "billing.production.started",
            "admin.campaign_assignment.activated",
            "admin.campaign.cancelled",
        } <= actions, (department, actions)
        assert "Advertiser withdrew" not in activity.text
        # The company's activity carries the cancellation too (review follow-up A).
        company = client.get(
            "/api/v1/admin/activity",
            headers=staff[department],
            params={"record_type": "company", "record_id": str(campaign.organization_id)},
        )
        assert company.status_code == 200, (department, company.text)
        assert "admin.campaign.cancelled" in {item["action"] for item in company.json()["items"]}
        assert "Advertiser withdrew" not in company.text
