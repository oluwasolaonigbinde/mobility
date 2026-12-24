from conftest import (
    auth_headers,
    create_test_driver_profile,
    create_test_user,
    fetch_audit_events,
)
from starlette import status as http_status

from app.models.driver import DriverOnboardingStatus
from app.models.user import UserRole

PASSWORD = "long-secure-password"


def test_admin_driver_search_matches_phone_without_widening_access(db_client, db_sessionmaker):
    create_test_user(db_sessionmaker, email="phone-staff@example.com", password=PASSWORD)
    driver = create_test_user(
        db_sessionmaker,
        email="phone-driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
        phone="+2348039876543",
    )
    profile = create_test_driver_profile(db_sessionmaker, user_id=driver.id)
    headers = auth_headers(db_client, "phone-staff@example.com", PASSWORD)
    response = db_client.get("/api/v1/admin/drivers", headers=headers, params={"q": "398765"})
    assert response.status_code == 200
    assert response.json()["total"] == 1
    assert response.json()["items"][0]["id"] == str(profile.id)
    assert (
        db_client.get("/api/v1/admin/drivers", headers=headers, params={"q": "%"}).json()["total"]
        == 0
    )
    driver_headers = auth_headers(db_client, "phone-driver@example.com", PASSWORD)
    assert (
        db_client.get(
            "/api/v1/admin/drivers", headers=driver_headers, params={"q": "398765"}
        ).status_code
        == 403
    )


def test_staff_add_a_driver_by_starting_their_application(
    db_client, db_sessionmaker, settings
) -> None:
    """REQ-346 re-check 1: staff add a driver the way Apply does (an invited
    login, a pending profile and application); there is no attach-a-profile
    route and no driver login with a temporary password."""
    from app.core.config import get_settings

    db_client.app.dependency_overrides[get_settings] = lambda: settings
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)
    body = {
        "email": " New.Driver@Example.com ",
        "full_name": "New Driver",
        "phone": "+2348000000000",
        "usual_areas": ["wuse_ii"],
        "country_code": "NG",
    }

    response = db_client.post("/api/v1/admin/drivers", headers=headers, json=body)

    assert response.status_code == http_status.HTTP_201_CREATED, response.text
    data = response.json()
    assert (data["email"], data["full_name"], data["usual_areas"]) == (
        "new.driver@example.com",
        "New Driver",
        ["wuse_ii"],
    )
    assert (data["onboarding_status"], data["stage"], data["login_status"]) == (
        "pending",
        "applied",
        "invited",
    )
    assert "password" not in response.text
    actions = [event.action for event in fetch_audit_events(db_sessionmaker)]
    assert "admin.driver_application.created" in actions

    again = db_client.post("/api/v1/admin/drivers", headers=headers, json=body)
    assert again.status_code == http_status.HTTP_409_CONFLICT
    assert again.json()["error"]["code"] == "DUPLICATE_EMAIL"
    assert len(fetch_audit_events(db_sessionmaker)) == len(actions)
    removed = db_client.post(
        f"/api/v1/admin/drivers/{data['user_id']}/profile", headers=headers, json={}
    )
    assert removed.status_code in {404, 405}


def test_admin_driver_profile_rejects_invalid_onboarding_status(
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
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)
    profile = create_test_driver_profile(db_sessionmaker, user_id=driver.id)
    update_response = db_client.patch(
        f"/api/v1/admin/drivers/{profile.id}",
        headers=headers,
        json={"onboarding_status": "paused"},
    )

    assert update_response.status_code == http_status.HTTP_422_UNPROCESSABLE_CONTENT
    assert update_response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_driver_can_retrieve_and_update_own_profile(db_client, db_sessionmaker) -> None:
    driver = create_test_user(
        db_sessionmaker,
        email="driver@example.com",
        password=PASSWORD,
        full_name="Driver User",
        role=UserRole.DRIVER,
    )
    create_test_driver_profile(
        db_sessionmaker,
        user_id=driver.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
        metadata={"internal": "admin-only"},
    )
    headers = auth_headers(db_client, "driver@example.com", PASSWORD)

    get_response = db_client.get("/api/v1/driver/profile", headers=headers)
    patch_response = db_client.patch(
        "/api/v1/driver/profile",
        headers=headers,
        json={
            "license_number": " NEW-456 ",
            "usual_areas": ["jabi", "garki", "jabi"],
            "country_code": "ng",
        },
    )

    assert get_response.status_code == http_status.HTTP_200_OK
    assert "metadata" not in get_response.json()
    assert get_response.json()["onboarding_status"] == "active"
    assert patch_response.status_code == http_status.HTTP_200_OK
    data = patch_response.json()
    assert data["license_number"] == "NEW-456"
    # Each area once, always in one order.
    assert data["usual_areas"] == ["garki", "jabi"]
    assert data["country_code"] == "NG"
    assert data["onboarding_status"] == "active"
    assert "password_hash" not in patch_response.text
    audit_events = fetch_audit_events(db_sessionmaker)
    assert [event.action for event in audit_events].count("driver.profile.updated") == 1


def test_driver_profile_missing_returns_standard_error(db_client, db_sessionmaker) -> None:
    create_test_user(
        db_sessionmaker,
        email="driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )

    response = db_client.get(
        "/api/v1/driver/profile",
        headers={
            **auth_headers(db_client, "driver@example.com", PASSWORD),
            "X-Request-ID": "req-driver-profile",
        },
    )

    assert response.status_code == http_status.HTTP_404_NOT_FOUND
    assert response.json()["error"] == {
        "code": "DRIVER_PROFILE_NOT_FOUND",
        "message": "Driver profile was not found for the current user",
        "details": {},
        "request_id": "req-driver-profile",
    }


def test_driver_cannot_update_onboarding_status(db_client, db_sessionmaker) -> None:
    driver = create_test_user(
        db_sessionmaker,
        email="driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    create_test_driver_profile(db_sessionmaker, user_id=driver.id)

    response = db_client.patch(
        "/api/v1/driver/profile",
        headers=auth_headers(db_client, "driver@example.com", PASSWORD),
        json={"onboarding_status": "active"},
    )

    assert response.status_code == http_status.HTTP_422_UNPROCESSABLE_CONTENT
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_advertiser_is_rejected_from_driver_profile_endpoints(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(
        db_sessionmaker,
        email="advertiser@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )

    response = db_client.get(
        "/api/v1/driver/profile",
        headers=auth_headers(db_client, "advertiser@example.com", PASSWORD),
    )

    assert response.status_code == http_status.HTTP_403_FORBIDDEN
    assert response.json()["error"]["code"] == "FORBIDDEN_ROLE"


def test_supply_endpoints_reject_unauthenticated_users(db_client) -> None:
    driver_response = db_client.get("/api/v1/driver/profile")
    admin_response = db_client.get("/api/v1/admin/drivers")

    assert driver_response.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert admin_response.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert driver_response.json()["error"]["code"] == "AUTHENTICATION_REQUIRED"
    assert admin_response.json()["error"]["code"] == "AUTHENTICATION_REQUIRED"


def test_admin_can_list_and_update_driver_profiles(db_client, db_sessionmaker) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    driver = create_test_user(
        db_sessionmaker,
        email="driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    profile = create_test_driver_profile(db_sessionmaker, user_id=driver.id)
    headers = auth_headers(db_client, "admin@example.com", PASSWORD)

    list_response = db_client.get("/api/v1/admin/drivers?limit=1&offset=0", headers=headers)
    get_response = db_client.get(f"/api/v1/admin/drivers/{profile.id}", headers=headers)
    update_response = db_client.patch(
        f"/api/v1/admin/drivers/{profile.id}",
        headers=headers,
        json={"usual_areas": ["wuse_ii"], "metadata": {"reviewed": True}},
    )
    # No documents and no car: becoming active is refused (walk fault 1).
    refused = db_client.patch(
        f"/api/v1/admin/drivers/{profile.id}",
        headers=headers,
        json={"onboarding_status": "active"},
    )
    assert refused.status_code == http_status.HTTP_409_CONFLICT
    assert refused.json()["error"]["code"] == "DRIVER_WORK_ELIGIBILITY_INCOMPLETE"

    assert list_response.status_code == http_status.HTTP_200_OK
    data = list_response.json()
    assert set(data) == {"items", "total", "limit", "offset"}
    assert len(data["items"]) == 1
    assert data["total"] == 1
    assert data["limit"] == 1
    assert data["offset"] == 0
    assert "password_hash" not in list_response.text

    assert get_response.status_code == http_status.HTTP_200_OK
    assert get_response.json()["id"] == str(profile.id)
    assert "password_hash" not in get_response.text

    assert update_response.status_code == http_status.HTTP_200_OK
    assert update_response.json()["onboarding_status"] == "pending"
    assert update_response.json()["metadata"] == {"reviewed": True}

    audit_events = fetch_audit_events(db_sessionmaker)
    assert [event.action for event in audit_events] == ["admin.driver_profile.updated"]
