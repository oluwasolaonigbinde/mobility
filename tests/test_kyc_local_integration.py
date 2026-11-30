"""Optional real MinIO + ClamAV upload proofs.

The KYC lifecycle from upload to protected binding and retention, the Android
driver app's installation-photo round trip (REQ-343 stage 2) and its document
renewal round trip (stage 4): the app's exact request sequence through the native
route, against real storage and a real scanner.
"""

import asyncio
import hashlib
import os
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from conftest import auth_headers, create_test_user
from sqlalchemy import select
from test_file_scanning import scan_file
from test_installation_evidence import accepted_assignment, create_clean_evidence_file
from test_kyc import PASSWORD, _payload, _seed_driver_authority
from test_w2c_renewals import review_document_files

from app.adapters.scanner.clamav import ClamAVScanner
from app.adapters.storage import StorageObjectNotFound
from app.adapters.storage.s3 import S3StorageProvider
from app.api.v1.dependencies import NATIVE_CLIENT_HEADER, get_storage_provider
from app.core.config import get_settings
from app.models.kyc import DriverKycSubmission, KycSubmissionStatus
from app.models.stored_file import FileScanStatus, StoredFile
from app.models.user import UserRole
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
                submission.created_at = datetime.now(UTC) - timedelta(days=200)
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
