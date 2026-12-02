"""Refusal paths of the auth commands and dependencies that other tests never reach.

Each test drives one guard to its refusal and checks the stable error it returns.
"""

import asyncio
from uuid import uuid4

import pytest
from conftest import create_test_user

from app.api.v1.dependencies import StaffGate
from app.core.errors import AppError
from app.core.security import create_access_token
from app.core.staff_access import Capability
from app.models.user import User, UserRole, UserStatus
from app.services.auth import (
    AuthCommandError,
    change_user_password,
    refresh_user_session,
    revoke_user_sessions,
)

PASSWORD = "long-secure-password"
NEW_PASSWORD = "another-long-password-1"


def test_refresh_refuses_a_bearer_minted_for_a_different_user(
    postgis_db_sessionmaker, settings
) -> None:
    caller = create_test_user(postgis_db_sessionmaker, email="caller@example.com")
    other = create_test_user(postgis_db_sessionmaker, email="other@example.com")
    other_token, _ = create_access_token(other.id, settings, session_version=other.session_version)

    async def scenario() -> None:
        async with postgis_db_sessionmaker() as session:
            loaded = await session.get(User, caller.id)
            assert loaded is not None
            with pytest.raises(AuthCommandError) as refused:
                await refresh_user_session(
                    session, user=loaded, token=other_token, settings=settings
                )
            assert refused.value.error.code == "INVALID_TOKEN"
            assert refused.value.error.status_code == 401
            await session.rollback()

    asyncio.run(scenario())


def test_logout_refuses_a_bearer_whose_user_row_is_gone(postgis_db_sessionmaker, settings) -> None:
    missing_id = uuid4()
    token, _ = create_access_token(missing_id, settings, session_version=1)
    ghost = User(id=missing_id, email="ghost@example.com", session_version=1)

    async def scenario() -> None:
        async with postgis_db_sessionmaker() as session:
            with pytest.raises(AuthCommandError) as refused:
                await revoke_user_sessions(session, user=ghost, token=token, settings=settings)
            assert refused.value.error.code == "INVALID_TOKEN"
            assert refused.value.error.status_code == 401
            await session.rollback()

    asyncio.run(scenario())


def test_refresh_refuses_a_user_suspended_after_sign_in(postgis_db_sessionmaker, settings) -> None:
    user = create_test_user(
        postgis_db_sessionmaker,
        email="suspended-refresh@example.com",
        user_status=UserStatus.SUSPENDED,
    )
    token, _ = create_access_token(user.id, settings, session_version=user.session_version)

    async def scenario() -> None:
        async with postgis_db_sessionmaker() as session:
            loaded = await session.get(User, user.id)
            assert loaded is not None
            with pytest.raises(AuthCommandError) as refused:
                await refresh_user_session(session, user=loaded, token=token, settings=settings)
            assert refused.value.error.code == "USER_NOT_ACTIVE"
            assert refused.value.error.status_code == 403
            await session.rollback()

    asyncio.run(scenario())


def test_change_password_refuses_an_unknown_user(postgis_db_sessionmaker, settings) -> None:
    async def scenario() -> None:
        async with postgis_db_sessionmaker() as session:
            with pytest.raises(AuthCommandError) as refused:
                await change_user_password(
                    session,
                    user_id=uuid4(),
                    expected_session_version=0,
                    current_password=PASSWORD,
                    new_password=NEW_PASSWORD,
                    settings=settings,
                )
            assert refused.value.error.code == "USER_NOT_FOUND"
            assert refused.value.error.status_code == 404
            await session.rollback()

    asyncio.run(scenario())


def test_change_password_refuses_an_inactive_user(postgis_db_sessionmaker, settings) -> None:
    user = create_test_user(
        postgis_db_sessionmaker,
        email="suspended-change@example.com",
        user_status=UserStatus.SUSPENDED,
    )

    async def scenario() -> None:
        async with postgis_db_sessionmaker() as session:
            with pytest.raises(AuthCommandError) as refused:
                await change_user_password(
                    session,
                    user_id=user.id,
                    expected_session_version=user.session_version,
                    current_password=PASSWORD,
                    new_password=NEW_PASSWORD,
                    settings=settings,
                )
            assert refused.value.error.code == "USER_NOT_ACTIVE"
            assert refused.value.error.status_code == 403
            await session.rollback()

    asyncio.run(scenario())


def test_valid_bearer_for_a_missing_user_is_an_invalid_token(db_client, settings) -> None:
    token, _ = create_access_token(uuid4(), settings, session_version=1)

    response = db_client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "INVALID_TOKEN"


def test_staff_gate_refuses_an_inactive_admin() -> None:
    admin = User(
        role=UserRole.ADMIN, status=UserStatus.SUSPENDED, staff_departments=["super_admin"]
    )

    with pytest.raises(AppError) as refused:
        StaffGate((Capability.STAFF_READ,))(admin)

    assert refused.value.code == "USER_NOT_ACTIVE"
    assert refused.value.status_code == 403


def test_staff_gate_cannot_be_declared_without_a_capability() -> None:
    with pytest.raises(ValueError):
        StaffGate(())
