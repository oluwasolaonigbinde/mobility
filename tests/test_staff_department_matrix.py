"""REQ-346 B2/B3: every staff route against single-department logins.

The expected department -> capability table below is written by hand from the
stage 1 capability map (with the R1 ruling that artwork and installation photo
files are readable by all four departments); it is not imported from the app.
"""

import asyncio
from uuid import uuid4

import pytest
from authorization_matrix import Principal, authorization_inventory, concrete_path, request_payload
from conftest import create_test_driver_profile, create_test_organization, create_test_user
from sqlalchemy import func, select
from staff_capability_matrix import MIXED_ROUTES, STAFF_ROUTE_CAPABILITIES

from app.adapters.disbursement import FakeDisbursementAdapter
from app.adapters.payments import FakePaymentGatewayAdapter
from app.api.v1.billing import get_payment_gateway_adapter
from app.api.v1.disbursements import get_disbursement_adapter
from app.core.config import get_settings
from app.core.security import create_access_token
from app.db.base import Base
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutAutomaticAlertKind,
    PayoutAutomaticControl,
)
from app.models.driver import DriverOnboardingStatus
from app.models.notification import Notification
from app.models.user import User, UserRole
from app.services.automatic_payouts import raise_alert

PASSWORD = "long-secure-password"
OPAQUE_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff"

SHARED = {"staff.read", "review_files.view"}
EXPECTED: dict[str, set[str]] = {
    "operations": SHARED
    | {
        "drivers.status",
        "drivers.manage",
        "assignments.manage",
        "installation.submit",
        "campaigns.review",
        "campaigns.operate",
        "campaigns.cancel",
        "reports.download",
    },
    "compliance": SHARED
    | {
        "identity.decide",
        "identity.reveal",
        "vehicle_documents.decide",
        "artwork.review",
        "installation.review",
        "trip_checks.decide",
        "routes.view",
        "drivers.status",
    },
    "finance": SHARED
    | {
        "bank.manage",
        "bank.reveal",
        "quotes.manage",
        "invoices.manage",
        "receipts.manage",
        "settlements.record",
        "funding.approve",
        "budget.resume",
        "pay_terms.manage",
        "payouts.prepare",
        "payouts.approve",
        "payouts.automatic",
        "pay_corrections.manage",
        "advertisers.billing_details",
    },
    "customer_service": SHARED
    | {
        "reports.download",
        "advertisers.billing_details",
        "advertisers.manage",
        "complaints.handle",
        "disputes.reply",
        "driver_contact.manage",
    },
    "none": set(),
}
SUPER_ADMIN_ONLY = {"staff.manage", "audit.read_all", "system.tools", "overview.read"}


def _fingerprint(maker) -> dict[str, int]:
    async def run() -> dict[str, int]:
        async with maker() as session:
            return {
                table.name: int(await session.scalar(select(func.count()).select_from(table)) or 0)
                for table in Base.metadata.sorted_tables
            }

    return asyncio.run(run())


def _headers(client, user: User) -> dict[str, str]:
    settings = client.app.dependency_overrides[get_settings]()
    token = create_access_token(user.id, settings, session_version=user.session_version)[0]
    return {"Authorization": f"Bearer {token}"}


def _staff(maker, client, name: str, departments: list[str]) -> dict[str, str]:
    user = create_test_user(
        maker,
        email=f"{name}-{uuid4().hex[:6]}@example.com",
        password=PASSWORD,
        staff_departments=departments,
    )
    return _headers(client, user)


@pytest.fixture(autouse=True)
def _no_providers(postgis_db_client):
    """Admitted requests never reach a real payment or payout provider."""
    payment, disbursement = FakePaymentGatewayAdapter(), FakeDisbursementAdapter()
    overrides = postgis_db_client.app.dependency_overrides
    overrides[get_payment_gateway_adapter] = lambda: payment
    overrides[get_disbursement_adapter] = lambda: disbursement
    yield


def _send(client, route, headers):
    return client.request(
        route.method,
        concrete_path(route.path, opaque_id=OPAQUE_ID),
        headers={**headers, "Idempotency-Key": OPAQUE_ID, "If-Match": "1"},
        json=request_payload(route),
    )


def _assert_department_refusal(response, key) -> None:
    assert response.status_code == 403, (key, response.status_code, response.text)
    error = response.json()["error"]
    assert error["code"] == "FORBIDDEN_DEPARTMENT", key
    # Discloses nothing beyond who owns the action.
    assert set(error["details"]) == {"departments"}, key
    assert set(error["details"]["departments"]) <= {
        "super_admin",
        "operations",
        "compliance",
        "finance",
        "customer_service",
    }


def test_expected_table_covers_every_capability_once() -> None:
    from app.core.staff_access import DEPARTMENT_CAPABILITIES, Capability

    every = {capability.value for capability in Capability}
    assert len(every) == 39
    held = set().union(*EXPECTED.values())
    assert held | SUPER_ADMIN_ONLY == every
    assert not held & SUPER_ADMIN_ONLY
    # The app's table matches the hand-written one, department by department.
    for department, capabilities in EXPECTED.items():
        if department != "none":
            assert {c.value for c in DEPARTMENT_CAPABILITIES[department]} == capabilities
    assert {c.value for c in DEPARTMENT_CAPABILITIES["super_admin"]} == every


def test_staff_route_table_matches_the_app_exactly() -> None:
    inventory = authorization_inventory()
    staff_routes = {route.key: route for route in inventory if route.principal is Principal.ADMIN}
    admin_paths = {route.key for route in inventory if route.path.startswith("/api/v1/admin/")}
    assert admin_paths == set(staff_routes), "every /api/v1/admin route is a staff route"
    assert set(staff_routes) == set(STAFF_ROUTE_CAPABILITIES)
    for key, route in staff_routes.items():
        assert route.capabilities == STAFF_ROUTE_CAPABILITIES[key], key
    assert len(staff_routes) == 147
    assert len(MIXED_ROUTES) == 7


@pytest.mark.parametrize("department", sorted(EXPECTED))
def test_single_department_login_matrix(
    postgis_db_client, postgis_db_sessionmaker, department
) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    departments = [] if department == "none" else [department]
    headers = _staff(maker, client, f"matrix-{department}", departments)
    held = EXPECTED[department]
    routes = [r for r in authorization_inventory() if r.principal is Principal.ADMIN]
    refused = [r for r in routes if not STAFF_ROUTE_CAPABILITIES[r.key] & held]
    allowed = [r for r in routes if STAFF_ROUTE_CAPABILITIES[r.key] & held]
    if department == "none":
        assert not allowed
    else:
        assert allowed and refused

    before = _fingerprint(maker)
    for route in refused:
        _assert_department_refusal(_send(client, route, headers), route.key)
    assert _fingerprint(maker) == before, "a refusal must have no side effect"

    for route in allowed:
        if route.key in MIXED_ROUTES:
            continue  # decided by what is done: covered case by case below
        response = _send(client, route, headers)
        code = response.json().get("error", {}).get("code") if response.status_code >= 400 else ""
        assert code not in {"FORBIDDEN_DEPARTMENT", "FORBIDDEN_ROLE"}, (
            route.key,
            response.status_code,
            response.text,
        )


def test_super_admin_is_never_refused_on_any_staff_route(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    """Super Admin holds every capability: no staff route, mixed ones included,
    refuses it for department or role."""
    client, maker = postgis_db_client, postgis_db_sessionmaker
    headers = _staff(maker, client, "matrix-super-admin", ["super_admin"])
    routes = [r for r in authorization_inventory() if r.principal is Principal.ADMIN]
    assert len(routes) == len(STAFF_ROUTE_CAPABILITIES) == 147
    for route in routes:
        response = _send(client, route, headers)
        code = response.json().get("error", {}).get("code") if response.status_code >= 400 else ""
        assert code not in {"FORBIDDEN_DEPARTMENT", "FORBIDDEN_ROLE"}, (
            route.key,
            response.status_code,
            response.text,
        )


def _user(maker, role: UserRole, **kwargs) -> User:
    return create_test_user(
        maker, email=f"{role.value}-{uuid4().hex[:6]}@example.com", role=role, **kwargs
    )


def _code(response) -> tuple[int, str | None]:
    body = response.json()
    return response.status_code, body.get("error", {}).get("code")


def test_mixed_m1_create_user_by_account_kind(postgis_db_client, postgis_db_sessionmaker) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    operations = _staff(maker, client, "m1-ops", ["operations"])
    driver = {
        "email": f"m1-driver-{uuid4().hex[:6]}@example.com",
        "password": PASSWORD,
        "full_name": "M1 Driver",
        "role": "driver",
        "status": "active",
    }
    staff_body = {
        **driver,
        "email": f"m1-staff-{uuid4().hex[:6]}@example.com",
        "role": "admin",
        "staff_departments": ["finance"],
        "current_password": PASSWORD,
    }
    before = _fingerprint(maker)
    _assert_department_refusal(
        client.post("/api/v1/admin/users", headers=operations, json=staff_body), "M1 staff"
    )
    # A driver login is never created with a password; a driver is added by
    # starting their application (REQ-346 round 2).
    assert client.post("/api/v1/admin/users", headers=operations, json=driver).status_code == 422
    assert _fingerprint(maker) == before


def test_mixed_m2_update_user_by_target_and_field(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    operations = _staff(maker, client, "m2-ops", ["operations"])
    compliance = _staff(maker, client, "m2-com", ["compliance"])
    service = _staff(maker, client, "m2-cs", ["customer_service"])
    driver = _user(maker, UserRole.DRIVER)
    advertiser = _user(maker, UserRole.ADVERTISER)
    colleague = _user(maker, UserRole.ADMIN, staff_departments=["finance"])

    def patch(headers, user, body):
        return client.patch(f"/api/v1/admin/users/{user.id}", headers=headers, json=body)

    before = _fingerprint(maker)
    # Status of a driver needs drivers.status; name needs drivers.manage; both need both.
    _assert_department_refusal(patch(service, driver, {"full_name": "X"}), "cs driver name")
    _assert_department_refusal(
        patch(compliance, driver, {"full_name": "X", "status": "suspended"}), "com both"
    )
    # Any change to a staff login, or to a role, is Super Admin's.
    _assert_department_refusal(patch(operations, colleague, {"full_name": "X"}), "staff name")
    _assert_department_refusal(patch(operations, driver, {"role": "admin"}), "role")
    # An advertiser's name is Customer Service's; its status Super Admin's.
    _assert_department_refusal(patch(operations, advertiser, {"full_name": "X"}), "adv name")
    _assert_department_refusal(patch(service, advertiser, {"status": "suspended"}), "adv status")
    assert _fingerprint(maker) == before

    assert patch(operations, driver, {"full_name": "Renamed Driver"}).status_code == 200
    assert patch(compliance, driver, {"status": "suspended"}).status_code == 200
    assert patch(service, advertiser, {"full_name": "Renamed Advertiser"}).status_code == 200


def test_mixed_m3_driver_profile_status_versus_profile(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    operations = _staff(maker, client, "m3-ops", ["operations"])
    compliance = _staff(maker, client, "m3-com", ["compliance"])
    # Only an approved (active) driver can be suspended (REQ-346 round 2).
    profile = create_test_driver_profile(
        maker,
        user_id=_user(maker, UserRole.DRIVER).id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
    )
    path = f"/api/v1/admin/drivers/{profile.id}"
    before = _fingerprint(maker)
    _assert_department_refusal(
        client.patch(path, headers=compliance, json={"service_city": "Kano"}), "com city"
    )
    _assert_department_refusal(
        client.patch(
            path,
            headers=compliance,
            json={"service_city": "Kano", "onboarding_status": "suspended"},
        ),
        "com both",
    )
    assert _fingerprint(maker) == before
    assert client.patch(path, headers=operations, json={"service_city": "Kano"}).status_code == 200
    response = client.patch(path, headers=compliance, json={"onboarding_status": "suspended"})
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    ("purpose", "allowed"),
    [
        ("kyc_review", {"compliance"}),
        ("creative_review", {"operations", "compliance", "finance", "customer_service"}),
        ("installation_review", {"operations", "compliance", "finance", "customer_service"}),
        ("security_review", set()),
        ("incident_response", set()),
    ],
)
def test_mixed_m4_file_download_by_purpose(
    postgis_db_client, postgis_db_sessionmaker, purpose, allowed
) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    for department in ("operations", "compliance", "finance", "customer_service"):
        headers = _staff(maker, client, f"m4-{department}", [department])
        response = client.post(
            f"/api/v1/admin/files/{OPAQUE_ID}/download",
            headers=headers,
            json={"purpose": purpose, "reason": "matrix check"},
        )
        if department in allowed:
            # Past the capability check; the made-up file then fails on its own terms.
            assert response.status_code != 403, (purpose, department, response.text)
        else:
            _assert_department_refusal(response, (purpose, department))


def _alert(maker, kind: str, check: str | None) -> PayoutAutomaticAlert:
    async def run() -> PayoutAutomaticAlert:
        async with maker() as session:
            alert = await raise_alert(
                session,
                kind=PayoutAutomaticAlertKind(kind),
                dedupe=(uuid4().hex,),
                detail={"check": check, "count": 1} if check else {"reason": "matrix"},
            )
            assert alert is not None
            await session.commit()
            await session.refresh(alert)
            return alert

    return asyncio.run(run())


def _notified(maker, alert_id) -> set[str]:
    """Emails of everyone the alert's notice went to."""

    async def run() -> set[str]:
        async with maker() as session:
            return set(
                await session.scalars(
                    select(User.email)
                    .join(Notification, Notification.recipient_user_id == User.id)
                    .where(Notification.payload["alert_id"].as_string() == str(alert_id))
                )
            )

    return asyncio.run(run())


@pytest.mark.parametrize(
    ("kind", "check", "owner"),
    [
        ("duplicate_payment", None, "finance"),
        ("business_health", "stuck_payouts", "finance"),
        ("business_health", "stale_trips", "operations"),
        # REQ-346 round 2: GPS alerts belong to Super Admin.
        ("business_health", "gps_rejections", "super_admin"),
        ("business_health", "gps_telemetry_unavailable", "super_admin"),
        ("business_health", "email_unavailable", "super_admin"),
        ("business_health", "unprocessed_webhooks", "super_admin"),
    ],
)
def test_mixed_m6_alerts_listed_and_resolved_by_owner(
    postgis_db_client, postgis_db_sessionmaker, kind, check, owner
) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    logins = {
        department: _staff(maker, client, f"m6-{department}", [department])
        for department in ("operations", "compliance", "finance", "customer_service", "super_admin")
    }
    alert = _alert(maker, kind, check)
    notified = _notified(maker, alert.id)
    assert len(notified) == 1 and notified.pop().startswith(f"m6-{owner}-")
    for department, headers in logins.items():
        listed = client.get("/api/v1/admin/payouts/automatic/alerts", headers=headers)
        assert listed.status_code == 200
        ids = {item["id"] for item in listed.json()["items"]}
        assert (str(alert.id) in ids) == (department in {owner, "super_admin"}), department
    narrowed = client.get(
        "/api/v1/admin/payouts/automatic/alerts",
        headers=logins["super_admin"],
        params={"department": owner},
    )
    assert str(alert.id) in {item["id"] for item in narrowed.json()["items"]}
    for department, headers in logins.items():
        if department in {owner, "super_admin"}:
            continue
        response = client.post(
            f"/api/v1/admin/payouts/automatic/alerts/{alert.id}/resolve",
            headers=headers,
            json={"note": "Followed up by matrix"},
        )
        if department in {"compliance", "customer_service"}:
            _assert_department_refusal(response, department)  # refused at the route gate
        else:
            _assert_department_refusal(response, department)  # refused by the alert's owner
    resolver = logins[owner] if owner != "super_admin" else logins["super_admin"]
    resolved = client.post(
        f"/api/v1/admin/payouts/automatic/alerts/{alert.id}/resolve",
        headers=resolver,
        json={"note": "Followed up by owner"},
    )
    assert resolved.status_code == 200, resolved.text


def test_open_alert_count_follows_the_alert_owner_rule(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    """R4: the status count uses the same owner rule as the alert list."""
    client, maker = postgis_db_client, postgis_db_sessionmaker
    _alert(maker, "business_health", "email_unavailable")  # Super Admin's
    _alert(maker, "duplicate_payment", None)  # Finance's
    # A failed payment is counted in failed_payments, never as an alert (F10).
    _alert(maker, "failed_payment", None)
    logins = {
        department: _staff(maker, client, f"count-{department}", [department])
        for department in ("customer_service", "finance", "super_admin")
    }
    status_path = "/api/v1/admin/payouts/automatic/status"

    def counted(department: str) -> int:
        response = client.get(status_path, headers=logins[department])
        assert response.status_code == 200, response.text
        listed = client.get("/api/v1/admin/payouts/automatic/alerts", headers=logins[department])
        assert response.json()["open_alert_count"] == listed.json()["total"]
        return response.json()["open_alert_count"]

    assert counted("customer_service") == 0
    assert counted("finance") == 1
    assert counted("super_admin") == 2
    _alert(maker, "business_health", "unprocessed_webhooks")  # another system alert
    assert counted("customer_service") == 0
    assert counted("finance") == 1

    async def install_control() -> None:
        async with maker() as session:
            session.add(
                PayoutAutomaticControl(id=1, paused=False, actor_password_fingerprint="0" * 64)
            )
            await session.commit()

    asyncio.run(install_control())
    paused = client.post(
        "/api/v1/admin/payouts/automatic/pause",
        headers=logins["finance"],
        json={"reason": "Owner count check"},
    )
    assert paused.status_code == 200, paused.text
    assert paused.json()["open_alert_count"] == 1


def test_mixed_m7_company_patch_needs_every_implicated_capability(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    finance = _staff(maker, client, "m7-fin", ["finance"])
    service = _staff(maker, client, "m7-cs", ["customer_service"])
    organization, _ = create_test_organization(maker, name="M7 Company")
    path = f"/api/v1/admin/advertiser-organizations/{organization.id}/company"
    before = _fingerprint(maker)
    _assert_department_refusal(
        client.patch(path, headers=finance, json={"industry": "Food"}), "fin ind"
    )
    _assert_department_refusal(
        client.patch(path, headers=finance, json={"billing_email": "a@b.ng", "industry": "Food"}),
        "fin mixed",
    )
    _assert_department_refusal(
        client.patch(path, headers=service, json={"status": "suspended"}), "cs status"
    )
    assert _fingerprint(maker) == before
    assert (
        client.patch(path, headers=finance, json={"billing_email": "ap@m7.ng"}).status_code == 200
    )
    assert client.patch(path, headers=service, json={"industry": "Food"}).status_code == 200
    assert (
        client.patch(
            path, headers=service, json={"billing_email": "x@m7.ng", "industry": "Fd"}
        ).status_code
        == 200
    )


def test_losing_a_department_takes_effect_on_the_next_request(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    client, maker = postgis_db_client, postgis_db_sessionmaker
    user = create_test_user(
        maker, email="mid-session@example.com", password=PASSWORD, staff_departments=["finance"]
    )
    headers = _headers(client, user)
    alerts = "/api/v1/admin/payouts/automatic/pause"
    assert client.get("/api/v1/admin/payout-lines?state=paid", headers=headers).status_code == 200

    async def move_to_operations() -> None:
        async with maker() as session:
            row = await session.get(User, user.id)
            row.staff_departments = ["operations"]
            await session.commit()

    asyncio.run(move_to_operations())
    _assert_department_refusal(
        client.post(
            alerts,
            headers=headers,
            json={"reason": "Pause for matrix"},
        ),
        "lost finance",
    )


@pytest.mark.parametrize(
    ("role", "departments", "expected"),
    [
        (UserRole.ADMIN, ["finance", "compliance"], ["compliance", "finance"]),
        (UserRole.ADMIN, ["super_admin"], ["super_admin"]),
        (UserRole.ADMIN, [], []),
        (UserRole.DRIVER, [], None),
        (UserRole.ADVERTISER, [], None),
    ],
)
def test_me_carries_staff_access_only_for_staff(
    postgis_db_client, postgis_db_sessionmaker, role, departments, expected
) -> None:
    from app.core.staff_access import capabilities_of

    client, maker = postgis_db_client, postgis_db_sessionmaker
    user = create_test_user(
        maker,
        email=f"me-{role.value}-{uuid4().hex[:6]}@example.com",
        password=PASSWORD,
        role=role,
        staff_departments=departments,
    )
    response = client.get("/api/v1/me", headers=_headers(client, user))
    assert response.status_code == 200
    staff = response.json()["staff"]
    if expected is None:
        assert staff is None
        return
    assert staff["departments"] == expected
    held = set().union(*(EXPECTED.get(d, set()) for d in departments))
    if "super_admin" in departments:
        assert set(staff["capabilities"]) == {c.value for c in capabilities_of(["super_admin"])}
    else:
        assert set(staff["capabilities"]) == held
