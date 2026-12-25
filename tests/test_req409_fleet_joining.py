"""REQ-409: drivers join a fleet by its link and send no bank details (D235)."""

import asyncio
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_user
from fleet_fixtures import (
    PASSWORD,
    add_fleet,
    code_of,
    emails,
    put_in_fleet,
    rows,
    set_fleet,
    staff,
)
from sqlalchemy.exc import IntegrityError
from test_driver_person_payee_onboarding import (
    _application,
    _complete_admin_review,
    _current_submission_id,
    _person_payee_payload,
    _register,
    _seed_clean_kyc_files,
    _send_car,
    _vehicle_payload,
)
from test_driver_vehicle_approval import (
    _applicant_with_details,
    _approve_details,
    _decision_path,
    _waiting_details_files,
)

from app.models.audit import AuditEvent
from app.models.driver import DriverProfile
from app.models.fleet import FleetStatus
from app.models.kyc import DriverKycReviewDecision, DriverKycSubmission
from app.models.notification import NotificationType
from app.models.payee import Payee
from app.models.user import UserRole
from app.schemas.driver_applications import DriverApplicationCreate
from app.services.driver_applications import submit_driver_application
from app.services.email_templates import render_email_template


def carry_on(client, token):
    answer = client.post(
        "/api/v1/auth/driver-onboarding/continue", json={"application_access_token": token}
    )
    assert answer.status_code == 200, answer.text
    return answer.json()


def leave(client, token):
    return client.post(
        "/api/v1/auth/driver-onboarding/leave-fleet", json={"application_access_token": token}
    )


def send_details(client, token, files, **changes):
    return client.post(
        "/api/v1/auth/driver-onboarding/person-payee",
        json=_person_payee_payload(token, files, client, **changes),
    )


def listed(client, fleet):
    owner = auth_headers(client, fleet.email, PASSWORD)
    return client.get("/api/v1/fleet", headers=owner).json()["drivers"]


def test_the_link_answers_the_same_for_every_email(db_client, db_sessionmaker, settings):
    """Neither the answer nor the fleet's list says whether an email is known, and nobody
    who is already here is moved."""
    fleet = add_fleet(db_sessionmaker)
    _, alone = _register(db_client, db_sessionmaker, settings, suffix="alone")
    create_test_user(db_sessionmaker, email="person-payee-boss@example.com")
    create_test_user(
        db_sessionmaker, email="person-payee-company@example.com", role=UserRole.ADVERTISER
    )

    def ask(name):
        return db_client.post(
            "/api/v1/auth/register-driver",
            json={
                "email": f"person-payee-{name}@example.com",
                "full_name": "Person Payee Driver",
                "usual_areas": ["wuse_ii"],
                "fleet_code": fleet.code,
            },
        )

    answers = [ask(name) for name in ("new", "alone", "boss", "company", "new")]
    assert {answer.status_code for answer in answers} == {202}
    shapes = [{**answer.json(), "application_reference": None} for answer in answers]
    assert all(shape == shapes[0] for shape in shapes)
    assert set(shapes[0]) == set(alone.json())

    in_fleet = rows(db_sessionmaker, DriverProfile, DriverProfile.fleet_id == fleet.id)
    new = _application(db_sessionmaker, email="person-payee-new@example.com")
    assert [profile.id for profile in in_fleet] == [new.driver_profile_id]
    assert listed(db_client, fleet) == []
    # The email is the normal one and names no fleet.
    assert not any(
        "Sunrise" in str(notice.payload) or fleet.code in str(notice.payload)
        for notice in emails(db_sessionmaker, NotificationType.DRIVER_ONBOARDING_ACCESS_REQUESTED)
    )


@pytest.mark.parametrize("known", [True, False])
@pytest.mark.parametrize("dead", ["unknown", FleetStatus.PENDING, FleetStatus.SUSPENDED])
def test_a_dead_link_answers_the_same_for_every_email(
    db_client, db_sessionmaker, settings, known, dead
):
    code = "not-a-code"
    if dead != "unknown":
        code = add_fleet(db_sessionmaker, status=dead).code
    _register(db_client, db_sessionmaker, settings, suffix="here" if known else "other")
    assert db_client.get(f"/api/v1/auth/fleets/{code}").status_code == 404
    answer = db_client.post(
        "/api/v1/auth/register-driver",
        json={
            "email": "person-payee-here@example.com",
            "full_name": "Someone",
            "usual_areas": ["wuse_ii"],
            "fleet_code": code,
        },
    )
    assert (answer.status_code, code_of(answer)) == (404, "FLEET_LINK_INVALID")
    assert len(rows(db_sessionmaker, DriverProfile)) == 1


def test_an_applicant_is_told_who_is_paid_and_may_say_it_is_not_their_fleet(
    db_client, db_sessionmaker, settings
):
    fleet = add_fleet(db_sessionmaker)
    alone, _ = _register(db_client, db_sessionmaker, settings, suffix="alone")
    assert carry_on(db_client, alone)["fleet_name"] is None
    assert carry_on(db_client, alone)["can_leave_fleet"] is False
    assert leave(db_client, alone).json()["fleet_name"] is None

    token, _ = _register(
        db_client, db_sessionmaker, settings, suffix="named", fleet_code=fleet.code
    )
    assert carry_on(db_client, token) == carry_on(db_client, token) | {
        "step": "details",
        "fleet_name": fleet.name,
        "can_leave_fleet": True,
    }
    # Asked twice, the second changes nothing.
    for _ in range(2):
        left = leave(db_client, token)
        assert left.status_code == 200, left.text
        assert (left.json()["fleet_name"], left.json()["can_leave_fleet"]) == (None, False)
    assert len(rows(db_sessionmaker, AuditEvent, AuditEvent.action == "driver.fleet_left")) == 1
    files = _seed_clean_kyc_files(db_sessionmaker, email="person-payee-named@example.com")
    refused = send_details(db_client, token, files, bank=False)
    assert (refused.status_code, code_of(refused)) == (422, "PERSON_PAYEE_BANK_DETAILS_REQUIRED")
    assert send_details(db_client, token, files).status_code == 201
    assert listed(db_client, fleet) == []


def test_a_fleet_drivers_papers_carry_no_bank_details(db_client, db_sessionmaker, settings):
    """They go straight to Compliance, the fleet lists the driver from then on, and only
    staff can change the fleet."""
    fleet = add_fleet(db_sessionmaker)
    token, _ = _register(
        db_client, db_sessionmaker, settings, suffix="papers", fleet_code=fleet.code
    )
    email = "person-payee-papers@example.com"
    files = _seed_clean_kyc_files(db_sessionmaker, email=email)
    refused = send_details(db_client, token, files)
    assert (refused.status_code, code_of(refused)) == (422, "FLEET_DRIVER_BANK_DETAILS")
    assert rows(db_sessionmaker, Payee) == []

    body = _person_payee_payload(token, files, bank=False)
    path = "/api/v1/auth/driver-onboarding/person-payee"
    partly = db_client.post(path, json=body | {"account_name": "Person Payee Driver"})
    assert (partly.status_code, code_of(partly)) == (422, "PERSON_PAYEE_BANK_DETAILS_REQUIRED")
    sent = db_client.post(path, json=body)
    assert sent.status_code == 201, sent.text
    assert db_client.post(path, json=body).json() == sent.json()
    [submission] = rows(db_sessionmaker, DriverKycSubmission)
    assert submission.bank_account_version_id is None
    assert rows(db_sessionmaker, Payee) == []

    assert [driver["full_name"] for driver in listed(db_client, fleet)] == ["Person Payee Driver"]
    assert carry_on(db_client, token)["can_leave_fleet"] is False
    assert (leave(db_client, token).status_code, code_of(leave(db_client, token))) == (
        409,
        "APPLICATION_FLEET_FIXED",
    )

    application = _application(db_sessionmaker, email=email)
    _send_car(db_client, db_sessionmaker, application=application, token=token, suffix="papers")
    people = staff(db_client, db_sessionmaker, "compliance", "finance")
    counts = db_client.get("/api/v1/admin/badge-summary", headers=people).json()["source_counts"]
    assert (counts["bank_checks"], counts["people"]) == (0, 1)

    admin = create_test_user(db_sessionmaker, email="reviewer@example.com", password=PASSWORD)
    _complete_admin_review(
        db_client, db_sessionmaker, admin=admin, application=application, files=files
    )

    def decide(**facts):
        return db_client.post(
            f"/api/v1/admin/drivers/{application.driver_profile_id}"
            "/documents/person-payee-decision",
            headers=auth_headers(db_client, admin.email, PASSWORD),
            json={
                "submission_id": _current_submission_id(
                    db_sessionmaker, application.driver_profile_id
                ),
                "client_request_id": str(uuid4()),
                "decision": "approved",
                "reason_code": "complete_current_evidence",
                "identity_match_confirmed": True,
                "documents_readable_confirmed": True,
            }
            | facts,
        )

    for claimed in (True, False):
        assert decide(bank_account_match_confirmed=claimed).status_code == 409
    assert (
        decide(
            decision="rejected",
            reason_code="bank_account_mismatch",
            identity_match_confirmed=False,
            documents_readable_confirmed=False,
        ).status_code
        == 409
    )
    approved = decide()
    assert approved.status_code == 200, approved.text
    [decision] = rows(db_sessionmaker, DriverKycReviewDecision)
    assert decision.bank_account_match_confirmed is None


def test_a_single_drivers_bank_details_still_have_to_match(db_client, db_sessionmaker, settings):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="single"
    )
    _send_car(db_client, db_sessionmaker, application=application, token=token, suffix="single")
    files = _waiting_details_files(db_sessionmaker, application=application)
    assert files is not None
    _complete_admin_review(
        db_client, db_sessionmaker, admin=admin, application=application, files=files
    )
    for claimed in (None, False):
        answer = db_client.post(
            f"/api/v1/admin/drivers/{application.driver_profile_id}"
            "/documents/person-payee-decision",
            headers=auth_headers(db_client, admin.email, PASSWORD),
            json={
                "submission_id": _current_submission_id(
                    db_sessionmaker, application.driver_profile_id
                ),
                "client_request_id": str(uuid4()),
                "decision": "approved",
                "reason_code": "complete_current_evidence",
                "identity_match_confirmed": True,
                "bank_account_match_confirmed": claimed,
                "documents_readable_confirmed": True,
            },
        )
        assert answer.status_code == 409, answer.text


def test_a_new_link_or_a_suspension_leaves_a_started_application_alone(
    db_client, db_sessionmaker, settings
):
    fleet = add_fleet(db_sessionmaker)
    token, _ = _register(
        db_client, db_sessionmaker, settings, suffix="started", fleet_code=fleet.code
    )
    owner = auth_headers(db_client, fleet.email, PASSWORD)
    assert db_client.post("/api/v1/fleet/join-code", headers=owner).status_code == 200
    set_fleet(db_sessionmaker, fleet.id, status="suspended")
    assert carry_on(db_client, token)["fleet_name"] == fleet.name
    email = "person-payee-started@example.com"
    files = _seed_clean_kyc_files(db_sessionmaker, email=email)
    assert send_details(db_client, token, files, bank=False).status_code == 201


def test_staff_who_add_a_driver_name_no_fleet_code(db_client, db_sessionmaker):
    """Operations adds a driver first and moves them afterwards, with a reason."""
    fleet = add_fleet(db_sessionmaker)
    headers = staff(db_client, db_sessionmaker, "operations")
    added = db_client.post(
        "/api/v1/admin/drivers",
        headers=headers,
        json={"email": "added@driver.example", "full_name": "Added", "usual_areas": ["wuse_ii"]},
    )
    assert added.status_code == 201, added.text
    moved = db_client.post(
        f"/api/v1/admin/drivers/{added.json()['id']}/fleet",
        headers=headers,
        json={"fleet_id": str(fleet.id), "reason": "Drives for Sunrise"},
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["fleet"]["name"] == fleet.name
    # They have sent nothing themselves yet.
    assert listed(db_client, fleet) == []


def test_an_applicant_who_sent_no_car_yet_is_not_moved(db_client, db_sessionmaker, settings):
    """Nobody can decide their papers yet, so the refusal says what is missing."""
    _token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="early"
    )
    fleet = add_fleet(db_sessionmaker)
    refused = db_client.post(
        f"/api/v1/admin/drivers/{application.driver_profile_id}/fleet",
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={"fleet_id": str(fleet.id), "reason": "Drives for Sunrise"},
    )
    assert (refused.status_code, code_of(refused)) == (409, "DRIVER_CAR_NOT_SENT")


def test_a_retired_cars_papers_cannot_be_sent_again_by_an_applicant(
    db_client, db_sessionmaker, settings
):
    """An applicant who is moved is asked for a car again."""
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="recar"
    )
    sent, files = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="recar"
    )
    fleet = add_fleet(db_sessionmaker)
    path = f"/api/v1/admin/drivers/{application.driver_profile_id}/fleet"
    headers = auth_headers(db_client, admin.email, PASSWORD)
    body = {"fleet_id": str(fleet.id), "reason": "Drives for Sunrise"}
    in_review = db_client.post(path, headers=headers, json=body)
    assert (in_review.status_code, code_of(in_review)) == (409, "DRIVER_DETAILS_IN_REVIEW")
    _approve_details(db_client, db_sessionmaker, application=application, admin=admin)
    in_review = db_client.post(path, headers=headers, json=body)
    assert (in_review.status_code, code_of(in_review)) == (409, "DRIVER_CAR_IN_REVIEW")
    # The car's papers are refused: nothing is in review now.
    refused = db_client.post(
        _decision_path(application.driver_profile_id, sent["vehicle_id"], sent["submission_id"]),
        headers=headers,
        json={
            "client_request_id": str(uuid4()),
            "decision": "rejected",
            "reason_code": "unreadable_evidence",
        },
    )
    assert refused.status_code == 200, refused.text
    assert carry_on(db_client, token)["step"] == "car"
    moved = db_client.post(path, headers=headers, json=body)
    assert moved.status_code == 200, moved.text
    assert moved.json()["work_blocks"] == ["no_approved_car"]
    [email] = emails(db_sessionmaker, NotificationType.DRIVER_FLEET_CHANGED)
    text = render_email_template(
        NotificationType.DRIVER_FLEET_CHANGED, "v1", email.payload
    ).text_body
    assert "moved you to a fleet" in text and "send it again" in text
    assert "contact Terrax" not in text
    assert carry_on(db_client, token) == carry_on(db_client, token) | {
        "step": "car",
        "changes_reason": None,
        "fleet_name": fleet.name,
        "can_leave_fleet": False,
    }
    cars = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicles", json={"application_access_token": token}
    )
    assert cars.json() == {"items": []}
    old = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(token, files, vehicle_id=sent["vehicle_id"]),
    )
    assert old.status_code == 404, old.text
    again, _ = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="recar2"
    )
    assert again["vehicle_id"] != sent["vehicle_id"]


def test_staff_wait_for_a_new_car_when_an_applicants_car_was_retired(
    db_client, db_sessionmaker, settings
):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="nocar"
    )
    sent, _ = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="nocar"
    )
    headers = auth_headers(db_client, admin.email, PASSWORD)
    driver_id = application.driver_profile_id
    turned_down = {"decision": "rejected", "reason_code": "unreadable_evidence"}
    papers = _current_submission_id(db_sessionmaker, driver_id)
    for path, body in (
        (
            f"/api/v1/admin/drivers/{driver_id}/documents/person-payee-decision",
            turned_down | {"submission_id": papers},
        ),
        (_decision_path(driver_id, sent["vehicle_id"], sent["submission_id"]), turned_down),
    ):
        answer = db_client.post(
            path, headers=headers, json=body | {"client_request_id": str(uuid4())}
        )
        assert answer.status_code == 200, answer.text
    fleet = add_fleet(db_sessionmaker)
    moved = db_client.post(
        f"/api/v1/admin/drivers/{driver_id}/fleet",
        headers=headers,
        json={"fleet_id": str(fleet.id), "reason": "Drives for Sunrise"},
    )
    assert moved.status_code == 200, moved.text

    def people() -> int:
        badges = db_client.get("/api/v1/admin/badge-summary", headers=headers).json()
        return badges["source_counts"]["people"]

    files = _seed_clean_kyc_files(db_sessionmaker, email=application.email)
    again = send_details(db_client, token, files, bank=False)
    assert again.status_code == 201, again.text
    assert (carry_on(db_client, token)["step"], people()) == ("car", 0)
    _send_car(db_client, db_sessionmaker, application=application, token=token, suffix="nocar2")
    assert (carry_on(db_client, token)["step"], people()) == ("review", 1)


def test_an_approved_applicant_who_leaves_their_fleet_is_asked_for_bank_details(
    db_client, db_sessionmaker, settings
):
    fleet = add_fleet(db_sessionmaker)
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="leaver", fleet_code=fleet.code
    )
    files = _waiting_details_files(db_sessionmaker, application=application)
    assert files is not None
    _send_car(db_client, db_sessionmaker, application=application, token=token, suffix="leaver")
    _approve_details(db_client, db_sessionmaker, application=application, admin=admin, bank=False)
    assert carry_on(db_client, token)["step"] == "review"
    put_in_fleet(db_sessionmaker, application.driver_profile_id, None)
    asked = carry_on(db_client, token)
    assert asked["step"] == "details" and "bank details" in asked["changes_reason"]
    assert send_details(db_client, token, files, bank=False).status_code == 422
    assert send_details(db_client, token, files).status_code == 201
    assert carry_on(db_client, token)["step"] == "review"


def test_two_requests_with_one_link_and_email_make_one_application(db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)

    async def apply():
        async with db_sessionmaker() as session:
            await submit_driver_application(
                session,
                payload=DriverApplicationCreate(
                    email="twice@driver.example",
                    full_name="Twice",
                    usual_areas=["wuse_ii"],
                    fleet_code=fleet.code,
                ),
            )
            await session.commit()

    async def together():
        return await asyncio.wait_for(
            asyncio.gather(apply(), apply(), return_exceptions=True), timeout=20
        )

    assert not any(isinstance(result, IntegrityError) for result in asyncio.run(together()))
    [profile] = rows(db_sessionmaker, DriverProfile)
    assert profile.fleet_id == fleet.id
