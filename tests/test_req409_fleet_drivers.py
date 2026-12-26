"""REQ-409: who a fleet's drivers may work for, moving them, and restoring a fleet (D235)."""

from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_driver_profile,
    create_test_trip_session,
    create_test_user,
    create_test_vehicle,
)
from database_guards import lift_guards
from fleet_fixtures import (
    PASSWORD,
    add_fleet,
    code_of,
    emails,
    get,
    in_turn,
    put_in_fleet,
    rows,
    run,
    set_fleet,
    staff,
)
from payout_fixtures import (
    accept_assignment,
    build_offered_graph,
    create_payout_revision,
    create_payout_rule,
    materialize_offer,
)
from sqlalchemy import func, update
from test_driver_person_payee_onboarding import _seed_vehicle_files
from test_driver_vehicle_approval import (
    _applicant_with_details,
    _approve_details,
    _approve_vehicle,
    _approved_car,
    _review_files,
    _vehicle_payload,
)
from test_req393_driver_states import _active_job, _open_login

from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverProfile
from app.models.driver_application import DriverApplication
from app.models.fleet import Fleet, FleetStatus
from app.models.kyc import (
    DriverKycSubmission,
    VehicleEvidenceReviewDecision,
)
from app.models.notification import NotificationType
from app.models.payee import Payee
from app.models.payout import AssignmentRuleBinding
from app.models.trip import TripSessionStatus
from app.models.user import UserRole
from app.models.vehicle import Vehicle
from app.schemas.campaign_assignments import CampaignAssignmentCreate, CampaignAssignmentTransition
from app.schemas.driver_onboarding import VehicleReviewDecisionCreate
from app.schemas.trips import TripStartRequest
from app.services import fleet_changes
from app.services.campaign_assignments import (
    activate_admin_assignment,
    create_campaign_assignment,
    list_assignment_recommendations,
)
from app.services.email_templates import render_email_template
from app.services.fleet_changes import change_driver_fleet, restore_fleet, suspend_fleet
from app.services.payout_rule_serialization import database_clock
from app.services.trips import start_driver_trip
from app.services.vehicle_onboarding import review_application_vehicle

SETUP = NotificationType.DRIVER_ACCOUNT_SETUP_REQUESTED
MOVED = NotificationType.DRIVER_FLEET_CHANGED


def refusal(maker, work):
    """The code this work is refused with, or None. Nothing it did is kept."""

    async def attempt(session):
        try:
            await work(session)
        except AppError as error:
            return error.code
        finally:
            await session.rollback()

    return run(maker, attempt)


def move(client, headers, driver_profile_id, fleet_id, reason="Their owner asked"):
    return client.post(
        f"/api/v1/admin/drivers/{driver_profile_id}/fleet",
        headers=headers,
        json={"fleet_id": str(fleet_id) if fleet_id else None, "reason": reason},
    )


def refused_move(client, headers, driver_profile_id, fleet_id) -> str:
    answer = move(client, headers, driver_profile_id, fleet_id)
    assert answer.status_code == 409, answer.text
    return code_of(answer)


def offered_job(maker, settings, tag):
    graph = build_offered_graph(maker, tag)
    rule = create_payout_rule(maker, campaign_id=graph.campaign.id, admin_id=graph.admin.id)
    create_payout_revision(
        maker, campaign_id=graph.campaign.id, rule_id=rule.id, admin_id=graph.admin.id
    )
    materialize_offer(maker, settings, graph)
    return graph


def another_driver(maker, tag):
    user = create_test_user(maker, email=f"{tag}@driver.example", role=UserRole.DRIVER)
    profile = create_test_driver_profile(maker, user_id=user.id, onboarding_status="active")
    vehicle = create_test_vehicle(
        maker, driver_profile_id=profile.id, plate_number=f"{tag[:8]}-1", vehicle_status="active"
    )
    return SimpleNamespace(user=user, profile=profile, vehicle=vehicle)


def offer(graph, driver, settings):
    async def work(session):
        now = await database_clock(session)
        await create_campaign_assignment(
            session,
            admin_user_id=graph.admin.id,
            payload=CampaignAssignmentCreate(
                campaign_id=graph.campaign.id,
                driver_profile_id=driver.profile.id,
                vehicle_id=driver.vehicle.id,
                creative_id=graph.creative.id,
                expires_at=now + timedelta(days=1),
            ),
            settings=settings,
        )

    return work


def test_a_fleet_that_is_not_active_stops_new_work_and_an_accepted_job_names_its_payee(
    postgis_db_sessionmaker, settings
):
    """At the offer, the acceptance, the job's start and a trip's start, for drivers with
    no review record too; and the job keeps the fleet it was accepted in."""
    maker = postgis_db_sessionmaker
    fleet = add_fleet(maker, status=FleetStatus.SUSPENDED)
    graph, other = offered_job(maker, settings, "gates"), another_driver(maker, "gates")
    for profile in (graph.profile, other.profile):
        put_in_fleet(maker, profile.id, fleet.id)

    def accept():
        try:
            accept_assignment(
                maker, settings, user_id=graph.driver.id, assignment_id=graph.assignment.id
            )
        except AppError as error:
            return error.code

    async def activate(session):
        await activate_admin_assignment(
            session,
            admin_user_id=graph.admin.id,
            assignment_id=graph.assignment.id,
            payload=CampaignAssignmentTransition(),
            capability=Capability.ASSIGNMENTS_MANAGE,
            settings=settings,
        )

    async def start_trip(session):
        await start_driver_trip(
            session,
            user_id=graph.driver.id,
            payload=TripStartRequest(
                assignment_id=graph.assignment.id, evidence_protocol_version=2, metadata={}
            ),
            settings=settings,
        )

    def suggested():
        """Whom Operations may offer the campaign to."""
        found, _ = run(
            maker,
            lambda session: list_assignment_recommendations(
                session, campaign_id=graph.campaign.id, limit=10, offset=0
            ),
        )
        return [driver.driver_profile_id for driver in found]

    assert suggested() == []
    assert refusal(maker, offer(graph, other, settings)) == "FLEET_NOT_ACTIVE"
    assert accept() == "FLEET_NOT_ACTIVE"
    set_fleet(maker, fleet.id, status="active")
    assert suggested() == [other.profile.id]
    assert refusal(maker, offer(graph, other, settings)) is None
    assert accept() is None
    [binding] = rows(maker, AssignmentRuleBinding)
    assert binding.fleet_id == fleet.id

    set_fleet(maker, fleet.id, status="pending")
    assert refusal(maker, activate) == "FLEET_NOT_ACTIVE"

    async def started(session):
        assignment = await session.get_one(CampaignAssignment, graph.assignment.id)
        assignment.status, assignment.activated_at = "active", assignment.accepted_at

    run(maker, started)
    assert refusal(maker, start_trip) == "FLEET_NOT_ACTIVE"
    set_fleet(maker, fleet.id, status="active")
    # The later checks of the installation are not about the fleet.
    assert refusal(maker, start_trip) not in {None, "FLEET_NOT_ACTIVE"}


def test_a_job_says_who_is_paid_for_it(postgis_db_client, postgis_db_sessionmaker, settings):
    """An offer names the driver's fleet of today; an accepted job keeps the one it was
    accepted in, whatever happens to the driver later (D235)."""
    maker = postgis_db_sessionmaker
    first, second = add_fleet(maker), add_fleet(maker, "Moonlight Cars")
    graph = offered_job(maker, settings, "alone")
    driver = auth_headers(postgis_db_client, graph.driver.email, PASSWORD)

    def paid_to():
        listed = postgis_db_client.get("/api/v1/driver/campaign-assignments", headers=driver)
        [job] = listed.json()["items"]
        path = f"/api/v1/driver/campaign-assignments/{graph.assignment.id}"
        assert postgis_db_client.get(path, headers=driver).json()["paid_to"] == job["paid_to"]
        return job["paid_to"]

    assert paid_to() is None
    put_in_fleet(maker, graph.profile.id, first.id)
    assert paid_to() == "Sunrise Cabs"
    accept_assignment(maker, settings, user_id=graph.driver.id, assignment_id=graph.assignment.id)
    put_in_fleet(maker, graph.profile.id, second.id)
    assert paid_to() == "Sunrise Cabs"


def test_a_job_accepted_alone_stays_the_drivers(
    postgis_db_client, postgis_db_sessionmaker, settings
):
    maker = postgis_db_sessionmaker
    graph = offered_job(maker, settings, "alone")
    accept_assignment(maker, settings, user_id=graph.driver.id, assignment_id=graph.assignment.id)
    [binding] = rows(maker, AssignmentRuleBinding)
    assert binding.fleet_id is None
    put_in_fleet(maker, graph.profile.id, add_fleet(maker).id)
    driver = auth_headers(postgis_db_client, graph.driver.email, PASSWORD)
    [job] = postgis_db_client.get("/api/v1/driver/campaign-assignments", headers=driver).json()[
        "items"
    ]
    assert job["paid_to"] is None


@pytest.mark.parametrize("first", ["offer", "move"])
def test_an_offer_and_a_move_take_their_turn(postgis_db_sessionmaker, settings, first):
    maker = postgis_db_sessionmaker
    fleet = add_fleet(maker)
    graph, driver = offered_job(maker, settings, "turns"), another_driver(maker, "turns")

    async def moves(session):
        await change_driver_fleet(
            session,
            driver_profile_id=driver.profile.id,
            fleet_id=fleet.id,
            reason="Their owner asked",
            actor_user_id=graph.admin.id,
        )

    steps = [offer(graph, driver, settings), moves]
    if first == "move":
        steps.reverse()
    assert in_turn(maker, *steps) == (
        "DRIVER_HAS_OPEN_JOB" if first == "offer" else "VEHICLE_NOT_ACTIVE"
    )
    now_in = get(maker, DriverProfile, driver.profile.id).fleet_id
    assert now_in == (None if first == "offer" else fleet.id)


@pytest.mark.parametrize("first", ["suspend", "move"])
def test_suspending_a_fleet_and_moving_a_driver_into_it_take_their_turn(db_sessionmaker, first):
    fleet, driver = add_fleet(db_sessionmaker), another_driver(db_sessionmaker, "into")
    # Two staff: one person's two requests would wait for each other anyway.
    boss, other = (
        create_test_user(db_sessionmaker, email=f"{name}@staff.example") for name in ("a", "b")
    )

    async def suspends(session):
        await suspend_fleet(
            session, fleet_id=fleet.id, reason="Unpaid drivers", actor_user_id=boss.id
        )

    async def moves(session):
        await change_driver_fleet(
            session,
            driver_profile_id=driver.profile.id,
            fleet_id=fleet.id,
            reason="Their owner asked",
            actor_user_id=other.id,
        )

    steps = [suspends, moves] if first == "suspend" else [moves, suspends]
    assert in_turn(db_sessionmaker, *steps) == ("FLEET_NOT_ACTIVE" if first == "suspend" else None)
    assert get(db_sessionmaker, Fleet, fleet.id).status == "suspended"


def test_two_moves_at_once_happen_one_after_the_other(db_sessionmaker):
    fleet, driver = add_fleet(db_sessionmaker), another_driver(db_sessionmaker, "both")

    def by(name):
        person = create_test_user(db_sessionmaker, email=f"{name}@staff.example")

        async def work(session):
            await change_driver_fleet(
                session,
                driver_profile_id=driver.profile.id,
                fleet_id=fleet.id,
                reason="Their owner asked",
                actor_user_id=person.id,
            )

        return work

    assert in_turn(db_sessionmaker, by("a"), by("b")) == "DRIVER_FLEET_UNCHANGED"
    assert len(emails(db_sessionmaker, MOVED)) == 1


def test_a_move_retires_the_cars_and_ends_their_approvals(
    db_client, db_sessionmaker, settings, monkeypatch
):
    """Out of a fleet, back in, and out again: every time a new car row and new papers."""
    fleet, other = add_fleet(db_sessionmaker), add_fleet(db_sessionmaker, "Harbour Cars")
    application, admin, old_car = _approved_car(
        db_client, db_sessionmaker, settings, suffix="moves"
    )
    driver_id = application.driver_profile_id
    headers = auth_headers(db_client, admin.email, PASSWORD)
    assert refused_move(db_client, headers, driver_id, None) == "DRIVER_FLEET_UNCHANGED"
    assert move(db_client, headers, driver_id, uuid4()).status_code == 404
    assert move(db_client, headers, uuid4(), fleet.id).status_code == 404
    assert move(db_client, headers, driver_id, fleet.id, reason=" ").status_code == 422
    set_fleet(db_sessionmaker, fleet.id, status="suspended")
    assert refused_move(db_client, headers, driver_id, fleet.id) == "FLEET_NOT_ACTIVE"
    set_fleet(db_sessionmaker, fleet.id, status="active")
    finance = staff(db_client, db_sessionmaker, "finance")
    assert move(db_client, finance, driver_id, fleet.id).status_code == 403

    moved = move(db_client, headers, driver_id, fleet.id)
    assert moved.status_code == 200, moved.text
    assert moved.json()["fleet"] == {
        "id": str(fleet.id),
        "name": fleet.name,
        "status": "active",
        "contact_name": "Sunrise Cabs Owner",
        "contact_email": fleet.email,
        "contact_phone": "+2348012345678",
        "restore_unfinished": False,
    }
    assert moved.json()["onboarding_status"] == "active"
    assert moved.json()["work_blocks"] == ["no_approved_car"]
    assert get(db_sessionmaker, Vehicle, old_car).status == "inactive"
    [ended] = rows(
        db_sessionmaker,
        VehicleEvidenceReviewDecision,
        VehicleEvidenceReviewDecision.decision == "expired",
    )
    assert (ended.reason_code, ended.decided_by_user_id) == ("expired_evidence", admin.id)
    [email] = emails(db_sessionmaker, MOVED)
    assert email.recipient_user_id == application.user_id
    assert (
        "Your car needs new papers" in render_email_template(MOVED, "v1", email.payload).text_body
    )
    assert fleet.name not in str(email.payload)
    assert refused_move(db_client, headers, driver_id, fleet.id) == "DRIVER_FLEET_UNCHANGED"

    # The old papers can't make the car active again, and take no new ones while retired.
    _open_login(db_sessionmaker, application.user_id)
    driver = auth_headers(db_client, "person-payee-moves@example.com", PASSWORD)

    def send_papers(car_id, suffix):
        files = _seed_vehicle_files(db_sessionmaker, application=application, suffix=suffix)
        answer = db_client.post(
            f"/api/v1/driver/vehicles/{car_id}/evidence-submissions",
            headers=driver,
            json={
                "client_request_id": str(uuid4()),
                **{f"{name}_file_id": str(file_id) for name, file_id in files.items()},
            },
        )
        return answer, files

    retired, _ = send_papers(old_car, "again")
    assert (retired.status_code, code_of(retired)) == (409, "VEHICLE_RETIRED")
    car_path = f"/api/v1/admin/vehicles/{old_car}"
    restored = db_client.patch(car_path, headers=headers, json={"status": "active"})
    assert restored.json()["status"] == "pending", restored.text
    assert (
        db_client.patch(car_path, headers=headers, json={"status": "inactive"}).status_code == 200
    )

    # A new car of the fleet's: Operations adds it, the driver sends its first papers.
    added = db_client.post(
        f"/api/v1/admin/drivers/{application.user_id}/vehicles",
        headers=headers,
        json={
            "plate_number": "ABC-123-XY",
            "plate_country_code": "NG",
            "vehicle_type": "car",
            "year": 2021,
        },
    )
    assert added.status_code == 201, added.text
    new_car = added.json()["id"]
    taken = db_client.patch(car_path, headers=headers, json={"status": "active"})
    assert (taken.status_code, code_of(taken)) == (409, "DUPLICATE_VEHICLE_PLATE")
    sent, files = send_papers(new_car, "first")
    assert sent.status_code == 201, sent.text
    assert refused_move(db_client, headers, driver_id, other.id) == "DRIVER_CAR_IN_REVIEW"
    _approve_vehicle(
        db_client,
        db_sessionmaker,
        application=application,
        admin=admin,
        submitted={"vehicle_id": new_car, "submission_id": sent.json()["id"]},
        files=files,
    )
    own = db_client.get("/api/v1/driver/profile", headers=driver).json()
    assert (own["work_blocks"], own["fleet_name"]) == ([], fleet.name)
    set_fleet(db_sessionmaker, fleet.id, status="suspended")
    own = db_client.get("/api/v1/driver/profile", headers=driver).json()
    assert own["work_blocks"] == ["fleet_not_active"]
    # Nothing of the driver's needs renewing: they are listed as unable to take jobs.
    lapsed = db_client.get("/api/v1/admin/drivers?stage=needs_renewal", headers=headers).json()
    assert lapsed["items"] == []
    [stopped] = db_client.get("/api/v1/admin/drivers", headers=headers).json()["items"]
    assert (stopped["stage"], stopped["work_blocks"]) == ("other", ["fleet_not_active"])

    # Leaving a suspended fleet is allowed; the driver's own checked account still stands.
    left = move(db_client, headers, driver_id, None)
    assert left.status_code == 200, left.text
    assert (left.json()["fleet"], left.json()["fleet_name"]) == (None, None)
    assert left.json()["work_blocks"] == ["no_approved_car"]


def test_a_driver_who_leaves_a_fleet_adds_their_bank_details(db_client, db_sessionmaker, settings):
    """Their accepted papers are reused, and Finance and Compliance check again."""
    fleet = add_fleet(db_sessionmaker)
    application, admin, _car = _approved_car(
        db_client, db_sessionmaker, settings, suffix="leaves", fleet_code=fleet.code
    )
    driver_id = application.driver_profile_id
    headers = auth_headers(db_client, admin.email, PASSWORD)
    _open_login(db_sessionmaker, application.user_id)
    driver = auth_headers(db_client, "person-payee-leaves@example.com", PASSWORD)
    [papers] = rows(db_sessionmaker, DriverKycSubmission)
    path = "/api/v1/driver/documents/person-payee"
    renewal = {"client_request_id": str(uuid4()), "expected_submission_id": str(papers.id)}
    bank = {
        "account_name": "Person Payee Driver",
        "account_number": "0123456789",
        "bank_code": "058",
    }
    person = db_client.get("/api/v1/driver/documents", headers=driver).json()["person_payee"]
    assert (person["status"], person["replace_bank"]) == ("approved", False)
    # Nothing to renew while in the fleet, with or without an account.
    for body in (renewal, renewal | bank):
        assert db_client.post(path, headers=driver, json=body).status_code in {409, 422}

    left = move(db_client, headers, driver_id, None)
    assert left.json()["work_blocks"] == ["bank_details_missing", "no_approved_car"]
    person = db_client.get("/api/v1/driver/documents", headers=driver).json()["person_payee"]
    assert (person["status"], person["replace_bank"]) == ("approved", True)
    refused = db_client.post(path, headers=driver, json=renewal)
    assert (refused.status_code, code_of(refused)) == (422, "PERSON_PAYEE_BANK_DETAILS_REQUIRED")
    body = renewal | bank | {"client_request_id": str(uuid4())}
    sent = db_client.post(path, headers=driver, json=body)
    assert sent.status_code == 201, sent.text
    assert db_client.post(path, headers=driver, json=body).json() == sent.json()
    waiting = db_client.get("/api/v1/admin/badge-summary", headers=headers).json()["source_counts"]
    assert (waiting["bank_checks"], waiting["people"]) == (1, 0)
    # Their papers wait again, so they can't be moved now.
    assert refused_move(db_client, headers, driver_id, fleet.id) == "DRIVER_DETAILS_IN_REVIEW"
    _approve_details(db_client, db_sessionmaker, application=application, admin=admin)
    record = db_client.get(f"/api/v1/admin/drivers/{driver_id}", headers=headers).json()
    assert record["work_blocks"] == ["no_approved_car"]


def test_a_fleet_driver_renews_their_papers_without_bank_details(
    db_client, db_sessionmaker, settings, monkeypatch
):
    fleet = add_fleet(db_sessionmaker)
    application, _admin, _car = _approved_car(
        db_client, db_sessionmaker, settings, suffix="renews", fleet_code=fleet.code
    )
    _open_login(db_sessionmaker, application.user_id)
    driver = auth_headers(db_client, "person-payee-renews@example.com", PASSWORD)
    [papers] = rows(db_sessionmaker, DriverKycSubmission)
    # A new agreement asks every driver again.
    monkeypatch.setattr("app.services.driver_agreement.DRIVER_AGREEMENT_VERSION", "3")
    path = "/api/v1/driver/documents/person-payee"
    body = {
        "client_request_id": str(uuid4()),
        "expected_submission_id": str(papers.id),
        "agreement_version": "3",
        "agreement_accepted": True,
    }
    bank = {
        "account_name": "Person Payee Driver",
        "account_number": "0123456789",
        "bank_code": "058",
    }
    refused = db_client.post(path, headers=driver, json=body | bank)
    assert (refused.status_code, code_of(refused)) == (422, "FLEET_DRIVER_BANK_DETAILS")
    sent = db_client.post(path, headers=driver, json=body)
    assert sent.status_code == 201, sent.text
    assert db_client.post(path, headers=driver, json=body).json() == sent.json()
    submissions = rows(db_sessionmaker, DriverKycSubmission)
    assert [row.bank_account_version_id for row in submissions] == [None, None]
    assert rows(db_sessionmaker, Payee) == []


@pytest.mark.parametrize("standing", ["accepted", "active"])
def test_a_driver_with_a_job_or_a_trip_is_not_moved(db_client, db_sessionmaker, standing):
    fleet, driver = add_fleet(db_sessionmaker), another_driver(db_sessionmaker, "busy")
    admin = create_test_user(db_sessionmaker, email="ops@staff.example", password=PASSWORD)
    headers = auth_headers(db_client, admin.email, PASSWORD)
    campaign, assignment = _active_job(
        db_sessionmaker,
        admin=admin,
        profile_id=driver.profile.id,
        vehicle_id=driver.vehicle.id,
        status=standing,
    )
    assert refused_move(db_client, headers, driver.profile.id, fleet.id) == "DRIVER_HAS_OPEN_JOB"

    async def ended(session):
        await lift_guards(session, CampaignAssignment)
        await session.execute(
            update(CampaignAssignment)
            .where(CampaignAssignment.id == assignment.id)
            .values(status="cancelled", cancelled_at=func.now())
        )

    run(db_sessionmaker, ended)
    create_test_trip_session(
        db_sessionmaker,
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=driver.profile.id,
        vehicle_id=driver.vehicle.id,
        started_by_user_id=driver.user.id,
        trip_status=TripSessionStatus.ACTIVE,
    )
    assert refused_move(db_client, headers, driver.profile.id, fleet.id) == "DRIVER_HAS_OPEN_TRIP"
    assert get(db_sessionmaker, Vehicle, driver.vehicle.id).status == "active"


def waiting_applicant(client, maker, settings, fleet, suffix, *, car=True):
    """An applicant of a suspended fleet, with everything approved unless `car` is not."""
    set_fleet(maker, fleet.id, status="active")
    token, application, admin = _applicant_with_details(
        client, maker, settings, suffix=suffix, fleet_code=fleet.code
    )
    files = _seed_vehicle_files(maker, application=application, suffix=suffix)
    submitted = client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(token, files, plate_number=f"{suffix}-1"),
    ).json()
    set_fleet(maker, fleet.id, status="suspended")
    if car:
        _approve_vehicle(
            client,
            maker,
            application=application,
            admin=admin,
            submitted=submitted,
            files=files,
            bank=False,
        )
    else:
        _approve_details(client, maker, application=application, admin=admin, bank=False)
    return SimpleNamespace(
        id=application.driver_profile_id,
        application=application,
        admin=admin,
        submitted=submitted,
        files=files,
    )


def standing(maker, driver) -> tuple[str, str, int]:
    """The driver's and the application's standing, and how many setup emails were made."""
    return (
        get(maker, DriverProfile, driver.id).onboarding_status,
        get(maker, DriverApplication, driver.application.id).status,
        sum(
            notice.recipient_user_id == driver.application.user_id
            for notice in emails(maker, SETUP)
        ),
    )


def test_restoring_a_fleet_finishes_the_drivers_approved_meanwhile(
    db_client, db_sessionmaker, settings, monkeypatch
):
    fleet = add_fleet(db_sessionmaker)
    first, second = sorted(
        (
            waiting_applicant(db_client, db_sessionmaker, settings, fleet, name)
            for name in ("one", "two")
        ),
        key=lambda driver: driver.id,
    )
    unready = waiting_applicant(db_client, db_sessionmaker, settings, fleet, "not", car=False)
    for driver in (first, second, unready):
        assert standing(db_sessionmaker, driver) == ("pending", "pending", 0)

    compliance = staff(db_client, db_sessionmaker, "compliance")
    path = f"/api/v1/admin/fleets/{fleet.id}"
    reason = {"reason": "Settled with its drivers"}
    finish, reported = fleet_changes._finish_driver, []

    async def stops_at_the_second(session, driver_profile_id, *args, **kwargs):
        if driver_profile_id == second.id:
            raise RuntimeError("the connection dropped")
        await finish(session, driver_profile_id, *args, **kwargs)

    monkeypatch.setattr(fleet_changes, "_finish_driver", stops_at_the_second)
    monkeypatch.setattr(fleet_changes, "report_unexpected", reported.append)
    restored = db_client.post(f"{path}/restore", headers=compliance, json=reason)
    assert restored.status_code == 200, restored.text
    assert restored.json()["status"] == "active"
    assert [str(error) for error in reported] == ["the connection dropped"]
    assert standing(db_sessionmaker, first) == ("active", "approved", 1)
    assert standing(db_sessionmaker, second) == ("pending", "pending", 0)

    def unfinished():
        record = db_client.get(f"/api/v1/admin/drivers/{first.id}", headers=compliance).json()
        return record["fleet"]["restore_unfinished"]

    assert unfinished() is True
    monkeypatch.setattr(fleet_changes, "_finish_driver", finish)
    assert db_client.post(f"{path}/restore", headers=compliance, json=reason).status_code == 200
    for driver in (first, second):
        assert standing(db_sessionmaker, driver) == ("active", "approved", 1)
    assert standing(db_sessionmaker, unready) == ("pending", "pending", 0)
    assert unfinished() is False


def test_who_may_suspend_and_restore_a_fleet(db_client, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker, status=FleetStatus.PENDING)
    compliance = staff(db_client, db_sessionmaker, "compliance")
    path = f"/api/v1/admin/fleets/{fleet.id}"
    reason = {"reason": "Unpaid drivers"}
    for action in ("suspend", "restore"):
        early = db_client.post(f"{path}/{action}", headers=compliance, json=reason)
        assert (early.status_code, code_of(early)) == (409, "FLEET_NOT_ACTIVE")
        assert db_client.post(f"{path}/{action}", headers=compliance, json={}).status_code == 422
        finance = staff(db_client, db_sessionmaker, "finance")
        assert db_client.post(f"{path}/{action}", headers=finance, json=reason).status_code == 403
        gone = f"/api/v1/admin/fleets/{uuid4()}/{action}"
        assert db_client.post(gone, headers=compliance, json=reason).status_code == 404
    set_fleet(db_sessionmaker, fleet.id, status="active")
    suspended = db_client.post(f"{path}/suspend", headers=compliance, json=reason)
    assert suspended.json()["status"] == "suspended"


def test_a_restore_a_move_and_a_decision_take_their_turn(db_client, db_sessionmaker, settings):
    fleet, other = add_fleet(db_sessionmaker), add_fleet(db_sessionmaker, "Harbour Cars")
    mover = waiting_applicant(db_client, db_sessionmaker, settings, fleet, "mover")
    decided = waiting_applicant(db_client, db_sessionmaker, settings, fleet, "late", car=False)
    _review_files(
        db_client,
        db_sessionmaker,
        admin=decided.admin,
        submission_id=decided.submitted["submission_id"],
        files=decided.files,
    )
    boss = create_test_user(db_sessionmaker, email="boss@staff.example")

    async def restores(session):
        await restore_fleet(
            session,
            fleet_id=fleet.id,
            reason="Settled with its drivers",
            actor_user_id=boss.id,
            settings=settings,
        )

    async def decides(session):
        await review_application_vehicle(
            session,
            settings=settings,
            application_id=decided.application.id,
            vehicle_id=UUID(decided.submitted["vehicle_id"]),
            submission_id=UUID(decided.submitted["submission_id"]),
            actor_user_id=decided.admin.id,
            payload=VehicleReviewDecisionCreate(
                client_request_id=uuid4(),
                decision="approved",
                reason_code="complete_current_evidence",
                owner_match_confirmed=True,
                vehicle_identity_confirmed=True,
                roadworthy_confirmed=True,
                pilot_car_confirmed=True,
                documents_readable_confirmed=True,
                valid_until="2099-01-01T00:00:00Z",
            ),
        )

    async def moves(session):
        await change_driver_fleet(
            session,
            driver_profile_id=mover.id,
            fleet_id=other.id,
            reason="Their owner asked",
            actor_user_id=mover.admin.id,
        )

    # The decision saw the fleet suspended, so the restore has to finish the driver.
    assert in_turn(db_sessionmaker, decides, restores) is None
    assert standing(db_sessionmaker, decided) == ("active", "approved", 1)
    assert standing(db_sessionmaker, mover) == ("active", "approved", 1)

    set_fleet(db_sessionmaker, fleet.id, status="suspended")
    late = waiting_applicant(db_client, db_sessionmaker, settings, fleet, "later")
    mover = late
    set_fleet(db_sessionmaker, fleet.id, status="active")
    assert in_turn(db_sessionmaker, moves, restores) is None
    # Moved away with their car retired: the restore of the old fleet leaves them alone.
    assert standing(db_sessionmaker, late) == ("pending", "pending", 0)


def test_a_restore_leaves_a_driver_who_moved_before_their_turn(
    db_client, db_sessionmaker, settings, monkeypatch
):
    fleet, other = add_fleet(db_sessionmaker), add_fleet(db_sessionmaker, "Harbour Cars")
    driver = waiting_applicant(db_client, db_sessionmaker, settings, fleet, "gone")
    listed = fleet_changes._unfinished_drivers

    async def then_moved(session, fleet_id):
        found = await listed(session, fleet_id)
        async with db_sessionmaker() as elsewhere:
            profile = await elsewhere.get_one(DriverProfile, driver.id)
            profile.fleet_id = other.id
            await elsewhere.commit()
        assert found == [driver.id]
        return found

    monkeypatch.setattr(fleet_changes, "_unfinished_drivers", then_moved)
    restored = db_client.post(
        f"/api/v1/admin/fleets/{fleet.id}/restore",
        headers=staff(db_client, db_sessionmaker, "compliance"),
        json={"reason": "Settled with its drivers"},
    )
    assert restored.status_code == 200, restored.text
    assert standing(db_sessionmaker, driver) == ("pending", "pending", 0)


def test_a_retired_car_restored_after_a_move_works_again_with_new_papers(
    db_client, db_sessionmaker, settings
):
    fleet = add_fleet(db_sessionmaker)
    application, admin, car = _approved_car(db_client, db_sessionmaker, settings, suffix="restores")
    headers = auth_headers(db_client, admin.email, PASSWORD)
    moved = move(db_client, headers, application.driver_profile_id, fleet.id)
    assert moved.json()["work_blocks"] == ["no_approved_car"]
    restored = db_client.patch(
        f"/api/v1/admin/vehicles/{car}", headers=headers, json={"status": "active"}
    )
    assert restored.json()["status"] == "pending", restored.text

    _open_login(db_sessionmaker, application.user_id)
    driver = auth_headers(db_client, "person-payee-restores@example.com", PASSWORD)
    path = f"/api/v1/driver/vehicles/{car}"
    current = db_client.get(f"{path}/evidence-current", headers=driver)
    assert current.status_code == 200, current.text
    files = _seed_vehicle_files(db_sessionmaker, application=application, suffix="restored")
    sent = db_client.post(
        f"{path}/evidence-submissions",
        headers=driver,
        json={
            "client_request_id": str(uuid4()),
            "expected_submission_id": current.json()["id"],
            **{f"{name}_file_id": str(file_id) for name, file_id in files.items()},
        },
    )
    assert sent.status_code == 201, sent.text
    _approve_vehicle(
        db_client,
        db_sessionmaker,
        application=application,
        admin=admin,
        submitted={"vehicle_id": car, "submission_id": sent.json()["id"]},
        files=files,
    )
    own = db_client.get("/api/v1/driver/profile", headers=driver).json()
    assert (own["work_blocks"], own["fleet_name"]) == ([], fleet.name)


def test_the_owner_is_emailed_when_the_fleet_is_suspended_and_restored(db_client, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)
    headers = staff(db_client, db_sessionmaker, "operations")
    said = {
        "suspend": (
            NotificationType.FLEET_SUSPENDED,
            "Terrax Media has suspended your fleet. Your drivers can't take jobs or start trips, "
            "and your joining link doesn't work. A trip already running can finish, and pay "
            "already earned is still sent. If you have a question, contact Terrax Media.",
        ),
        "restore": (
            NotificationType.FLEET_RESTORED,
            "Your fleet is active again. Drivers whose papers are approved can take jobs and "
            "start trips, and your joining link works. Pay already earned was not affected. If "
            "you have a question, contact Terrax Media.",
        ),
    }
    for change, (kind, words) in said.items():
        # Restoring again only finishes drivers; suspending again is refused.
        for _ in range(2):
            db_client.post(
                f"/api/v1/admin/fleets/{fleet.id}/{change}",
                headers=headers,
                json={"reason": "Unpaid drivers"},
            )
        [notice] = emails(db_sessionmaker, kind)
        assert notice.recipient_user_id == fleet.owner.id
        assert set(notice.payload) == {"event_id"}
        # The staff member's reason stays with staff.
        assert render_email_template(kind, "v1", notice.payload).text_body == words


def test_staff_find_a_fleets_drivers_by_its_name(db_client, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker, "Harbour Cars")
    member, _ = another_driver(db_sessionmaker, "member"), another_driver(db_sessionmaker, "alone")
    put_in_fleet(db_sessionmaker, member.profile.id, fleet.id)
    headers = staff(db_client, db_sessionmaker, "operations")
    found = db_client.get("/api/v1/admin/drivers", headers=headers, params={"q": "harbour"}).json()
    assert ([row["id"] for row in found["items"]], found["total"]) == ([str(member.profile.id)], 1)
