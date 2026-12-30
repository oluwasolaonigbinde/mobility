"""D8 / REQ-195, D229: the application link says what the applicant does next, and
why when a part must be sent again. Everything is asked for once, on one link."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from conftest import auth_headers
from database_guards import lift_guards
from sqlalchemy import select
from test_driver_person_payee_onboarding import (
    PASSWORD,
    _application,
    _current_access_token,
    _current_submission_id,
    _person_payee_payload,
    _register,
    _seed_clean_kyc_files,
    _seed_vehicle_files,
    _send_car,
    _vehicle_payload,
)
from test_driver_vehicle_approval import (
    _applicant_with_details,
    _approve_details,
    _approve_vehicle,
    _decision_path,
)

from app.models.driver_application import DriverApplicationAccessToken
from app.models.kyc import (
    DriverKycReviewDecision,
    VehicleEvidenceSubmission,
)
from app.models.notification import Notification

CONTINUE = "/api/v1/auth/driver-onboarding/continue"
DETAILS = "/api/v1/auth/driver-onboarding/person-payee"
CAR = "/api/v1/auth/driver-onboarding/vehicle"
EXPIRED = "Some documents have expired. Please send current copies."
ID_REASON = "Your ID details do not match. Please check them."
CAR_REASON = "The car did not pass the roadworthiness check."


def _step(client, token):
    response = client.post(CONTINUE, json={"application_access_token": token})
    assert response.status_code == 200, response.text
    body = response.json()
    return body["step"], body["changes_reason"]


def _update(maker, model, where, **values):
    async def run():
        async with maker() as session:
            await lift_guards(session, model)
            row = await session.scalar(select(model).where(where))
            for key, value in values.items():
                setattr(row, key, value)
            await session.commit()

    asyncio.run(run())


def _review_emails(maker, application) -> list[str]:
    async def run():
        async with maker() as session:
            return list(
                await session.scalars(
                    select(Notification.type_key)
                    .where(
                        Notification.recipient_user_id == application.user_id,
                        Notification.channel == "transactional_email",
                        Notification.type_key.like("driver_%"),
                        Notification.type_key.not_like("driver_onboarding%"),
                    )
                    .order_by(Notification.created_at, Notification.id)
                )
            )

    return asyncio.run(run())


def _reject_details(client, maker, *, application, admin, decision="rejected", reason=None):
    response = client.post(
        f"/api/v1/admin/drivers/{application.driver_profile_id}/documents/person-payee-decision",
        headers=auth_headers(client, admin.email, PASSWORD),
        json={
            "submission_id": _current_submission_id(maker, application.driver_profile_id),
            "client_request_id": str(uuid4()),
            "decision": decision,
            "reason_code": reason or "identity_mismatch",
        },
    )
    assert response.status_code == 200, response.text


def _reject_car(client, *, application, admin, car, decision="rejected", reason=None):
    response = client.post(
        _decision_path(application.driver_profile_id, car["vehicle_id"], car["submission_id"]),
        headers=auth_headers(client, admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": decision,
            "reason_code": reason or "not_roadworthy",
        },
    )
    assert response.status_code == 200, response.text


def _resend_details(client, maker, *, application, token):
    files = _seed_clean_kyc_files(maker, email=application.email)
    response = client.post(DETAILS, json=_person_payee_payload(token, files, client))
    assert response.status_code == 201, response.text


def _resend_car(client, *, token, car, files):
    response = client.post(
        CAR, json=_vehicle_payload(token, files, vehicle_id=car["vehicle_id"], color="Silver")
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_details_then_car_then_review_in_one_sitting(db_client, db_sessionmaker, settings):
    token, _ = _register(db_client, db_sessionmaker, settings, suffix="one-sitting")
    assert _step(db_client, token) == ("details", None)
    email = "person-payee-one-sitting@example.com"
    application = _application(db_sessionmaker, email=email)
    _resend_details(db_client, db_sessionmaker, application=application, token=token)
    # Nobody has looked at the Details yet; the same link already asks for the car.
    assert _step(db_client, token) == ("car", None)
    _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="one-sitting"
    )
    assert _step(db_client, token) == ("review", None)


def test_details_first_both_rejections_are_corrected_on_the_first_link(
    db_client, db_sessionmaker, settings
):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="details-first", nin="10987654321"
    )
    car, files = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="details-first"
    )
    _reject_details(db_client, db_sessionmaker, application=application, admin=admin)
    assert _step(db_client, token) == ("details", ID_REASON)
    _reject_car(db_client, application=application, admin=admin, car=car)
    # The second rejection neither replaces the link nor changes what comes first.
    assert _current_access_token(db_sessionmaker, settings, application) == token
    assert _step(db_client, token) == ("details", ID_REASON)
    assert _review_emails(db_sessionmaker, application) == [
        "driver_id_rejected",
        "driver_car_rejected",
    ]
    _resend_details(db_client, db_sessionmaker, application=application, token=token)
    assert _step(db_client, token) == ("car", CAR_REASON)
    car = _resend_car(db_client, token=token, car=car, files=files)
    assert _step(db_client, token) == ("review", None)
    _approve_vehicle(
        db_client, db_sessionmaker, application=application, admin=admin, submitted=car, files=files
    )
    # Approving a part told the applicant nothing; final approval closes the link
    # and the set-up email takes over.
    assert _review_emails(db_sessionmaker, application) == [
        "driver_id_rejected",
        "driver_car_rejected",
        "driver_account_setup_requested",
    ]
    closed = db_client.post(CONTINUE, json={"application_access_token": token})
    assert closed.status_code == 404
    assert closed.json()["error"]["code"] == "ONBOARDING_ACCESS_INVALID"


def test_car_first_then_details_rejected_leads_back_to_the_details(
    db_client, db_sessionmaker, settings
):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="car-first", nin="10987654321"
    )
    car, files = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="car-first"
    )
    _reject_car(db_client, application=application, admin=admin, car=car)
    assert _step(db_client, token) == ("car", CAR_REASON)
    _reject_details(db_client, db_sessionmaker, application=application, admin=admin)
    assert _current_access_token(db_sessionmaker, settings, application) == token
    assert _step(db_client, token) == ("details", ID_REASON)
    # Whichever part they send first, the link then asks for the other.
    _resend_car(db_client, token=token, car=car, files=files)
    assert _step(db_client, token) == ("details", ID_REASON)
    _resend_details(db_client, db_sessionmaker, application=application, token=token)
    assert _step(db_client, token) == ("review", None)


def test_a_document_that_expires_before_its_first_decision_leads_back_to_its_part(
    db_client, db_sessionmaker, settings
):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="expired-waiting"
    )
    car, _ = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="expired-waiting"
    )
    _reject_car(
        db_client,
        application=application,
        admin=admin,
        car=car,
        decision="expired",
        reason="expired_evidence",
    )
    assert _step(db_client, token) == ("car", EXPIRED)
    _reject_details(
        db_client,
        db_sessionmaker,
        application=application,
        admin=admin,
        decision="expired",
        reason="expired_evidence",
    )
    assert _step(db_client, token) == ("details", EXPIRED)


def test_an_approved_part_that_lapses_blocks_acceptance_and_is_asked_for_again(
    db_client, db_sessionmaker, settings
):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="lapsed"
    )
    car, files = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="lapsed"
    )
    _approve_details(db_client, db_sessionmaker, application=application, admin=admin)
    assert _step(db_client, token) == ("review", None)
    _update(
        db_sessionmaker,
        DriverKycReviewDecision,
        DriverKycReviewDecision.submission_id
        == UUID(_current_submission_id(db_sessionmaker, application.driver_profile_id)),
        document_reviews={"driver_license": {"status": "accepted", "expires_on": "2000-01-01"}},
    )
    assert _step(db_client, token) == ("details", EXPIRED)
    _approve_vehicle(
        db_client, db_sessionmaker, application=application, admin=admin, submitted=car, files=files
    )
    # Both parts were approved, but the licence has lapsed: still not accepted.
    assert _application(db_sessionmaker, email=application.email).status == "pending"
    assert _step(db_client, token) == ("details", EXPIRED)
    _update(
        db_sessionmaker,
        VehicleEvidenceSubmission,
        VehicleEvidenceSubmission.vehicle_id == car["vehicle_id"],
        status="expired",
    )
    _resend_details(db_client, db_sessionmaker, application=application, token=token)
    assert _step(db_client, token) == ("car", EXPIRED)


def test_a_rejection_email_gets_a_new_link_only_when_none_works(
    db_client, db_sessionmaker, settings
):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="link-gone"
    )
    _send_car(db_client, db_sessionmaker, application=application, token=token, suffix="link-gone")
    _update(
        db_sessionmaker,
        DriverApplicationAccessToken,
        DriverApplicationAccessToken.application_id == application.id,
        expires_at=datetime.now(UTC) - timedelta(seconds=1),
    )
    _reject_details(db_client, db_sessionmaker, application=application, admin=admin)
    fresh = _current_access_token(db_sessionmaker, settings, application)
    assert fresh != token
    assert db_client.post(CONTINUE, json={"application_access_token": token}).status_code == 404
    assert _step(db_client, fresh) == ("details", ID_REASON)


def test_another_waiting_car_keeps_a_rejected_one_from_being_asked_for_again(
    db_client, db_sessionmaker, settings
):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="two-cars"
    )
    car, _ = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="two-cars"
    )
    _reject_car(db_client, application=application, admin=admin, car=car)
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="two-cars-b")
    second = db_client.post(CAR, json=_vehicle_payload(token, files, plate_number="XYZ-987-AB"))
    assert second.status_code == 201, second.text
    assert _step(db_client, token) == ("review", None)
