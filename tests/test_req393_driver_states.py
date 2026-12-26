"""REQ-393 (D221): clean driver states.

Waiting means never approved. Once approved a driver is Active or Suspended and
never returns to Waiting. A lapsed document or car keeps the driver Active but
unable to take jobs: the reason is derived from the approvals by one rule
(`vehicle_onboarding.py`, in a Python and an SQL form) that the work gate, the
staff lists, the job picker and the driver's screens all read.
"""

import asyncio
import importlib.util
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_driver_profile,
    create_test_organization,
    create_test_user,
    create_test_vehicle,
)
from database_guards import lift_guards
from fleet_fixtures import add_fleet, put_in_fleet, set_fleet
from sqlalchemy import delete, select, text, update
from test_driver_account_setup import _approve
from test_driver_person_payee_onboarding import (
    PASSWORD,
    _current_submission_id,
    _person_payee_payload,
    _seed_clean_kyc_files,
    _send_car,
)
from test_driver_vehicle_approval import (
    _applicant_with_details,
    _approve_details,
    _approved_car,
    _lapse_car_approval,
)

from app.core.security import hash_password
from app.models.driver import DriverProfile
from app.models.driver_application import DriverAccountSetupToken, DriverApplication
from app.models.kyc import (
    DriverKycReviewDecision,
    DriverKycSubmission,
    VehicleEvidenceReviewDecision,
    VehicleEvidenceSubmission,
)
from app.models.user import User, UserRole
from app.models.vehicle import Vehicle
from app.services.driver_account_setup import synthetic_driver_account_setup_token
from app.services.payout_rule_serialization import database_clock
from app.services.vehicle_onboarding import (
    _current_person_payee_approved,
    _vehicle_approved,
    car_approval_current_clause,
    car_work_ready_clause,
    driver_approvals_current_clause,
    driver_work_blocks,
    person_approval_current_clause,
    person_work_ready_clause,
    reconcile_driver_work_eligibility,
    vehicle_work_blocks,
)


def _assert_states_clean(maker) -> None:
    """No profile is Active or Suspended while its application is not Approved."""

    async def check() -> None:
        async with maker() as session:
            rows = (
                await session.execute(
                    select(
                        DriverProfile.id, DriverProfile.onboarding_status, DriverApplication.status
                    )
                    .join(
                        DriverApplication, DriverApplication.driver_profile_id == DriverProfile.id
                    )
                    .where(
                        DriverProfile.onboarding_status.in_(("active", "suspended")),
                        DriverApplication.status != "approved",
                    )
                )
            ).all()
            assert rows == []

    asyncio.run(check())


def _standing(maker, profile_id: UUID) -> str:
    async def read() -> str:
        async with maker() as session:
            return (await session.get(DriverProfile, profile_id)).onboarding_status

    return asyncio.run(read())


def _open_login(maker, user_id: UUID) -> None:
    """The driver has set up their login (stands in for the setup link)."""

    async def open_login() -> None:
        async with maker() as session:
            await session.execute(
                update(User)
                .where(User.id == user_id)
                .values(
                    status="active",
                    password_hash=hash_password(PASSWORD),
                    must_change_password=False,
                )
            )
            await session.commit()

    asyncio.run(open_login())


def _email(maker, user_id: UUID) -> str:
    async def read() -> str:
        async with maker() as session:
            return (await session.get(User, user_id)).email

    return asyncio.run(read())


def _active_job(maker, *, admin, profile_id: UUID, vehicle_id: UUID, status: str):
    advertiser = create_test_user(
        maker, email=f"req393-{vehicle_id.hex[:8]}@example.com", role=UserRole.ADVERTISER
    )
    organization, _ = create_test_organization(maker, owner_user_id=advertiser.id)
    campaign = create_test_campaign(
        maker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status="active",
        start_at=datetime(2020, 1, 1, tzinfo=UTC),
        end_at=datetime(2090, 1, 1, tzinfo=UTC),
    )
    assignment = create_test_campaign_assignment(
        maker,
        campaign_id=campaign.id,
        driver_profile_id=profile_id,
        vehicle_id=vehicle_id,
        assigned_by_user_id=admin.id,
        assignment_status=status,
        accepted_at=datetime.now(UTC),
        activated_at=datetime.now(UTC) if status == "active" else None,
    )
    return campaign, assignment


def _set_licence_expiry(maker, profile_id: UUID, expires_on: date) -> None:
    """The approval recorded the licence's own end date (stands in for a reviewer)."""

    async def record() -> None:
        async with maker() as session:
            await lift_guards(session, DriverKycReviewDecision)
            decision = await session.scalar(
                select(DriverKycReviewDecision)
                .join(
                    DriverKycSubmission,
                    DriverKycSubmission.id == DriverKycReviewDecision.submission_id,
                )
                .where(
                    DriverKycSubmission.driver_profile_id == profile_id,
                    DriverKycReviewDecision.decision == "approved",
                )
                .order_by(DriverKycSubmission.version.desc())
                .limit(1)
            )
            decision.document_reviews = {
                "driver_license": {"status": "accepted", "expires_on": expires_on.isoformat()},
                "driver_photo": {"status": "accepted"},
            }
            await session.commit()

    asyncio.run(record())


def test_reconciler_never_changes_a_drivers_standing(db_sessionmaker) -> None:
    """I2: the eligibility reconciler projects car statuses only; standing stays."""
    driver = create_test_user(db_sessionmaker, email="req393-i2@example.com", role=UserRole.DRIVER)
    profile = create_test_driver_profile(db_sessionmaker, user_id=driver.id)

    async def run() -> None:
        for standing in ("active", "suspended", "rejected", "pending"):
            async with db_sessionmaker() as session:
                await session.execute(
                    update(DriverProfile)
                    .where(DriverProfile.id == profile.id)
                    .values(onboarding_status=standing)
                )
                assert not await reconcile_driver_work_eligibility(
                    session, driver_profile_id=profile.id
                )
                await session.commit()
            async with db_sessionmaker() as session:
                stored = await session.get(DriverProfile, profile.id)
                assert stored.onboarding_status == standing

    asyncio.run(run())


def test_a_lapsed_car_keeps_the_driver_active_and_needing_renewal(
    db_client, db_sessionmaker, settings
) -> None:
    """I1 (car approval swept), I5/R3 (picker and car list), I6/R4 (stage and the
    current job), I7 (suspend yes, turn down never) and I8 (restore to Active)."""
    from app.services.campaign_assignments import list_assignment_recommendations
    from app.services.vehicle_onboarding import expire_due_vehicle_approvals

    client, maker = db_client, db_sessionmaker
    application, admin, vehicle_id = _approved_car(client, maker, settings, suffix="req393-car")
    profile_id = application.driver_profile_id
    _open_login(maker, application.user_id)
    staff = auth_headers(client, admin.email, PASSWORD)
    driver = auth_headers(client, _email(maker, application.user_id), PASSWORD)
    campaign, offered = _active_job(
        maker, admin=admin, profile_id=profile_id, vehicle_id=vehicle_id, status="accepted"
    )

    other_campaign = create_test_campaign(
        maker,
        organization_id=campaign.organization_id,
        created_by_user_id=campaign.created_by_user_id,
        name="Second campaign",
        campaign_status="approved",
        start_at=datetime(2090, 1, 1, tzinfo=UTC),
        end_at=datetime(2099, 1, 1, tzinfo=UTC),
    )

    async def offered_pairs() -> list[tuple[UUID, UUID]]:
        async with maker() as session:
            rows, _ = await list_assignment_recommendations(
                session, campaign_id=other_campaign.id, limit=50, offset=0
            )
            return [(row.driver_profile_id, row.vehicle_id) for row in rows]

    def ready_cars() -> list[str]:
        response = client.get("/api/v1/admin/vehicles", headers=staff, params={"work_ready": True})
        assert response.status_code == 200, response.text
        return [item["id"] for item in response.json()["items"]]

    assert str(vehicle_id) in ready_cars()
    assert (profile_id, vehicle_id) in asyncio.run(offered_pairs())

    # The car's approval passes its end date; the expiry sweep has not run yet.
    _lapse_car_approval(maker, vehicle_id)
    assert str(vehicle_id) not in ready_cars()
    assert (profile_id, vehicle_id) not in asyncio.run(offered_pairs())
    car = client.get(f"/api/v1/driver/vehicles/{vehicle_id}", headers=driver).json()
    assert (car["status"], car["work_ready"], car["work_block"]) == (
        "active",
        False,
        "car_approval_expired",
    )

    assert asyncio.run(expire_due_vehicle_approvals(maker))["expired"] == 1
    assert _standing(maker, profile_id) == "active"

    record = client.get(f"/api/v1/admin/drivers/{profile_id}", headers=staff).json()
    assert record["onboarding_status"] == "active"
    assert record["stage"] == "needs_renewal"
    assert record["work_blocks"] == ["car_approval_expired"]
    # The job accepted before the lapse stays visible, though it cannot start.
    assert record["current_job"]["assignment_id"] == str(offered.id)
    own = client.get("/api/v1/driver/profile", headers=driver).json()
    assert own["work_blocks"] == ["car_approval_expired"]
    for stage, listed in (
        ("needs_renewal", True),
        ("applied", False),
        ("available", False),
        ("on_a_job", False),
    ):
        page = client.get("/api/v1/admin/drivers", headers=staff, params={"stage": stage}).json()
        ids = [item["id"] for item in page["items"]]
        assert (str(profile_id) in ids) is listed, stage
        if listed:
            row = next(item for item in page["items"] if item["id"] == str(profile_id))
            assert row["work_blocks"] == ["car_approval_expired"]
            assert row["current_job"]["assignment_id"] == str(offered.id)
            assert page["total"] == len(page["items"])

    path = f"/api/v1/admin/drivers/{profile_id}"
    turned_down = client.patch(path, headers=staff, json={"onboarding_status": "rejected"})
    assert turned_down.status_code == 409
    assert turned_down.json()["error"]["code"] == "DRIVER_REJECT_NOT_ALLOWED"
    waiting = client.patch(path, headers=staff, json={"onboarding_status": "pending"})
    assert waiting.status_code == 400
    suspended = client.patch(path, headers=staff, json={"onboarding_status": "suspended"})
    assert suspended.status_code == 200, suspended.text
    restored = client.patch(path, headers=staff, json={"onboarding_status": "active"})
    assert restored.status_code == 200, restored.text
    assert restored.json()["onboarding_status"] == "active"
    assert restored.json()["work_blocks"] == ["car_approval_expired"]

    # A driver whose login is off reads `other`, with their job still shown.
    async def login_off() -> None:
        async with maker() as session:
            await session.execute(
                update(User).where(User.id == application.user_id).values(status="disabled")
            )
            await session.execute(
                update(Vehicle).where(Vehicle.id == vehicle_id).values(status="active")
            )
            await lift_guards(session, VehicleEvidenceSubmission, VehicleEvidenceReviewDecision)
            await session.execute(
                update(VehicleEvidenceSubmission)
                .where(VehicleEvidenceSubmission.vehicle_id == vehicle_id)
                .values(status="approved")
            )
            # The car is current again (stands in for an approved renewal).
            await session.execute(
                delete(VehicleEvidenceReviewDecision).where(
                    VehicleEvidenceReviewDecision.decision == "expired"
                )
            )
            await session.execute(
                update(VehicleEvidenceReviewDecision).values(
                    valid_until=datetime(2099, 1, 1, tzinfo=UTC)
                )
            )
            await session.commit()

    asyncio.run(login_off())
    record = client.get(path, headers=staff).json()
    assert record["stage"] == "other" and record["work_blocks"] == []
    assert record["current_job"]["assignment_id"] == str(offered.id)
    _assert_states_clean(maker)


def test_person_and_car_events_keep_an_approved_driver_active(
    db_client, db_sessionmaker, settings
) -> None:
    """I1: a licence passing its date (control), a renewal sent, a renewal
    rejected, the car marked expired and car documents resent each leave an
    approved driver Active, with the reason derived."""
    client, maker = db_client, db_sessionmaker
    application, admin, vehicle_id = _approved_car(client, maker, settings, suffix="req393-person")
    profile_id = application.driver_profile_id
    _open_login(maker, application.user_id)
    staff = auth_headers(client, admin.email, PASSWORD)
    driver = auth_headers(client, _email(maker, application.user_id), PASSWORD)

    def blocks() -> list[str]:
        return client.get("/api/v1/driver/profile", headers=driver).json()["work_blocks"]

    assert blocks() == []
    # The licence passes its recorded date (a regression control: nothing runs).
    _set_licence_expiry(maker, profile_id, date.today() - timedelta(days=2))
    assert _standing(maker, profile_id) == "active"
    assert blocks() == ["licence_expired"]

    # The driver sends a new licence from Profile.
    original = _current_submission_id(maker, profile_id)
    fresh = _seed_clean_kyc_files(maker, email=application.email)
    renewal = client.post(
        "/api/v1/driver/documents/person-payee",
        headers=driver,
        json={
            "client_request_id": str(uuid4()),
            "expected_submission_id": original,
            "driver_license_file_id": str(fresh["driver_license"]),
        },
    )
    assert renewal.status_code == 201, renewal.text
    assert _standing(maker, profile_id) == "active"
    assert blocks() == ["documents_in_review"]

    # Staff turn the renewal down.
    rejected = client.post(
        f"/api/v1/admin/drivers/{profile_id}/documents/person-payee-decision",
        headers=staff,
        json={
            "submission_id": _current_submission_id(maker, profile_id),
            "client_request_id": str(uuid4()),
            "decision": "rejected",
            "reason_code": "unreadable_evidence",
        },
    )
    assert rejected.status_code == 200, rejected.text
    assert _standing(maker, profile_id) == "active"
    assert blocks() == ["documents_rejected"]

    # Staff mark the car's approval expired.
    async def car_submission() -> UUID:
        async with maker() as session:
            return await session.scalar(
                select(VehicleEvidenceSubmission.id)
                .where(VehicleEvidenceSubmission.vehicle_id == vehicle_id)
                .order_by(VehicleEvidenceSubmission.version.desc())
            )

    expired = client.post(
        f"/api/v1/admin/drivers/{profile_id}/vehicles/{vehicle_id}/submissions/"
        f"{asyncio.run(car_submission())}/decision",
        headers=staff,
        json={
            "client_request_id": str(uuid4()),
            "decision": "expired",
            "reason_code": "expired_evidence",
        },
    )
    assert expired.status_code == 200, expired.text
    assert _standing(maker, profile_id) == "active"
    assert blocks() == ["documents_rejected", "car_approval_expired"]

    # The driver resends the car's documents from Profile.
    resent = client.post(
        f"/api/v1/driver/vehicles/{vehicle_id}/evidence-submissions",
        headers=driver,
        json={
            "client_request_id": str(uuid4()),
            "expected_submission_id": str(asyncio.run(car_submission())),
        },
    )
    assert resent.status_code == 201, resent.text
    assert _standing(maker, profile_id) == "active"
    assert blocks() == ["documents_rejected", "car_in_review"]
    record = client.get(f"/api/v1/admin/drivers/{profile_id}", headers=staff).json()
    assert record["stage"] == "needs_renewal"
    _assert_states_clean(maker)


def test_applicant_replaces_a_licence_that_lapsed_before_first_approval(
    db_client, db_sessionmaker, settings
) -> None:
    """I9 and controller point 1: an applicant whose ID was approved while their car
    is still in review is Waiting with `car_in_review`. When their licence passes
    its date before the car is approved, Apply accepts a fresh licence (not the
    expired file) on the same endpoint."""
    client, maker = db_client, db_sessionmaker
    token, application, admin = _applicant_with_details(
        client, maker, settings, suffix="req393-apply"
    )
    _send_car(client, maker, application=application, token=token, suffix="req393-apply")
    _approve_details(client, maker, application=application, admin=admin)
    profile_id = application.driver_profile_id
    staff = auth_headers(client, admin.email, PASSWORD)
    record = client.get(f"/api/v1/admin/drivers/{profile_id}", headers=staff).json()
    assert (record["onboarding_status"], record["stage"], record["work_blocks"]) == (
        "pending",
        "applied",
        ["car_in_review"],
    )

    _set_licence_expiry(maker, profile_id, date.today() - timedelta(days=2))

    submission_id = UUID(_current_submission_id(maker, profile_id))

    async def submitted_files() -> dict[str, UUID]:
        from app.models.kyc import DriverKycDocument

        async with maker() as session:
            rows = await session.scalars(
                select(DriverKycDocument).where(DriverKycDocument.submission_id == submission_id)
            )
            return {row.document_type: row.stored_file_id for row in rows}

    current = asyncio.run(submitted_files())
    reused = client.post(
        "/api/v1/auth/driver-onboarding/person-payee",
        json=_person_payee_payload(token, current, client),
    )
    assert reused.status_code == 422, reused.text
    assert reused.json()["error"]["code"] == "PERSON_PAYEE_REPLACEMENTS_REQUIRED"
    fresh = _seed_clean_kyc_files(maker, email=application.email)
    replaced = client.post(
        "/api/v1/auth/driver-onboarding/person-payee",
        json=_person_payee_payload(
            token, {**current, "driver_license": fresh["driver_license"]}, client
        ),
    )
    assert replaced.status_code == 201, replaced.text
    record = client.get(f"/api/v1/admin/drivers/{profile_id}", headers=staff).json()
    assert record["onboarding_status"] == "pending"
    assert record["work_blocks"] == ["documents_in_review", "car_in_review"]
    _assert_states_clean(maker)


def test_demo_drivers_with_no_application_restore_and_activate_by_the_one_rule(
    db_client, db_sessionmaker
) -> None:
    """I8 seed shape, and the restore guard: a suspended demo driver is restored
    to Active; a hand-made suspended driver whose application is still pending
    cannot be restored. A demo car with no review record is work ready."""
    client, maker = db_client, db_sessionmaker
    admin = create_test_user(maker, email="req393-seed-admin@example.com", password=PASSWORD)
    staff = auth_headers(client, admin.email, PASSWORD)
    demo = create_test_user(maker, email="req393-demo@example.com", role=UserRole.DRIVER)
    profile = create_test_driver_profile(maker, user_id=demo.id, onboarding_status="suspended")
    car = create_test_vehicle(maker, driver_profile_id=profile.id, vehicle_status="active")
    restored = client.patch(
        f"/api/v1/admin/drivers/{profile.id}", headers=staff, json={"onboarding_status": "active"}
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["onboarding_status"] == "active"
    assert restored.json()["stage"] == "available"
    assert restored.json()["work_blocks"] == []
    listed = client.get("/api/v1/admin/vehicles", headers=staff, params={"work_ready": True}).json()
    assert [item["id"] for item in listed["items"]] == [str(car.id)]

    applicant = create_test_user(maker, email="req393-pending@example.com", role=UserRole.DRIVER)
    hand_made = create_test_driver_profile(
        maker, user_id=applicant.id, onboarding_status="suspended"
    )

    async def pending_application() -> None:
        async with maker() as session:
            session.add(
                DriverApplication(
                    user_id=applicant.id,
                    driver_profile_id=hand_made.id,
                    email=applicant.email,
                    full_name="Pending Applicant",
                    status_reference_sha256="p" * 64,
                    country_code="NG",
                    status="pending",
                )
            )
            await session.commit()

    asyncio.run(pending_application())
    refused = client.patch(
        f"/api/v1/admin/drivers/{hand_made.id}",
        headers=staff,
        json={"onboarding_status": "active"},
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "DRIVER_RESTORE_NOT_ALLOWED"


def test_another_drivers_newer_documents_do_not_lapse_everyone_else(
    db_client, db_sessionmaker, settings
) -> None:
    """REQ-402: "latest submission" means the driver's or car's own. One driver
    on version 2 leaves a driver on version 1 current, in the lists, the work
    blocks and the search for available cars alike."""
    client, maker = db_client, db_sessionmaker
    email_provider = settings.email_provider
    first, _, first_car = _approved_car(client, maker, settings, suffix="req402-first")
    settings.email_provider = email_provider  # the helper switches email off
    second, _, second_car = _approved_car(
        client, maker, settings, suffix="req402-second", plate_number="REQ-402-AB"
    )

    async def check() -> None:
        async with maker() as session:
            await lift_guards(session, DriverKycSubmission)
            await session.execute(
                update(DriverKycSubmission)
                .where(DriverKycSubmission.driver_profile_id == second.driver_profile_id)
                .values(version=2)
            )
            await lift_guards(session, VehicleEvidenceSubmission)
            await session.execute(
                update(VehicleEvidenceSubmission)
                .where(VehicleEvidenceSubmission.vehicle_id == second_car)
                .values(version=2)
            )
            await session.commit()
            profiles = {first.driver_profile_id, second.driver_profile_id}
            cars = [first_car, second_car]
            person = person_approval_current_clause(DriverProfile.id)
            assert set(await session.scalars(select(DriverProfile.id).where(person))) == profiles
            assert (
                set(
                    await session.scalars(
                        select(DriverProfile.id).where(driver_approvals_current_clause())
                    )
                )
                == profiles
            )
            assert set(
                await session.scalars(select(Vehicle.id).where(car_approval_current_clause()))
            ) == set(cars)
            assert await vehicle_work_blocks(session, cars) == dict.fromkeys(cars)

            # A lapse is still seen on the car it belongs to, and only there.
            await lift_guards(session, VehicleEvidenceSubmission)
            await session.execute(
                update(VehicleEvidenceSubmission)
                .where(VehicleEvidenceSubmission.vehicle_id == first_car)
                .values(status="rejected")
            )
            assert await vehicle_work_blocks(session, cars) == {
                first_car: "car_rejected",
                second_car: None,
            }

    asyncio.run(check())


def test_sql_and_python_forms_of_the_rule_agree(db_client, db_sessionmaker, settings) -> None:
    """I3: at one database time, (1) the SQL person and car clauses agree with
    the gate's own approval checks, and (2) the SQL car readiness with the person
    clause agrees with the full car gate, including a demo driver. Cases: current;
    a suspended car with current papers; blank optional car details; the licence
    date at the Lagos day boundary; a renewal in review; an ended car approval;
    two cars with one lapsed; a demo driver with and without an active car; both in an
    active and a suspended fleet, with and without a checked account of their own."""
    from app.services.campaign_assignments import ensure_active_vehicle
    from app.services.vehicle_onboarding import ensure_current_driver_vehicle_eligibility

    client, maker = db_client, db_sessionmaker
    application, _admin, vehicle_id = _approved_car(client, maker, settings, suffix="req393-parity")
    profile_id = application.driver_profile_id
    demo_user = create_test_user(
        maker, email="req393-parity-demo@example.com", role=UserRole.DRIVER
    )
    demo = create_test_driver_profile(maker, user_id=demo_user.id, onboarding_status="active")
    demo_car = create_test_vehicle(maker, driver_profile_id=demo.id, vehicle_status="active")

    async def compare(label: str, now: datetime | None = None) -> None:
        async with maker() as session:
            now = now or await database_clock(session)
            for driver_id in (profile_id, demo.id):
                person_sql = await session.scalar(
                    select(person_approval_current_clause(driver_id, now))
                )
                person_python = await _current_person_payee_approved(
                    session, driver_profile_id=driver_id, lock=False, now=now
                )
                assert person_sql == person_python, label
                person_ready = await session.scalar(
                    select(person_work_ready_clause(now)).where(DriverProfile.id == driver_id)
                )
                profile = await session.get(DriverProfile, driver_id)
                for vehicle in await session.scalars(
                    select(Vehicle).where(Vehicle.driver_profile_id == driver_id)
                ):
                    approved_sql, ready_sql = (
                        await session.execute(
                            select(car_approval_current_clause(now), car_work_ready_clause(now))
                            .select_from(Vehicle)
                            .where(Vehicle.id == vehicle.id)
                        )
                    ).one()
                    approved_python, _, _ = await _vehicle_approved(
                        session, vehicle=vehicle, now=now, lock=False
                    )
                    assert bool(approved_sql) == approved_python, label
                    try:
                        ensure_active_vehicle(vehicle)
                        await ensure_current_driver_vehicle_eligibility(
                            session, driver_profile=profile, vehicle=vehicle, now=now, lock=False
                        )
                        gate = True
                    except Exception:  # noqa: BLE001 - any refusal is "no"
                        gate = False
                    assert (bool(ready_sql) and bool(person_ready)) == gate, (
                        label,
                        vehicle.id,
                    )
                blocks = await driver_work_blocks(session, driver_profile_id=driver_id, now=now)
                ready_any = await session.scalar(
                    select(Vehicle.id)
                    .where(Vehicle.driver_profile_id == driver_id, car_work_ready_clause(now))
                    .limit(1)
                )
                assert (blocks == []) == (ready_any is not None and bool(person_ready)), (
                    label,
                    blocks,
                )

    async def change(statement) -> None:
        async with maker() as session:
            await session.execute(statement)
            await session.commit()

    asyncio.run(compare("current"))
    fleet = add_fleet(maker)
    for driver_id in (profile_id, demo.id):
        put_in_fleet(maker, driver_id, fleet.id)
    asyncio.run(compare("an active fleet"))
    set_fleet(maker, fleet.id, status="suspended")
    asyncio.run(compare("a suspended fleet"))
    set_fleet(maker, fleet.id, status="active")
    asyncio.run(
        change(
            update(DriverKycSubmission)
            .where(DriverKycSubmission.driver_profile_id == profile_id)
            .values(bank_account_version_id=None)
        )
    )
    asyncio.run(compare("a fleet's driver without an account"))
    for driver_id in (profile_id, demo.id):
        put_in_fleet(maker, driver_id, None)
    asyncio.run(compare("nobody to pay"))
    put_in_fleet(maker, profile_id, fleet.id)
    asyncio.run(change(update(Vehicle).where(Vehicle.id == demo_car.id).values(status="pending")))
    asyncio.run(compare("demo driver without an active car"))
    asyncio.run(change(update(Vehicle).where(Vehicle.id == vehicle_id).values(status="suspended")))
    asyncio.run(compare("suspended car with current papers"))
    asyncio.run(change(update(Vehicle).where(Vehicle.id == vehicle_id).values(status="active")))

    async def blank_details() -> None:
        async with maker() as session:
            await session.execute(
                update(Vehicle)
                .where(Vehicle.id == vehicle_id)
                .values(make=None, model=None, year=None, color=None)
            )
            await lift_guards(session, VehicleEvidenceSubmission)
            await session.execute(
                update(VehicleEvidenceSubmission)
                .where(VehicleEvidenceSubmission.vehicle_id == vehicle_id)
                .values(
                    make_snapshot=None, model_snapshot=None, year_snapshot=None, color_snapshot=None
                )
            )
            await session.commit()

    asyncio.run(blank_details())
    asyncio.run(compare("blank optional details"))

    # Lagos is UTC+1: at 23:30 UTC on 1 March it is already 2 March in Lagos, so
    # a licence ending on 1 March has expired there.
    _set_licence_expiry(maker, profile_id, date(2030, 3, 1))
    asyncio.run(compare("Lagos boundary, before", datetime(2030, 3, 1, 22, 30, tzinfo=UTC)))
    asyncio.run(compare("Lagos boundary, after", datetime(2030, 3, 1, 23, 30, tzinfo=UTC)))

    async def second_car() -> None:
        async with maker() as session:
            await session.execute(
                text(
                    "INSERT INTO vehicles (id, driver_profile_id, plate_number, "
                    "plate_number_normalized, plate_country_code, vehicle_type, status) "
                    "VALUES (:id, :profile, 'SEC-001-ND', 'SEC001ND', 'NG', 'car', 'pending')"
                ),
                {"id": uuid4(), "profile": profile_id},
            )
            await session.commit()

    asyncio.run(second_car())
    asyncio.run(compare("two cars, one never approved"))
    _lapse_car_approval(maker, vehicle_id)
    asyncio.run(compare("ended car approval"))
    asyncio.run(
        change(
            update(DriverKycSubmission)
            .where(DriverKycSubmission.driver_profile_id == profile_id)
            .values(status="pending_review")
        )
    )
    asyncio.run(compare("renewal in review"))


def test_data_statement_activates_only_approved_waiting_drivers(db_sessionmaker) -> None:
    """I12: the 0128 data statement sets Waiting rows whose application was
    approved to Active and leaves a pending application Waiting."""
    path = Path(__file__).parents[1] / "alembic/versions/0128_approved_drivers_stay_active.py"
    spec = importlib.util.spec_from_file_location("migration_0128", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    profiles = {}
    for status in ("approved", "pending"):
        user = create_test_user(
            db_sessionmaker, email=f"req393-data-{status}@example.com", role=UserRole.DRIVER
        )
        profile = create_test_driver_profile(db_sessionmaker, user_id=user.id)
        profiles[status] = profile.id

        async def application(user=user, profile=profile, status=status) -> None:
            async with db_sessionmaker() as session:
                session.add(
                    DriverApplication(
                        user_id=user.id,
                        driver_profile_id=profile.id,
                        email=user.email,
                        full_name="Data Driver",
                        status_reference_sha256=status[0] * 64,
                        country_code="NG",
                        status=status,
                    )
                )
                await session.commit()

        asyncio.run(application())

    async def run() -> None:
        async with db_sessionmaker() as session:
            await session.execute(text(module.APPROVED_DRIVERS_ACTIVE))
            await session.commit()

    asyncio.run(run())
    assert _standing(db_sessionmaker, profiles["approved"]) == "active"
    assert _standing(db_sessionmaker, profiles["pending"]) == "pending"


def _setup_link(client, maker, settings, *, application_id, headers):
    """Staff send the set-up link; returns the response and its token."""
    sent = client.post(
        f"/api/v1/admin/driver-applications/{application_id}/account-setup",
        headers=headers,
        json={"client_request_id": str(uuid4())},
    )
    if sent.status_code != 201:
        return sent, None

    async def token() -> str:
        async with maker() as session:
            setup = await session.get(DriverAccountSetupToken, UUID(sent.json()["id"]))
            return synthetic_driver_account_setup_token(
                setup, settings, synthetic_test_authority=True
            )

    return sent, asyncio.run(token())


def test_an_approved_driver_sets_up_their_login_after_a_lapse(
    db_client, db_sessionmaker, settings
) -> None:
    """Setting up the login needs an approved, Active driver, not current approvals:
    a driver whose licence lapsed before they opened the link can still sign in to
    renew. Being able to work is decided only by the work gate."""
    maker = db_sessionmaker
    application, admin_headers = _approve(db_client, maker, settings)
    profile_id = application.driver_profile_id
    _set_licence_expiry(maker, profile_id, date.today() - timedelta(days=2))
    record = db_client.get(f"/api/v1/admin/drivers/{profile_id}", headers=admin_headers).json()
    assert (record["onboarding_status"], record["work_blocks"][:1]) == (
        "active",
        ["licence_expired"],
    )

    resent, first_token = _setup_link(
        db_client, maker, settings, application_id=application.id, headers=admin_headers
    )
    assert resent.status_code == 201, resent.text

    # A suspended driver is refused both the link and its use, as before.
    suspended = db_client.patch(
        f"/api/v1/admin/drivers/{profile_id}",
        headers=admin_headers,
        json={"onboarding_status": "suspended"},
    )
    assert suspended.status_code == 200, suspended.text
    refused_link, _ = _setup_link(
        db_client, maker, settings, application_id=application.id, headers=admin_headers
    )
    refused_use = db_client.post(
        "/api/v1/auth/driver-account-setup/complete",
        json={"token": first_token, "new_password": "replacement-driver-password"},
    )
    assert (refused_link.status_code, refused_link.json()["error"]["code"]) == (
        409,
        "DRIVER_ACCOUNT_SETUP_NOT_READY",
    )
    assert (refused_use.status_code, refused_use.json()["error"]["code"]) == (
        409,
        "DRIVER_ACCOUNT_SETUP_NOT_READY",
    )

    restored = db_client.patch(
        f"/api/v1/admin/drivers/{profile_id}",
        headers=admin_headers,
        json={"onboarding_status": "active"},
    )
    assert restored.status_code == 200, restored.text
    completed = db_client.post(
        "/api/v1/auth/driver-account-setup/complete",
        json={"token": first_token, "new_password": "replacement-driver-password"},
    )
    assert completed.status_code == 200, completed.text
    record = db_client.get(f"/api/v1/admin/drivers/{profile_id}", headers=admin_headers).json()
    assert (record["login_status"], record["stage"]) == ("active", "needs_renewal")
