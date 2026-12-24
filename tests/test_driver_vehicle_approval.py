import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_frozen_payout_binding,
    create_test_organization,
    create_test_user,
)
from pydantic import ValidationError
from sqlalchemy import event, func, select
from sqlalchemy.exc import DBAPIError
from test_driver_person_payee_onboarding import (
    PASSWORD,
    _application,
    _complete_admin_review,
    _current_access_token,
    _current_submission_id,
    _person_payee_payload,
    _register,
    _seed_clean_kyc_files,
)

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.storage import ObjectMetadata
from app.api.v1.dependencies import get_storage_provider
from app.core.errors import AppError
from app.jobs.vehicle_approvals import sweep_vehicle_approval_expiries
from app.models.audit import AuditEvent
from app.models.driver import DriverProfile
from app.models.driver_application import DriverApplication, DriverApplicationAccessToken
from app.models.kyc import (
    DriverKycSubmission,
    VehicleEvidenceReviewDecision,
    VehicleEvidenceSubmission,
)
from app.models.stored_file import FileScanStatus, FileUploadIntent, StoredFile
from app.models.user import User, UserRole
from app.models.vehicle import Vehicle
from app.schemas.driver_onboarding import (
    ApplicantVehicleSubmissionCreate,
    VehicleReviewDecisionCreate,
)
from app.schemas.trips import TripStartRequest
from app.services import kyc as kyc_service
from app.services import trips as trips_service
from app.services import vehicle_onboarding as vehicle_onboarding_service
from app.services.driver_applications import synthetic_driver_application_access_token
from app.services.trips import start_driver_trip
from app.services.vehicle_onboarding import (
    driver_work_blocks,
    review_application_vehicle,
    submit_application_vehicle,
)


@pytest.fixture(params=[None, UUID("01130285-8830-4c98-b916-7b4de2a4aa62")])
def review_reference_uuid(request):
    def set_submission_id(_mapper, _connection, submission):
        submission.id = request.param

    models = (DriverKycSubmission, VehicleEvidenceSubmission)
    if request.param is not None:
        for model in models:
            event.listen(model, "before_insert", set_submission_id)
    try:
        yield
    finally:
        if request.param is not None:
            for model in models:
                event.remove(model, "before_insert", set_submission_id)


def _approved_applicant(db_client, db_sessionmaker, settings, *, suffix: str):
    token, _ = _register(db_client, db_sessionmaker, settings, suffix=suffix)
    email = f"person-payee-{suffix}@example.com"
    application = _application(db_sessionmaker, email=email)
    files = _seed_clean_kyc_files(db_sessionmaker, email=email)
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/person-payee",
        json=_person_payee_payload(token, files, db_client),
    )
    assert submitted.status_code == 201
    admin = create_test_user(
        db_sessionmaker,
        email=f"vehicle-{suffix}-admin@example.com",
        password=PASSWORD,
    )
    _complete_admin_review(
        db_client,
        db_sessionmaker,
        admin=admin,
        application=application,
        files=files,
    )
    decision = db_client.post(
        f"/api/v1/admin/drivers/{application.driver_profile_id}/documents/person-payee-decision",
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={
            "submission_id": _current_submission_id(db_sessionmaker, application.driver_profile_id),
            "client_request_id": str(uuid4()),
            "decision": "approved",
            "reason_code": "complete_current_evidence",
            "identity_match_confirmed": True,
            "bank_account_match_confirmed": True,
            "documents_readable_confirmed": True,
        },
    )
    assert decision.status_code == 200, decision.text

    return _current_access_token(db_sessionmaker, settings, application), application, admin


def _seed_vehicle_files(db_sessionmaker, *, application, suffix: str) -> dict[str, UUID]:
    async def seed() -> dict[str, UUID]:
        async with db_sessionmaker() as session:
            result: dict[str, UUID] = {}
            for index, name in enumerate(("registration", "insurance", "vehicle_photo"), 4):
                intent = FileUploadIntent(
                    organization_id=None,
                    subject_user_id=application.user_id,
                    uploader_user_id=application.user_id,
                    client_request_id=uuid4(),
                    request_fingerprint=f"{index}" * 64,
                    purpose="vehicle_evidence",
                    original_filename=f"{suffix}-{name}.png",
                    declared_content_type="image/png",
                    declared_size_bytes=68,
                    declared_sha256=f"{index}" * 64,
                    object_key=f"unconfirmed/subject/{application.user_id}/{uuid4()}",
                    expires_at=datetime.now(UTC),
                    status="confirmed",
                )
                session.add(intent)
                await session.flush()
                stored = StoredFile(
                    upload_intent_id=intent.id,
                    organization_id=None,
                    subject_user_id=application.user_id,
                    uploader_user_id=application.user_id,
                    purpose="vehicle_evidence",
                    original_filename=f"{suffix}-{name}.png",
                    storage_key=f"managed/subject/{application.user_id}/{intent.id}",
                    content_type="image/png",
                    size_bytes=68,
                    checksum_sha256=f"{index}" * 64,
                    scan_status=FileScanStatus.CLEAN,
                )
                session.add(stored)
                await session.flush()
                result[name] = stored.id
            await session.commit()
            return result

    return asyncio.run(seed())


def _vehicle_payload(token: str, files: dict[str, UUID], **changes):
    payload = {
        "application_access_token": token,
        "client_request_id": str(uuid4()),
        "plate_number": "ABC-123-XY",
        "plate_country_code": "NG",
        "vehicle_type": "car",
        "make": "Toyota",
        "model": "Corolla",
        "year": 2021,
        "color": "White",
        "registration_file_id": str(files["registration"]),
        "insurance_file_id": str(files["insurance"]),
        "vehicle_photo_file_id": str(files["vehicle_photo"]),
    }
    payload.update(changes)
    return payload


def _review_files(
    db_client,
    db_sessionmaker,
    *,
    admin,
    submission_id: str,
    files: dict[str, UUID],
) -> None:
    storage = db_client.app.dependency_overrides[get_storage_provider]()

    async def seed_review_objects() -> None:
        async with db_sessionmaker() as session:
            for file_id in files.values():
                stored_file = await session.get(StoredFile, file_id)
                assert stored_file is not None
                storage.objects[stored_file.storage_key] = ObjectMetadata(
                    object_key=stored_file.storage_key,
                    size_bytes=stored_file.size_bytes,
                    content_type=stored_file.actual_content_type or stored_file.content_type,
                    checksum_sha256=stored_file.checksum_sha256,
                )

    asyncio.run(seed_review_objects())
    for file_id in files.values():
        response = db_client.post(
            f"/api/v1/admin/files/{file_id}/download",
            headers=auth_headers(db_client, admin.email, PASSWORD),
            json={
                "purpose": "kyc_review",
                "reason": f"vehicle_approval:{submission_id}",
            },
        )
        assert response.status_code == 200


def _decision_path(driver_profile_id, vehicle_id, submission_id) -> str:
    return (
        f"/api/v1/admin/drivers/{driver_profile_id}/vehicles/{vehicle_id}/"
        f"submissions/{submission_id}/decision"
    )


def _approve_vehicle(
    db_client, db_sessionmaker, *, application, admin, submitted, files, status_code=200
):
    _review_files(
        db_client,
        db_sessionmaker,
        admin=admin,
        submission_id=submitted["submission_id"],
        files=files,
    )
    response = db_client.post(
        _decision_path(
            application.driver_profile_id, submitted["vehicle_id"], submitted["submission_id"]
        ),
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "approved",
            "reason_code": "complete_current_evidence",
            "owner_match_confirmed": True,
            "vehicle_identity_confirmed": True,
            "roadworthy_confirmed": True,
            "pilot_car_confirmed": True,
            "documents_readable_confirmed": True,
            "valid_until": "2099-01-01T00:00:00Z",
        },
    )
    assert response.status_code == status_code, response.text
    return response.json()


def test_expired_onboarding_code_can_be_reissued_after_details_approval(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="expired-code-walkthrough"
    )
    files = _seed_vehicle_files(
        db_sessionmaker, application=application, suffix="expired-code-walkthrough"
    )

    async def expire_access() -> None:
        async with db_sessionmaker() as session:
            access = await session.scalar(
                select(DriverApplicationAccessToken).where(
                    DriverApplicationAccessToken.id == UUID(token.split(".", 1)[0])
                )
            )
            assert access is not None
            access.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            await session.commit()

    asyncio.run(expire_access())
    expired = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    )
    assert expired.status_code == 404
    assert expired.json()["error"]["code"] == "ONBOARDING_ACCESS_INVALID"
    renewed = db_client.post(
        "/api/v1/auth/driver-onboarding-access/request", json={"email": application.email}
    )
    assert renewed.status_code == 202

    async def latest_access() -> str:
        async with db_sessionmaker() as session:
            access = await session.scalar(
                select(DriverApplicationAccessToken)
                .where(
                    DriverApplicationAccessToken.application_id == application.id,
                    DriverApplicationAccessToken.id != UUID(token.split(".", 1)[0]),
                    DriverApplicationAccessToken.invalidated_at.is_(None),
                )
                .order_by(DriverApplicationAccessToken.created_at.desc())
                .limit(1)
            )
            assert access is not None
            return synthetic_driver_application_access_token(
                access, settings, synthetic_test_authority=True
            )

    new_token = asyncio.run(latest_access())
    assert new_token != token
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(new_token, files)
    )
    assert submitted.status_code == 201, submitted.text
    approved = _approve_vehicle(
        db_client,
        db_sessionmaker,
        application=application,
        admin=admin,
        submitted=submitted.json(),
        files=files,
    )
    assert approved["status"] == "approved"
    assert (
        db_client.post(
            "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(new_token, files)
        ).json()["error"]["code"]
        == "ONBOARDING_ACCESS_INVALID"
    )


def test_complete_approval_terminalizes_application_and_revokes_access(
    db_client, db_sessionmaker, settings, review_reference_uuid
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="terminal-approval"
    )
    files = _seed_vehicle_files(
        db_sessionmaker,
        application=application,
        suffix="terminal-approval",
    )
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(token, files),
    )
    assert submitted.status_code == 201

    async def access_count() -> int:
        async with db_sessionmaker() as session:
            return int(
                await session.scalar(
                    select(func.count(DriverApplicationAccessToken.id)).where(
                        DriverApplicationAccessToken.application_id == application.id
                    )
                )
                or 0
            )

    before_access_count = asyncio.run(access_count())
    _approve_vehicle(
        db_client,
        db_sessionmaker,
        application=application,
        admin=admin,
        submitted=submitted.json(),
        files=files,
    )
    duplicate = db_client.post(
        "/api/v1/auth/register-driver",
        json={
            "service_city": "Abuja",
            "email": application.email,
            "full_name": "Generic Duplicate",
        },
    )
    invalid_mutation = db_client.post(
        f"/api/v1/auth/driver-onboarding/files/{uuid4()}/status",
        json={"application_access_token": token},
    )
    queue = db_client.get(
        "/api/v1/admin/driver-applications",
        headers=auth_headers(db_client, admin.email, PASSWORD),
    )

    async def terminal_evidence() -> tuple[str, int, int]:
        async with db_sessionmaker() as session:
            refreshed = await session.get(DriverApplication, application.id)
            assert refreshed is not None
            accesses = int(
                await session.scalar(
                    select(func.count(DriverApplicationAccessToken.id)).where(
                        DriverApplicationAccessToken.application_id == application.id
                    )
                )
                or 0
            )
            audits = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "admin.driver_application.approved",
                        AuditEvent.entity_id == str(application.id),
                    )
                )
                or 0
            )
            return refreshed.status, accesses, audits

    application_status, final_access_count, terminal_audits = asyncio.run(terminal_evidence())
    assert application_status == "approved"
    assert duplicate.status_code == 202
    assert final_access_count == before_access_count
    assert invalid_mutation.status_code == 404
    assert invalid_mutation.json()["error"]["code"] == "ONBOARDING_ACCESS_INVALID"
    assert queue.json()["total"] == 0
    assert terminal_audits == 1


def test_only_cars_from_2010_are_submitted_and_approved(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="car-year"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="car-year")
    path = "/api/v1/auth/driver-onboarding/vehicle"
    yearless = _vehicle_payload(token, files)
    del yearless["year"]
    for payload in (
        yearless,
        _vehicle_payload(token, files, year=None),
        _vehicle_payload(token, files, year=2009),
        _vehicle_payload(token, files, year=2100),
    ):
        refused = db_client.post(path, json=payload)
        assert refused.status_code == 422, refused.text
        assert refused.json()["error"]["code"] == "VALIDATION_ERROR"
    submitted = db_client.post(
        path, json=_vehicle_payload(token, files, year=2010, make=None, model=None, color=None)
    )
    assert submitted.status_code == 201, submitted.text
    vehicle_id = UUID(submitted.json()["vehicle_id"])
    submission_id = UUID(submitted.json()["submission_id"])

    async def record_year(year: int | None) -> None:
        async with db_sessionmaker() as session:
            vehicle = await session.get(Vehicle, vehicle_id)
            submission = await session.get(VehicleEvidenceSubmission, submission_id)
            assert vehicle is not None and submission is not None
            vehicle.year = submission.year_snapshot = year
            await session.commit()

    def approve(status_code: int):
        return _approve_vehicle(
            db_client,
            db_sessionmaker,
            application=application,
            admin=admin,
            submitted=submitted.json(),
            files=files,
            status_code=status_code,
        )

    # A car recorded before the rule: the old or missing year is refused at approval.
    for recorded in (2009, None):
        asyncio.run(record_year(recorded))
        error = approve(409)["error"]
        assert error["code"] == "VEHICLE_YEAR_NOT_ACCEPTED"
        assert error["message"] == "Cardvert accepts cars from 2010 or newer."
    asyncio.run(record_year(2010))
    assert approve(200)["status"] == "approved"


def test_vehicle_approval_denies_cross_owner_and_self_approval(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="owner-a"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="owner-a")
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    )
    assert submitted.status_code == 201

    other_token, other_application, _ = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="owner-b"
    )
    other_files = _seed_vehicle_files(
        db_sessionmaker, application=other_application, suffix="owner-b"
    )
    cross_owner = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(
            other_token,
            other_files,
            vehicle_id=submitted.json()["vehicle_id"],
        ),
    )
    assert cross_owner.status_code == 404
    assert cross_owner.json()["error"]["code"] == "VEHICLE_NOT_FOUND"

    duplicate_plate = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(other_token, other_files),
    )
    assert duplicate_plate.status_code == 409
    assert duplicate_plate.json()["error"] == {
        "code": "DUPLICATE_VEHICLE_PLATE",
        "message": "A vehicle with this normalized plate already exists in this country",
        "details": {},
        "request_id": duplicate_plate.headers["x-request-id"],
    }

    driver = create_test_user(
        db_sessionmaker,
        email="vehicle-self-approver@example.com",
        role=UserRole.DRIVER,
    )
    self_approval = db_client.post(
        _decision_path(
            application.driver_profile_id,
            submitted.json()["vehicle_id"],
            submitted.json()["submission_id"],
        ),
        headers=auth_headers(db_client, driver.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "rejected",
            "reason_code": "owner_mismatch",
        },
    )
    assert self_approval.status_code == 403
    assert self_approval.json()["error"]["code"] == "FORBIDDEN_ROLE"
    assert admin.id is not None


def test_vehicle_approval_fails_closed_for_unsafe_and_unread_evidence(
    db_client, db_sessionmaker, settings, review_reference_uuid
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="unsafe"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="unsafe")

    async def mark_pending() -> None:
        async with db_sessionmaker() as session:
            stored = await session.get(StoredFile, files["insurance"])
            assert stored is not None
            stored.scan_status = FileScanStatus.PENDING.value
            await session.commit()

    asyncio.run(mark_pending())
    unsafe = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    )
    assert unsafe.status_code == 409
    assert unsafe.json()["error"]["code"] == "KYC_DOCUMENT_NOT_CLEARED"

    async def mark_clean() -> None:
        async with db_sessionmaker() as session:
            stored = await session.get(StoredFile, files["insurance"])
            assert stored is not None
            stored.scan_status = FileScanStatus.CLEAN.value
            await session.commit()

    asyncio.run(mark_clean())
    payload = _vehicle_payload(token, files)
    submitted = db_client.post("/api/v1/auth/driver-onboarding/vehicle", json=payload)
    assert submitted.status_code == 201
    unread = db_client.post(
        _decision_path(
            application.driver_profile_id,
            submitted.json()["vehicle_id"],
            submitted.json()["submission_id"],
        ),
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "approved",
            "reason_code": "complete_current_evidence",
            "owner_match_confirmed": True,
            "vehicle_identity_confirmed": True,
            "roadworthy_confirmed": True,
            "pilot_car_confirmed": True,
            "documents_readable_confirmed": True,
            "valid_until": "2099-01-01T00:00:00Z",
        },
    )
    assert unread.status_code == 409
    assert unread.json()["error"]["code"] == "VEHICLE_REVIEW_EVIDENCE_INCOMPLETE"


def test_vehicle_approval_rejects_reads_with_wrong_entity_type(
    db_client, db_sessionmaker, settings, review_reference_uuid
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="wrong-entity-type"
    )
    files = _seed_vehicle_files(
        db_sessionmaker, application=application, suffix="wrong-entity-type"
    )
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    )
    assert submitted.status_code == 201
    _review_files(
        db_client,
        db_sessionmaker,
        admin=admin,
        submission_id=submitted.json()["submission_id"],
        files=files,
    )

    async def corrupt_entity_types() -> None:
        async with db_sessionmaker() as session:
            events = list(
                (
                    await session.scalars(
                        select(AuditEvent).where(
                            AuditEvent.actor_user_id == admin.id,
                            AuditEvent.action == "stored_file.read",
                        )
                    )
                ).all()
            )
            assert events
            for event in events:
                event.entity_type = "wrong_evidence_entity"
            await session.commit()

    asyncio.run(corrupt_entity_types())
    response = db_client.post(
        _decision_path(
            application.driver_profile_id,
            submitted.json()["vehicle_id"],
            submitted.json()["submission_id"],
        ),
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "approved",
            "reason_code": "complete_current_evidence",
            "owner_match_confirmed": True,
            "vehicle_identity_confirmed": True,
            "roadworthy_confirmed": True,
            "pilot_car_confirmed": True,
            "documents_readable_confirmed": True,
            "valid_until": "2099-01-01T00:00:00Z",
        },
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "VEHICLE_REVIEW_EVIDENCE_INCOMPLETE"


def test_missing_vehicle_object_cannot_create_qualifying_read_or_approval(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="missing-object"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="missing-object")
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    storage = db_client.app.dependency_overrides[get_storage_provider]()
    missing_file_id = files["insurance"]

    async def seed_available_objects() -> None:
        async with db_sessionmaker() as session:
            for file_id in files.values():
                stored_file = await session.get(StoredFile, file_id)
                assert stored_file is not None
                if file_id != missing_file_id:
                    storage.objects[stored_file.storage_key] = ObjectMetadata(
                        object_key=stored_file.storage_key,
                        size_bytes=stored_file.size_bytes,
                        content_type=stored_file.actual_content_type or stored_file.content_type,
                        checksum_sha256=stored_file.checksum_sha256,
                    )

    asyncio.run(seed_available_objects())
    headers = auth_headers(db_client, admin.email, PASSWORD)
    for file_id in files.values():
        response = db_client.post(
            f"/api/v1/admin/files/{file_id}/download",
            headers=headers,
            json={
                "purpose": "kyc_review",
                "reason": f"vehicle_approval:{submitted['submission_id']}",
            },
        )
        if file_id == missing_file_id:
            assert response.status_code == 409
            assert response.json()["error"]["code"] == "STORED_FILE_OBJECT_MISSING"
        else:
            assert response.status_code == 200

    approval = db_client.post(
        _decision_path(
            application.driver_profile_id, submitted["vehicle_id"], submitted["submission_id"]
        ),
        headers=headers,
        json={
            "client_request_id": str(uuid4()),
            "decision": "approved",
            "reason_code": "complete_current_evidence",
            "owner_match_confirmed": True,
            "vehicle_identity_confirmed": True,
            "roadworthy_confirmed": True,
            "pilot_car_confirmed": True,
            "documents_readable_confirmed": True,
            "valid_until": "2099-01-01T00:00:00Z",
        },
    )
    assert approval.status_code == 409
    assert approval.json()["error"]["code"] == "VEHICLE_REVIEW_EVIDENCE_INCOMPLETE"

    async def assert_missing_read_not_audited() -> None:
        async with db_sessionmaker() as session:
            missing_reads = await session.scalar(
                select(func.count(AuditEvent.id)).where(
                    AuditEvent.action == "stored_file.read",
                    AuditEvent.entity_id == str(missing_file_id),
                )
            )
            assert missing_reads == 0

    asyncio.run(assert_missing_read_not_audited())


def test_terminal_application_blocks_material_vehicle_revision_without_rewriting_history(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="revision"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="revision")
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    _approve_vehicle(
        db_client,
        db_sessionmaker,
        application=application,
        admin=admin,
        submitted=submitted,
        files=files,
    )
    revised = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(
            token,
            files,
            vehicle_id=submitted["vehicle_id"],
            plate_number="XYZ-999-ZZ",
        ),
    )
    assert revised.status_code == 404, revised.text
    assert revised.json()["error"]["code"] == "ONBOARDING_ACCESS_INVALID"

    async def inspect() -> tuple[list[str], int, str, str]:
        async with db_sessionmaker() as session:
            statuses = list(
                (
                    await session.scalars(
                        select(VehicleEvidenceSubmission.status).order_by(
                            VehicleEvidenceSubmission.version
                        )
                    )
                ).all()
            )
            decisions = int(
                await session.scalar(select(func.count(VehicleEvidenceReviewDecision.id))) or 0
            )
            profile = await session.get(DriverProfile, application.driver_profile_id)
            vehicle = await session.get(Vehicle, UUID(submitted["vehicle_id"]))
            assert profile is not None and vehicle is not None
            return statuses, decisions, profile.onboarding_status, vehicle.status

    assert asyncio.run(inspect()) == (["approved"], 1, "active", "active")


def test_rejected_vehicle_can_resubmit_as_a_new_immutable_revision(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="resubmit"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="resubmit")
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    rejected = db_client.post(
        _decision_path(
            application.driver_profile_id, submitted["vehicle_id"], submitted["submission_id"]
        ),
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "rejected",
            "reason_code": "not_roadworthy",
        },
    )
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"
    headers = auth_headers(db_client, admin.email, PASSWORD)
    assert (
        db_client.get("/api/v1/admin/vehicles?status=pending", headers=headers).json()["total"] == 0
    )
    assert (
        db_client.get("/api/v1/admin/badge-summary", headers=headers).json()["source_counts"][
            "cars"
        ]
        == 0
    )
    token = _current_access_token(db_sessionmaker, settings, application)
    resubmitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(
            token,
            files,
            vehicle_id=submitted["vehicle_id"],
            color="Silver",
        ),
    )
    assert resubmitted.status_code == 201
    assert (resubmitted.json()["version"], resubmitted.json()["status"]) == (
        2,
        "pending_review",
    )

    async def statuses() -> list[str]:
        async with db_sessionmaker() as session:
            return list(
                (
                    await session.scalars(
                        select(VehicleEvidenceSubmission.status).order_by(
                            VehicleEvidenceSubmission.version
                        )
                    )
                ).all()
            )

    assert asyncio.run(statuses()) == ["rejected", "pending_review"]
    queue = db_client.get("/api/v1/admin/vehicles?status=pending", headers=headers).json()
    assert [row["id"] for row in queue["items"]] == [submitted["vehicle_id"]]
    assert (
        db_client.get("/api/v1/admin/badge-summary", headers=headers).json()["source_counts"][
            "cars"
        ]
        == 1
    )


def test_applicant_car_list_shows_only_their_own_cars_by_plate(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, _ = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="list-owner"
    )
    other_token, other_application, _ = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="list-other"
    )
    empty = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicles", json={"application_access_token": token}
    )
    assert empty.status_code == 200
    assert empty.json() == {"items": []}

    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="list-owner")
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    other_files = _seed_vehicle_files(
        db_sessionmaker, application=other_application, suffix="list-other"
    )
    db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(other_token, other_files, plate_number="XYZ-987-AB"),
    )

    listed = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicles", json={"application_access_token": token}
    )
    assert listed.status_code == 200
    assert listed.json() == {
        "items": [
            {
                "vehicle_id": submitted["vehicle_id"],
                "plate_number": "ABC-123-XY",
                "status": "pending_review",
            }
        ]
    }

    invalid = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicles",
        json={"application_access_token": "not-a-real-capability"},
    )
    invalid_file_probe = db_client.post(
        f"/api/v1/auth/driver-onboarding/files/{uuid4()}/status",
        json={"application_access_token": "not-a-real-capability"},
    )
    assert invalid.status_code == invalid_file_probe.status_code == 404
    assert invalid.json()["error"]["code"] == invalid_file_probe.json()["error"]["code"]
    assert "XYZ" not in invalid.text and "ABC" not in invalid.text


def test_staff_car_view_prefers_a_car_awaiting_review(db_client, db_sessionmaker, settings) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="two-cars"
    )
    first_files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="car-one")
    first = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, first_files)
    ).json()
    second_files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="car-two")
    second = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(token, second_files, plate_number="LND-222-ZZ"),
    ).json()
    # The second car is decided last, so it is the most recently changed car.
    rejected = db_client.post(
        _decision_path(
            application.driver_profile_id, second["vehicle_id"], second["submission_id"]
        ),
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "rejected",
            "reason_code": "not_roadworthy",
        },
    )
    assert rejected.status_code == 200

    async def staff_view():
        async with db_sessionmaker() as session:
            loaded = await session.get(DriverApplication, application.id)
            return await vehicle_onboarding_service.application_vehicle_view(
                session, application=loaded
            )

    view = asyncio.run(staff_view())
    assert str(view.vehicle.id) == first["vehicle_id"]
    assert view.submission.status == "pending_review"


def test_vehicle_eligibility_opens_and_expiry_closes_assignment_and_trip(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="eligibility"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="eligibility")
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    headers = auth_headers(db_client, admin.email, PASSWORD)

    def pending_cars():
        return db_client.get(
            "/api/v1/admin/vehicles", headers=headers, params={"status": "pending"}
        ).json()

    assert pending_cars()["total"] == 1
    generic = db_client.patch(
        f"/api/v1/admin/vehicles/{submitted['vehicle_id']}",
        headers=headers,
        json={"status": "active"},
    )
    assert (
        generic.status_code == 409
        and generic.json()["error"]["code"] == "VEHICLE_APPROVAL_REQUIRED"
    )
    assert (
        db_client.get("/api/v1/admin/badge-summary", headers=headers).json()["source_counts"][
            "cars"
        ]
        == 1
    )
    settings.email_provider = ""
    approved = _approve_vehicle(
        db_client,
        db_sessionmaker,
        application=application,
        admin=admin,
        submitted=submitted,
        files=files,
    )
    assert approved["status"] == "approved"
    # An active car stays as it is: "active" is a restore only for a withdrawn car.
    generic_approved = db_client.patch(
        f"/api/v1/admin/vehicles/{submitted['vehicle_id']}",
        headers=headers,
        json={"status": "active"},
    )
    assert generic_approved.status_code == 200, generic_approved.text
    assert generic_approved.json()["status"] == "active"

    advertiser = create_test_user(
        db_sessionmaker,
        email="vehicle-eligibility-advertiser@example.com",
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=advertiser.id)
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status="active",
        start_at=datetime(2020, 1, 1, tzinfo=UTC),
        end_at=datetime(2099, 1, 1, tzinfo=UTC),
    )
    assignment = create_test_campaign_assignment(
        db_sessionmaker,
        campaign_id=campaign.id,
        driver_profile_id=application.driver_profile_id,
        vehicle_id=UUID(submitted["vehicle_id"]),
        assigned_by_user_id=admin.id,
        assignment_status="active",
        activated_at=datetime.now(UTC),
    )
    create_test_frozen_payout_binding(
        db_sessionmaker, campaign=campaign, assignment=assignment, admin=admin
    )
    expired = db_client.post(
        _decision_path(
            application.driver_profile_id,
            submitted["vehicle_id"],
            submitted["submission_id"],
        ),
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "expired",
            "reason_code": "expired_evidence",
        },
    )
    assert expired.status_code == 200
    assert expired.json()["status"] == "expired"
    assert pending_cars()["total"] == 0
    assert pending_cars()["items"] == []
    assert (
        db_client.get("/api/v1/admin/badge-summary", headers=headers).json()["source_counts"][
            "cars"
        ]
        == 0
    )

    async def start() -> None:
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as raised:
                await start_driver_trip(
                    session,
                    user_id=application.user_id,
                    payload=TripStartRequest(
                        assignment_id=assignment.id,
                        evidence_protocol_version=2,
                        metadata={},
                    ),
                    settings=settings,
                )
            # D221: the driver stays Active; the car that lapsed is refused.
            assert raised.value.code == "VEHICLE_NOT_ACTIVE"

    asyncio.run(start())


def _approved_car(client, sessionmaker, settings, *, suffix: str, **vehicle):
    """An approved applicant whose one car is approved: driver and car active."""
    token, application, admin = _approved_applicant(client, sessionmaker, settings, suffix=suffix)
    files = _seed_vehicle_files(sessionmaker, application=application, suffix=suffix)
    submitted = client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files, **vehicle)
    ).json()
    settings.email_provider = ""
    _approve_vehicle(
        client,
        sessionmaker,
        application=application,
        admin=admin,
        submitted=submitted,
        files=files,
    )
    return application, admin, UUID(submitted["vehicle_id"])


def _car_and_driver_status(sessionmaker, vehicle_id: UUID) -> tuple[str, str]:
    async def read() -> tuple[str, str]:
        async with sessionmaker() as session:
            vehicle = await session.get(Vehicle, vehicle_id)
            profile = await session.get(DriverProfile, vehicle.driver_profile_id)
            return vehicle.status, profile.onboarding_status

    return asyncio.run(read())


def _lapse_car_approval(sessionmaker, vehicle_id: UUID) -> None:
    """The approval's end date passes; the expiry sweep has not run yet."""

    async def lapse() -> None:
        async with sessionmaker() as session:
            decision = await session.scalar(
                select(VehicleEvidenceReviewDecision)
                .join(
                    VehicleEvidenceSubmission,
                    VehicleEvidenceSubmission.id == VehicleEvidenceReviewDecision.submission_id,
                )
                .where(VehicleEvidenceSubmission.vehicle_id == vehicle_id)
            )
            decision.valid_until = datetime.now(UTC) - timedelta(minutes=1)
            await session.commit()

    asyncio.run(lapse())


@pytest.mark.parametrize("withdrawn", ["suspended", "inactive"])
def test_staff_restore_a_suspended_or_retired_car_by_the_eligibility_rule(
    db_client, db_sessionmaker, settings, withdrawn
) -> None:
    """REQ-392 (D219): Restore returns the car to Active when its documents are
    currently approved, otherwise to Waiting for documents."""
    application, admin, vehicle_id = _approved_car(
        db_client, db_sessionmaker, settings, suffix=f"restore-{withdrawn}"
    )
    headers = auth_headers(db_client, admin.email, PASSWORD)
    path = f"/api/v1/admin/vehicles/{vehicle_id}"
    assert _car_and_driver_status(db_sessionmaker, vehicle_id) == ("active", "active")

    withdrawn_response = db_client.patch(path, headers=headers, json={"status": withdrawn})
    assert withdrawn_response.status_code == 200, withdrawn_response.text
    restored = db_client.patch(path, headers=headers, json={"status": "active"})
    assert restored.status_code == 200, restored.text
    assert restored.json()["status"] == "active"
    assert _car_and_driver_status(db_sessionmaker, vehicle_id) == ("active", "active")

    # The approval ends while the car is withdrawn, before the expiry sweep runs:
    # the restore reads the database clock and the car waits for documents.
    assert db_client.patch(path, headers=headers, json={"status": withdrawn}).status_code == 200

    _lapse_car_approval(db_sessionmaker, vehicle_id)
    waiting = db_client.patch(path, headers=headers, json={"status": "active"})
    assert waiting.status_code == 200, waiting.text
    assert waiting.json()["status"] == "pending"
    # D221: the driver stays Active; only the car waits for documents.
    assert _car_and_driver_status(db_sessionmaker, vehicle_id) == ("pending", "active")
    # A car that is waiting becomes active only through document review.
    refused = db_client.patch(path, headers=headers, json={"status": "active"})
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "VEHICLE_APPROVAL_REQUIRED"


def test_postgres_car_restore_cannot_overwrite_a_concurrent_driver_suspension(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    """REQ-392 (D219): the restore reads the car and driver only under the
    eligibility lock, so a driver suspension committed while it waited stands.
    The car's approval has lapsed, so a restore acting on the driver as read
    before the lock would write Waiting over the suspension."""
    from app.schemas.drivers import DriverProfileAdminUpdate
    from app.schemas.vehicles import VehicleUpdate
    from app.services.drivers import update_driver_profile
    from app.services.vehicles import update_vehicle

    application, admin, vehicle_id = _approved_car(
        postgis_db_client, postgis_db_sessionmaker, settings, suffix="restore-race"
    )
    headers = auth_headers(postgis_db_client, admin.email, PASSWORD)
    suspended = postgis_db_client.patch(
        f"/api/v1/admin/vehicles/{vehicle_id}", headers=headers, json={"status": "suspended"}
    )
    assert suspended.status_code == 200
    _lapse_car_approval(postgis_db_sessionmaker, vehicle_id)

    async def scenario() -> None:
        async with postgis_db_sessionmaker() as suspending:
            await update_driver_profile(
                suspending,
                application.driver_profile_id,
                DriverProfileAdminUpdate(onboarding_status="suspended"),
                actor_user_id=admin.id,
            )

            async def restore() -> str:
                async with postgis_db_sessionmaker() as session:
                    vehicle, _, _, _ = await update_vehicle(
                        session,
                        vehicle_id,
                        VehicleUpdate(status="active"),
                        actor_user_id=admin.id,
                        settings=settings,
                    )
                    await session.commit()
                    return vehicle.status

            contender = asyncio.create_task(restore())
            await asyncio.sleep(0.3)
            assert not contender.done()
            await suspending.commit()
            assert await asyncio.wait_for(contender, timeout=10) == "pending"

    asyncio.run(scenario())
    assert _car_and_driver_status(postgis_db_sessionmaker, vehicle_id) == (
        "pending",
        "suspended",
    )


def test_postgres_restore_completing_an_application_locks_logins_first_and_sends_setup(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    """REQ-392 (D219): a restore that gives a pending application its last
    approval approves it and sends the setup link (email on). It locks the staff
    and applicant logins before the application, as a document review does, so
    a review holding the applicant's login never deadlocks with it."""
    from sqlalchemy import text

    from app.models.driver_application import DriverAccountSetupToken
    from app.models.notification import Notification
    from app.schemas.vehicles import VehicleUpdate
    from app.services.users import _lock_users
    from app.services.vehicles import update_vehicle

    client, maker = postgis_db_client, postgis_db_sessionmaker
    token, application, admin = _approved_applicant(client, maker, settings, suffix="restore-app")
    files = _seed_vehicle_files(maker, application=application, suffix="restore-app")
    submitted = client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    vehicle_id = UUID(submitted["vehicle_id"])

    async def set_person_status(value: str) -> None:
        async with maker() as session:
            person = await session.scalar(
                select(DriverKycSubmission)
                .where(DriverKycSubmission.driver_profile_id == application.driver_profile_id)
                .order_by(DriverKycSubmission.version.desc())
            )
            person.status = value
            await session.commit()

    # The person's approval lapses before the car is approved, so the car's
    # approval leaves the application pending; staff then suspend the car, and
    # the person is approved again. (Stands in for expiry and a renewal review.)
    asyncio.run(set_person_status("expired"))
    _approve_vehicle(
        client, maker, application=application, admin=admin, submitted=submitted, files=files
    )
    headers = auth_headers(client, admin.email, PASSWORD)
    suspended = client.patch(
        f"/api/v1/admin/vehicles/{vehicle_id}", headers=headers, json={"status": "suspended"}
    )
    assert suspended.status_code == 200, suspended.text
    asyncio.run(set_person_status("approved"))

    async def state() -> tuple[str, str, int, int]:
        async with maker() as session:
            loaded = await session.get(DriverApplication, application.id)
            user = await session.get(User, application.user_id)
            tokens = await session.scalar(
                select(func.count(DriverAccountSetupToken.id)).where(
                    DriverAccountSetupToken.application_id == application.id
                )
            )
            notices = await session.scalar(
                select(func.count(Notification.id)).where(
                    Notification.recipient_user_id == application.user_id,
                    Notification.type_key == "driver_account_setup_requested",
                )
            )
            return loaded.status, user.status, int(tokens or 0), int(notices or 0)

    assert asyncio.run(state()) == ("pending", "invited", 0, 0)

    async def scenario() -> None:
        async with maker() as review:
            # A document review holds the applicant's login, then wants the application.
            await _lock_users(review, {application.user_id})

            async def restore() -> str:
                async with maker() as session:
                    await session.execute(text("SET LOCAL lock_timeout = '5s'"))
                    vehicle, _, _, _ = await update_vehicle(
                        session,
                        vehicle_id,
                        VehicleUpdate(status="active"),
                        actor_user_id=admin.id,
                        settings=settings,
                    )
                    await session.commit()
                    return vehicle.status

            contender = asyncio.create_task(restore())
            await asyncio.sleep(0.3)
            assert not contender.done()
            # The restore must not already hold the application.
            await review.execute(
                select(DriverApplication.id)
                .where(DriverApplication.id == application.id)
                .with_for_update(nowait=True)
            )
            await review.commit()
            assert await asyncio.wait_for(contender, timeout=10) == "active"

    asyncio.run(scenario())
    assert asyncio.run(state()) == ("approved", "invited", 1, 1)


def test_vehicle_submission_and_decision_exact_retries_converge_changed_retries_conflict(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="retries"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="retries")
    request_id = str(uuid4())
    payload = _vehicle_payload(token, files, client_request_id=request_id)
    first = db_client.post("/api/v1/auth/driver-onboarding/vehicle", json=payload)
    exact = db_client.post("/api/v1/auth/driver-onboarding/vehicle", json=payload)
    assert first.status_code == exact.status_code == 201
    assert first.json()["submission_id"] == exact.json()["submission_id"]
    changed = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json={**payload, "color": "Black"},
    )
    assert changed.status_code == 409
    assert changed.json()["error"]["code"] == "VEHICLE_SUBMISSION_RETRY_CONFLICT"

    submitted = first.json()
    _review_files(
        db_client,
        db_sessionmaker,
        admin=admin,
        submission_id=submitted["submission_id"],
        files=files,
    )
    decision_request_id = str(uuid4())
    decision = {
        "client_request_id": decision_request_id,
        "decision": "approved",
        "reason_code": "complete_current_evidence",
        "owner_match_confirmed": True,
        "vehicle_identity_confirmed": True,
        "roadworthy_confirmed": True,
        "pilot_car_confirmed": True,
        "documents_readable_confirmed": True,
        "valid_until": "2099-01-01T00:00:00Z",
    }
    path = _decision_path(
        application.driver_profile_id, submitted["vehicle_id"], submitted["submission_id"]
    )
    headers = auth_headers(db_client, admin.email, PASSWORD)
    # D11: an end date without a timezone is refused, not a server error.
    naive = db_client.post(
        path,
        headers=headers,
        json={**decision, "client_request_id": str(uuid4()), "valid_until": "2099-01-01T00:00:00"},
    )
    assert naive.status_code == 422, naive.text
    assert naive.json()["error"]["code"] == "VALIDATION_ERROR"
    approved = db_client.post(path, headers=headers, json=decision)
    replay = db_client.post(path, headers=headers, json=decision)
    assert approved.status_code == replay.status_code == 200
    conflict = db_client.post(
        path,
        headers=headers,
        json={**decision, "valid_until": "2098-01-01T00:00:00Z"},
    )
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "VEHICLE_DECISION_RETRY_CONFLICT"


def test_vehicle_review_valid_until_needs_a_timezone() -> None:
    decision = {
        "client_request_id": uuid4(),
        "decision": "approved",
        "reason_code": "complete_current_evidence",
    }
    with pytest.raises(ValidationError):
        VehicleReviewDecisionCreate(**decision, valid_until=datetime(2099, 1, 1))
    lagos = datetime.fromisoformat("2099-01-01T01:00:00+01:00")
    assert VehicleReviewDecisionCreate(**decision, valid_until=lagos).valid_until == datetime(
        2099, 1, 1, tzinfo=UTC
    )


@pytest.mark.parametrize("run_worker", [False, True])
def test_vehicle_expiry_worker_appends_history_and_closes_eligibility(
    db_client, db_sessionmaker, settings, run_worker
) -> None:
    token, application, admin = _approved_applicant(
        db_client, db_sessionmaker, settings, suffix="expiry-worker"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="expiry-worker")
    submitted = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    _review_files(
        db_client,
        db_sessionmaker,
        admin=admin,
        submission_id=submitted["submission_id"],
        files=files,
    )
    expires = datetime.now(UTC) + timedelta(seconds=2)
    response = db_client.post(
        _decision_path(
            application.driver_profile_id, submitted["vehicle_id"], submitted["submission_id"]
        ),
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "approved",
            "reason_code": "complete_current_evidence",
            "owner_match_confirmed": True,
            "vehicle_identity_confirmed": True,
            "roadworthy_confirmed": True,
            "pilot_car_confirmed": True,
            "documents_readable_confirmed": True,
            "valid_until": expires.isoformat(),
        },
    )
    assert response.status_code == 200

    async def sweep_and_inspect() -> tuple[dict[str, int | float], list[str], str, str, list]:
        await asyncio.sleep(2.1)
        result = (
            await sweep_vehicle_approval_expiries({"sessionmaker": db_sessionmaker})
            if run_worker
            else {"expired": 0}
        )
        async with db_sessionmaker() as session:
            decisions = list(
                (
                    await session.scalars(
                        select(VehicleEvidenceReviewDecision.decision).order_by(
                            VehicleEvidenceReviewDecision.sequence
                        )
                    )
                ).all()
            )
            profile = await session.get(DriverProfile, application.driver_profile_id)
            vehicle = await session.get(Vehicle, UUID(submitted["vehicle_id"]))
            assert profile is not None and vehicle is not None
            latest = await session.scalar(
                select(VehicleEvidenceReviewDecision)
                .where(
                    VehicleEvidenceReviewDecision.submission_id == UUID(submitted["submission_id"])
                )
                .order_by(VehicleEvidenceReviewDecision.sequence.desc())
            )
            if run_worker:
                assert latest.valid_until.replace(tzinfo=UTC) == expires
                assert latest.document_reviews == {kind: {"status": "accepted"} for kind in files}
            blocks = await driver_work_blocks(session, driver_profile_id=profile.id)
            return result, decisions, profile.onboarding_status, vehicle.status, blocks

    result, decisions, profile_status, vehicle_status, blocks = asyncio.run(sweep_and_inspect())
    assert result["expired"] == int(run_worker)
    assert decisions == (["approved", "expired"] if run_worker else ["approved"])
    # D221: the driver stays Active; eligibility closes on the car's approval end,
    # with or without the sweep.
    assert blocks == ["car_approval_expired"]
    if run_worker:
        assert (profile_status, vehicle_status) == ("active", "pending")

    async def driver_email():
        from app.core.security import hash_password

        async with db_sessionmaker() as session:
            profile = await session.get(DriverProfile, application.driver_profile_id)
            user = await session.get(User, profile.user_id)
            # This applicant fixture has no account access until setup is completed.
            user.status = "active"
            user.must_change_password = False
            user.password_hash = hash_password(PASSWORD)
            await session.commit()
            return user.email

    driver_headers = auth_headers(db_client, asyncio.run(driver_email()), PASSWORD)
    read = db_client.get("/api/v1/driver/documents", headers=driver_headers)
    assert read.status_code == 200, read.text
    status = read.json()["vehicles"][0]
    assert status["status"] == "expired"
    assert all(item["status"] == "accepted" for item in status["documents"].values())
    renewal = db_client.post(
        f"/api/v1/driver/vehicles/{submitted['vehicle_id']}/evidence-submissions",
        headers=driver_headers,
        json={
            "client_request_id": str(uuid4()),
            "expected_submission_id": submitted["submission_id"],
        },
    )
    assert renewal.status_code == 201, renewal.text
    assert renewal.json()["document_file_ids"] == {
        kind: str(value) for kind, value in files.items()
    }


def test_postgres_concurrent_identical_vehicle_decisions_converge_after_lock(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        postgis_db_client, postgis_db_sessionmaker, settings, suffix="pg-decision-retry"
    )
    files = _seed_vehicle_files(
        postgis_db_sessionmaker, application=application, suffix="pg-decision-retry"
    )
    submitted = postgis_db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    _review_files(
        postgis_db_client,
        postgis_db_sessionmaker,
        admin=admin,
        submission_id=submitted["submission_id"],
        files=files,
    )
    request_id = uuid4()
    second_admin = create_test_user(
        postgis_db_sessionmaker,
        email="vehicle-pg-decision-retry-admin-2@example.com",
        password=PASSWORD,
    )
    _review_files(
        postgis_db_client,
        postgis_db_sessionmaker,
        admin=second_admin,
        submission_id=submitted["submission_id"],
        files=files,
    )
    payload = VehicleReviewDecisionCreate.model_validate(
        {
            "client_request_id": str(request_id),
            "decision": "approved",
            "reason_code": "complete_current_evidence",
            "owner_match_confirmed": True,
            "vehicle_identity_confirmed": True,
            "roadworthy_confirmed": True,
            "pilot_car_confirmed": True,
            "documents_readable_confirmed": True,
            "valid_until": "2099-01-01T00:00:00Z",
        }
    )

    async def exercise() -> tuple[list[UUID], int]:
        # Start both independent commands together. Synchronizing an internal
        # retry read after the shared User lock would manufacture a deadlock.
        barrier = asyncio.Barrier(2)

        async def decide(actor_user_id: UUID) -> UUID:
            async with postgis_db_sessionmaker() as session:
                await barrier.wait()
                view = await review_application_vehicle(
                    session,
                    settings=settings,
                    application_id=application.id,
                    vehicle_id=UUID(submitted["vehicle_id"]),
                    submission_id=UUID(submitted["submission_id"]),
                    actor_user_id=actor_user_id,
                    payload=payload,
                )
                await session.commit()
                assert view.decision is not None
                return view.decision.id

        decision_ids = await asyncio.wait_for(
            asyncio.gather(decide(admin.id), decide(second_admin.id)), timeout=10
        )
        async with postgis_db_sessionmaker() as session:
            decision_count = int(
                await session.scalar(
                    select(func.count(VehicleEvidenceReviewDecision.id)).where(
                        VehicleEvidenceReviewDecision.submission_id
                        == UUID(submitted["submission_id"])
                    )
                )
                or 0
            )
        return decision_ids, decision_count

    decision_ids, decision_count = asyncio.run(exercise())
    assert decision_ids[0] == decision_ids[1]
    assert decision_count == 1

    async def changed_retries_conflict() -> tuple[str, str]:
        changed_payload = payload.model_copy(
            update={"valid_until": datetime(2098, 1, 1, tzinfo=UTC)}
        )
        changed_key = payload.model_copy(update={"client_request_id": uuid4()})
        codes: list[str] = []
        async with postgis_db_sessionmaker() as session:
            for changed in (changed_payload, changed_key):
                with pytest.raises(AppError) as raised:
                    await review_application_vehicle(
                        session,
                        settings=settings,
                        application_id=application.id,
                        vehicle_id=UUID(submitted["vehicle_id"]),
                        submission_id=UUID(submitted["submission_id"]),
                        actor_user_id=admin.id,
                        payload=changed,
                    )
                codes.append(raised.value.code)
                await session.rollback()
        return codes[0], codes[1]

    assert asyncio.run(changed_retries_conflict()) == (
        "VEHICLE_DECISION_RETRY_CONFLICT",
        "VEHICLE_ALREADY_DECIDED",
    )


def test_postgres_concurrent_applicant_plate_conflict_preserves_outer_write(
    postgis_db_client, postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    applicants = [
        _approved_applicant(
            postgis_db_client,
            postgis_db_sessionmaker,
            settings,
            suffix=f"pg-plate-race-{index}",
        )
        for index in range(2)
    ]
    payloads = []
    for index, (token, application, _admin) in enumerate(applicants):
        files = _seed_vehicle_files(
            postgis_db_sessionmaker,
            application=application,
            suffix=f"pg-plate-race-{index}",
        )
        payloads.append(
            ApplicantVehicleSubmissionCreate.model_validate(
                _vehicle_payload(token, files, plate_number="R05-PLATE")
            )
        )

    original_precheck = vehicle_onboarding_service.ensure_unique_plate
    prechecks_complete = asyncio.Event()
    arrivals = 0

    async def synchronized_precheck(*args, **kwargs):
        nonlocal arrivals
        await original_precheck(*args, **kwargs)
        arrivals += 1
        if arrivals == 2:
            prechecks_complete.set()
        await prechecks_complete.wait()

    monkeypatch.setattr(
        vehicle_onboarding_service,
        "ensure_unique_plate",
        synchronized_precheck,
    )

    async def submit_one(index: int) -> str:
        _token, application, _admin = applicants[index]
        async with postgis_db_sessionmaker() as session:
            session.add(
                AuditEvent(
                    actor_user_id=application.user_id,
                    action="test.r05.vehicle_plate_outer_write",
                    entity_type="vehicle_conflict_probe",
                    entity_id=str(index),
                    event_metadata={},
                )
            )
            try:
                await submit_application_vehicle(
                    session,
                    payload=payloads[index],
                    settings=settings,
                )
                await session.commit()
                return "created"
            except AppError as exc:
                assert exc.status_code == 409
                await session.commit()
                return exc.code

    async def exercise() -> tuple[list[str], int, int, int]:
        outcomes = list(
            await asyncio.wait_for(
                asyncio.gather(submit_one(0), submit_one(1)),
                timeout=10,
            )
        )
        async with postgis_db_sessionmaker() as session:
            vehicles = int(
                await session.scalar(
                    select(func.count(Vehicle.id)).where(
                        Vehicle.plate_country_code == "NG",
                        Vehicle.plate_number_normalized == "R05PLATE",
                    )
                )
                or 0
            )
            submissions = int(
                await session.scalar(select(func.count(VehicleEvidenceSubmission.id))) or 0
            )
            markers = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "test.r05.vehicle_plate_outer_write"
                    )
                )
                or 0
            )
        return outcomes, vehicles, submissions, markers

    outcomes, vehicles, submissions, markers = asyncio.run(exercise())
    assert sorted(outcomes) == ["DUPLICATE_VEHICLE_PLATE", "created"]
    assert (vehicles, submissions, markers) == (1, 1, 2)


def test_postgres_nin_rewrap_and_trip_share_eligibility_before_profile_order(
    postgis_db_client, postgis_db_sessionmaker, settings, monkeypatch
) -> None:
    token, application, admin = _approved_applicant(
        postgis_db_client, postgis_db_sessionmaker, settings, suffix="pg-rewrap-trip"
    )
    files = _seed_vehicle_files(
        postgis_db_sessionmaker, application=application, suffix="pg-rewrap-trip"
    )
    submitted = postgis_db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    _approve_vehicle(
        postgis_db_client,
        postgis_db_sessionmaker,
        application=application,
        admin=admin,
        submitted=submitted,
        files=files,
    )
    advertiser = create_test_user(
        postgis_db_sessionmaker,
        email="vehicle-pg-rewrap-trip-advertiser@example.com",
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(postgis_db_sessionmaker, owner_user_id=advertiser.id)
    campaign = create_test_campaign(
        postgis_db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status="active",
        start_at=datetime(2020, 1, 1, tzinfo=UTC),
        end_at=datetime(2099, 1, 1, tzinfo=UTC),
    )
    assignment = create_test_campaign_assignment(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        driver_profile_id=application.driver_profile_id,
        vehicle_id=UUID(submitted["vehicle_id"]),
        assigned_by_user_id=admin.id,
        assignment_status="active",
        activated_at=datetime.now(UTC),
    )
    create_test_frozen_payout_binding(
        postgis_db_sessionmaker, campaign=campaign, assignment=assignment, admin=admin
    )

    async def current_kyc_id() -> UUID:
        async with postgis_db_sessionmaker() as session:
            submission = await session.scalar(
                select(DriverKycSubmission)
                .where(DriverKycSubmission.driver_profile_id == application.driver_profile_id)
                .order_by(DriverKycSubmission.version.desc())
            )
            assert submission is not None
            return submission.id

    kyc_id = asyncio.run(current_kyc_id())
    crypto = EnvelopeCryptoProvider(
        keys={1: bytes(range(32)), 2: bytes(range(32, 64))}, active_key_version=2
    )

    async def exercise() -> tuple[object, object, str, int]:
        rewrap_reached_audit = asyncio.Event()
        trip_reached_eligibility = asyncio.Event()
        rewrap_has_eligibility = False
        original_audit = kyc_service.create_audit_event
        original_trip_lock = trips_service.acquire_work_eligibility_lock
        original_rewrap_lock = getattr(kyc_service, "_acquire_work_eligibility_authority", None)

        async def rewrap_lock(session, *, driver_profile_id):
            nonlocal rewrap_has_eligibility
            assert original_rewrap_lock is not None
            await original_rewrap_lock(session, driver_profile_id=driver_profile_id)
            rewrap_has_eligibility = True

        async def audit(*args, **kwargs):
            if kwargs.get("action") == "admin.kyc.nin_rewrapped":
                assert rewrap_has_eligibility
                rewrap_reached_audit.set()
                await trip_reached_eligibility.wait()
            return await original_audit(*args, **kwargs)

        async def trip_lock(*args, **kwargs):
            trip_reached_eligibility.set()
            await original_trip_lock(*args, **kwargs)

        monkeypatch.setattr(
            kyc_service,
            "_acquire_work_eligibility_authority",
            rewrap_lock,
            raising=False,
        )
        monkeypatch.setattr(kyc_service, "create_audit_event", audit)
        monkeypatch.setattr(trips_service, "acquire_work_eligibility_lock", trip_lock)

        async def rewrap() -> str:
            async with postgis_db_sessionmaker() as session:
                try:
                    await kyc_service.rewrap_driver_nin(
                        session,
                        submission_id=kyc_id,
                        actor_user_id=admin.id,
                        crypto=crypto,
                    )
                    await session.commit()
                    return "rewrapped"
                except Exception as error:
                    await session.rollback()
                    return error

        async def start_trip() -> str:
            await rewrap_reached_audit.wait()
            async with postgis_db_sessionmaker() as session:
                try:
                    await start_driver_trip(
                        session,
                        user_id=application.user_id,
                        payload=TripStartRequest(
                            assignment_id=assignment.id,
                            evidence_protocol_version=2,
                            metadata={},
                        ),
                        settings=settings,
                    )
                    await session.commit()
                    return "started"
                except AppError as error:
                    await session.rollback()
                    return error.code
                except Exception as error:
                    await session.rollback()
                    return error

        rewrap_outcome, trip_outcome = await asyncio.wait_for(
            asyncio.gather(rewrap(), start_trip()), timeout=10
        )
        async with postgis_db_sessionmaker() as session:
            current = await session.scalar(
                select(DriverKycSubmission)
                .where(DriverKycSubmission.driver_profile_id == application.driver_profile_id)
                .order_by(DriverKycSubmission.version.desc())
            )
            profile = await session.get(DriverProfile, application.driver_profile_id)
            assert current is not None and profile is not None
            return (
                rewrap_outcome,
                trip_outcome,
                current.status,
                current.encryption_key_version,
            )

    rewrap_outcome, trip_outcome, kyc_status, key_version = asyncio.run(exercise())
    assert not isinstance(rewrap_outcome, DBAPIError)
    assert not isinstance(trip_outcome, DBAPIError)
    assert rewrap_outcome == "rewrapped"
    # Trip start cached the active profile before waiting on eligibility; its
    # current person/payee query observes the committed rewrap reset afterward.
    assert trip_outcome == "DRIVER_PERSON_PAYEE_NOT_APPROVED"
    assert (kyc_status, key_version) == ("pending_review", 2)


def test_postgres_terminal_application_fences_revision_while_expiry_serializes(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    token, application, admin = _approved_applicant(
        postgis_db_client, postgis_db_sessionmaker, settings, suffix="pg-race"
    )
    files = _seed_vehicle_files(postgis_db_sessionmaker, application=application, suffix="pg-race")
    submitted = postgis_db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle", json=_vehicle_payload(token, files)
    ).json()
    _approve_vehicle(
        postgis_db_client,
        postgis_db_sessionmaker,
        application=application,
        admin=admin,
        submitted=submitted,
        files=files,
    )
    revision_payload = ApplicantVehicleSubmissionCreate.model_validate(
        _vehicle_payload(
            token,
            files,
            vehicle_id=submitted["vehicle_id"],
            color="Silver",
        )
    )
    expiry_payload = VehicleReviewDecisionCreate.model_validate(
        {
            "client_request_id": str(uuid4()),
            "decision": "expired",
            "reason_code": "expired_evidence",
        }
    )

    async def revise() -> str:
        async with postgis_db_sessionmaker() as session:
            with pytest.raises(AppError) as exc_info:
                await submit_application_vehicle(
                    session, payload=revision_payload, settings=settings
                )
            assert exc_info.value.code == "ONBOARDING_ACCESS_INVALID"
            return "invalid"

    async def expire() -> str:
        async with postgis_db_sessionmaker() as session:
            try:
                await review_application_vehicle(
                    session,
                    settings=settings,
                    application_id=application.id,
                    vehicle_id=UUID(submitted["vehicle_id"]),
                    submission_id=UUID(submitted["submission_id"]),
                    actor_user_id=admin.id,
                    payload=expiry_payload,
                )
                await session.commit()
                return "expired"
            except AppError as error:
                await session.rollback()
                assert error.code == "VEHICLE_REVISION_STALE"
                return "stale"

    async def exercise() -> tuple[list[str], list[tuple[int, str]], str, str, list]:
        outcomes = await asyncio.gather(revise(), expire())
        async with postgis_db_sessionmaker() as session:
            revisions = list(
                (
                    await session.execute(
                        select(VehicleEvidenceSubmission.version, VehicleEvidenceSubmission.status)
                        .where(
                            VehicleEvidenceSubmission.vehicle_id == UUID(submitted["vehicle_id"])
                        )
                        .order_by(VehicleEvidenceSubmission.version)
                    )
                ).all()
            )
            profile = await session.get(DriverProfile, application.driver_profile_id)
            vehicle = await session.get(Vehicle, UUID(submitted["vehicle_id"]))
            assert profile is not None and vehicle is not None
            blocks = await driver_work_blocks(session, driver_profile_id=profile.id)
            return outcomes, revisions, profile.onboarding_status, vehicle.status, blocks

    outcomes, revisions, profile_status, vehicle_status, blocks = asyncio.run(exercise())
    assert outcomes == ["invalid", "expired"]
    assert revisions == [(1, "expired")]
    # D221: the driver stays Active and cannot work on the expired car.
    assert (profile_status, vehicle_status) == ("active", "pending")
    assert blocks == ["car_approval_expired"]
