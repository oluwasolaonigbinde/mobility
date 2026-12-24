import asyncio
from datetime import date
from uuid import uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_driver_profile,
    create_test_user,
    create_test_vehicle,
    fetch_audit_events,
)
from starlette import status as http_status

from app.models.user import UserRole
from app.models.vehicle import VehicleStatus

PASSWORD = "long-secure-password"


def create_driver_with_profile(db_sessionmaker, email: str):
    driver = create_test_user(
        db_sessionmaker,
        email=email,
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    profile = create_test_driver_profile(db_sessionmaker, user_id=driver.id)
    return driver, profile


def test_admin_can_create_vehicle_with_normalized_plate_and_audit(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    driver, profile = create_driver_with_profile(db_sessionmaker, "driver@example.com")

    response = db_client.post(
        f"/api/v1/admin/drivers/{driver.id}/vehicles",
        headers=auth_headers(db_client, "admin@example.com", PASSWORD),
        json={
            "plate_number": " abc-123 ",
            "plate_country_code": "ng",
            "vehicle_type": "car",
            "make": " Toyota ",
            "model": " Corolla ",
            "year": 2018,
            "color": " White ",
            "status": "pending",
            "metadata": {"inspection": "pending"},
        },
    )

    assert response.status_code == http_status.HTTP_201_CREATED
    data = response.json()
    assert data["driver_profile_id"] == str(profile.id)
    assert data["plate_number"] == "abc-123"
    assert data["plate_number_normalized"] == "ABC123"
    assert data["plate_country_code"] == "NG"
    assert data["make"] == "Toyota"
    assert data["model"] == "Corolla"
    assert data["color"] == "White"
    assert data["metadata"] == {"inspection": "pending"}
    assert data["driver_profile"]["email"] == "driver@example.com"
    assert "password_hash" not in response.text

    audit_events = fetch_audit_events(db_sessionmaker)
    assert [event.action for event in audit_events] == ["admin.vehicle.created"]


def test_admin_create_vehicle_rejects_non_driver_user(db_client, db_sessionmaker) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    advertiser = create_test_user(
        db_sessionmaker,
        email="advertiser@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )

    response = db_client.post(
        f"/api/v1/admin/drivers/{advertiser.id}/vehicles",
        headers=auth_headers(db_client, "admin@example.com", PASSWORD),
        json={
            "plate_number": "ABC-123",
            "plate_country_code": "NG",
            "vehicle_type": "car",
            "year": 2020,
            "status": "pending",
            "metadata": {},
        },
    )

    assert response.status_code == http_status.HTTP_400_BAD_REQUEST
    assert response.json()["error"]["code"] == "USER_IS_NOT_DRIVER"


def test_admin_create_vehicle_rejects_driver_without_profile(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    driver = create_test_user(
        db_sessionmaker,
        email="driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )

    response = db_client.post(
        f"/api/v1/admin/drivers/{driver.id}/vehicles",
        headers=auth_headers(db_client, "admin@example.com", PASSWORD),
        json={
            "plate_number": "ABC-123",
            "plate_country_code": "NG",
            "vehicle_type": "car",
            "year": 2020,
            "status": "pending",
            "metadata": {},
        },
    )

    assert response.status_code == http_status.HTTP_404_NOT_FOUND
    assert response.json()["error"]["code"] == "DRIVER_PROFILE_NOT_FOUND"


def test_duplicate_normalized_plate_same_country_is_rejected_but_other_country_allowed(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    driver, profile = create_driver_with_profile(db_sessionmaker, "driver@example.com")
    create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number="ABC-123",
        plate_country_code="NG",
    )
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)

    duplicate_response = db_client.post(
        f"/api/v1/admin/drivers/{driver.id}/vehicles",
        headers=headers,
        json={
            "plate_number": "ABC 123",
            "plate_country_code": "NG",
            "vehicle_type": "car",
            "year": 2020,
            "status": "pending",
            "metadata": {},
        },
    )
    other_country_response = db_client.post(
        f"/api/v1/admin/drivers/{driver.id}/vehicles",
        headers=headers,
        json={
            "plate_number": "ABC 123",
            "plate_country_code": "GH",
            "vehicle_type": "car",
            "year": 2020,
            "status": "pending",
            "metadata": {},
        },
    )

    assert duplicate_response.status_code == http_status.HTTP_409_CONFLICT
    assert duplicate_response.json()["error"]["code"] == "DUPLICATE_VEHICLE_PLATE"
    assert other_country_response.status_code == http_status.HTTP_201_CREATED


def test_vehicle_create_validation_rejects_invalid_type_and_status(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    driver, _ = create_driver_with_profile(db_sessionmaker, "driver@example.com")
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)
    base_payload = {
        "plate_number": "ABC-123",
        "plate_country_code": "NG",
        "vehicle_type": "car",
        "year": 2020,
        "status": "pending",
        "metadata": {},
    }

    invalid_type = db_client.post(
        f"/api/v1/admin/drivers/{driver.id}/vehicles",
        headers=headers,
        json={**base_payload, "vehicle_type": "truck"},
    )
    invalid_status = db_client.post(
        f"/api/v1/admin/drivers/{driver.id}/vehicles",
        headers=headers,
        json={**base_payload, "status": "retired"},
    )

    assert invalid_type.status_code == http_status.HTTP_422_UNPROCESSABLE_CONTENT
    assert invalid_status.status_code == http_status.HTTP_422_UNPROCESSABLE_CONTENT
    assert invalid_type.json()["error"]["code"] == "VALIDATION_ERROR"
    assert invalid_status.json()["error"]["code"] == "VALIDATION_ERROR"


def test_staff_add_cars_from_2010_and_never_clear_a_year(db_client, db_sessionmaker) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    driver, profile = create_driver_with_profile(db_sessionmaker, "driver@example.com")
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)
    path = f"/api/v1/admin/drivers/{driver.id}/vehicles"
    payload = {"plate_number": "ABJ-714-KM", "plate_country_code": "NG", "vehicle_type": "car"}
    next_year = date.today().year + 1

    for extra in ({}, {"year": None}, {"year": 2009}, {"year": next_year + 1}):
        refused = db_client.post(path, headers=headers, json=payload | extra)
        assert refused.status_code == 422, (extra, refused.text)
        assert refused.json()["error"]["code"] == "VALIDATION_ERROR"
        if extra.get("year") == 2009:
            assert "Cardvert accepts cars from 2010 or newer." in refused.text
    created = db_client.post(path, headers=headers, json=payload | {"year": 2010})
    assert created.status_code == 201 and created.json()["year"] == 2010
    newest = db_client.post(
        path, headers=headers, json=payload | {"plate_number": "ABJ-715-KM", "year": next_year}
    )
    assert newest.status_code == 201

    # A car recorded without a year is corrected here: any other detail can change
    # without one, but a year is never cleared or set below the rule.
    yearless = create_test_vehicle(db_sessionmaker, driver_profile_id=profile.id, year=None)
    car = f"/api/v1/admin/vehicles/{yearless.id}"
    assert db_client.patch(car, headers=headers, json={"color": "Grey"}).status_code == 200
    cleared = db_client.patch(car, headers=headers, json={"year": None})
    assert cleared.status_code == 400
    assert cleared.json()["error"]["code"] == "INVALID_VEHICLE_UPDATE"
    assert db_client.patch(car, headers=headers, json={"year": 2009}).status_code == 422
    corrected = db_client.patch(car, headers=headers, json={"year": 2010})
    assert corrected.status_code == 200 and corrected.json()["year"] == 2010


def test_driver_can_list_and_retrieve_only_own_vehicles(db_client, db_sessionmaker) -> None:
    driver, profile = create_driver_with_profile(db_sessionmaker, "driver@example.com")
    other_driver, other_profile = create_driver_with_profile(db_sessionmaker, "other@example.com")
    own_vehicle = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number="OWN-123",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    other_vehicle = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=other_profile.id,
        plate_number="OTH-123",
    )
    del driver, other_driver
    headers = auth_headers(db_client, "driver@example.com", PASSWORD)

    list_response = db_client.get("/api/v1/driver/vehicles", headers=headers)
    own_response = db_client.get(f"/api/v1/driver/vehicles/{own_vehicle.id}", headers=headers)
    other_response = db_client.get(f"/api/v1/driver/vehicles/{other_vehicle.id}", headers=headers)

    assert list_response.status_code == http_status.HTTP_200_OK
    data = list_response.json()
    assert set(data) == {"items", "total", "limit", "offset"}
    assert data["total"] == 1
    assert data["items"][0]["id"] == str(own_vehicle.id)
    assert own_response.status_code == http_status.HTTP_200_OK
    assert own_response.json()["id"] == str(own_vehicle.id)
    assert other_response.status_code == http_status.HTTP_404_NOT_FOUND
    assert other_response.json()["error"]["code"] == "VEHICLE_NOT_FOUND"


def test_driver_vehicle_list_requires_existing_profile(db_client, db_sessionmaker) -> None:
    create_test_user(
        db_sessionmaker,
        email="driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )

    response = db_client.get(
        "/api/v1/driver/vehicles",
        headers=auth_headers(db_client, "driver@example.com", PASSWORD),
    )

    assert response.status_code == http_status.HTTP_404_NOT_FOUND
    assert response.json()["error"]["code"] == "DRIVER_PROFILE_NOT_FOUND"


def test_admin_can_list_get_and_update_vehicles(db_client, db_sessionmaker) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    _, profile = create_driver_with_profile(db_sessionmaker, "driver@example.com")
    vehicle = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number="ABC-123",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)

    list_response = db_client.get("/api/v1/admin/vehicles?limit=1&offset=0", headers=headers)
    get_response = db_client.get(f"/api/v1/admin/vehicles/{vehicle.id}", headers=headers)
    update_response = db_client.patch(
        f"/api/v1/admin/vehicles/{vehicle.id}",
        headers=headers,
        json={
            "plate_number": " new 456 ",
            "plate_country_code": "ng",
            "vehicle_type": "car",
            "make": "Honda",
            "model": "Odyssey",
            "year": 2020,
            "color": "Blue",
            "status": "active",
            "metadata": {"inspection": "passed"},
        },
    )

    assert list_response.status_code == http_status.HTTP_200_OK
    data = list_response.json()
    assert set(data) == {"items", "total", "limit", "offset"}
    assert data["total"] == 1
    assert data["limit"] == 1
    assert data["offset"] == 0
    assert "password_hash" not in list_response.text

    assert get_response.status_code == http_status.HTTP_200_OK
    assert get_response.json()["id"] == str(vehicle.id)
    assert "password_hash" not in get_response.text

    assert update_response.status_code == http_status.HTTP_200_OK
    updated = update_response.json()
    assert updated["plate_number"] == "new 456"
    assert updated["plate_number_normalized"] == "NEW456"
    assert updated["plate_country_code"] == "NG"
    assert updated["vehicle_type"] == "car"
    assert updated["status"] == "active"
    assert updated["metadata"] == {"inspection": "passed"}

    for removed in ("van", "minibus", "bus", "motorcycle", "tricycle", "other"):
        refused = db_client.patch(
            f"/api/v1/admin/vehicles/{vehicle.id}",
            headers=headers,
            json={"vehicle_type": removed},
        )
        assert refused.status_code == 422, refused.text
    audit_events = fetch_audit_events(db_sessionmaker)
    assert [event.action for event in audit_events] == ["admin.vehicle.updated"]


def test_vehicle_update_recomputes_plate_and_rejects_duplicates(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    _, profile = create_driver_with_profile(db_sessionmaker, "driver@example.com")
    first_vehicle = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number="ABC-123",
    )
    second_vehicle = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number="XYZ-789",
    )
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)

    response = db_client.patch(
        f"/api/v1/admin/vehicles/{second_vehicle.id}",
        headers=headers,
        json={"plate_number": "ABC 123", "plate_country_code": "NG"},
    )

    assert response.status_code == http_status.HTTP_409_CONFLICT
    assert response.json()["error"]["code"] == "DUPLICATE_VEHICLE_PLATE"
    assert first_vehicle.id != second_vehicle.id


def test_advertiser_and_unauthenticated_users_are_rejected_from_vehicle_endpoints(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(
        db_sessionmaker,
        email="advertiser@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )

    advertiser_response = db_client.get(
        "/api/v1/driver/vehicles",
        headers=auth_headers(db_client, "advertiser@example.com", PASSWORD),
    )
    unauthenticated_response = db_client.get("/api/v1/admin/vehicles")

    assert advertiser_response.status_code == http_status.HTTP_403_FORBIDDEN
    assert advertiser_response.json()["error"]["code"] == "FORBIDDEN_ROLE"
    assert unauthenticated_response.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert unauthenticated_response.json()["error"]["code"] == "AUTHENTICATION_REQUIRED"


def test_pending_car_with_no_documents_is_not_in_review_list_or_badge(db_client, db_sessionmaker):
    # D182: a car with nothing submitted waits on the driver, not on Compliance.
    create_test_user(db_sessionmaker, email="legacy-staff@example.test", password=PASSWORD)
    _, profile = create_driver_with_profile(db_sessionmaker, "legacy-driver@example.test")
    create_test_vehicle(
        db_sessionmaker, driver_profile_id=profile.id, vehicle_status=VehicleStatus.PENDING
    )
    headers = auth_headers(db_client, "legacy-staff@example.test", PASSWORD)
    queue = db_client.get("/api/v1/admin/vehicles?status=pending", headers=headers).json()
    assert queue["total"] == 0 and queue["items"] == []
    assert (
        db_client.get("/api/v1/admin/badge-summary", headers=headers).json()["source_counts"][
            "cars"
        ]
        == 0
    )


@pytest.mark.parametrize(
    "evidence",
    [None, "approved", "expired", "rejected", "lapsed", "changed_facts", "pending_review"],
)
@pytest.mark.parametrize(
    "car_status", [VehicleStatus.PENDING, VehicleStatus.SUSPENDED, VehicleStatus.INACTIVE]
)
def test_restore_uses_current_evidence_and_a_waiting_car_is_refused(
    db_client, db_sessionmaker, evidence, car_status
):
    admin = create_test_user(
        db_sessionmaker, email="activation-staff@example.test", password=PASSWORD
    )
    user, profile = create_driver_with_profile(db_sessionmaker, "activation-driver@example.test")
    car = create_test_vehicle(
        db_sessionmaker, driver_profile_id=profile.id, vehicle_status=car_status
    )
    if evidence:
        from datetime import UTC, datetime, timedelta

        from app.models.kyc import VehicleEvidenceReviewDecision, VehicleEvidenceSubmission

        async def submit_versions():
            async with db_sessionmaker() as session:
                latest_state = "approved" if evidence in {"lapsed", "changed_facts"} else evidence
                for version, state in enumerate(
                    ["expired" if latest_state == "approved" else "approved", latest_state], 1
                ):
                    submission = VehicleEvidenceSubmission(
                        vehicle_id=car.id,
                        version=version,
                        client_request_id=uuid4(),
                        status=state,
                        snapshot_trusted=True,
                        plate_number_snapshot=car.plate_number,
                        plate_number_normalized_snapshot=car.plate_number_normalized,
                        plate_country_code_snapshot=car.plate_country_code,
                        vehicle_type_snapshot=car.vehicle_type,
                        make_snapshot=car.make,
                        model_snapshot=car.model,
                        year_snapshot=car.year,
                        color_snapshot=car.color,
                        created_by_user_id=user.id,
                    )
                    session.add(submission)
                    await session.flush()
                    if state != "pending_review":
                        approved = state == "approved"
                        session.add(
                            VehicleEvidenceReviewDecision(
                                submission_id=submission.id,
                                sequence=1,
                                client_request_id=uuid4(),
                                request_fingerprint=uuid4().hex * 2,
                                decision=state,
                                reason_code="complete_current_evidence"
                                if approved
                                else "expired_evidence"
                                if state == "expired"
                                else "not_roadworthy",
                                owner_match_confirmed=approved,
                                vehicle_identity_confirmed=approved,
                                roadworthy_confirmed=approved,
                                pilot_car_confirmed=approved,
                                documents_readable_confirmed=approved,
                                valid_until=datetime.now(UTC)
                                + timedelta(
                                    days=-1 if evidence == "lapsed" and version == 2 else 30
                                )
                                if approved
                                else None,
                                decided_by_user_id=admin.id,
                            )
                        )
                await session.commit()

        asyncio.run(submit_versions())
    if evidence == "changed_facts":
        changed = db_client.patch(
            f"/api/v1/admin/vehicles/{car.id}",
            headers=auth_headers(db_client, "activation-staff@example.test", PASSWORD),
            json={"make": "Changed make"},
        )
        assert changed.status_code == 200
    response = db_client.patch(
        f"/api/v1/admin/vehicles/{car.id}",
        headers=auth_headers(db_client, "activation-staff@example.test", PASSWORD),
        json={"status": "active"},
    )
    if car_status == VehicleStatus.PENDING:
        # D219: a waiting car becomes active only through document review.
        assert response.status_code == 409, response.text
        assert response.json()["error"]["code"] == "VEHICLE_APPROVAL_REQUIRED"
        assert "fresh submission" in response.json()["error"]["message"]
        if evidence is None:
            created = db_client.post(
                f"/api/v1/admin/drivers/{user.id}/vehicles",
                headers=auth_headers(db_client, "activation-staff@example.test", PASSWORD),
                json={
                    "plate_number": "ABJ-NEW-001",
                    "plate_country_code": "NG",
                    "vehicle_type": "car",
                    "year": 2020,
                    "status": "active",
                },
            )
            assert created.status_code == 201 and created.json()["status"] == "active"
    else:
        # D219: a restore returns the car to Active only on current approved documents.
        assert response.status_code == 200, response.text
        assert response.json()["status"] == ("active" if evidence == "approved" else "pending")


def test_staff_car_filters_keep_owner_and_country_scopes_independent(db_client, db_sessionmaker):
    create_test_user(db_sessionmaker, email="filter-staff@example.test", password=PASSWORD)
    _, first = create_driver_with_profile(db_sessionmaker, "filter-first@example.test")
    _, second = create_driver_with_profile(db_sessionmaker, "filter-second@example.test")
    local = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=first.id,
        plate_number="ABJ-123-KM",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    foreign = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=first.id,
        plate_number="ACC-124-KM",
        plate_country_code="GH",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    other = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=second.id,
        plate_number="ABJ-125-KM",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    headers = auth_headers(db_client, "filter-staff@example.test", PASSWORD)
    for filters, expected in [
        ({"driver_profile_id": str(first.id)}, {str(local.id), str(foreign.id)}),
        ({"plate_country_code": "NG"}, {str(local.id), str(other.id)}),
        ({"driver_profile_id": str(first.id), "plate_country_code": "NG"}, {str(local.id)}),
    ]:
        response = db_client.get(
            "/api/v1/admin/vehicles",
            headers=headers,
            params={"status": "active", "vehicle_type": "car", **filters},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["total"] == len(expected)
        assert {row["id"] for row in body["items"]} == expected


async def _approve_car_until(session, car, driver_user, staff, valid_until):
    """An approved evidence submission for the car whose approval ends at `valid_until`."""
    from app.models.kyc import VehicleEvidenceReviewDecision, VehicleEvidenceSubmission

    submission = VehicleEvidenceSubmission(
        vehicle_id=car.id,
        version=1,
        client_request_id=uuid4(),
        status="approved",
        snapshot_trusted=True,
        plate_number_snapshot=car.plate_number,
        plate_number_normalized_snapshot=car.plate_number_normalized,
        plate_country_code_snapshot=car.plate_country_code,
        vehicle_type_snapshot=car.vehicle_type,
        make_snapshot=car.make,
        model_snapshot=car.model,
        year_snapshot=car.year,
        color_snapshot=car.color,
        created_by_user_id=driver_user.id,
    )
    session.add(submission)
    await session.flush()
    session.add(
        VehicleEvidenceReviewDecision(
            submission_id=submission.id,
            sequence=1,
            client_request_id=uuid4(),
            request_fingerprint=uuid4().hex * 2,
            decision="approved",
            reason_code="complete_current_evidence",
            owner_match_confirmed=True,
            vehicle_identity_confirmed=True,
            roadworthy_confirmed=True,
            pilot_car_confirmed=True,
            documents_readable_confirmed=True,
            valid_until=valid_until,
            decided_by_user_id=staff.id,
        )
    )
    await session.flush()


def test_staff_car_list_approval_ending_window(db_client, db_sessionmaker):
    from datetime import UTC, datetime, timedelta

    admin = create_test_user(db_sessionmaker, email="ending-staff@example.test", password=PASSWORD)
    user, profile = create_driver_with_profile(db_sessionmaker, "ending-driver@example.test")
    now = datetime.now(UTC)
    cars = {}
    for label, plate, days, car_status in [
        ("past", "ABJ-201-KM", -1, VehicleStatus.ACTIVE),
        ("later", "ABJ-202-KM", 6, VehicleStatus.ACTIVE),
        ("soon", "ABJ-203-KM", 2, VehicleStatus.ACTIVE),
        ("beyond", "ABJ-204-KM", 7.05, VehicleStatus.ACTIVE),
        ("inactive", "ABJ-205-KM", 3, VehicleStatus.INACTIVE),
        ("no_approval", "ABJ-206-KM", None, VehicleStatus.ACTIVE),
    ]:
        car = create_test_vehicle(
            db_sessionmaker,
            driver_profile_id=profile.id,
            plate_number=plate,
            vehicle_status=car_status,
        )
        cars[label] = str(car.id)
        if days is None:
            continue

        async def approve(car=car, days=days):
            async with db_sessionmaker() as session:
                await _approve_car_until(session, car, user, admin, now + timedelta(days=days))
                await session.commit()

        asyncio.run(approve())
    headers = auth_headers(db_client, "ending-staff@example.test", PASSWORD)

    response = db_client.get(
        "/api/v1/admin/vehicles", headers=headers, params={"approval_ends_within_days": 7}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 2
    assert [row["id"] for row in body["items"]] == [cars["soon"], cars["later"]]
    assert all(row["approval_valid_until"] for row in body["items"])

    combined = db_client.get(
        "/api/v1/admin/vehicles",
        headers=headers,
        params={"approval_ends_within_days": 7, "q": "202"},
    ).json()
    assert combined["total"] == 1 and [row["id"] for row in combined["items"]] == [cars["later"]]

    assert db_client.get("/api/v1/admin/vehicles", headers=headers).json()["total"] == 6
    for bad in (0, 32):
        rejected = db_client.get(
            "/api/v1/admin/vehicles", headers=headers, params={"approval_ends_within_days": bad}
        )
        assert rejected.status_code == 422


def test_staff_car_list_approval_ending_window_exact_bounds(db_sessionmaker):
    """The window is (now, now + N days]: read in one transaction, so `now()` is one instant."""
    from datetime import timedelta

    from sqlalchemy import func, select

    from app.services.vehicles import list_admin_vehicles

    admin = create_test_user(db_sessionmaker, email="bounds-staff@example.test", password=PASSWORD)
    user, profile = create_driver_with_profile(db_sessionmaker, "bounds-driver@example.test")
    tick = timedelta(microseconds=1)
    ends = {
        "at_now": timedelta(0),
        "just_after_now": tick,
        "at_limit": timedelta(days=7),
        "just_past_limit": timedelta(days=7) + tick,
    }
    cars = {
        label: create_test_vehicle(
            db_sessionmaker,
            driver_profile_id=profile.id,
            plate_number=f"ABJ-30{index}-KM",
            vehicle_status=VehicleStatus.ACTIVE,
        )
        for index, label in enumerate(ends)
    }

    async def read():
        async with db_sessionmaker() as session:
            now = await session.scalar(select(func.now()))
            for label, car in cars.items():
                await _approve_car_until(session, car, user, admin, now + ends[label])
            rows, total = await list_admin_vehicles(
                session,
                limit=50,
                offset=0,
                vehicle_status=None,
                vehicle_type=None,
                plate_country_code=None,
                driver_profile_id=None,
                approval_ends_within_days=7,
            )
            listed = [row[0].id for row in rows]
            await session.rollback()
            return listed, total

    listed, total = asyncio.run(read())
    assert total == 2
    assert listed == [cars["just_after_now"].id, cars["at_limit"].id]


def test_staff_car_list_approval_expired(db_client, db_sessionmaker):
    from datetime import UTC, datetime, timedelta

    admin = create_test_user(db_sessionmaker, email="expired-staff@example.test", password=PASSWORD)
    user, profile = create_driver_with_profile(db_sessionmaker, "expired-driver@example.test")
    now = datetime.now(UTC)
    cars = {}
    for label, plate, days, car_status in [
        ("ended_long_ago", "ABJ-401-KM", -30, VehicleStatus.ACTIVE),
        ("ended_yesterday", "ABJ-402-KM", -1, VehicleStatus.ACTIVE),
        ("still_valid", "ABJ-403-KM", 5, VehicleStatus.ACTIVE),
        ("retired", "ABJ-404-KM", -3, VehicleStatus.INACTIVE),
        ("no_approval", "ABJ-405-KM", None, VehicleStatus.ACTIVE),
        # The expiry check moves a car back to pending once its approval ends.
        ("ended_and_back_in_review", "ABJ-406-KM", -2, VehicleStatus.PENDING),
        ("suspended", "ABJ-407-KM", -4, VehicleStatus.SUSPENDED),
    ]:
        car = create_test_vehicle(
            db_sessionmaker,
            driver_profile_id=profile.id,
            plate_number=plate,
            vehicle_status=car_status,
        )
        cars[label] = str(car.id)
        if days is None:
            continue

        async def approve(car=car, days=days):
            async with db_sessionmaker() as session:
                await _approve_car_until(session, car, user, admin, now + timedelta(days=days))
                await session.commit()

        asyncio.run(approve())
    headers = auth_headers(db_client, "expired-staff@example.test", PASSWORD)

    response = db_client.get(
        "/api/v1/admin/vehicles", headers=headers, params={"approval_expired": True}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 3
    assert [row["id"] for row in body["items"]] == [
        cars["ended_long_ago"],
        cars["ended_and_back_in_review"],
        cars["ended_yesterday"],
    ]
    assert all(row["approval_valid_until"] for row in body["items"])

    searched = db_client.get(
        "/api/v1/admin/vehicles",
        headers=headers,
        params={"approval_expired": True, "q": "402"},
    ).json()
    assert searched["total"] == 1 and [row["id"] for row in searched["items"]] == [
        cars["ended_yesterday"]
    ]

    both = db_client.get(
        "/api/v1/admin/vehicles",
        headers=headers,
        params={"approval_expired": True, "approval_ends_within_days": 7},
    )
    assert both.status_code == 422
    assert both.json()["error"]["code"] == "VALIDATION_ERROR"
    window = db_client.get(
        "/api/v1/admin/vehicles",
        headers=headers,
        params={"approval_expired": False, "approval_ends_within_days": 7},
    ).json()
    assert [row["id"] for row in window["items"]] == [cars["still_valid"]]


def test_staff_car_list_approval_expired_exact_bound(db_sessionmaker):
    """Expired is approval end <= now: read in one transaction, so `now()` is one instant."""
    from datetime import timedelta

    from sqlalchemy import func, select

    from app.services.vehicles import list_admin_vehicles

    admin = create_test_user(db_sessionmaker, email="xbound-staff@example.test", password=PASSWORD)
    user, profile = create_driver_with_profile(db_sessionmaker, "xbound-driver@example.test")
    tick = timedelta(microseconds=1)
    ends = {"just_before_now": -tick, "at_now": timedelta(0), "just_after_now": tick}
    cars = {
        label: create_test_vehicle(
            db_sessionmaker,
            driver_profile_id=profile.id,
            plate_number=f"ABJ-50{index}-KM",
            vehicle_status=VehicleStatus.ACTIVE,
        )
        for index, label in enumerate(ends)
    }

    async def read():
        async with db_sessionmaker() as session:
            now = await session.scalar(select(func.now()))
            for label, car in cars.items():
                await _approve_car_until(session, car, user, admin, now + ends[label])
            rows, total = await list_admin_vehicles(
                session,
                limit=50,
                offset=0,
                vehicle_status=None,
                vehicle_type=None,
                plate_country_code=None,
                driver_profile_id=None,
                approval_expired=True,
            )
            listed = [row[0].id for row in rows]
            await session.rollback()
            return listed, total

    listed, total = asyncio.run(read())
    assert total == 2
    assert listed == [cars["just_before_now"].id, cars["at_now"].id]
