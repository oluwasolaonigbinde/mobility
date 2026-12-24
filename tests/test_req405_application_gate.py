"""D229: staff work on a first application once its Details and its Car are both in,
and never once it is turned down. Every request below goes straight to the API, so
the screens hiding a button is never what holds the rule."""

import asyncio
from uuid import UUID, uuid4

import pytest
from conftest import auth_headers, create_test_user
from sqlalchemy import func, select
from test_driver_person_payee_onboarding import (
    PASSWORD,
    _application,
    _current_submission_id,
    _register,
    _send_car,
)
from test_driver_vehicle_approval import (
    _applicant_with_details,
    _approve_details,
    _approve_vehicle,
    _approved_car,
    _decision_path,
    _waiting_details_files,
)

from app.models.audit import AuditEvent
from app.models.kyc import (
    DriverKycReviewDecision,
    DriverKycSubmission,
    VehicleEvidenceReviewDecision,
)
from app.models.payee import (
    PayeeBankAccount,
    PayeeBankAccountPayoutVerification,
    PayeeBankAccountVersion,
)

REFUSAL = {
    "code": "APPLICATION_INCOMPLETE",
    "message": "The driver has not finished applying yet.",
}


def _bank(maker, application) -> tuple[UUID, UUID]:
    """The payee and the bank account version of the Details now current."""

    async def read():
        async with maker() as session:
            version = await session.scalar(
                select(DriverKycSubmission.bank_account_version_id)
                .where(DriverKycSubmission.driver_profile_id == application.driver_profile_id)
                .order_by(DriverKycSubmission.version.desc())
                .limit(1)
            )
            payee = await session.scalar(
                select(PayeeBankAccount.payee_id)
                .join(
                    PayeeBankAccountVersion,
                    PayeeBankAccountVersion.bank_account_id == PayeeBankAccount.id,
                )
                .where(PayeeBankAccountVersion.id == version)
            )
            return payee, version

    return asyncio.run(read())


def _evidence_requests(maker, application, *, files, car=None, car_files=None):
    """Every staff request that reads, checks or decides evidence, as path and body."""
    profile = application.driver_profile_id
    submission = _current_submission_id(maker, profile)
    payee, version = _bank(maker, application)
    decision = {"client_request_id": str(uuid4()), "decision": "rejected"}
    requests = {
        "ID decision": (
            f"/api/v1/admin/drivers/{profile}/documents/person-payee-decision",
            decision | {"submission_id": submission, "reason_code": "identity_mismatch"},
        ),
        "bank check": (
            f"/api/v1/admin/payees/bank-account-versions/{version}/payout-verification",
            {"verification_reference": f"check-{version.hex}"},
        ),
        "bank details typed by Finance": (
            f"/api/v1/admin/payees/{payee}/bank-account-versions",
            {
                "account_name": "Person Payee Driver",
                "account_number": "9876543210",
                "bank_code": "058",
                "verification_reference": f"typed-{version.hex}",
            },
        ),
        "NIN": (
            f"/api/v1/admin/kyc/submissions/{submission}/nin/reveal",
            {"purpose": "person_payee_approval"},
        ),
        "bank details for the ID decision": (
            f"/api/v1/admin/payees/bank-account-versions/{version}/reveal",
            {"purpose": "person_payee_approval"},
        ),
        "bank details for the bank check": (
            f"/api/v1/admin/payees/bank-account-versions/{version}/reveal",
            {"purpose": "bank_check"},
        ),
        "ID document": (
            f"/api/v1/admin/files/{files['driver_license']}/download",
            {"purpose": "kyc_review", "reason": f"person_payee_approval:{submission}"},
        ),
    }
    if car is not None:
        requests["car decision"] = (
            _decision_path(profile, car["vehicle_id"], car["submission_id"]),
            decision | {"reason_code": "not_roadworthy"},
        )
        requests["car document"] = (
            f"/api/v1/admin/files/{car_files['registration']}/download",
            {"purpose": "kyc_review", "reason": f"vehicle_approval:{car['submission_id']}"},
        )
    return requests


def _evidence_written(maker) -> list[int]:
    """Decisions, bank checks and audited reads that exist."""

    async def read():
        async with maker() as session:
            counts = [
                await session.scalar(select(func.count(model.id)))
                for model in (
                    DriverKycReviewDecision,
                    VehicleEvidenceReviewDecision,
                    PayeeBankAccountPayoutVerification,
                )
            ]
            reads = await session.scalar(
                select(func.count(AuditEvent.id)).where(
                    AuditEvent.action.in_(
                        ("admin.kyc.nin_read", "admin.bank_account.read", "stored_file.read")
                    )
                )
            )
            return [*counts, reads]

    return asyncio.run(read())


def _all_refused(client, headers, requests) -> None:
    for name, (path, body) in requests.items():
        response = client.post(path, headers=headers, json=body)
        assert response.status_code == 409, (name, response.text)
        error = response.json()["error"]
        assert {key: error[key] for key in REFUSAL} == REFUSAL, name


def _waiting(client, headers) -> dict[str, int]:
    counts = client.get("/api/v1/admin/badge-summary", headers=headers).json()["source_counts"]
    return {name: counts[name] for name in ("people", "bank_checks", "cars")}


def _turn_down(client, headers, application) -> None:
    response = client.patch(
        f"/api/v1/admin/drivers/{application.driver_profile_id}",
        headers=headers,
        json={"onboarding_status": "rejected"},
    )
    assert response.status_code == 200, response.text


def _review_open(client, headers, application) -> bool:
    response = client.get(
        f"/api/v1/admin/drivers/{application.driver_profile_id}/documents", headers=headers
    )
    assert response.status_code == 200, response.text
    return response.json()["review_open"]


def test_details_alone_are_refused_everywhere_then_open_when_the_car_arrives(
    db_client, db_sessionmaker, settings
) -> None:
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="gate-details"
    )
    headers = auth_headers(db_client, admin.email, PASSWORD)
    files = _waiting_details_files(db_sessionmaker, application=application)
    _all_refused(db_client, headers, _evidence_requests(db_sessionmaker, application, files=files))
    assert _evidence_written(db_sessionmaker) == [0, 0, 0, 0]
    assert _waiting(db_client, headers) == {"people": 0, "bank_checks": 0, "cars": 0}
    assert _review_open(db_client, headers, application) is False

    car, car_files = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="gate-details"
    )
    assert _review_open(db_client, headers, application) is True
    # The bank check comes before Compliance's part; the car can be judged at once.
    assert _waiting(db_client, headers) == {"people": 0, "bank_checks": 1, "cars": 1}
    _approve_vehicle(
        db_client,
        db_sessionmaker,
        application=application,
        admin=admin,
        submitted=car,
        files=car_files,
    )
    assert _application(db_sessionmaker, email=application.email).status == "approved"
    assert _waiting(db_client, headers) == {"people": 0, "bank_checks": 0, "cars": 0}


def test_a_car_alone_is_refused_too(db_client, db_sessionmaker, settings) -> None:
    token, _ = _register(db_client, db_sessionmaker, settings, suffix="gate-car")
    application = _application(db_sessionmaker, email="person-payee-gate-car@example.com")
    admin = create_test_user(db_sessionmaker, email="gate-car-admin@example.com", password=PASSWORD)
    headers = auth_headers(db_client, admin.email, PASSWORD)
    # The screens ask for the Details first; a request that skips them is only stored.
    car, _ = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="gate-car"
    )
    refused = db_client.post(
        _decision_path(application.driver_profile_id, car["vehicle_id"], car["submission_id"]),
        headers=headers,
        json={
            "client_request_id": str(uuid4()),
            "decision": "rejected",
            "reason_code": "not_roadworthy",
        },
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "APPLICATION_INCOMPLETE"
    assert _waiting(db_client, headers) == {"people": 0, "bank_checks": 0, "cars": 0}


@pytest.mark.parametrize("complete", [False, True])
def test_staff_can_turn_down_any_application_and_then_its_evidence_is_closed(
    db_client, db_sessionmaker, settings, complete
) -> None:
    suffix = f"gate-closed-{int(complete)}"
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix=suffix
    )
    car = car_files = None
    if complete:
        car, car_files = _send_car(
            db_client, db_sessionmaker, application=application, token=token, suffix=suffix
        )
    headers = auth_headers(db_client, admin.email, PASSWORD)
    files = _waiting_details_files(db_sessionmaker, application=application)
    requests = _evidence_requests(
        db_sessionmaker, application, files=files, car=car, car_files=car_files
    )
    _turn_down(db_client, headers, application)
    assert _application(db_sessionmaker, email=application.email).status == "rejected"
    _all_refused(db_client, headers, requests)
    assert _evidence_written(db_sessionmaker) == [0, 0, 0, 0]
    assert _review_open(db_client, headers, application) is False
    assert _waiting(db_client, headers) == {"people": 0, "bank_checks": 0, "cars": 0}


def test_a_rejected_part_still_counts_as_sent(db_client, db_sessionmaker, settings) -> None:
    """Asking for one part again does not stop staff from judging the other."""
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="gate-rejected"
    )
    car, _ = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="gate-rejected"
    )
    headers = auth_headers(db_client, admin.email, PASSWORD)
    rejected = db_client.post(
        _decision_path(application.driver_profile_id, car["vehicle_id"], car["submission_id"]),
        headers=headers,
        json={
            "client_request_id": str(uuid4()),
            "decision": "rejected",
            "reason_code": "not_roadworthy",
        },
    )
    assert rejected.status_code == 200, rejected.text
    assert _review_open(db_client, headers, application) is True
    assert _waiting(db_client, headers) == {"people": 0, "bank_checks": 1, "cars": 0}
    _approve_details(db_client, db_sessionmaker, application=application, admin=admin)


def test_an_accepted_drivers_bank_change_and_extra_car_are_never_held(
    db_client, db_sessionmaker, settings
) -> None:
    application, admin, _ = _approved_car(
        db_client, db_sessionmaker, settings, suffix="gate-accepted"
    )
    headers = auth_headers(db_client, admin.email, PASSWORD)
    assert _review_open(db_client, headers, application) is True
    payee, _ = _bank(db_sessionmaker, application)
    changed = db_client.post(
        f"/api/v1/admin/payees/{payee}/bank-account-versions",
        headers=headers,
        json={
            "account_name": "Person Payee Driver",
            "account_number": "9876543210",
            "bank_code": "058",
            "verification_reference": "accepted-driver-change",
        },
    )
    assert changed.status_code == 201, changed.text
    assert changed.json()["payout_verified"] is True
