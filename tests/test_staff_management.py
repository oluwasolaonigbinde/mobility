"""REQ-346 B5: staff logins, departments, and the last Super Admin."""

import asyncio

from conftest import auth_headers, create_test_user, fetch_audit_events, fetch_user_by_email
from sqlalchemy import select

from app.core.errors import AppError
from app.core.rate_limit import NoopLoginRateLimiter
from app.models.audit import AuditEvent
from app.models.user import User, UserRole, UserStatus
from app.schemas.users import UserUpdate
from app.services.account_recovery import request_password_reset, synthetic_password_reset_token
from app.services.report_authorization import REPORT_ACTOR_ID
from app.services.users import update_user

PASSWORD = "long-secure-password"
NOOP_LIMITER = NoopLoginRateLimiter()


def _patch(client, headers, user_id, body):
    return client.patch(f"/api/v1/admin/users/{user_id}", headers=headers, json=body)


def test_staff_login_creation_needs_departments_and_a_password_check(db_client, db_sessionmaker):
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    headers = auth_headers(db_client, owner.email, PASSWORD)
    body = {
        "email": "finance-lead@example.com",
        "password": PASSWORD,
        "full_name": "Finance Lead",
        "role": "admin",
        "status": "active",
        "current_password": PASSWORD,
    }

    missing = db_client.post("/api/v1/admin/users", headers=headers, json=body)
    assert missing.status_code == 422
    unproven = db_client.post(
        "/api/v1/admin/users",
        headers=headers,
        json={**body, "staff_departments": ["finance"], "current_password": "wrong-password"},
    )
    assert unproven.status_code == 401
    assert fetch_user_by_email(db_sessionmaker, body["email"]) is None

    created = db_client.post(
        "/api/v1/admin/users",
        headers=headers,
        json={**body, "staff_departments": ["finance", "compliance"]},
    )
    assert created.status_code == 201, created.text
    assert created.json()["staff_departments"] == ["compliance", "finance"]
    [event] = [e for e in fetch_audit_events(db_sessionmaker) if e.action == "admin.user.created"]
    assert event.event_metadata["staff_departments"] == ["compliance", "finance"]
    assert event.actor_departments == ["super_admin"]

    listed = db_client.get(
        "/api/v1/admin/users", headers=headers, params={"department": "compliance"}
    )
    assert [item["email"] for item in listed.json()["items"]] == ["finance-lead@example.com"]


def test_department_change_needs_a_password_check_and_ends_the_staff_sessions(
    db_client, db_sessionmaker
) -> None:
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    colleague = create_test_user(
        db_sessionmaker,
        email="ops@example.com",
        password=PASSWORD,
        staff_departments=["operations"],
    )
    headers = auth_headers(db_client, owner.email, PASSWORD)
    colleague_headers = auth_headers(db_client, colleague.email, PASSWORD)

    refused = _patch(db_client, headers, colleague.id, {"staff_departments": ["finance"]})
    assert refused.status_code == 401
    empty = _patch(
        db_client, headers, colleague.id, {"staff_departments": [], "current_password": PASSWORD}
    )
    assert empty.status_code == 422
    assert empty.json()["error"]["code"] == "STAFF_DEPARTMENTS_REQUIRED"
    assert db_client.get("/api/v1/me", headers=colleague_headers).status_code == 200

    changed = _patch(
        db_client,
        headers,
        colleague.id,
        {"staff_departments": ["finance"], "current_password": PASSWORD},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["staff_departments"] == ["finance"]
    assert db_client.get("/api/v1/me", headers=colleague_headers).status_code == 401
    [event] = [e for e in fetch_audit_events(db_sessionmaker) if e.action == "admin.user.updated"]
    assert event.event_metadata["staff_departments_before"] == ["operations"]
    assert event.event_metadata["staff_departments_after"] == ["finance"]

    # A staff login can't become a driver (drivers come only from an
    # application, REQ-346 re-check 1); a driver can't be given a department.
    demoted = _patch(
        db_client, headers, colleague.id, {"role": "driver", "current_password": PASSWORD}
    )
    assert demoted.status_code == 409, demoted.text
    assert demoted.json()["error"]["code"] == "DRIVER_LOGIN_REQUIRES_APPLICATION"
    assert fetch_user_by_email(db_sessionmaker, colleague.email).staff_departments == ["finance"]
    driver = create_test_user(
        db_sessionmaker, email="r1-driver@example.com", password=PASSWORD, role=UserRole.DRIVER
    )
    given = _patch(db_client, headers, driver.id, {"staff_departments": ["finance"]})
    assert given.status_code == 422
    assert given.json()["error"]["code"] == "STAFF_DEPARTMENTS_NOT_ALLOWED"


def test_no_one_changes_their_own_status_role_or_departments(db_client, db_sessionmaker):
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    headers = auth_headers(db_client, owner.email, PASSWORD)
    for body in (
        {"staff_departments": ["finance"], "current_password": PASSWORD},
        {"status": "suspended"},
        {"role": "driver", "current_password": PASSWORD},
    ):
        response = _patch(db_client, headers, owner.id, body)
        assert response.status_code == 409, body
        assert response.json()["error"]["code"] == "SELF_LOGIN_CHANGE_FORBIDDEN"
    assert _patch(db_client, headers, owner.id, {"full_name": "Owner Renamed"}).status_code == 200
    assert fetch_user_by_email(db_sessionmaker, owner.email).staff_departments == ["super_admin"]


def test_user_detail_says_what_the_caller_may_change(db_client, db_sessionmaker):
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    colleague = create_test_user(
        db_sessionmaker, email="cs@example.com", staff_departments=["customer_service"]
    )
    driver = create_test_user(db_sessionmaker, email="driver@example.com", role=UserRole.DRIVER)
    headers = auth_headers(db_client, owner.email, PASSWORD)

    def flags(user_id):
        response = db_client.get(f"/api/v1/admin/users/{user_id}", headers=headers)
        assert response.status_code == 200, response.text
        body = response.json()
        return (
            body["can_change_departments"],
            body["can_change_status"],
            body["can_set_temporary_password"],
        )

    assert flags(owner.id) == (False, False, False)
    assert flags(colleague.id) == (True, True, True)
    assert flags(driver.id) == (False, True, False)
    suspended = create_test_user(
        db_sessionmaker,
        email="suspended@example.com",
        staff_departments=["finance"],
        user_status=UserStatus.SUSPENDED,
    )
    assert flags(suspended.id) == (True, True, False)

    async def add_report_account() -> None:
        async with db_sessionmaker() as session:
            session.add(
                User(
                    id=REPORT_ACTOR_ID,
                    email="reports@cardvert.invalid",
                    password_hash="unused",
                    full_name="Cardvert (reports)",
                    role=UserRole.ADMIN,
                    status=UserStatus.ACTIVE,
                )
            )
            await session.commit()

    asyncio.run(add_report_account())
    hidden = db_client.get(f"/api/v1/admin/users/{REPORT_ACTOR_ID}", headers=headers)
    assert hidden.status_code == 404
    cs_headers = auth_headers(db_client, colleague.email, PASSWORD)
    refused = db_client.get(f"/api/v1/admin/users/{owner.id}", headers=cs_headers)
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "FORBIDDEN_DEPARTMENT"


def test_the_last_active_super_admin_cannot_be_removed(postgis_db_sessionmaker) -> None:
    only = create_test_user(postgis_db_sessionmaker, email="only@example.com")

    async def scenario() -> None:
        # Without an actor only a status change is possible (department and role
        # changes need a password check); through the API the actor is always a
        # Super Admin who cannot change their own login.
        for change in (
            UserUpdate(status=UserStatus.SUSPENDED),
            UserUpdate(status=UserStatus.DISABLED),
        ):
            async with postgis_db_sessionmaker() as session:
                try:
                    await update_user(session, only.id, change)
                    raise AssertionError("the last Super Admin was removed")
                except AppError as exc:
                    assert exc.code == "LAST_SUPER_ADMIN"
                    await session.rollback()
        async with postgis_db_sessionmaker() as session:
            stored = await session.get(User, only.id)
            assert stored.status == UserStatus.ACTIVE
            assert stored.staff_departments == ["super_admin"]

    asyncio.run(scenario())


def test_two_super_admins_removing_each_other_leaves_one(postgis_db_sessionmaker) -> None:
    """Real PostgreSQL race: both lock actor and target in id order, so the second
    waits, then finds its own authority gone and changes nothing."""
    first = create_test_user(postgis_db_sessionmaker, email="first@example.com", password=PASSWORD)
    second = create_test_user(
        postgis_db_sessionmaker, email="second@example.com", password=PASSWORD
    )

    async def remove(session, actor: User, target: User) -> None:
        await update_user(
            session,
            target.id,
            UserUpdate(staff_departments=["finance"], current_password=PASSWORD),
            actor_user_id=actor.id,
            actor_session_version=actor.session_version,
            rate_limiter=NOOP_LIMITER,
            client_ip="203.0.113.46",
        )

    async def contender() -> str:
        async with postgis_db_sessionmaker() as session:
            try:
                await remove(session, second, first)
                await session.commit()
                return "removed"
            except AppError as exc:
                await session.rollback()
                return exc.code

    async def scenario() -> None:
        async with postgis_db_sessionmaker() as session:
            await remove(session, first, second)
            racing = asyncio.create_task(contender())
            await asyncio.sleep(0.2)
            assert not racing.done(), "the second removal must wait for the first"
            await session.commit()
        # The second actor's own departments (and session) changed under it.
        assert await racing in {"SESSION_REVOKED", "FORBIDDEN_DEPARTMENT"}
        async with postgis_db_sessionmaker() as session:
            rows = (await session.scalars(select(User).order_by(User.email))).all()
            assert [(row.email, row.staff_departments) for row in rows] == [
                ("first@example.com", ["super_admin"]),
                ("second@example.com", ["finance"]),
            ]

    asyncio.run(scenario())


TEMPORARY = "temporary-password-1"
CHOSEN = "their-own-new-password"
SET_ACTION = "admin.user.temporary_password_set"


def _set_temporary(client, headers, user_id, body=None):
    return client.post(
        f"/api/v1/admin/users/{user_id}/temporary-password",
        headers=headers,
        json=body or {"password": TEMPORARY, "current_password": PASSWORD},
    )


def _login(client, email, password):
    return client.post("/api/v1/auth/login", json={"email": email, "password": password})


def _reset_link(maker, settings, user) -> str:
    """A real password-reset link, issued for the login's current sessions."""

    async def issue() -> str:
        async with maker() as session:
            stored = await session.get(User, user.id)
            reset = await request_password_reset(
                session, email=stored.email, client_ip="203.0.113.10", settings=settings
            )
            assert reset is not None
            await session.commit()
            return synthetic_password_reset_token(
                reset, stored, settings, synthetic_test_authority=True
            )

    return asyncio.run(issue())


def _password_state(maker, email):
    user = fetch_user_by_email(maker, email)
    return user.password_hash, user.session_version, user.must_change_password, user.status


def _all_events(maker, action):
    async def fetch():
        async with maker() as session:
            rows = await session.scalars(select(AuditEvent).where(AuditEvent.action == action))
            return list(rows)

    return asyncio.run(fetch())


def test_super_admin_sets_a_temporary_password_and_the_staff_member_must_replace_it(
    db_client, db_sessionmaker, settings
) -> None:
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    colleague = create_test_user(
        db_sessionmaker,
        email="ops@example.com",
        password=PASSWORD,
        staff_departments=["operations"],
    )
    headers = auth_headers(db_client, owner.email, PASSWORD)
    old_headers = auth_headers(db_client, colleague.email, PASSWORD)
    bystander = create_test_user(
        db_sessionmaker, email="cs@example.com", staff_departments=["customer_service"]
    )
    link = _reset_link(db_sessionmaker, settings, colleague)
    bystander_link = _reset_link(db_sessionmaker, settings, bystander)

    done = _set_temporary(db_client, headers, colleague.id)

    assert done.status_code == 200, done.text
    assert done.json()["must_change_password"] is True
    assert TEMPORARY not in done.text
    # Every earlier session, refresh through it, and reset link stops working.
    assert db_client.get("/api/v1/me", headers=old_headers).status_code == 401
    assert db_client.post("/api/v1/auth/refresh", headers=old_headers).status_code == 401
    stale_link = db_client.post(
        "/api/v1/auth/password-reset/complete", json={"token": link, "new_password": CHOSEN}
    )
    assert stale_link.status_code == 400
    assert stale_link.json()["error"]["code"] == "PASSWORD_RESET_INVALID"
    # The same kind of link still works for a login nobody touched.
    untouched = db_client.post(
        "/api/v1/auth/password-reset/complete",
        json={"token": bystander_link, "new_password": CHOSEN},
    )
    assert untouched.status_code == 200, untouched.text
    assert _login(db_client, colleague.email, PASSWORD).status_code == 401

    # The temporary password signs in, but only to choose a new one.
    login = _login(db_client, colleague.email, TEMPORARY)
    assert login.status_code == 200, login.text
    assert login.json()["user"]["must_change_password"] is True
    temporary_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    blocked = db_client.get("/api/v1/admin/users", headers=temporary_headers)
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "PASSWORD_CHANGE_REQUIRED"
    changed = db_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": TEMPORARY, "new_password": CHOSEN},
        headers=temporary_headers,
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["user"]["must_change_password"] is False
    chosen_headers = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    assert db_client.get("/api/v1/admin/users", headers=chosen_headers).status_code == 200

    [event] = _all_events(db_sessionmaker, SET_ACTION)
    assert event.actor_user_id == owner.id
    assert (event.entity_type, event.entity_id) == ("user", str(colleague.id))
    assert event.event_metadata == {"sessions_revoked": True}
    listed = db_client.get(
        "/api/v1/admin/audit-events", headers=headers, params={"actor_user_id": str(owner.id)}
    )
    assert SET_ACTION in [item["action"] for item in listed.json()["items"]]
    assert TEMPORARY not in listed.text


def test_temporary_password_is_refused_without_changing_the_login(
    db_client, db_sessionmaker
) -> None:
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    colleague = create_test_user(
        db_sessionmaker,
        email="ops@example.com",
        password=PASSWORD,
        staff_departments=["operations"],
    )
    suspended = create_test_user(
        db_sessionmaker,
        email="suspended@example.com",
        staff_departments=["finance"],
        user_status=UserStatus.SUSPENDED,
    )
    invited = create_test_user(
        db_sessionmaker,
        email="invited@example.com",
        staff_departments=["finance"],
        user_status=UserStatus.INVITED,
    )
    driver = create_test_user(db_sessionmaker, email="driver@example.com", role=UserRole.DRIVER)
    headers = auth_headers(db_client, owner.email, PASSWORD)
    colleague_headers = auth_headers(db_client, colleague.email, PASSWORD)
    emails = [u.email for u in (owner, colleague, suspended, invited, driver)]
    before = {email: _password_state(db_sessionmaker, email) for email in emails}

    def refused(response, status_code, code):
        assert response.status_code == status_code, response.text
        assert response.json()["error"]["code"] == code

    # Not a Super Admin.
    refused(_set_temporary(db_client, colleague_headers, owner.id), 403, "FORBIDDEN_DEPARTMENT")
    # The caller's own login, another role, and logins that are not active.
    refused(_set_temporary(db_client, headers, owner.id), 409, "SELF_LOGIN_CHANGE_FORBIDDEN")
    refused(_set_temporary(db_client, headers, driver.id), 409, "STAFF_LOGIN_REQUIRED")
    refused(_set_temporary(db_client, headers, suspended.id), 409, "USER_NOT_ACTIVE")
    refused(_set_temporary(db_client, headers, invited.id), 409, "USER_NOT_ACTIVE")
    refused(
        _set_temporary(db_client, headers, "3f2b8c1e-5d47-4a9b-8e21-7c6d5b4a3f10"),
        404,
        "USER_NOT_FOUND",
    )
    # The caller's own password is wrong or missing.
    refused(
        _set_temporary(
            db_client, headers, colleague.id, {"password": TEMPORARY, "current_password": "wrong"}
        ),
        401,
        "INVALID_CREDENTIALS",
    )
    assert (
        _set_temporary(db_client, headers, colleague.id, {"password": TEMPORARY}).status_code == 422
    )
    # Too short, or the password the login already has.
    refused(
        _set_temporary(
            db_client, headers, colleague.id, {"password": "short", "current_password": PASSWORD}
        ),
        400,
        "PASSWORD_TOO_SHORT",
    )
    refused(
        _set_temporary(
            db_client, headers, colleague.id, {"password": PASSWORD, "current_password": PASSWORD}
        ),
        400,
        "PASSWORD_REUSE",
    )

    assert {email: _password_state(db_sessionmaker, email) for email in emails} == before
    assert _all_events(db_sessionmaker, SET_ACTION) == []
    assert db_client.get("/api/v1/me", headers=colleague_headers).status_code == 200


def test_automatic_account_gets_no_temporary_password(db_client, db_sessionmaker) -> None:
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    headers = auth_headers(db_client, owner.email, PASSWORD)

    async def add_report_account() -> None:
        async with db_sessionmaker() as session:
            session.add(
                User(
                    id=REPORT_ACTOR_ID,
                    email="reports@cardvert.invalid",
                    password_hash="unused",
                    full_name="Cardvert (reports)",
                    role=UserRole.ADMIN,
                    status=UserStatus.ACTIVE,
                )
            )
            await session.commit()

    asyncio.run(add_report_account())
    response = _set_temporary(db_client, headers, REPORT_ACTOR_ID)
    assert response.status_code == 404
    assert (
        fetch_user_by_email(db_sessionmaker, "reports@cardvert.invalid").password_hash == "unused"
    )
