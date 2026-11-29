import asyncio
import itertools
import os
import re
import threading
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from conftest import (
    auth_headers,
    create_test_organization,
    create_test_user,
    fetch_auth_audit_events,
    fetch_user_by_email,
)
from fastapi.routing import APIRoute
from redis import Redis as SyncRedis
from redis.asyncio import Redis
from starlette import status as http_status

from app.api.v1.dependencies import get_current_user, get_login_rate_limiter, oauth2_scheme
from app.api.v1.project_feedback import optional_submitter_user_id
from app.core.config import Settings
from app.core.rate_limit import RateLimitDecision, RedisLoginRateLimiter
from app.models.user import UserRole, UserStatus
from app.services.users import get_user_by_email

PASSWORD = "long-secure-password"
NEW_PASSWORD = "different-secure-password"
REQUIRED_ACCESS_TOKEN_CLAIMS = ("sub", "exp", "iat", "auth_time", "sv")


def access_token_claims(user, *, now: datetime | None = None) -> dict[str, object]:
    now = now or datetime.now(UTC)
    issued_at = int(now.timestamp()) - 1
    return {
        "sub": str(user.id),
        "exp": issued_at + 1800,
        "iat": issued_at,
        "auth_time": issued_at,
        "sv": user.session_version,
    }


def signed_access_token(settings, claims: dict[str, object]) -> str:
    return jwt.encode(
        claims,
        settings.jwt_secret_key,
        algorithm=settings.jwt_algorithm,
    )


def assert_invalid_token(response, *, request_id: str) -> None:
    assert response.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert response.json()["error"] == {
        "code": "INVALID_TOKEN",
        "message": "Invalid authentication token",
        "details": {},
        "request_id": request_id,
    }


def dependency_calls(dependant) -> set[object]:
    calls = {dependant.call}
    for dependency in dependant.dependencies:
        calls.update(dependency_calls(dependency))
    return calls


def included_api_routes(routes, prefix: str = ""):
    for route in routes:
        if isinstance(route, APIRoute):
            yield f"{prefix}{route.path}", route
            continue
        original_router = getattr(route, "original_router", None)
        include_context = getattr(route, "include_context", None)
        if original_router is not None and include_context is not None:
            yield from included_api_routes(
                original_router.routes,
                f"{prefix}{include_context.prefix}",
            )


def set_must_change_password(db_sessionmaker, email: str) -> None:
    async def update() -> None:
        async with db_sessionmaker() as session:
            user = await get_user_by_email(session, email)
            assert user is not None
            user.must_change_password = True
            await session.commit()

    asyncio.run(update())


def test_login_succeeds_with_correct_credentials(db_client, db_sessionmaker) -> None:
    create_test_user(
        db_sessionmaker,
        email="Admin@Example.com",
        password=PASSWORD,
        full_name="Admin User",
        role=UserRole.ADMIN,
    )

    response = db_client.post(
        "/api/v1/auth/login",
        json={"email": "ADMIN@example.com", "password": PASSWORD},
    )

    assert response.status_code == http_status.HTTP_200_OK
    data = response.json()
    assert data["access_token"]
    assert data["token_type"] == "bearer"
    assert data["expires_in"] == 3600
    assert data["user"] == {
        "id": data["user"]["id"],
        "email": "admin@example.com",
        "full_name": "Admin User",
        "role": "admin",
        "status": "active",
        "must_change_password": False,
    }
    assert "password_hash" not in response.text


def test_login_fails_with_bad_password(db_client, db_sessionmaker) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)

    response = db_client.post(
        "/api/v1/auth/login",
        json={"email": "admin@example.com", "password": "wrong-password"},
    )

    assert response.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert response.json()["error"]["code"] == "INVALID_CREDENTIALS"


def test_unknown_and_wrong_password_paths_both_verify_argon2(
    db_client,
    db_sessionmaker,
    monkeypatch,
) -> None:
    create_test_user(db_sessionmaker, email="known@example.com", password=PASSWORD)
    from app.core import security
    from app.services import auth as auth_service

    calls: list[tuple[str, int]] = []
    original = security.verify_password

    def recording_verify(password: str, password_hash: str) -> bool:
        calls.append((password, threading.get_ident()))
        return original(password, password_hash)

    loop_threads: list[int] = []
    original_audit = auth_service.create_audit_event

    async def recording_audit(*args, **kwargs):
        loop_threads.append(threading.get_ident())
        return await original_audit(*args, **kwargs)

    monkeypatch.setattr(auth_service, "create_audit_event", recording_audit)
    # The unknown-user equaliser verifies through the auth module's import; the
    # known-user path verifies through the security module's async helper.
    monkeypatch.setattr(auth_service, "verify_password", recording_verify)
    monkeypatch.setattr(security, "verify_password", recording_verify)
    missing = db_client.post(
        "/api/v1/auth/login",
        json={"email": "missing@example.com", "password": "wrong"},
    )
    wrong = db_client.post(
        "/api/v1/auth/login",
        json={"email": "known@example.com", "password": "wrong"},
    )
    assert missing.status_code == wrong.status_code == 401
    assert [password for password, _ in calls] == ["wrong", "wrong"]
    assert loop_threads and not {thread for _, thread in calls} & set(loop_threads)


def test_password_work_runs_in_threads_bounded_by_the_limiter(monkeypatch) -> None:
    from app.core import security

    release = threading.Event()
    running: list[int] = []
    peak: list[int] = []
    guard = threading.Lock()

    def blocking_hash(password: str) -> str:
        with guard:
            running.append(threading.get_ident())
            peak.append(len(running))
        release.wait(timeout=10)
        with guard:
            running.remove(threading.get_ident())
        return f"hash-{password}"

    real_hash = security.hash_password("right-password")
    monkeypatch.setattr(security, "hash_password", blocking_hash)

    async def exercise() -> list[str]:
        loop_thread = threading.get_ident()
        tasks = [asyncio.create_task(security.hash_password_async(str(n))) for n in range(6)]
        while security._PASSWORD_WORK_LIMITER.borrowed_tokens < 4:
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.05)
        assert security._PASSWORD_WORK_LIMITER.borrowed_tokens == 4
        assert loop_thread not in running
        release.set()
        return await asyncio.gather(*tasks)

    assert asyncio.run(exercise()) == [f"hash-{n}" for n in range(6)]
    assert max(peak) == 4
    assert asyncio.run(security.verify_password_async("right-password", real_hash)) is True
    assert asyncio.run(security.verify_password_async("wrong-password", real_hash)) is False


def test_password_timing_equalizer_is_warmed_once(monkeypatch) -> None:
    from app.services import auth as auth_service

    calls: list[str] = []
    auth_service._timing_equalizer_hash.cache_clear()
    monkeypatch.setattr(
        auth_service,
        "hash_password",
        lambda value: calls.append(value) or "synthetic-equalizer-hash",
    )
    try:
        auth_service.warm_password_timing_equalizer()
        auth_service.warm_password_timing_equalizer()
    finally:
        auth_service._timing_equalizer_hash.cache_clear()
    assert calls == ["cardvert-timing-equalizer-not-a-real-password"]


def test_only_production_app_creation_prewarms_password_equalizer(settings, monkeypatch) -> None:
    from app import main as main_module

    calls: list[str] = []
    monkeypatch.setattr(
        main_module,
        "warm_password_timing_equalizer",
        lambda: calls.append("warmed"),
    )
    main_module.create_app(settings.model_copy(update={"environment": "test"}))
    assert calls == []
    main_module.create_app(settings.model_copy(update={"environment": "production"}))
    assert calls == ["warmed"]


def test_production_cold_start_populates_password_equalizer_cache(settings) -> None:
    from app import main as main_module
    from app.services import auth as auth_service

    auth_service._timing_equalizer_hash.cache_clear()
    main_module.create_app(settings.model_copy(update={"environment": "production"}))
    assert auth_service._timing_equalizer_hash.cache_info().currsize == 1


@pytest.mark.parametrize(
    "user_status",
    [UserStatus.DISABLED, UserStatus.SUSPENDED],
)
def test_login_fails_for_disabled_or_suspended_user(
    db_client,
    db_sessionmaker,
    user_status: UserStatus,
) -> None:
    create_test_user(
        db_sessionmaker,
        email=f"{user_status}@example.com",
        password=PASSWORD,
        user_status=user_status,
    )

    response = db_client.post(
        "/api/v1/auth/login",
        json={"email": f"{user_status}@example.com", "password": PASSWORD},
    )

    assert response.status_code == http_status.HTTP_403_FORBIDDEN
    assert response.json()["error"]["code"] == "USER_NOT_ACTIVE"


def test_password_hash_is_not_plaintext(db_sessionmaker) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)

    stored_user = fetch_user_by_email(db_sessionmaker, "admin@example.com")

    assert stored_user is not None
    assert stored_user.password_hash != PASSWORD
    assert stored_user.password_hash.startswith("$argon2")


def test_me_requires_authentication(db_client) -> None:
    response = db_client.get("/api/v1/me", headers={"X-Request-ID": "req-auth"})

    assert response.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert response.json()["error"] == {
        "code": "AUTHENTICATION_REQUIRED",
        "message": "Authentication credentials were not provided",
        "details": {},
        "request_id": "req-auth",
    }


def test_forced_password_change_revokes_old_session_and_returns_working_token(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(
        db_sessionmaker,
        email="forced@example.com",
        password=PASSWORD,
        role=UserRole.ADMIN,
    )
    set_must_change_password(db_sessionmaker, "forced@example.com")

    login = db_client.post(
        "/api/v1/auth/login",
        json={"email": "forced@example.com", "password": PASSWORD},
    )
    assert login.status_code == 200
    assert login.json()["user"]["must_change_password"] is True
    old_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    blocked = db_client.get("/api/v1/admin/users", headers=old_headers)
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "PASSWORD_CHANGE_REQUIRED"
    assert db_client.get("/api/v1/me", headers=old_headers).status_code == 200

    changed = db_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        headers=old_headers,
    )
    assert changed.status_code == 200
    assert changed.json()["user"]["must_change_password"] is False
    new_headers = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    assert db_client.get("/api/v1/me", headers=new_headers).status_code == 200
    revoked = db_client.get("/api/v1/me", headers=old_headers)
    assert revoked.status_code == 401
    assert revoked.json()["error"]["code"] == "SESSION_REVOKED"

    relogin = db_client.post(
        "/api/v1/auth/login",
        json={"email": "forced@example.com", "password": NEW_PASSWORD},
    )
    assert relogin.status_code == 200


def test_change_password_rejects_wrong_current_short_and_reused_password(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="password@example.com", password=PASSWORD)
    headers = auth_headers(db_client, "password@example.com", PASSWORD)

    wrong = db_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": "wrong", "new_password": NEW_PASSWORD},
        headers=headers,
    )
    assert wrong.status_code == 400
    assert wrong.json()["error"]["code"] == "CURRENT_PASSWORD_INCORRECT"

    failed_changes = [
        event
        for event in fetch_auth_audit_events(db_sessionmaker)
        if event.action == "auth.password.change_failed"
    ]
    assert len(failed_changes) == 1
    assert failed_changes[0].event_metadata["reason"] == "current_password_incorrect"

    short = db_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": PASSWORD, "new_password": "short"},
        headers=headers,
    )
    assert short.status_code == 400
    assert short.json()["error"]["code"] == "PASSWORD_TOO_SHORT"

    reused = db_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": PASSWORD, "new_password": PASSWORD},
        headers=headers,
    )
    assert reused.status_code == 400
    assert reused.json()["error"]["code"] == "PASSWORD_REUSE"


def test_refresh_preserves_authentication_and_returns_a_new_token(
    db_client,
    db_sessionmaker,
) -> None:
    create_test_user(db_sessionmaker, email="refresh@example.com", password=PASSWORD)
    login = db_client.post(
        "/api/v1/auth/login",
        json={"email": "refresh@example.com", "password": PASSWORD},
    )
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    refreshed = db_client.post("/api/v1/auth/refresh", headers=headers)

    assert refreshed.status_code == 200
    assert refreshed.json()["access_token"]
    refreshed_headers = {"Authorization": f"Bearer {refreshed.json()['access_token']}"}
    assert db_client.get("/api/v1/me", headers=refreshed_headers).status_code == 200
    assert [event.action for event in fetch_auth_audit_events(db_sessionmaker)].count(
        "auth.session.refreshed"
    ) == 1


@pytest.mark.parametrize("claim", REQUIRED_ACCESS_TOKEN_CLAIMS)
@pytest.mark.parametrize("case", ["missing", "null"])
def test_protected_route_rejects_missing_or_null_required_claim(
    db_client,
    db_sessionmaker,
    settings,
    claim: str,
    case: str,
) -> None:
    user = create_test_user(
        db_sessionmaker,
        email=f"{case}-{claim.replace('_', '-')}@example.com",
        password=PASSWORD,
    )
    claims = access_token_claims(user)
    if case == "missing":
        claims.pop(claim)
    else:
        claims[claim] = None
    request_id = f"invalid-{case}-{claim}"

    response = db_client.get(
        "/api/v1/me",
        headers={
            "Authorization": f"Bearer {signed_access_token(settings, claims)}",
            "X-Request-ID": request_id,
        },
    )

    assert_invalid_token(response, request_id=request_id)


@pytest.mark.parametrize("claim", ["exp", "iat", "auth_time", "sv"])
@pytest.mark.parametrize(
    ("case", "invalid_value"),
    [("boolean", True), ("stringified-number", "1"), ("float", 1.0)],
)
def test_protected_route_rejects_coercible_numeric_claims(
    db_client,
    db_sessionmaker,
    settings,
    claim: str,
    case: str,
    invalid_value: object,
) -> None:
    user = create_test_user(
        db_sessionmaker,
        email=f"{case}-{claim.replace('_', '-')}@example.com",
        password=PASSWORD,
    )
    claims = access_token_claims(user)
    claims[claim] = invalid_value
    request_id = f"invalid-{case}-{claim}"

    response = db_client.get(
        "/api/v1/me",
        headers={
            "Authorization": f"Bearer {signed_access_token(settings, claims)}",
            "X-Request-ID": request_id,
        },
    )

    assert_invalid_token(response, request_id=request_id)


@pytest.mark.parametrize(
    ("case", "invalid_subject"),
    [
        ("boolean", True),
        ("integer", 1),
        ("float", 1.0),
        ("stringified-number", "1"),
        ("malformed", "not-a-uuid"),
    ],
)
def test_protected_route_rejects_malformed_subject(
    db_client,
    db_sessionmaker,
    settings,
    case: str,
    invalid_subject: object,
) -> None:
    user = create_test_user(
        db_sessionmaker,
        email=f"subject-{case}@example.com",
        password=PASSWORD,
    )
    claims = access_token_claims(user)
    claims["sub"] = invalid_subject
    request_id = f"invalid-subject-{case}"

    response = db_client.get(
        "/api/v1/me",
        headers={
            "Authorization": f"Bearer {signed_access_token(settings, claims)}",
            "X-Request-ID": request_id,
        },
    )

    assert_invalid_token(response, request_id=request_id)


def test_protected_route_rejects_noncanonical_uuid_subject(
    db_client,
    db_sessionmaker,
    settings,
) -> None:
    user = create_test_user(
        db_sessionmaker,
        email="noncanonical-subject@example.com",
        password=PASSWORD,
    )
    base_claims = access_token_claims(user)

    for case, subject in {
        "hex": user.id.hex,
        "braced": f"{{{user.id}}}",
    }.items():
        claims = {**base_claims, "sub": subject}
        request_id = f"invalid-subject-{case}"
        response = db_client.get(
            "/api/v1/me",
            headers={
                "Authorization": f"Bearer {signed_access_token(settings, claims)}",
                "X-Request-ID": request_id,
            },
        )
        assert_invalid_token(response, request_id=request_id)


def test_protected_route_rejects_invalid_claim_boundaries_and_order(
    db_client,
    db_sessionmaker,
    settings,
) -> None:
    user = create_test_user(
        db_sessionmaker,
        email="claim-boundaries@example.com",
        password=PASSWORD,
    )
    now = datetime.now(UTC)
    now_epoch = int(now.timestamp())
    base_claims = access_token_claims(user, now=now)
    invalid_claims = {
        "expired": {**base_claims, "exp": now_epoch - 1},
        "expiry-boundary": {**base_claims, "exp": now_epoch},
        "future-issued": {**base_claims, "iat": now_epoch + 300},
        "auth-after-issue": {**base_claims, "auth_time": base_claims["iat"] + 1},
        "expiry-at-issue": {**base_claims, "exp": base_claims["iat"]},
        "out-of-range-auth-time": {**base_claims, "auth_time": -(10**100)},
        "out-of-range-expiry": {**base_claims, "exp": 10**100},
        "zero-session-version": {**base_claims, "sv": 0},
        "negative-session-version": {**base_claims, "sv": -1},
    }

    for case, claims in invalid_claims.items():
        request_id = f"invalid-{case}"
        response = db_client.get(
            "/api/v1/me",
            headers={
                "Authorization": f"Bearer {signed_access_token(settings, claims)}",
                "X-Request-ID": request_id,
            },
        )
        assert_invalid_token(response, request_id=request_id)


def test_every_bearer_route_uses_the_central_current_user_dependency(client) -> None:
    bearer_routes: list[str] = []

    for path, route in included_api_routes(client.app.routes):
        calls = dependency_calls(route.dependant)
        if oauth2_scheme not in calls:
            continue
        bearer_routes.append(f"{','.join(sorted(route.methods))} {path}")
        # REQ-336: feedback submit reads identity optionally; that dependency
        # calls get_current_user directly so a bad session never blocks it.
        assert get_current_user in calls or optional_submitter_user_id in calls

    assert bearer_routes


def test_refresh_second_decode_expiry_returns_invalid_token_envelope(
    db_client,
    db_sessionmaker,
    monkeypatch,
) -> None:
    user = create_test_user(
        db_sessionmaker,
        email="refresh-expiry-boundary@example.com",
        password=PASSWORD,
    )
    login = db_client.post(
        "/api/v1/auth/login",
        json={"email": user.email, "password": PASSWORD},
    )
    # R09 moved the refresh decode into the auth command; the observable
    # second-decode envelope is unchanged, so only the patch target moves.
    from app.services import auth as auth_commands

    def expire_on_second_decode(*_args, **_kwargs):
        raise ValueError("Invalid token")

    monkeypatch.setattr(auth_commands, "decode_token_claims", expire_on_second_decode)
    request_id = "refresh-second-decode-expired"

    response = db_client.post(
        "/api/v1/auth/refresh",
        headers={
            "Authorization": f"Bearer {login.json()['access_token']}",
            "X-Request-ID": request_id,
        },
    )

    assert_invalid_token(response, request_id=request_id)


def test_absolute_session_cap_is_enforced_and_refresh_expiry_is_clamped(
    db_client,
    db_sessionmaker,
    settings,
) -> None:
    user = create_test_user(db_sessionmaker, email="cap@example.com", password=PASSWORD)
    now = datetime.now(UTC)
    expired_auth_time = now - timedelta(minutes=settings.session_absolute_lifetime_minutes + 1)
    expired_token = jwt.encode(
        {
            "sub": str(user.id),
            "sv": user.session_version,
            "auth_time": int(expired_auth_time.timestamp()),
            "iat": now,
            "exp": now + timedelta(minutes=30),
        },
        settings.jwt_secret_key,
        algorithm=settings.jwt_algorithm,
    )
    expired = db_client.get(
        "/api/v1/me",
        headers={"Authorization": f"Bearer {expired_token}"},
    )
    assert expired.status_code == 401
    assert expired.json()["error"]["code"] == "SESSION_EXPIRED"

    near_cap_auth_time = now - timedelta(minutes=settings.session_absolute_lifetime_minutes - 1)
    near_cap_token = jwt.encode(
        {
            "sub": str(user.id),
            "sv": user.session_version,
            "auth_time": int(near_cap_auth_time.timestamp()),
            "iat": now,
            "exp": now + timedelta(minutes=30),
        },
        settings.jwt_secret_key,
        algorithm=settings.jwt_algorithm,
    )
    refreshed = db_client.post(
        "/api/v1/auth/refresh",
        headers={"Authorization": f"Bearer {near_cap_token}"},
    )
    assert refreshed.status_code == 200
    claims = jwt.decode(
        refreshed.json()["access_token"],
        settings.jwt_secret_key,
        algorithms=[settings.jwt_algorithm],
    )
    assert claims["exp"] <= int(
        (
            near_cap_auth_time + timedelta(minutes=settings.session_absolute_lifetime_minutes)
        ).timestamp()
    )


def test_me_returns_user_and_advertiser_organization_context(
    db_client,
    db_sessionmaker,
) -> None:
    advertiser = create_test_user(
        db_sessionmaker,
        email="advertiser@example.com",
        password=PASSWORD,
        full_name="Advertiser User",
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(
        db_sessionmaker,
        name="Acme Ads",
        owner_user_id=advertiser.id,
    )

    response = db_client.get(
        "/api/v1/me",
        headers=auth_headers(db_client, "advertiser@example.com", PASSWORD),
    )

    assert response.status_code == http_status.HTTP_200_OK
    data = response.json()
    assert data["user"]["email"] == "advertiser@example.com"
    assert data["user"]["role"] == "advertiser"
    assert data["user"]["status"] == "active"
    assert data["advertiser_organization"] == {
        "id": str(organization.id),
        "name": "Acme Ads",
        "currency": "NGN",
        "membership_role": "advertiser",
        "membership_status": "active",
    }
    assert "password_hash" not in response.text


# --- D177 / REQ-343: the native driver app's route serves drivers only --------
#
# The edge strips X-Cardvert-Native-Client from every incoming request and sets
# it only on the driver app's route, so these tests send it as the edge would.

NATIVE = {"X-Cardvert-Native-Client": "1"}
DRIVER_APP_ONLY = {
    "code": "DRIVER_APP_ONLY",
    "message": "This app is for Cardvert drivers.",
    "details": {},
}


def assert_driver_app_only(response) -> None:
    assert response.status_code == http_status.HTTP_403_FORBIDDEN
    error = response.json()["error"]
    assert {name: error[name] for name in DRIVER_APP_ONLY} == DRIVER_APP_ONLY
    assert "access_token" not in response.text


def test_driver_app_admits_a_driver_at_login_and_on_authenticated_calls(
    db_client, db_sessionmaker
) -> None:
    create_test_user(
        db_sessionmaker, email="driver@example.com", password=PASSWORD, role=UserRole.DRIVER
    )

    login = db_client.post(
        "/api/v1/auth/login",
        json={"email": "driver@example.com", "password": PASSWORD},
        headers=NATIVE,
    )

    assert login.status_code == http_status.HTTP_200_OK
    assert login.json()["user"]["role"] == "driver"
    headers = {"Authorization": f"Bearer {login.json()['access_token']}", **NATIVE}
    assert db_client.get("/api/v1/me", headers=headers).status_code == http_status.HTTP_200_OK
    refreshed = db_client.post("/api/v1/auth/refresh", headers=headers)
    assert refreshed.status_code == http_status.HTTP_200_OK
    assert db_client.post("/api/v1/auth/logout", headers=headers).status_code == 204
    assert [event.action for event in fetch_auth_audit_events(db_sessionmaker)].count(
        "auth.login.succeeded"
    ) == 1


@pytest.mark.parametrize("role", [UserRole.ADMIN, UserRole.ADVERTISER])
def test_driver_app_refuses_other_roles_at_login_and_issues_no_session(
    db_client, db_sessionmaker, role: UserRole
) -> None:
    email = f"{role.value}@example.com"
    created = create_test_user(db_sessionmaker, email=email, password=PASSWORD, role=role)

    refused = db_client.post(
        "/api/v1/auth/login", json={"email": email, "password": PASSWORD}, headers=NATIVE
    )
    wrong_password = db_client.post(
        "/api/v1/auth/login", json={"email": email, "password": "wrong-password"}, headers=NATIVE
    )

    assert_driver_app_only(refused)
    # The role is only disclosed to someone who already holds the password.
    assert wrong_password.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert wrong_password.json()["error"]["code"] == "INVALID_CREDENTIALS"
    events = fetch_auth_audit_events(db_sessionmaker)
    assert [(event.action, event.event_metadata["reason"]) for event in events] == [
        ("auth.login.failed", "driver_app_only"),
        ("auth.login.failed", "invalid_credentials"),
    ]
    assert fetch_user_by_email(db_sessionmaker, email).session_version == created.session_version
    # The same account still signs in on the website, where the edge sets no marker.
    website = db_client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
    assert website.status_code == http_status.HTTP_200_OK
    assert website.json()["user"]["role"] == role.value


def test_driver_app_refusal_refunds_a_right_password_and_counts_a_wrong_one(
    db_client, db_sessionmaker
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    calls: list[tuple[str, str]] = []

    class RecordingLimiter:
        async def reserve(self, ip, email):
            calls.append(("reserve", email))
            return RateLimitDecision(allowed=True)

        async def record_failure(self, ip, email):
            calls.append(("failure", email))

        async def release_success(self, ip, email):
            calls.append(("success", email))

    db_client.app.dependency_overrides[get_login_rate_limiter] = lambda: RecordingLimiter()
    try:
        refused = db_client.post(
            "/api/v1/auth/login",
            json={"email": "admin@example.com", "password": PASSWORD},
            headers=NATIVE,
        )
        refused_calls, calls[:] = list(calls), []
        wrong = db_client.post(
            "/api/v1/auth/login",
            json={"email": "admin@example.com", "password": "wrong-password"},
            headers=NATIVE,
        )
    finally:
        db_client.app.dependency_overrides.pop(get_login_rate_limiter, None)

    # The password was proven, so the refusal is refunded like a sign-in.
    assert_driver_app_only(refused)
    assert refused_calls == [("reserve", "admin@example.com"), ("success", "admin@example.com")]
    # A wrong password is still a guess and still counts.
    assert wrong.status_code == http_status.HTTP_401_UNAUTHORIZED
    assert calls == [("reserve", "admin@example.com"), ("failure", "admin@example.com")]
    events = fetch_auth_audit_events(db_sessionmaker)
    assert [event.event_metadata["reason"] for event in events] == [
        "driver_app_only",
        "invalid_credentials",
    ]


def test_driver_app_refusal_never_locks_the_account_out_of_the_website_with_redis(
    db_client, db_sessionmaker
) -> None:
    redis_url = os.environ.get("RATE_LIMIT_TEST_REDIS_URL")
    if not redis_url:
        pytest.skip("Redis rate-limit test URL is not configured")
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    settings = Settings(redis_url=redis_url)
    account_key = "ratelimit:login:acct:admin@example.com"
    checker = SyncRedis.from_url(redis_url, decode_responses=True)
    checker.flushdb()

    async def redis_limiter():
        redis = Redis.from_url(redis_url, decode_responses=True)
        try:
            yield RedisLoginRateLimiter(redis, settings)
        finally:
            await redis.aclose()

    def sign_in(password: str, headers: dict[str, str] | None = None):
        return db_client.post(
            "/api/v1/auth/login",
            json={"email": "admin@example.com", "password": password},
            headers=headers or {},
        )

    db_client.app.dependency_overrides[get_login_rate_limiter] = redis_limiter
    try:
        # More right-password attempts through the app than the account limit allows.
        for _ in range(settings.login_rate_limit_account_max_failures + 2):
            assert_driver_app_only(sign_in(PASSWORD, NATIVE))
            assert int(checker.get(account_key) or 0) == 0
        assert sign_in(PASSWORD).status_code == http_status.HTTP_200_OK

        # Wrong passwords through the app still fill the account bucket and lock it.
        for attempt in range(1, settings.login_rate_limit_account_max_failures + 1):
            wrong = sign_in("wrong-password", NATIVE)
            assert wrong.status_code == http_status.HTTP_401_UNAUTHORIZED
            assert int(checker.get(account_key)) == attempt
        assert sign_in(PASSWORD).status_code == http_status.HTTP_429_TOO_MANY_REQUESTS
    finally:
        db_client.app.dependency_overrides.pop(get_login_rate_limiter, None)
        checker.flushdb()
        checker.close()


@pytest.mark.parametrize("role", [UserRole.ADMIN, UserRole.ADVERTISER])
def test_driver_app_refuses_a_website_token_of_another_role(
    db_client, db_sessionmaker, role: UserRole
) -> None:
    email = f"{role.value}@example.com"
    create_test_user(db_sessionmaker, email=email, password=PASSWORD, role=role)
    website = auth_headers(db_client, email, PASSWORD)
    through_app = {**website, **NATIVE}

    assert_driver_app_only(db_client.get("/api/v1/me", headers=through_app))
    assert_driver_app_only(db_client.post("/api/v1/auth/refresh", headers=through_app))
    assert_driver_app_only(
        db_client.post(
            "/api/v1/auth/change-password",
            json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
            headers=through_app,
        )
    )
    assert_driver_app_only(db_client.post("/api/v1/auth/logout", headers=through_app))
    # Nothing happened to the account: the refused logout and password change
    # left the website session and the password as they were.
    assert db_client.get("/api/v1/me", headers=website).status_code == http_status.HTTP_200_OK
    assert auth_headers(db_client, email, PASSWORD)


def test_driver_app_refusal_comes_after_authentication_and_before_the_password_gate(
    db_client, db_sessionmaker
) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    website = auth_headers(db_client, "admin@example.com", PASSWORD)
    set_must_change_password(db_sessionmaker, "admin@example.com")

    anonymous = db_client.get("/api/v1/me", headers=NATIVE)
    forged = db_client.get("/api/v1/me", headers={"Authorization": "Bearer forged", **NATIVE})
    locked = db_client.get("/api/v1/admin/users", headers={**website, **NATIVE})

    assert anonymous.json()["error"]["code"] == "AUTHENTICATION_REQUIRED"
    assert forged.json()["error"]["code"] == "INVALID_TOKEN"
    assert_driver_app_only(locked)


def test_driver_app_refuses_a_non_driver_on_every_bearer_route(db_client, db_sessionmaker) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)
    create_test_user(
        db_sessionmaker, email="advertiser@example.com", password=PASSWORD, role=UserRole.ADVERTISER
    )
    # Admin and advertiser sessions take turns, so each is refused on half the routes.
    sessions = itertools.cycle(
        [
            {**auth_headers(db_client, email, PASSWORD), **NATIVE}
            for email in ("admin@example.com", "advertiser@example.com")
        ]
    )
    checked = 0

    for path, route in included_api_routes(db_client.app.routes):
        calls = dependency_calls(route.dependant)
        if get_current_user not in calls:
            # Pre-account routes, and feedback submit, whose optional identity
            # never blocks a request (the edge does not expose it to the app).
            assert oauth2_scheme not in calls or optional_submitter_user_id in calls
            continue
        target = re.sub(r"\{[^}]+\}", "3f2b8c1e-5d47-4a9b-8e21-7c6d5b4a3f10", path)
        for method in sorted(route.methods):
            # The refusal is decided before any path, query or body check.
            assert_driver_app_only(db_client.request(method, target, headers=next(sessions)))
            checked += 1

    assert checked > 150


def test_driver_app_marker_leaves_pre_account_routes_unchanged(db_client, db_sessionmaker) -> None:
    create_test_user(db_sessionmaker, email="admin@example.com", password=PASSWORD)

    def both(path: str, payload: dict[str, object]):
        plain = db_client.post(path, json=payload)
        through_app = db_client.post(path, json=payload, headers=NATIVE)
        return plain, through_app

    for path, payload in (
        ("/api/v1/auth/password-reset/request", {"email": "nobody@example.com"}),
        (
            "/api/v1/auth/password-reset/complete",
            {"token": "not-a-real-token-" + "x" * 32, "new_password": NEW_PASSWORD},
        ),
        ("/api/v1/auth/login", {"email": "nobody@example.com", "password": PASSWORD}),
    ):
        plain, through_app = both(path, payload)

        assert through_app.status_code == plain.status_code
        assert through_app.status_code != http_status.HTTP_403_FORBIDDEN
        plain_body, app_body = plain.json(), through_app.json()
        for body in (plain_body, app_body):
            body.get("error", {}).pop("request_id", None)
        assert app_body == plain_body
    assert db_client.get("/api/v1/health", headers=NATIVE).status_code == http_status.HTTP_200_OK
