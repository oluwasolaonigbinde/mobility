"""Optional real MinIO + ClamAV upload proofs.

The KYC lifecycle from upload to protected binding and retention, the Android
driver app's installation-photo round trip (REQ-343 stage 2), its document
renewal round trip (stage 4) and its application and onboarding round trip with
captured mail (stage 5): the app's exact request sequence through the native
route, against real storage and a real scanner.
"""

import asyncio
import hashlib
import os
import re
from datetime import UTC, datetime, timedelta
from urllib.parse import unquote, urlsplit
from uuid import UUID, uuid4

import httpx
import pytest
from conftest import auth_headers, create_test_user
from sqlalchemy import select
from test_driver_person_payee_onboarding import _complete_admin_review, _current_submission_id
from test_driver_vehicle_approval import _approve_vehicle
from test_email_delivery import RecordingEmailAdapter
from test_file_scanning import scan_file
from test_installation_evidence import accepted_assignment, create_clean_evidence_file
from test_kyc import PASSWORD, _payload, _seed_driver_authority
from test_stored_files import FakeStorageProvider
from test_w2c_renewals import review_document_files

from app.adapters.banks import BankAdapter
from app.adapters.scanner.clamav import ClamAVScanner
from app.adapters.storage import StorageObjectNotFound
from app.adapters.storage.s3 import S3StorageProvider
from app.api.v1.dependencies import (
    NATIVE_CLIENT_HEADER,
    get_bank_adapter,
    get_registration_rate_limiter,
    get_storage_provider,
)
from app.core.config import get_settings
from app.core.rate_limit import InMemoryRegistrationRateLimiter
from app.models.driver_application import DriverApplication
from app.models.kyc import DriverKycReviewDecision, DriverKycSubmission, KycSubmissionStatus
from app.models.notification import Notification, NotificationChannel, NotificationStatus
from app.models.stored_file import FileScanStatus, StoredFile
from app.models.user import UserRole
from app.services.email_delivery import process_email_notification
from app.services.installation_evidence import INSTALLATION_EVIDENCE_VIEWS

REAL_LOCAL_FILES = pytest.mark.skipif(
    os.environ.get("RUN_LOCAL_FILE_INTEGRATION") != "1",
    reason="real local MinIO/ClamAV integration was not requested",
)


def local_storage() -> S3StorageProvider:
    return S3StorageProvider(
        endpoint_url=os.environ["LOCAL_MINIO_ENDPOINT"],
        public_endpoint_url=os.environ["LOCAL_MINIO_ENDPOINT"],
        region="us-east-1",
        bucket="cardvert-private",
        access_key_id=os.environ["LOCAL_MINIO_ACCESS_KEY"],
        secret_access_key=os.environ["LOCAL_MINIO_SECRET_KEY"],
    )


def local_scanner() -> ClamAVScanner:
    return ClamAVScanner(
        host=os.environ["LOCAL_CLAMAV_HOST"],
        port=int(os.environ.get("LOCAL_CLAMAV_PORT", "3310")),
        timeout_seconds=30,
    )


@REAL_LOCAL_FILES
def test_real_private_upload_scan_and_protected_kyc_binding(
    db_client, db_sessionmaker, settings
) -> None:
    storage = local_storage()
    scanner = local_scanner()
    db_client.app.dependency_overrides[get_storage_provider] = lambda: storage
    try:
        admin, driver, _, bank_id, _ = _seed_driver_authority(db_sessionmaker, suffix="real-local")
        headers = auth_headers(db_client, driver.email, PASSWORD)
        file_ids: dict[str, str] = {}
        for index, document_type in enumerate(("driver_license", "driver_photo"), start=1):
            content = b"\x89PNG\r\n\x1a\n" + f"local-kyc-{index}".encode() * 8
            checksum = hashlib.sha256(content).hexdigest()
            intent = db_client.post(
                "/api/v1/driver/files/uploads",
                headers=headers,
                json={
                    "client_request_id": str(uuid4()),
                    "purpose": "driver_kyc",
                    "filename": f"{document_type}.png",
                    "content_type": "image/png",
                    "size_bytes": len(content),
                    "sha256": checksum,
                },
            )
            assert intent.status_code == 201
            upload = intent.json()["upload"]
            uploaded = httpx.post(
                upload["url"],
                data=upload["fields"],
                files={"file": (f"{document_type}.png", content, "image/png")},
            )
            assert uploaded.status_code in {200, 204}
            confirmed = db_client.post(
                f"/api/v1/driver/files/uploads/{intent.json()['upload_id']}/confirm",
                headers=headers,
            )
            assert confirmed.status_code == 201
            file_id = confirmed.json()["id"]
            assert scan_file(db_sessionmaker, file_id, storage, scanner) == FileScanStatus.CLEAN
            file_ids[document_type] = file_id

        submitted = db_client.post(
            "/api/v1/driver/kyc/submissions",
            headers=headers,
            json={
                "client_request_id": str(uuid4()),
                "nin": "12345678901",
                "bank_account_version_id": str(bank_id),
                "driver_license_file_id": file_ids["driver_license"],
                "driver_photo_file_id": file_ids["driver_photo"],
                "agreement_version": "1",
                "agreement_accepted": True,
            },
        )
        assert submitted.status_code == 201
        assert submitted.json()["masked_nin"] == "*******8901"
        assert submitted.json()["status"] == "pending_review"

        async def make_terminal() -> list[str]:
            async with db_sessionmaker() as session:
                submission = await session.get(DriverKycSubmission, UUID(submitted.json()["id"]))
                assert submission is not None
                submission.status = KycSubmissionStatus.REJECTED
                session.add(
                    DriverKycReviewDecision(
                        submission_id=submission.id,
                        client_request_id=uuid4(),
                        request_fingerprint="a" * 64,
                        decision="rejected",
                        reason_code="missing_evidence",
                        identity_match_confirmed=False,
                        bank_account_match_confirmed=False,
                        documents_readable_confirmed=False,
                        decided_by_user_id=admin.id,
                        created_at=datetime.now(UTC) - timedelta(days=200),
                    )
                )
                keys = list(
                    (
                        await session.scalars(
                            select(StoredFile.storage_key).where(
                                StoredFile.id.in_(UUID(file_id) for file_id in file_ids.values())
                            )
                        )
                    ).all()
                )
                await session.commit()
                return keys

        storage_keys = asyncio.run(make_terminal())
        configured = settings
        db_client.app.dependency_overrides[get_settings] = lambda: configured
        admin_auth = auth_headers(db_client, admin.email, PASSWORD)
        planned = db_client.post(
            "/api/v1/admin/operations/file-kyc-retention",
            headers=admin_auth,
            json={"dry_run": True, "reason": "real_local_retention_review"},
        )
        executed = db_client.post(
            "/api/v1/admin/operations/file-kyc-retention",
            headers=admin_auth,
            json={"dry_run": False, "reason": "real_local_retention_execution"},
        )
        assert planned.status_code == 200
        assert planned.json()["eligible_submissions"] == 1
        assert executed.status_code == 200
        assert executed.json()["purged_submissions"] == 1
        assert executed.json()["purged_files"] == 2
        for storage_key in storage_keys:
            with pytest.raises(StorageObjectNotFound):
                asyncio.run(storage.stat(storage_key))
    finally:
        db_client.app.dependency_overrides.pop(get_storage_provider, None)
        db_client.app.dependency_overrides.pop(get_settings, None)


@REAL_LOCAL_FILES
def test_driver_app_installation_photos_round_trip(db_client, db_sessionmaker) -> None:
    """The app's photo upload, call for call, as the edge passes it to the API.

    Create (exact type, size and SHA-256), a multipart POST straight to storage
    with the signed fields first and the file last and no bearer, confirm, a
    pending read, the scan, a clean read, then the submit. The server refuses
    another driver's file and, before any upload, a wrong type or a photo over
    20 MB.
    """
    storage = local_storage()
    scanner = local_scanner()
    db_client.app.dependency_overrides[get_storage_provider] = lambda: storage
    native = {NATIVE_CLIENT_HEADER: "1"}
    try:
        _, driver, _, assignment_id = accepted_assignment(
            db_client, db_sessionmaker, suffix="app-round-trip"
        )
        other_driver = create_test_user(
            db_sessionmaker, email="app-other-driver@example.com", role=UserRole.DRIVER
        )
        login = db_client.post(
            "/api/v1/auth/login",
            headers=native,
            json={"email": driver.email, "password": PASSWORD},
        )
        assert login.status_code == 200, login.text
        headers = {**native, "Authorization": f"Bearer {login.json()['access_token']}"}

        policy = db_client.get("/api/v1/driver/installation-evidence/policy", headers=headers)
        assert policy.status_code == 200, policy.text
        views = policy.json()["required_views"]
        assert set(views) == set(INSTALLATION_EVIDENCE_VIEWS)

        def create(**overrides):
            body = {
                "client_request_id": str(uuid4()),
                "purpose": "installation_evidence",
                "filename": "front.jpg",
                "content_type": "image/jpeg",
                "size_bytes": 1024,
                "sha256": "0" * 64,
                **overrides,
            }
            return db_client.post("/api/v1/driver/files/uploads", headers=headers, json=body)

        # Refused before any upload, as the app refuses them first.
        assert create(content_type="image/gif", filename="front.gif").status_code == 422
        assert create(content_type="application/pdf", filename="front.pdf").status_code == 422
        assert create(size_bytes=20 * 1024 * 1024 + 1).status_code == 422

        photos = []
        for index, view in enumerate(views):
            content = b"\xff\xd8\xff\xe0" + f"installation-{view}-{index}".encode() * 16
            intent = create(
                filename=f"{view}.jpg",
                size_bytes=len(content),
                sha256=hashlib.sha256(content).hexdigest(),
            )
            assert intent.status_code == 201, intent.text
            upload = intent.json()["upload"]
            # Storage gets no bearer: only the signed fields, then the file.
            stored = httpx.post(
                upload["url"],
                data=upload["fields"],
                files={"file": (f"{view}.jpg", content, "image/jpeg")},
            )
            assert stored.status_code in {200, 204}, stored.text
            confirmed = db_client.post(
                f"/api/v1/driver/files/uploads/{intent.json()['upload_id']}/confirm",
                headers=headers,
            )
            assert confirmed.status_code == 201, confirmed.text
            file_id = confirmed.json()["id"]
            pending = db_client.get(f"/api/v1/driver/files/{file_id}", headers=headers)
            assert pending.status_code == 200
            assert pending.json()["scan_status"] == "pending"
            assert scan_file(db_sessionmaker, file_id, storage, scanner) == FileScanStatus.CLEAN
            clean = db_client.get(f"/api/v1/driver/files/{file_id}", headers=headers)
            assert clean.json()["scan_status"] == "clean"
            photos.append({"view": view, "stored_file_id": file_id})

        def submit(chosen):
            return db_client.post(
                f"/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence",
                headers=headers,
                json={
                    "client_request_id": str(uuid4()),
                    "device_id": str(uuid4()),
                    "captured_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat(),
                    "photos": chosen,
                    "metadata": {"capture_surface": "driver_android"},
                },
            )

        # Another driver's clean photo is never accepted for this job.
        foreign = str(create_clean_evidence_file(db_sessionmaker, user_id=other_driver.id))
        refused = submit([*photos[:-1], {"view": photos[-1]["view"], "stored_file_id": foreign}])
        assert refused.status_code == 409
        assert refused.json()["error"]["code"] == "INSTALLATION_EVIDENCE_FILE_INVALID"

        sent = submit(photos)
        assert sent.status_code == 201, sent.text
        assert sent.json()["status"] == "pending_review"
        assert sorted(photo["stored_file_id"] for photo in sent.json()["photos"]) == sorted(
            photo["stored_file_id"] for photo in photos
        )
        listed = db_client.get(
            f"/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence",
            headers=headers,
        )
        assert listed.status_code == 200
        assert [item["id"] for item in listed.json()["items"]] == [sent.json()["id"]]
    finally:
        db_client.app.dependency_overrides.pop(get_storage_provider, None)


@REAL_LOCAL_FILES
def test_driver_app_document_renewal_round_trip(db_client, db_sessionmaker) -> None:
    """The app's Profile renewal of a rejected driving licence, call for call.

    Staff reject only the licence. The app reads the documents, refuses a file over
    the identity limit (10 MB) or of the wrong type before any upload, uploads a PDF
    the way the photo upload does (create, storage POST with no bearer, confirm, a
    pending then clean read), and sends the renewal with that file alone. The bank
    list it shows comes through the same native route.
    """
    native = {NATIVE_CLIENT_HEADER: "1"}
    try:
        admin, driver, profile, bank_id, files = _seed_driver_authority(
            db_sessionmaker, suffix="app-renewal"
        )
        web = auth_headers(db_client, driver.email, PASSWORD)
        staff = auth_headers(db_client, admin.email, PASSWORD)
        initial = db_client.post(
            "/api/v1/driver/kyc/submissions", headers=web, json=_payload(bank_id, files)
        )
        assert initial.status_code == 201, initial.text
        submission_id = initial.json()["id"]
        kinds = ("driver_license", "driver_photo")
        review_document_files(
            db_client,
            db_sessionmaker,
            admin=admin,
            submission_id=submission_id,
            files={kind: files[kind] for kind in kinds},
        )
        decision = db_client.post(
            f"/api/v1/admin/drivers/{profile.id}/documents/person-payee-decision",
            headers=staff,
            json={
                "submission_id": submission_id,
                "client_request_id": str(uuid4()),
                "decision": "rejected",
                "reason_code": "unreadable_evidence",
                "document_reviews": {
                    "driver_license": {"status": "rejected", "reason_code": "unreadable_evidence"},
                    "driver_photo": {"status": "accepted"},
                },
            },
        )
        assert decision.status_code == 200, decision.text

        storage = local_storage()
        scanner = local_scanner()
        db_client.app.dependency_overrides[get_storage_provider] = lambda: storage
        login = db_client.post(
            "/api/v1/auth/login",
            headers=native,
            json={"email": driver.email, "password": PASSWORD},
        )
        assert login.status_code == 200, login.text
        headers = {**native, "Authorization": f"Bearer {login.json()['access_token']}"}

        documents = db_client.get("/api/v1/driver/documents", headers=headers)
        assert documents.status_code == 200, documents.text
        person = documents.json()["person_payee"]
        assert person["status"] == "rejected"
        assert person["submission_id"] == submission_id
        assert person["documents"]["driver_license"]["status"] == "rejected"
        assert person["documents"]["driver_photo"]["status"] == "accepted"
        assert person["replace_nin"] is False and person["replace_bank"] is False
        banks = db_client.get("/api/v1/auth/driver-onboarding/banks", headers=headers)
        assert banks.status_code == 200, banks.text
        assert all(set(bank) == {"code", "name"} for bank in banks.json())

        def create(**overrides):
            body = {
                "client_request_id": str(uuid4()),
                "purpose": "driver_kyc",
                "filename": "licence.pdf",
                "content_type": "application/pdf",
                "size_bytes": 1024,
                "sha256": "0" * 64,
                **overrides,
            }
            return db_client.post("/api/v1/driver/files/uploads", headers=headers, json=body)

        # Refused before any upload, as the app refuses them first.
        assert create(size_bytes=10 * 1024 * 1024 + 1).status_code == 422
        assert create(content_type="image/gif", filename="licence.gif").status_code == 422
        assert (
            create(purpose="vehicle_evidence", size_bytes=20 * 1024 * 1024 + 1).status_code == 422
        )

        content = b"%PDF-1.4\n" + b"app-renewal-licence " * 32 + b"\n%%EOF\n"
        intent = create(size_bytes=len(content), sha256=hashlib.sha256(content).hexdigest())
        assert intent.status_code == 201, intent.text
        upload = intent.json()["upload"]
        # Storage gets no bearer: only the signed fields, then the file.
        stored = httpx.post(
            upload["url"],
            data=upload["fields"],
            files={"file": ("licence.pdf", content, "application/pdf")},
        )
        assert stored.status_code in {200, 204}, stored.text
        confirmed = db_client.post(
            f"/api/v1/driver/files/uploads/{intent.json()['upload_id']}/confirm",
            headers=headers,
        )
        assert confirmed.status_code == 201, confirmed.text
        file_id = confirmed.json()["id"]
        pending = db_client.get(f"/api/v1/driver/files/{file_id}", headers=headers)
        assert pending.status_code == 200
        assert pending.json()["scan_status"] == "pending"
        assert scan_file(db_sessionmaker, file_id, storage, scanner) == FileScanStatus.CLEAN
        clean = db_client.get(f"/api/v1/driver/files/{file_id}", headers=headers)
        assert clean.json()["scan_status"] == "clean"

        # The app's body: the request, the revision it renews and the one new file.
        body = {
            "client_request_id": str(uuid4()),
            "expected_submission_id": submission_id,
            "driver_license_file_id": file_id,
        }
        sent = db_client.post("/api/v1/driver/documents/person-payee", headers=headers, json=body)
        assert sent.status_code == 201, sent.text
        assert sent.json()["status"] == "pending_review"
        retry = db_client.post("/api/v1/driver/documents/person-payee", headers=headers, json=body)
        assert retry.status_code == 201
        assert retry.json()["submission_id"] == sent.json()["submission_id"]
        after = db_client.get("/api/v1/driver/documents", headers=headers).json()["person_payee"]
        assert after["status"] == "pending_review"
        assert after["submission_id"] == sent.json()["submission_id"]
        current = db_client.get("/api/v1/driver/kyc/current", headers=headers).json()
        assert current["document_file_ids"] == {
            "driver_license": file_id,
            "driver_photo": str(files["driver_photo"]),
        }
    finally:
        db_client.app.dependency_overrides.pop(get_storage_provider, None)


APPLY_SITE = "https://cardvert.example.test"
_MAILED_LINK = re.compile(r"https://[^\s<>\"']+")


class _NamedBankAdapter(BankAdapter):
    """The bank list as configured, with an account name the check can resolve."""

    async def resolve(self, bank_code: str, account_number: str) -> str | None:
        del bank_code, account_number
        return "APP APPLICANT"


def _application_token(
    link: str, path: str = "/apply", key: str = "application_access_token"
) -> str | None:
    """The app's paste parser (`driver-app/src/session/link-parser.ts`), for one link:
    https on the configured site, exactly `path`, one `key` in the fragment."""
    parts = urlsplit(link)
    if parts.scheme != "https" or parts.netloc != urlsplit(APPLY_SITE).netloc:
        return None
    if parts.path != path or parts.username or parts.password:
        return None
    values = [
        pair.split("=", 1)[1]
        for pair in parts.fragment.split("&")
        if "=" in pair and pair.split("=", 1)[0] == key
    ]
    return unquote(values[0]) if len(values) == 1 and values[0] else None


def _mailed_application_link(
    db_sessionmaker, settings, mail, *, email: str, step: str, **link
) -> str:
    """Delivers the applicant's pending emails through the real email service into
    `mail`, then reads the newest link for `step` the way the app does when it is
    pasted. The token is taken from the email, never from the database."""

    async def deliver() -> None:
        async with db_sessionmaker() as session:
            application = await session.scalar(
                select(DriverApplication).where(DriverApplication.email == email)
            )
            assert application is not None
            pending = (
                await session.scalars(
                    select(Notification.id)
                    .where(
                        Notification.recipient_user_id == application.user_id,
                        Notification.channel == NotificationChannel.TRANSACTIONAL_EMAIL.value,
                        Notification.status == NotificationStatus.PENDING.value,
                    )
                    .order_by(Notification.created_at)
                )
            ).all()
        for notification_id in pending:
            await process_email_notification(
                db_sessionmaker,
                notification_id=notification_id,
                settings=settings,
                email_adapter=mail,
                now=datetime.now(UTC),
            )

    asyncio.run(deliver())
    for message in reversed(mail.messages):
        if message.recipient != email:
            continue
        for found in _MAILED_LINK.findall(message.text_body):
            query = f"step={step}" if step else ""
            if urlsplit(found).query == query and (token := _application_token(found, **link)):
                return token
    raise AssertionError(f"no {step} application link was emailed")


@REAL_LOCAL_FILES
def test_driver_app_apply_and_onboarding_round_trip(
    db_client, db_sessionmaker, settings, caplog
) -> None:
    """The app's application journey, call for call, as the edge passes it to the API.

    Apply, read the emailed link as the app reads a pasted one, continue, check the
    bank account name and confirm it, upload the licence (a PDF) and photo the way
    the app does (create with the application token in the body, storage POST with
    no bearer and no token, confirm, pending then clean status), send the details.
    Another application's file is refused. After the staff approval email, continue
    on the car step, list the cars, upload the three car files and send the car;
    the link then shows the car in review. No call carries a bearer.
    """
    native = {NATIVE_CLIENT_HEADER: "1"}
    configured = settings.model_copy(
        update={
            "public_origin": APPLY_SITE,
            "driver_account_setup_public_url": f"{APPLY_SITE}/driver-account-setup",
        }
    )
    storage = local_storage()
    scanner = local_scanner()
    mail = RecordingEmailAdapter()
    overrides = db_client.app.dependency_overrides
    overrides[get_settings] = lambda: configured
    overrides[get_registration_rate_limiter] = lambda: InMemoryRegistrationRateLimiter()
    overrides[get_storage_provider] = lambda: storage
    overrides[get_bank_adapter] = lambda: _NamedBankAdapter()
    email = "app-applicant@example.com"

    def post(path: str, body: dict):
        response = db_client.post(path, headers=native, json=body)
        assert "authorization" not in {name.lower() for name in response.request.headers}
        return response

    def upload(token: str, purpose: str, name: str, content: bytes, content_type: str) -> str:
        created = post(
            "/api/v1/auth/driver-onboarding/files/uploads",
            {
                "application_access_token": token,
                "upload": {
                    "client_request_id": str(uuid4()),
                    "purpose": purpose,
                    "filename": name,
                    "content_type": content_type,
                    "size_bytes": len(content),
                    "sha256": hashlib.sha256(content).hexdigest(),
                },
            },
        )
        assert created.status_code == 201, created.text
        form = created.json()["upload"]
        assert token not in form["url"] and token not in str(form["fields"])
        stored = httpx.post(
            form["url"], data=form["fields"], files={"file": (name, content, content_type)}
        )
        assert stored.status_code in {200, 204}, stored.text
        confirmed = post(
            f"/api/v1/auth/driver-onboarding/files/uploads/{created.json()['upload_id']}/confirm",
            {"application_access_token": token},
        )
        assert confirmed.status_code == 201, confirmed.text
        file_id = confirmed.json()["id"]
        status_path = f"/api/v1/auth/driver-onboarding/files/{file_id}/status"
        pending = post(status_path, {"application_access_token": token})
        assert pending.status_code == 200, pending.text
        assert pending.json()["scan_status"] == "pending"
        assert scan_file(db_sessionmaker, file_id, storage, scanner) == FileScanStatus.CLEAN
        assert post(status_path, {"application_access_token": token}).json()["scan_status"] == (
            "clean"
        )
        return file_id

    pdf = b"%PDF-1.4\n" + b"app-applicant-document " * 32 + b"\n%%EOF\n"
    png = b"\x89PNG\r\n\x1a\n" + b"app-applicant-photo" * 8
    try:
        applied = post(
            "/api/v1/auth/register-driver",
            {
                "email": email,
                "full_name": "App Applicant",
                "service_city": "Abuja",
                "country_code": "NG",
            },
        )
        assert applied.status_code == 202, applied.text
        token = _mailed_application_link(
            db_sessionmaker, configured, mail, email=email, step="details"
        )

        continued = post(
            "/api/v1/auth/driver-onboarding/continue", {"application_access_token": token}
        )
        assert continued.status_code == 200, continued.text
        assert continued.json()["step"] == "details"
        assert continued.json()["state"] == "details_needed"
        banks = db_client.get("/api/v1/auth/driver-onboarding/banks", headers=native)
        assert banks.status_code == 200
        bank_code = banks.json()[0]["code"]
        checked = post(
            "/api/v1/auth/driver-onboarding/account-name",
            {
                "application_access_token": token,
                "bank_code": bank_code,
                "account_number": "0123456789",
            },
        )
        assert checked.status_code == 200, checked.text
        assert checked.json()["outcome"] == "resolved"
        assert checked.json()["account_name"] == "APP APPLICANT"

        # Refused before any upload, as the app refuses them first.
        too_big = post(
            "/api/v1/auth/driver-onboarding/files/uploads",
            {
                "application_access_token": token,
                "upload": {
                    "client_request_id": str(uuid4()),
                    "purpose": "driver_kyc",
                    "filename": "licence.pdf",
                    "content_type": "application/pdf",
                    "size_bytes": 10 * 1024 * 1024 + 1,
                    "sha256": "0" * 64,
                },
            },
        )
        assert too_big.status_code == 422

        licence = upload(token, "driver_kyc", "licence.pdf", pdf, "application/pdf")
        photo = upload(token, "driver_kyc", "photo.png", png, "image/png")

        # Another application's file is refused, by status and in a submission.
        post(
            "/api/v1/auth/register-driver",
            {
                "email": "app-other-applicant@example.com",
                "full_name": "Other",
                "service_city": "Abuja",
            },
        )
        other = _mailed_application_link(
            db_sessionmaker,
            configured,
            mail,
            email="app-other-applicant@example.com",
            step="details",
        )
        foreign = upload(other, "driver_kyc", "other.png", png, "image/png")
        cross = post(
            f"/api/v1/auth/driver-onboarding/files/{foreign}/status",
            {"application_access_token": token},
        )
        assert cross.status_code == 404, cross.text
        details = {
            "application_access_token": token,
            "client_request_id": str(uuid4()),
            "nin": "12345678901",
            "account_name": "APP APPLICANT",
            "account_number": "0123456789",
            "bank_code": bank_code,
            "driver_license_file_id": licence,
            "driver_photo_file_id": photo,
            "agreement_version": "1",
            "agreement_accepted": True,
            "bank_check_receipt": checked.json()["bank_check_receipt"],
            "account_name_confirmed": True,
        }
        stolen = post(
            "/api/v1/auth/driver-onboarding/person-payee",
            {**details, "client_request_id": str(uuid4()), "driver_photo_file_id": foreign},
        )
        assert stolen.status_code == 409, stolen.text
        assert stolen.json()["error"]["code"] == "KYC_DOCUMENT_NOT_CLEARED"

        sent = post("/api/v1/auth/driver-onboarding/person-payee", details)
        assert sent.status_code == 201, sent.text
        assert sent.json()["status"] == "pending_review"
        assert "12345678901" not in sent.text and "0123456789" not in sent.text
        retry = post("/api/v1/auth/driver-onboarding/person-payee", details)
        assert retry.status_code == 201, retry.text
        in_review = post(
            "/api/v1/auth/driver-onboarding/continue", {"application_access_token": token}
        )
        assert in_review.json()["state"] == "details_in_review"

        # Staff approve the details (on the website); the approval email carries the car link.
        async def application_row() -> DriverApplication:
            async with db_sessionmaker() as session:
                row = await session.scalar(
                    select(DriverApplication).where(DriverApplication.email == email)
                )
                assert row is not None
                return row

        application = asyncio.run(application_row())
        admin = create_test_user(
            db_sessionmaker, email="app-apply-admin@example.com", password=PASSWORD
        )
        _complete_admin_review(
            db_client,
            db_sessionmaker,
            admin=admin,
            application=application,
            files={"driver_license": UUID(licence), "driver_photo": UUID(photo)},
        )
        overrides[get_storage_provider] = lambda: storage
        decision = db_client.post(
            f"/api/v1/admin/drivers/{application.driver_profile_id}/documents/person-payee-decision",
            headers=auth_headers(db_client, admin.email, PASSWORD),
            json={
                "submission_id": _current_submission_id(
                    db_sessionmaker, application.driver_profile_id
                ),
                "client_request_id": str(uuid4()),
                "decision": "approved",
                "reason_code": "complete_current_evidence",
                "identity_match_confirmed": True,
                "bank_account_match_confirmed": True,
                "documents_readable_confirmed": True,
            },
        )
        assert decision.status_code == 200, decision.text
        car_token = _mailed_application_link(
            db_sessionmaker, configured, mail, email=email, step="car"
        )

        car_step = post(
            "/api/v1/auth/driver-onboarding/continue", {"application_access_token": car_token}
        )
        assert car_step.status_code == 200, car_step.text
        assert car_step.json()["step"] == "car"
        assert car_step.json()["state"] == "car_needed"
        cars = post(
            "/api/v1/auth/driver-onboarding/vehicles", {"application_access_token": car_token}
        )
        assert cars.status_code == 200, cars.text
        assert cars.json()["items"] == []
        registration = upload(
            car_token, "vehicle_evidence", "registration.pdf", pdf, "application/pdf"
        )
        insurance = upload(
            car_token, "vehicle_evidence", "insurance.pdf", pdf + b" ", "application/pdf"
        )
        car_photo = upload(car_token, "vehicle_evidence", "car.png", png + b"car", "image/png")
        car = {
            "application_access_token": car_token,
            "client_request_id": str(uuid4()),
            "vehicle_id": None,
            "plate_number": "ABJ-714-KM",
            "plate_country_code": "NG",
            "vehicle_type": "car",
            "make": "Toyota",
            "model": None,
            "year": 2015,
            "color": None,
            "registration_file_id": registration,
            "insurance_file_id": insurance,
            "vehicle_photo_file_id": car_photo,
        }
        car_sent = post("/api/v1/auth/driver-onboarding/vehicle", car)
        assert car_sent.status_code == 201, car_sent.text
        assert car_sent.json()["status"] == "pending_review"
        car_review = post(
            "/api/v1/auth/driver-onboarding/continue", {"application_access_token": car_token}
        )
        assert car_review.json() | {"expires_at": None} == {
            "step": "car",
            "state": "car_in_review",
            "changes_reason": None,
            "expires_at": None,
        }
        listed = post(
            "/api/v1/auth/driver-onboarding/vehicles", {"application_access_token": car_token}
        )
        assert [item["plate_number"] for item in listed.json()["items"]] == ["ABJ-714-KM"]
        # The tokens travel only in request bodies: never in a log line.

        # Staff approve the car and send the account set-up link; the app sets the
        # password with the emailed token and signs in, all with no bearer.
        review_storage = FakeStorageProvider()
        overrides[get_storage_provider] = lambda: review_storage
        files = {"registration": registration, "insurance": insurance, "photo": car_photo}
        _approve_vehicle(
            db_client,
            db_sessionmaker,
            application=application,
            admin=admin,
            submitted=car_sent.json(),
            files={name: UUID(file_id) for name, file_id in files.items()},
        )
        overrides[get_storage_provider] = lambda: storage
        initiated = db_client.post(
            f"/api/v1/admin/driver-applications/{application.id}/account-setup",
            headers=auth_headers(db_client, admin.email, PASSWORD),
            json={"client_request_id": str(uuid4())},
        )
        assert initiated.status_code == 201, initiated.text
        setup = _mailed_application_link(
            db_sessionmaker,
            configured,
            mail,
            email=email,
            step="",
            path="/driver-account-setup",
            key="token",
        )
        password = {"token": setup, "new_password": "app-applicant-password"}
        completed = post("/api/v1/auth/driver-account-setup/complete", password)
        assert completed.status_code == 200, completed.text
        reused = post("/api/v1/auth/driver-account-setup/complete", password)
        assert reused.json()["error"]["code"] == "DRIVER_ACCOUNT_SETUP_INVALID"
        login = post("/api/v1/auth/login", {"email": email, "password": password["new_password"]})
        assert login.status_code == 200, login.text
        assert login.json()["user"]["role"] == "driver" and login.json()["access_token"]
        assert all(secret not in caplog.text for secret in (token, car_token, setup))
    finally:
        for dependency in (
            get_storage_provider,
            get_settings,
            get_registration_rate_limiter,
            get_bank_adapter,
        ):
            overrides.pop(dependency, None)
