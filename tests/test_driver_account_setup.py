import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from conftest import auth_headers, create_test_user
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from test_driver_applications import PASSWORD
from test_email_delivery import RecordingEmailAdapter
from test_onboarding_approval_convergence import prepare

from app.api.v1.dependencies import get_current_user
from app.core.errors import AppError
from app.core.security import create_access_token, verify_password
from app.models.audit import AuditEvent
from app.models.contact import PasswordResetToken
from app.models.driver_application import (
    DriverAccountSetupToken,
    DriverApplication,
    DriverApplicationAccessToken,
)
from app.models.notification import Notification, NotificationType
from app.models.user import User, UserRole, UserStatus
from app.schemas.driver_onboarding import (
    PersonPayeeReviewDecisionCreate,
    VehicleReviewDecisionCreate,
)
from app.services.account_recovery import (
    complete_password_reset,
    request_password_reset,
    synthetic_password_reset_token,
)
from app.services.driver_account_setup import (
    complete_driver_account_setup,
    initiate_driver_account_setup,
    synthetic_driver_account_setup_token,
)
from app.services.driver_onboarding import review_application_person_payee
from app.services.email_delivery import process_email_notification
from app.services.vehicle_onboarding import review_application_vehicle


def _approve(client, maker, settings):
    application, headers, requests = prepare(client, maker, settings)
    for stage in ("person", "vehicle"):
        path, body = requests[stage]
        response = client.post(path, json=body, headers=headers)
        assert response.status_code == 200, response.text
    return application, headers


def test_setup_hides_missing_application_but_preserves_real_ineligible_conflict(
    db_client, db_sessionmaker, settings
) -> None:
    application, admin_headers, _ = prepare(db_client, db_sessionmaker, settings)

    async def setup_effect_counts() -> tuple[int, int, int]:
        async with db_sessionmaker() as session:
            return (
                int(await session.scalar(select(func.count(DriverAccountSetupToken.id))) or 0),
                int(
                    await session.scalar(
                        select(func.count(Notification.id)).where(
                            Notification.type_key
                            == NotificationType.DRIVER_ACCOUNT_SETUP_REQUESTED.value
                        )
                    )
                    or 0
                ),
                int(
                    await session.scalar(
                        select(func.count(AuditEvent.id)).where(
                            AuditEvent.action == "admin.driver_account_setup.initiated"
                        )
                    )
                    or 0
                ),
            )

    before_missing = asyncio.run(setup_effect_counts())

    missing = db_client.post(
        f"/api/v1/admin/driver-applications/{uuid4()}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(uuid4())},
    )
    ineligible = db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(uuid4())},
    )

    assert (missing.status_code, missing.json()["error"]["code"]) == (
        404,
        "DRIVER_APPLICATION_NOT_FOUND",
    )
    assert asyncio.run(setup_effect_counts()) == before_missing
    assert (ineligible.status_code, ineligible.json()["error"]["code"]) == (
        409,
        "DRIVER_ACCOUNT_SETUP_NOT_READY",
    )


def test_setup_rechecks_active_admin_before_reading_application(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    _application, _admin_headers, _ = prepare(db_client, db_sessionmaker, settings)

    async def deactivate_but_keep_stale_principal() -> User:
        async with db_sessionmaker() as session:
            admin = await session.scalar(select(User).where(User.role == UserRole.ADMIN.value))
            assert admin is not None
            session.expunge(admin)
            admin.status = UserStatus.ACTIVE.value

        async with db_sessionmaker() as session:
            stored = await session.get(User, admin.id)
            assert stored is not None
            stored.status = UserStatus.DISABLED.value
            await session.commit()
        return admin

    stale_admin = asyncio.run(deactivate_but_keep_stale_principal())
    original_get = AsyncSession.get

    async def reject_application_read(self, entity, ident, *args, **kwargs):
        if entity is DriverApplication:
            raise AssertionError("application was read before active-admin revalidation")
        return await original_get(self, entity, ident, *args, **kwargs)

    monkeypatch.setattr(AsyncSession, "get", reject_application_read)
    db_client.app.dependency_overrides[get_current_user] = lambda: stale_admin
    try:
        response = db_client.post(
            f"/api/v1/admin/driver-applications/{uuid4()}/account-setup",
            json={"client_request_id": str(uuid4())},
        )
    finally:
        db_client.app.dependency_overrides.pop(get_current_user, None)

    assert (response.status_code, response.json()["error"]["code"]) == (
        403,
        "FORBIDDEN_ROLE",
    )


def test_driver_account_setup_supersedes_replays_and_activates_atomically(
    db_client, db_sessionmaker, settings
) -> None:
    settings.driver_account_setup_public_url = "https://cardvert.example/driver-account-setup"
    application, admin_headers, requests = prepare(db_client, db_sessionmaker, settings)
    for stage in ("person", "vehicle"):
        path, body = requests[stage]
        response = db_client.post(path, json=body, headers=admin_headers)
        assert response.status_code == 200, response.text
    # REQ-346 round 2 (B3): the approval itself sent the first link; staff
    # then send it again twice (one exact retry).
    first_request = str(uuid4())
    first = db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": first_request},
    )
    exact_retry = db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": first_request},
    )
    second = db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(uuid4())},
    )
    assert first.status_code == exact_retry.status_code == second.status_code == 201
    assert first.json()["id"] == exact_retry.json()["id"]
    assert second.json()["id"] != first.json()["id"]
    # Replaying the approving decision after the resends issues nothing and
    # leaves the newest link valid.
    path, body = requests["vehicle"]
    replayed = db_client.post(path, json=body, headers=admin_headers)
    assert replayed.status_code == 200, replayed.text

    async def authorities():
        async with db_sessionmaker() as session:
            setups = list(
                (
                    await session.scalars(
                        select(DriverAccountSetupToken)
                        .where(DriverAccountSetupToken.application_id == application.id)
                        .order_by(DriverAccountSetupToken.created_at, DriverAccountSetupToken.id)
                    )
                ).all()
            )
            user = await session.get(User, application.user_id)
            assert len(setups) == 3 and user is not None
            tokens = [
                synthetic_driver_account_setup_token(row, settings, synthetic_test_authority=True)
                for row in setups
            ]
            old_session, _ = create_access_token(
                user.id, settings, session_version=user.session_version
            )
            notices = list(
                (
                    await session.scalars(
                        select(Notification).where(
                            Notification.type_key
                            == NotificationType.DRIVER_ACCOUNT_SETUP_REQUESTED.value
                        )
                    )
                ).all()
            )
            return setups, tokens, user.session_version, old_session, notices

    setups, tokens, old_version, old_session, notices = asyncio.run(authorities())
    assert setups[0].superseded_at is not None and setups[1].superseded_at is not None
    assert setups[2].superseded_at is None
    assert str(setups[2].id) == second.json()["id"]
    # D106: the link lasts 24 hours from issue.
    assert all(s.expires_at - s.created_at == timedelta(hours=24) for s in setups)
    assert len(notices) == 3
    assert {notice.recipient_user_id for notice in notices} == {application.user_id}
    assert all(set(notice.payload) == {"driver_account_setup_id"} for notice in notices)
    assert all(token not in str([notice.payload for notice in notices]) for token in tokens)

    async def deliver():
        by_setup = {notice.payload["driver_account_setup_id"]: notice for notice in notices}
        adapter = RecordingEmailAdapter()
        superseded_result = await process_email_notification(
            db_sessionmaker,
            notification_id=by_setup[str(setups[1].id)].id,
            settings=settings,
            email_adapter=adapter,
            now=datetime.now(UTC),
        )
        active_result = await process_email_notification(
            db_sessionmaker,
            notification_id=by_setup[str(setups[2].id)].id,
            settings=settings,
            email_adapter=adapter,
            now=datetime.now(UTC),
        )
        return superseded_result, active_result, adapter.messages

    superseded_delivery, active_delivery, messages = asyncio.run(deliver())
    assert (superseded_delivery, active_delivery) == ("failed", "sent")
    assert len(messages) == 1
    assert messages[0].recipient == application.email
    assert messages[0].subject == "Set up your Terrax Media driver account"
    assert tokens[2] in messages[0].text_body
    assert (
        "You have been accepted. There is no waiting list. "
        "You are paid only once a campaign is running on your car." in messages[0].text_body
    )
    assert "This link works once, for 24 hours." in messages[0].text_body
    assert tokens[0] not in messages[0].text_body and tokens[1] not in messages[0].text_body

    superseded = db_client.post(
        "/api/v1/auth/driver-account-setup/complete",
        json={"token": tokens[0], "new_password": "replacement-driver-password"},
    )
    completed = db_client.post(
        "/api/v1/auth/driver-account-setup/complete",
        json={"token": tokens[2], "new_password": "replacement-driver-password"},
    )
    replay = db_client.post(
        "/api/v1/auth/driver-account-setup/complete",
        json={"token": tokens[2], "new_password": "another-driver-password"},
    )
    assert superseded.status_code == 400
    assert completed.status_code == 200, completed.text
    assert replay.status_code == 400
    assert superseded.json()["error"]["code"] == "DRIVER_ACCOUNT_SETUP_INVALID"
    assert replay.json()["error"]["code"] == "DRIVER_ACCOUNT_SETUP_INVALID"

    async def completed_state():
        async with db_sessionmaker() as session:
            user = await session.get(User, application.user_id)
            accesses = list(
                (
                    await session.scalars(
                        select(DriverApplicationAccessToken).where(
                            DriverApplicationAccessToken.application_id == application.id
                        )
                    )
                ).all()
            )
            initiation_audits = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "admin.driver_account_setup.initiated"
                    )
                )
                or 0
            )
            completion_audits = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "auth.driver_account_setup.completed"
                    )
                )
                or 0
            )
            approval_audits = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "driver_account_setup.sent_on_approval"
                    )
                )
                or 0
            )
            return user, accesses, initiation_audits, completion_audits, approval_audits

    user, accesses, initiation_audits, completion_audits, approval_audits = asyncio.run(
        completed_state()
    )
    assert user is not None
    assert user.status == UserStatus.ACTIVE.value
    assert user.must_change_password is False
    assert user.session_version == old_version + 1
    assert verify_password("replacement-driver-password", user.password_hash)
    assert accesses and all(access.invalidated_at is not None for access in accesses)
    assert initiation_audits == 2
    assert approval_audits == 1
    assert completion_audits == 1
    assert (
        db_client.get("/api/v1/me", headers={"Authorization": f"Bearer {old_session}"}).status_code
        == 401
    )
    assert (
        db_client.post(
            "/api/v1/auth/login",
            json={"email": application.email, "password": "replacement-driver-password"},
        ).status_code
        == 200
    )


def test_setup_denies_nonapproved_and_expired_authority(
    db_client, db_sessionmaker, settings
) -> None:
    application, admin_headers = _approve(db_client, db_sessionmaker, settings)
    initiated = db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(uuid4())},
    )
    assert initiated.status_code == 201

    async def expire():
        async with db_sessionmaker() as session:
            setup = await session.get(DriverAccountSetupToken, UUID(initiated.json()["id"]))
            user = await session.get(User, application.user_id)
            assert setup is not None and user is not None
            token = synthetic_driver_account_setup_token(
                setup, settings, synthetic_test_authority=True
            )
            setup.created_at = datetime.now(UTC) - timedelta(seconds=2)
            setup.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            await session.commit()
            return token

    expired_token = asyncio.run(expire())
    expired = db_client.post(
        "/api/v1/auth/driver-account-setup/complete",
        json={"token": expired_token, "new_password": "replacement-driver-password"},
    )
    reissue = db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(uuid4())},
    )
    assert expired.status_code == 400
    assert reissue.status_code == 201

    async def reject():
        async with db_sessionmaker() as session:
            setup = await session.get(DriverAccountSetupToken, UUID(reissue.json()["id"]))
            app = await session.get(DriverApplication, application.id)
            assert setup is not None and app is not None
            token = synthetic_driver_account_setup_token(
                setup, settings, synthetic_test_authority=True
            )
            app.status = "rejected"
            await session.commit()
            return token

    rejected_token = asyncio.run(reject())
    rejected = db_client.post(
        "/api/v1/auth/driver-account-setup/complete",
        json={"token": rejected_token, "new_password": "replacement-driver-password"},
    )
    rejected_reissue = db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(uuid4())},
    )
    assert rejected.status_code == 400
    assert rejected_reissue.status_code == 409


def test_driver_password_reset_requires_active_status_and_revokes_old_session(
    db_client, db_sessionmaker, settings
) -> None:
    invited = create_test_user(
        db_sessionmaker,
        email="pending-reset-driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
        user_status=UserStatus.INVITED,
    )
    active = create_test_user(
        db_sessionmaker,
        email="active-reset-driver@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
        user_status=UserStatus.ACTIVE,
    )

    async def scenario():
        async with db_sessionmaker() as session:
            invited_reset = await request_password_reset(
                session, email=invited.email, client_ip="127.0.0.31", settings=settings
            )
            active_reset = await request_password_reset(
                session, email=active.email, client_ip="127.0.0.32", settings=settings
            )
            await session.commit()
            assert invited_reset is None
            assert active_reset is not None
            locked_active = await session.get(User, active.id)
            assert locked_active is not None
            old_token, _ = create_access_token(
                locked_active.id,
                settings,
                session_version=locked_active.session_version,
            )
            reset_token = synthetic_password_reset_token(
                active_reset,
                locked_active,
                settings,
                synthetic_test_authority=True,
            )
            await complete_password_reset(
                session,
                token=reset_token,
                new_password="active-driver-reset-password",
                settings=settings,
            )
            await session.commit()
            with pytest.raises(AppError) as replay:
                await complete_password_reset(
                    session,
                    token=reset_token,
                    new_password="active-driver-replay-password",
                    settings=settings,
                )
            assert replay.value.code == "PASSWORD_RESET_INVALID"
            resets = list(
                (
                    await session.scalars(
                        select(PasswordResetToken).where(
                            PasswordResetToken.user_id.in_([invited.id, active.id])
                        )
                    )
                ).all()
            )
            refreshed = await session.get(User, active.id)
            assert refreshed is not None
            assert verify_password("active-driver-reset-password", refreshed.password_hash)
            return old_token, resets

    old_token, resets = asyncio.run(scenario())
    assert len(resets) == 1
    assert resets[0].user_id == active.id
    assert (
        db_client.get("/api/v1/me", headers={"Authorization": f"Bearer {old_token}"}).status_code
        == 401
    )


def test_concurrent_setup_completion_has_one_winner(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    application, admin_headers = _approve(postgis_db_client, postgis_db_sessionmaker, settings)
    initiated = postgis_db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(uuid4())},
    )
    assert initiated.status_code == 201

    async def exercise():
        async with postgis_db_sessionmaker() as session:
            setup = await session.get(DriverAccountSetupToken, UUID(initiated.json()["id"]))
            assert setup is not None
            token = synthetic_driver_account_setup_token(
                setup, settings, synthetic_test_authority=True
            )

        async def complete_once():
            async with postgis_db_sessionmaker() as session:
                try:
                    await complete_driver_account_setup(
                        session,
                        token=token,
                        new_password="concurrent-driver-password",
                        settings=settings,
                    )
                    await session.commit()
                    return "completed"
                except AppError as error:
                    await session.rollback()
                    return error.code

        outcomes = await asyncio.gather(complete_once(), complete_once())
        async with postgis_db_sessionmaker() as session:
            completions = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "auth.driver_account_setup.completed"
                    )
                )
                or 0
            )
        return outcomes, completions

    outcomes, completions = asyncio.run(exercise())
    assert sorted(outcomes) == ["DRIVER_ACCOUNT_SETUP_INVALID", "completed"]
    assert completions == 1


def test_concurrent_identical_setup_initiation_converges(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    application, _ = _approve(postgis_db_client, postgis_db_sessionmaker, settings)
    client_request_id = uuid4()

    async def exercise():
        async with postgis_db_sessionmaker() as session:
            admin_id = await session.scalar(
                select(User.id).where(
                    User.role == UserRole.ADMIN.value,
                    User.status == UserStatus.ACTIVE.value,
                )
            )
            assert admin_id is not None

        async def initiate_once():
            async with postgis_db_sessionmaker() as session:
                setup = await initiate_driver_account_setup(
                    session,
                    application_id=application.id,
                    actor_user_id=admin_id,
                    client_request_id=client_request_id,
                    settings=settings,
                )
                await session.commit()
                return setup.id

        setup_ids = await asyncio.gather(initiate_once(), initiate_once())
        async with postgis_db_sessionmaker() as session:
            setup_count = int(
                await session.scalar(
                    select(func.count(DriverAccountSetupToken.id)).where(
                        DriverAccountSetupToken.client_request_id == client_request_id
                    )
                )
                or 0
            )
            audit_count = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "admin.driver_account_setup.initiated"
                    )
                )
                or 0
            )
        return setup_ids, setup_count, audit_count

    setup_ids, setup_count, audit_count = asyncio.run(exercise())
    assert setup_ids[0] == setup_ids[1]
    assert setup_count == 1
    assert audit_count == 1


@pytest.mark.parametrize("operation", ["initiate", "complete"])
@pytest.mark.parametrize("stage", ["person", "vehicle"])
def test_setup_and_exact_review_retry_share_user_first_order(
    postgis_db_client, postgis_db_sessionmaker, settings, operation, stage
):
    application, headers, requests = prepare(postgis_db_client, postgis_db_sessionmaker, settings)
    for path, body in requests.values():
        assert postgis_db_client.post(path, headers=headers, json=body).status_code == 200
    initiated = postgis_db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=headers,
        json={"client_request_id": str(uuid4())},
    )
    assert initiated.status_code == 201

    async def scenario():
        async with postgis_db_sessionmaker() as session:
            setup = await session.get(DriverAccountSetupToken, UUID(initiated.json()["id"]))
            actor_id = setup.issued_by_user_id
            token = synthetic_driver_account_setup_token(
                setup, settings, synthetic_test_authority=True
            )
        barrier = asyncio.Barrier(2)

        async def setup_worker():
            async with postgis_db_sessionmaker() as session:
                await barrier.wait()
                if operation == "complete":
                    await complete_driver_account_setup(
                        session,
                        token=token,
                        new_password="review-overlap-password",
                        settings=settings,
                    )
                else:
                    await initiate_driver_account_setup(
                        session,
                        application_id=application.id,
                        actor_user_id=actor_id,
                        client_request_id=uuid4(),
                        settings=settings,
                    )
                await session.commit()

        async def review_worker():
            async with postgis_db_sessionmaker() as session:
                await barrier.wait()
                path, body = requests[stage]
                if stage == "person":
                    await review_application_person_payee(
                        session,
                        settings=settings,
                        driver_profile_id=application.driver_profile_id,
                        actor_user_id=actor_id,
                        payload=PersonPayeeReviewDecisionCreate.model_validate(body),
                    )
                else:
                    parts = path.split("/")
                    await review_application_vehicle(
                        session,
                        settings=settings,
                        driver_profile_id=application.driver_profile_id,
                        vehicle_id=UUID(parts[-4]),
                        submission_id=UUID(parts[-2]),
                        actor_user_id=actor_id,
                        payload=VehicleReviewDecisionCreate.model_validate(body),
                    )
                await session.commit()

        await asyncio.wait_for(asyncio.gather(setup_worker(), review_worker()), timeout=20)
        async with postgis_db_sessionmaker() as session:
            user = await session.get(User, application.user_id)
            assert user.status == ("active" if operation == "complete" else "invited")
            # The approval's own link (REQ-346 round 2), the staff link, and
            # one more when the overlapping operation is another send.
            assert await session.scalar(select(func.count(DriverAccountSetupToken.id))) == (
                2 if operation == "complete" else 3
            )

    asyncio.run(scenario())


def test_approval_without_email_sends_no_link_and_staff_send_it_later(
    db_client, db_sessionmaker, settings
) -> None:
    """REQ-346 round 2 (B3): with no email service the approval still lands and
    issues no link; staff send it once email works."""
    application, admin_headers, requests = prepare(db_client, db_sessionmaker, settings)
    provider = settings.email_provider
    settings.email_provider = ""
    try:
        for stage in ("person", "vehicle"):
            path, body = requests[stage]
            response = db_client.post(path, json=body, headers=admin_headers)
            assert response.status_code == 200, response.text
    finally:
        settings.email_provider = provider

    async def state() -> tuple[str, int]:
        async with db_sessionmaker() as session:
            stored = await session.get(DriverApplication, application.id)
            assert stored is not None
            tokens = await session.scalar(
                select(func.count(DriverAccountSetupToken.id)).where(
                    DriverAccountSetupToken.application_id == application.id
                )
            )
            return stored.status, int(tokens or 0)

    assert asyncio.run(state()) == ("approved", 0)
    driver = db_client.get(
        f"/api/v1/admin/drivers/{application.driver_profile_id}", headers=admin_headers
    ).json()
    assert driver["account_setup"]["state"] == "none"
    sent = db_client.post(
        f"/api/v1/admin/driver-applications/{application.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(uuid4())},
    )
    assert sent.status_code == 201, sent.text
    assert asyncio.run(state()) == ("approved", 1)


def test_manual_resend_cannot_preclaim_another_applications_automatic_link(
    db_client, db_sessionmaker, settings
) -> None:
    """Review F4: the link sent on approval uses a server-made id, so a manual
    resend that supplies the id the old scheme derived for another application
    does not block that application's approval."""
    from uuid import NAMESPACE_URL, uuid5

    from test_driver_vehicle_approval import (
        _applicant_with_details,
        _approve_details,
        _decision_path,
        _review_files,
        _seed_vehicle_files,
        _vehicle_payload,
    )

    first, admin_headers = _approve(db_client, db_sessionmaker, settings)
    token, second, second_admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="r2-preclaim"
    )
    files = _seed_vehicle_files(db_sessionmaker, application=second, suffix="r2-preclaim")
    car = db_client.post(
        "/api/v1/auth/driver-onboarding/vehicle",
        json=_vehicle_payload(token, files, plate_number="PRE-321-CL"),
    )
    assert car.status_code == 201, car.text
    submitted = car.json()
    _approve_details(db_client, db_sessionmaker, application=second, admin=second_admin)
    _review_files(
        db_client,
        db_sessionmaker,
        admin=second_admin,
        submission_id=submitted["submission_id"],
        files=files,
    )
    guessed = uuid5(NAMESPACE_URL, f"cardvert:driver-account-setup:approval:{second.id}")
    resent = db_client.post(
        f"/api/v1/admin/driver-applications/{first.id}/account-setup",
        headers=admin_headers,
        json={"client_request_id": str(guessed)},
    )
    assert resent.status_code == 201, resent.text

    approved = db_client.post(
        _decision_path(
            second.driver_profile_id, submitted["vehicle_id"], submitted["submission_id"]
        ),
        headers=auth_headers(db_client, second_admin.email, PASSWORD),
        json={
            "client_request_id": str(uuid4()),
            "decision": "approved",
            "reason_code": "complete_current_evidence",
            "owner_match_confirmed": True,
            "vehicle_identity_confirmed": True,
            "roadworthy_confirmed": True,
            "pilot_car_confirmed": True,
            "documents_readable_confirmed": True,
            "valid_until": "2099-01-01T00:00:00Z",
        },
    )
    assert approved.status_code == 200, approved.text

    async def state() -> tuple[str, int]:
        async with db_sessionmaker() as session:
            stored = await session.get(DriverApplication, second.id)
            assert stored is not None
            tokens = await session.scalar(
                select(func.count(DriverAccountSetupToken.id)).where(
                    DriverAccountSetupToken.application_id == second.id
                )
            )
            return stored.status, int(tokens or 0)

    assert asyncio.run(state()) == ("approved", 1)
