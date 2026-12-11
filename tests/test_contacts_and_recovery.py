import asyncio
import hashlib
import json
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_driver_profile,
    create_test_organization,
    create_test_user,
)
from sqlalchemy import event, func, select

from app.adapters.messaging import EmailSubmission
from app.core.errors import AppError
from app.core.security import create_access_token, verify_password
from app.models.audit import AuditEvent
from app.models.contact import (
    ManualDriverContactTask,
    PasswordResetAttempt,
    PasswordResetToken,
    WhatsappConsent,
)
from app.models.notification import Notification, NotificationType
from app.models.user import User, UserRole, UserStatus
from app.services.account_recovery import (
    complete_password_reset,
    request_password_reset,
    synthetic_password_reset_token,
)
from app.services.contacts import (
    OFFER_CONTACT_EVENT_PREFIX,
    complete_manual_driver_contact_task,
    create_manual_driver_contact_task,
    grant_whatsapp_consent,
    list_manual_driver_contact_tasks,
    list_phone_verification_work,
    record_phone_verification,
    request_phone_verification,
    set_driver_phone,
    synthetic_phone_challenge_code,
    withdraw_whatsapp_consent,
)
from app.services.email_delivery import process_email_notification


@pytest.mark.parametrize("boundary", ["create", "retry", "list", "complete"])
@pytest.mark.parametrize("revocation", ["withdrawn", "different_purpose", "new_phone"])
def test_manual_contact_requires_current_purpose_matched_authority(
    db_sessionmaker, settings, boundary, revocation
):
    admin = create_test_user(db_sessionmaker, email="contact-authority-admin@example.com")
    driver = create_test_user(
        db_sessionmaker, email="contact-authority-driver@example.com", role=UserRole.DRIVER
    )
    profile = create_test_driver_profile(db_sessionmaker, user_id=driver.id)

    settings.phone_verification_terrax_number = "+2347068369842"

    async def scenario():
        async with db_sessionmaker() as session:
            phone = await set_driver_phone(
                session, user_id=driver.id, phone="+2348031234567", settings=settings
            )
            phone.verified_at = datetime.now(UTC)
            await session.flush()
            consent = await grant_whatsapp_consent(
                session,
                user_id=driver.id,
                purpose="campaign_assignment_offer",
                notice_version="synthetic-notice-v1",
            )
            # Preserve historical mismatches as stored evidence, never rewrite them.
            task = ManualDriverContactTask(
                driver_profile_id=profile.id,
                phone_version_id=phone.id,
                consent_id=consent.id,
                purpose="other_purpose" if revocation == "different_purpose" else consent.purpose,
                event_key="synthetic:offer:1",
                status="open",
                created_at=datetime.now(UTC),
            )
            session.add(task)
            await session.flush()
            if revocation == "withdrawn":
                await withdraw_whatsapp_consent(session, user_id=driver.id)
            elif revocation == "new_phone":
                await set_driver_phone(
                    session, user_id=driver.id, phone="+2348039990000", settings=settings
                )
            await session.commit()
            if boundary in {"create", "retry"}:
                result = await create_manual_driver_contact_task(
                    session,
                    driver_profile_id=profile.id,
                    event_key="synthetic:offer:2" if boundary == "create" else task.event_key,
                    purpose=task.purpose,
                )
                assert result is None
            elif boundary == "list":
                rows, total = await list_manual_driver_contact_tasks(session, limit=10, offset=0)
                assert rows == []
                assert total == 0
            else:
                with pytest.raises(AppError) as denied:
                    await complete_manual_driver_contact_task(
                        session,
                        settings=settings,
                        task_id=task.id,
                        actor_user_id=admin.id,
                        outcome="reached",
                        note="Synthetic operator attempt",
                    )
                assert denied.value.code == "CONTACT_TASK_AUTHORITY_INACTIVE"
            await session.refresh(task)
            assert task.status == "open"
            assert task.completed_at is None
            assert await session.scalar(select(func.count()).select_from(WhatsappConsent)) == 1
            assert (
                await session.scalar(select(func.count()).select_from(ManualDriverContactTask)) == 1
            )

    asyncio.run(scenario())


def test_admin_contact_queue_names_each_task_driver(db_client, db_sessionmaker, settings) -> None:
    create_test_user(db_sessionmaker, email="contact-queue-admin@example.com")
    drivers = [
        create_test_user(
            db_sessionmaker,
            email=f"contact-queue-{name.lower()}@example.com",
            full_name=f"{name} Driver",
            role=UserRole.DRIVER,
        )
        for name in ("Ada", "Bola")
    ]
    profiles = [
        create_test_driver_profile(db_sessionmaker, user_id=driver.id) for driver in drivers
    ]

    async def seed() -> None:
        async with db_sessionmaker() as session:
            for index, (driver, profile) in enumerate(zip(drivers, profiles, strict=True)):
                phone = await set_driver_phone(
                    session, user_id=driver.id, phone=f"+23480312345{index}0", settings=settings
                )
                phone.verified_at = datetime.now(UTC)
                await session.flush()
                await grant_whatsapp_consent(
                    session,
                    user_id=driver.id,
                    purpose="campaign_assignment_offer",
                    notice_version="synthetic-notice-v1",
                )
                assert await create_manual_driver_contact_task(
                    session,
                    driver_profile_id=profile.id,
                    event_key=f"synthetic:offer:{index}",
                    purpose="campaign_assignment_offer",
                )
            await session.commit()

    asyncio.run(seed())
    headers = auth_headers(db_client, "contact-queue-admin@example.com", "long-secure-password")
    name_lookups: list[str] = []

    def record(_conn, _cursor, statement, *_args) -> None:
        if "full_name" in statement and "driver_profiles" in statement:
            name_lookups.append(statement)

    engine = db_sessionmaker.kw["bind"].sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        response = db_client.get("/api/v1/admin/manual-driver-contact-tasks", headers=headers)
    finally:
        event.remove(engine, "before_cursor_execute", record)

    assert response.status_code == 200
    names = {item["driver_profile_id"]: item["driver_name"] for item in response.json()["items"]}
    assert names == {str(profiles[0].id): "Ada Driver", str(profiles[1].id): "Bola Driver"}
    assert len(name_lookups) == 1  # one lookup for the page, not one per task


def test_contact_task_shows_the_full_number_only_to_staff_who_may_call(
    db_client, db_sessionmaker, settings
) -> None:
    """REQ-373: the full number goes to staff who may record the call, and only
    while the task may still be called; everyone else keeps the mask."""
    password = "long-secure-password"
    create_test_user(
        db_sessionmaker, email="call-cs@example.com", staff_departments=["customer_service"]
    )
    create_test_user(
        db_sessionmaker, email="call-finance@example.com", staff_departments=["finance"]
    )
    cases = (
        "callable",
        "consent_withdrawn",
        "number_changed",
        "completed",
        "suspended",
        "offer_gone",
        "no_saved_number",
        "bad_saved_number",
    )
    drivers = {
        case: create_test_user(
            db_sessionmaker,
            email=f"call-{case}@example.com",
            full_name=f"Driver {case}",
            role=UserRole.DRIVER,
        )
        for case in cases
    }
    profiles = {
        case: create_test_driver_profile(db_sessionmaker, user_id=driver.id)
        for case, driver in drivers.items()
    }
    numbers = {case: f"+23480355500{index}0" for index, case in enumerate(cases)}

    async def seed() -> None:
        async with db_sessionmaker() as session:
            for case in cases:
                phone = await set_driver_phone(
                    session, user_id=drivers[case].id, phone=numbers[case], settings=settings
                )
                phone.verified_at = datetime.now(UTC)
                await session.flush()
                await grant_whatsapp_consent(
                    session,
                    user_id=drivers[case].id,
                    purpose="campaign_assignment_offer",
                    notice_version="synthetic-notice-v1",
                )
                assert await create_manual_driver_contact_task(
                    session,
                    driver_profile_id=profiles[case].id,
                    # An offer's call is needed only while that offer is open; this one has none.
                    event_key=(
                        f"{OFFER_CONTACT_EVENT_PREFIX}{uuid4()}"
                        if case == "offer_gone"
                        else f"synthetic:call:{case}"
                    ),
                    purpose="campaign_assignment_offer",
                )
            await withdraw_whatsapp_consent(session, user_id=drivers["consent_withdrawn"].id)
            await set_driver_phone(
                session,
                user_id=drivers["number_changed"].id,
                phone="+2348039990000",
                settings=settings,
            )
            (await session.get(User, drivers["suspended"].id)).status = UserStatus.SUSPENDED
            # A saved number that is missing or unreadable never fails the page.
            (await session.get(User, drivers["no_saved_number"].id)).phone = None
            (await session.get(User, drivers["bad_saved_number"].id)).phone = "not a number"
            await session.commit()

    asyncio.run(seed())
    path = "/api/v1/admin/manual-driver-contact-tasks"
    by_profile = {str(profile.id): case for case, profile in profiles.items()}

    def phones(email: str, **params) -> dict[str, str | None]:
        response = db_client.get(
            path, headers=auth_headers(db_client, email, password), params=params
        )
        assert response.status_code == 200
        return {
            by_profile[item["driver_profile_id"]]: item["phone"]
            for item in response.json()["items"]
        }

    cs = auth_headers(db_client, "call-cs@example.com", password)
    listed = db_client.get(path, headers=cs, params={"history": "true"}).json()["items"]
    task_id = next(
        item["id"] for item in listed if by_profile[item["driver_profile_id"]] == "completed"
    )
    done = db_client.post(
        f"{path}/{task_id}/complete", headers=cs, json={"outcome": "reached", "note": "Spoke."}
    )
    assert done.status_code == 200
    assert done.json()["phone"] is None
    assert done.json()["masked_phone"]

    # Every task, old ones included: only the one that may still be called has a number.
    assert phones("call-cs@example.com", history="true") == {
        "callable": numbers["callable"],
        "consent_withdrawn": None,
        "number_changed": None,
        "completed": None,
        "suspended": None,
        "offer_gone": None,
        "no_saved_number": None,
        "bad_saved_number": None,
    }
    assert phones("call-cs@example.com", open_only="true") == {
        "callable": numbers["callable"],
        "suspended": None,
        "no_saved_number": None,
        "bad_saved_number": None,
    }
    # Staff who cannot record the call read the same tasks with the mask only.
    assert set(phones("call-finance@example.com", history="true").values()) == {None}


def test_admin_contact_queue_searches_the_driver_name(db_client, db_sessionmaker, settings) -> None:
    create_test_user(db_sessionmaker, email="contact-search-admin@example.com")
    drivers = [
        create_test_user(
            db_sessionmaker,
            email=f"contact-search-{index}@example.com",
            full_name=name,
            role=UserRole.DRIVER,
        )
        for index, name in enumerate(("Ada 50%_Obi", "Bola Ade"))
    ]
    profiles = [
        create_test_driver_profile(db_sessionmaker, user_id=driver.id) for driver in drivers
    ]

    async def seed() -> None:
        async with db_sessionmaker() as session:
            for index, (driver, profile) in enumerate(zip(drivers, profiles, strict=True)):
                phone = await set_driver_phone(
                    session, user_id=driver.id, phone=f"+23480312345{index}0", settings=settings
                )
                phone.verified_at = datetime.now(UTC)
                await session.flush()
                await grant_whatsapp_consent(
                    session,
                    user_id=driver.id,
                    purpose="campaign_assignment_offer",
                    notice_version="synthetic-notice-v1",
                )
                assert await create_manual_driver_contact_task(
                    session,
                    driver_profile_id=profile.id,
                    event_key=f"synthetic:search:{index}",
                    purpose="campaign_assignment_offer",
                )
            await session.commit()

    asyncio.run(seed())
    headers = auth_headers(db_client, "contact-search-admin@example.com", "long-secure-password")

    def listed(**params):
        body = db_client.get(
            "/api/v1/admin/manual-driver-contact-tasks", headers=headers, params=params
        ).json()
        return body["total"], {item["driver_profile_id"] for item in body["items"]}

    everyone = {str(profile.id) for profile in profiles}
    assert listed() == (2, everyone)
    assert listed(open_only="true") == (2, everyone)
    assert listed(q="  bola ") == (1, {str(profiles[1].id)})
    assert listed(q="ADE", open_only="true") == (1, {str(profiles[1].id)})
    # LIKE wildcards are literal.
    assert listed(q="50%_") == (1, {str(profiles[0].id)})
    assert listed(q="nobody") == (0, set())
    # The Customer Service contacts count still counts every open task.
    badges = db_client.get("/api/v1/admin/badge-summary", headers=headers).json()
    assert badges["source_counts"]["contacts"] == 2


def test_admin_contact_queue_lists_only_finished_tasks_newest_finished_first(
    db_client, db_sessionmaker, settings
) -> None:
    admin = create_test_user(db_sessionmaker, email="contact-done-admin@example.com")
    drivers = [
        create_test_user(
            db_sessionmaker,
            email=f"contact-done-{index}@example.com",
            full_name=name,
            role=UserRole.DRIVER,
        )
        for index, name in enumerate(("Ada Done", "Bola Done", "Chidi Open"))
    ]
    profiles = [
        create_test_driver_profile(db_sessionmaker, user_id=driver.id) for driver in drivers
    ]
    finished = datetime.now(UTC) - timedelta(days=3)

    async def seed() -> None:
        async with db_sessionmaker() as session:
            tasks = []
            for index, (driver, profile) in enumerate(zip(drivers, profiles, strict=True)):
                phone = await set_driver_phone(
                    session, user_id=driver.id, phone=f"+23480312346{index}0", settings=settings
                )
                phone.verified_at = datetime.now(UTC)
                await session.flush()
                await grant_whatsapp_consent(
                    session,
                    user_id=driver.id,
                    purpose="campaign_assignment_offer",
                    notice_version="synthetic-notice-v1",
                )
                task = await create_manual_driver_contact_task(
                    session,
                    driver_profile_id=profile.id,
                    event_key=f"synthetic:done:{index}",
                    purpose="campaign_assignment_offer",
                )
                assert task
                tasks.append(task)
            # Ada's task was created first but finished last: the list follows the finish.
            for task, days in ((tasks[0], 2), (tasks[1], 1)):
                task.status = "completed"
                task.completed_by_user_id = admin.id
                task.completed_at = finished + timedelta(days=days)
                task.completion_outcome = "reached"
                task.completion_note = "Spoke to the driver."
            await session.commit()

    asyncio.run(seed())
    headers = auth_headers(db_client, "contact-done-admin@example.com", "long-secure-password")

    def listed(**params):
        body = db_client.get(
            "/api/v1/admin/manual-driver-contact-tasks", headers=headers, params=params
        ).json()
        return body["total"], [item["driver_profile_id"] for item in body["items"]]

    done = [str(profiles[0].id), str(profiles[1].id)]
    assert listed(completed_only="true") == (2, done)
    # Paged on the server, in the same order.
    assert listed(completed_only="true", limit=1, offset=1) == (2, [done[1]])
    assert listed(completed_only="true", q="bola") == (1, [done[1]])
    # The default list still holds every task, open and finished.
    assert listed()[0] == 3


@pytest.mark.parametrize("withdraw_first", [False, True])
def test_postgres_contact_completion_serializes_with_consent_withdrawal(
    postgis_db_sessionmaker, settings, withdraw_first
):
    factory = postgis_db_sessionmaker
    admin = create_test_user(factory, email="contact-race-admin@example.com")
    driver = create_test_user(
        factory, email="contact-race-driver@example.com", role=UserRole.DRIVER
    )
    profile = create_test_driver_profile(factory, user_id=driver.id)

    async def scenario():
        async with factory() as session:
            phone = await set_driver_phone(
                session, user_id=driver.id, phone="+2348031234567", settings=settings
            )
            phone.verified_at = datetime.now(UTC)
            await session.flush()
            await grant_whatsapp_consent(
                session,
                user_id=driver.id,
                purpose="campaign_assignment_offer",
                notice_version="synthetic-notice-v1",
            )
            task = await create_manual_driver_contact_task(
                session,
                driver_profile_id=profile.id,
                event_key="synthetic:race:1",
                purpose="campaign_assignment_offer",
            )
            assert task is not None
            task_id = task.id
            await session.commit()

        async def complete(session):
            try:
                result = await complete_manual_driver_contact_task(
                    session,
                    settings=settings,
                    task_id=task_id,
                    actor_user_id=admin.id,
                    outcome="reached",
                    note="Synthetic contact evidence",
                )
                return result.status
            except AppError as exc:
                return exc.code

        async def withdraw(session):
            await withdraw_whatsapp_consent(session, user_id=driver.id)
            return "withdrawn"

        first, second = (withdraw, complete) if withdraw_first else (complete, withdraw)
        async with factory() as first_session, factory() as second_session:
            first_result = await first(first_session)
            second_task = asyncio.create_task(second(second_session))
            try:
                with pytest.raises(TimeoutError):
                    await asyncio.wait_for(asyncio.shield(second_task), timeout=0.1)
                await first_session.commit()
                second_result = await asyncio.wait_for(second_task, timeout=5)
                await second_session.commit()
            finally:
                if not second_task.done():
                    second_task.cancel()
                    await asyncio.gather(second_task, return_exceptions=True)
        completion = second_result if withdraw_first else first_result
        assert completion == ("CONTACT_TASK_AUTHORITY_INACTIVE" if withdraw_first else "completed")
        async with factory() as session:
            task = await session.get(ManualDriverContactTask, task_id)
            consent = await session.scalar(select(WhatsappConsent))
            assert consent.withdrawn_at is not None
            assert task.status == ("open" if withdraw_first else "completed")
            rows, total = await list_manual_driver_contact_tasks(session, limit=10, offset=0)
            assert total == (0 if withdraw_first else 1)
            assert len(rows) == total
            if not withdraw_first:
                assert await complete(session) == "completed"
            assert (
                await session.scalar(select(func.count()).select_from(ManualDriverContactTask)) == 1
            )

    asyncio.run(scenario())


def test_missing_manual_contact_task_returns_hidden_not_found(db_sessionmaker, settings) -> None:
    admin = create_test_user(db_sessionmaker, email="contact-missing-admin@example.com")

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as missing:
                await complete_manual_driver_contact_task(
                    session,
                    settings=settings,
                    task_id=uuid4(),
                    actor_user_id=admin.id,
                    outcome="reached",
                    note="No matching manual contact task.",
                )
            assert missing.value.code == "CONTACT_TASK_NOT_FOUND"
            assert missing.value.status_code == 404

    asyncio.run(scenario())


def test_verified_phone_consent_and_manual_contact_are_versioned_and_secret_safe(
    db_sessionmaker, settings
) -> None:
    settings.phone_verification_terrax_number = "+2347068369842"
    admin = create_test_user(db_sessionmaker, email="contact-admin@example.com")
    driver = create_test_user(
        db_sessionmaker,
        email="contact-driver@example.com",
        role=UserRole.DRIVER,
    )
    profile = create_test_driver_profile(db_sessionmaker, user_id=driver.id)

    async def scenario():
        async with db_sessionmaker() as session:
            phone = await set_driver_phone(
                session,
                user_id=driver.id,
                phone="+234 803 123 4567",
                settings=settings,
            )
            challenge = await request_phone_verification(
                session, user_id=driver.id, settings=settings
            )
            code = synthetic_phone_challenge_code(
                challenge, settings, synthetic_test_authority=True
            )
            work, total = await list_phone_verification_work(session, limit=50, offset=0)
            assert total == 1
            assert work[0][0].id == challenge.id
            assert work[0][1].masked_phone == phone.masked_phone
            assert code not in challenge.code_hash
            assert hashlib.sha256(code.encode()).hexdigest() != challenge.code_hash
            assert hashlib.sha256(b"+2348031234567").hexdigest() != phone.phone_fingerprint
            with pytest.raises(AppError) as wrong:
                await record_phone_verification(
                    session,
                    driver_profile_id=profile.id,
                    actor_user_id=admin.id,
                    challenge_id=challenge.id,
                    code="000000" if code != "000000" else "000001",
                    sender_phone="+2348031234567",
                    settings=settings,
                )
            assert wrong.value.code == "PHONE_VERIFICATION_MISMATCH"
            verified = await record_phone_verification(
                session,
                driver_profile_id=profile.id,
                actor_user_id=admin.id,
                challenge_id=challenge.id,
                code=code,
                sender_phone="+2348031234567",
                settings=settings,
            )
            assert verified.id == phone.id
            assert verified.verified_at is not None
            _, remaining_work = await list_phone_verification_work(session, limit=50, offset=0)
            assert remaining_work == 0
            consent = await grant_whatsapp_consent(
                session,
                user_id=driver.id,
                purpose="campaign operations updates",
                notice_version="synthetic-notice-v1",
            )
            task = await create_manual_driver_contact_task(
                session,
                driver_profile_id=profile.id,
                event_key="synthetic:event:v1:123",
                purpose="campaign operations updates",
            )
            retry = await create_manual_driver_contact_task(
                session,
                driver_profile_id=profile.id,
                event_key="synthetic:event:v1:123",
                purpose="campaign operations updates",
            )
            assert task is not None and retry is not None and task.id == retry.id
            completed = await complete_manual_driver_contact_task(
                session,
                settings=settings,
                task_id=task.id,
                actor_user_id=admin.id,
                outcome="reached",
                note="Operator reached the driver; no provider delivery evidence claimed.",
            )
            assert completed.status == "completed"
            assert completed.completion_outcome == "reached"
            assert not hasattr(completed, "provider_message_id")

            changed = await set_driver_phone(
                session,
                user_id=driver.id,
                phone="+2348039990000",
                settings=settings,
            )
            assert changed.version == 2 and changed.verified_at is None
            await session.refresh(consent)
            assert consent.withdrawn_at is not None
            blocked_task = await create_manual_driver_contact_task(
                session,
                driver_profile_id=profile.id,
                event_key="synthetic:event:v1:456",
                purpose="must remain blocked",
            )
            assert blocked_task is None
            serialized = json.dumps(
                {
                    "masked_phone": changed.masked_phone,
                    "challenge_id": str(challenge.id),
                    "consent_id": str(consent.id),
                }
            )
            assert "+2348039990000" not in serialized
            assert code not in serialized
            audit_payloads = json.dumps(
                list(await session.scalars(select(AuditEvent.event_metadata)))
            )
            assert "synthetic-test-evidence" not in audit_payloads
            assert "synthetic-test-message" not in audit_payloads
            assert (
                await session.scalar(select(func.count()).select_from(ManualDriverContactTask)) == 1
            )
            assert await session.scalar(select(func.count()).select_from(WhatsappConsent)) == 1
            await session.commit()

    asyncio.run(scenario())


def test_password_reset_delivery_hash_mismatch_leaves_expiring_reclaimable_claim(
    db_sessionmaker, db_client, settings
) -> None:
    advertiser = create_test_user(
        db_sessionmaker,
        email="recover-delivery-mismatch@example.com",
        role=UserRole.ADVERTISER,
    )
    create_test_organization(db_sessionmaker, owner_user_id=advertiser.id)
    assert (
        db_client.post(
            "/api/v1/auth/password-reset/request",
            json={"email": advertiser.email},
        ).status_code
        == 202
    )

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            notice = await session.scalar(
                select(Notification).where(
                    Notification.type_key == NotificationType.PASSWORD_RESET_REQUESTED.value
                )
            )
            assert notice is not None
            notice_id = notice.id

        class RecordingAdapter:
            def __init__(self) -> None:
                self.idempotency_keys: list[str] = []

            async def send(self, message) -> EmailSubmission:
                self.idempotency_keys.append(message.idempotency_key)
                return EmailSubmission(provider_message_id=f"provider-{message.idempotency_key}")

        now = datetime.now(UTC)
        with pytest.raises(RuntimeError, match="password reset token evidence mismatch"):
            await process_email_notification(
                db_sessionmaker,
                notification_id=notice_id,
                settings=settings.model_copy(
                    update={"jwt_secret_key": "different-test-secret-key-at-least-32-bytes"}
                ),
                email_adapter=RecordingAdapter(),
                now=now,
            )

        async with db_sessionmaker() as session:
            claimed = await session.get(Notification, notice_id)
            assert claimed is not None
            assert claimed.status == "pending"
            assert claimed.attempt_count == 1
            assert claimed.delivery_claim_token is not None
            assert claimed.delivery_claim_expires_at is not None
            claim_expires_at = claimed.delivery_claim_expires_at
            if claim_expires_at.tzinfo is None:
                claim_expires_at = claim_expires_at.replace(tzinfo=UTC)

        adapter = RecordingAdapter()
        # REQ-316 F8 removed the local reset-link fallback, so delivery needs the page URL.
        assert (
            await process_email_notification(
                db_sessionmaker,
                notification_id=notice_id,
                settings=settings.model_copy(
                    update={"password_reset_public_url": "http://localhost:3000/reset-password"}
                ),
                email_adapter=adapter,
                now=claim_expires_at,
            )
            == "sent"
        )
        assert adapter.idempotency_keys == [str(notice_id)]
        async with db_sessionmaker() as session:
            stored = await session.get(Notification, notice_id)
            assert stored is not None
            assert stored.status == "sent"
            assert stored.attempt_count == 2
            assert stored.delivery_claim_token is None

    asyncio.run(scenario())


def test_password_reset_is_non_enumerating_single_use_expiring_and_revokes_sessions(
    db_sessionmaker, db_client, settings
) -> None:
    advertiser = create_test_user(
        db_sessionmaker,
        email="recover-advertiser@example.com",
        role=UserRole.ADVERTISER,
    )
    create_test_organization(db_sessionmaker, owner_user_id=advertiser.id)
    known = db_client.post(
        "/api/v1/auth/password-reset/request",
        json={"email": advertiser.email},
    )
    unknown = db_client.post(
        "/api/v1/auth/password-reset/request",
        json={"email": "unknown-recovery@example.com"},
    )
    assert known.status_code == unknown.status_code == 202
    assert known.json() == unknown.json()

    async def scenario():
        async with db_sessionmaker() as session:
            reset = await session.scalar(
                select(PasswordResetToken).where(PasswordResetToken.user_id == advertiser.id)
            )
            user = await session.get(User, advertiser.id)
            assert reset is not None and user is not None
            token = synthetic_password_reset_token(
                reset,
                user,
                settings,
                synthetic_test_authority=True,
            )
            notice = await session.scalar(
                select(Notification).where(
                    Notification.type_key == NotificationType.PASSWORD_RESET_REQUESTED.value
                )
            )
            assert notice is not None
            assert token not in json.dumps(notice.payload)
            assert set(notice.payload) == {"password_reset_request_id"}

            class UnexpectedEmailAdapter:
                async def send(self, _message):
                    raise AssertionError("production reset must fail before provider submission")

            production_settings = settings.model_copy(
                update={"environment": "production", "password_reset_public_url": ""}
            )
            assert (
                await process_email_notification(
                    db_sessionmaker,
                    notification_id=notice.id,
                    settings=production_settings,
                    email_adapter=UnexpectedEmailAdapter(),
                    now=datetime.now(UTC),
                )
                == "failed"
            )
            old_token, _ = create_access_token(
                user.id,
                settings,
                session_version=user.session_version,
            )
            old_session_version = user.session_version
            await complete_password_reset(
                session,
                token=token,
                new_password="replacement-password-123",
                settings=settings,
            )
            await session.commit()
            refreshed = await session.get(User, advertiser.id)
            assert refreshed is not None
            assert refreshed.session_version == old_session_version + 1
            assert verify_password("replacement-password-123", refreshed.password_hash)
            with pytest.raises(AppError) as replay:
                await complete_password_reset(
                    session,
                    token=token,
                    new_password="another-password-456",
                    settings=settings,
                )
            assert replay.value.code == "PASSWORD_RESET_INVALID"
            assert old_token

            expiring_settings = settings.model_copy(update={"password_reset_ttl_seconds": 1})
            second = await request_password_reset(
                session,
                email=advertiser.email,
                client_ip="127.0.0.2",
                settings=expiring_settings,
            )
            assert second is not None
            await session.commit()
            expired_token = synthetic_password_reset_token(
                second,
                refreshed,
                expiring_settings,
                synthetic_test_authority=True,
            )
            # TST-008: expiry is proved, not waited out. The configured TTL is
            # asserted directly, then the token's expiry is moved into the past
            # so the refusal is deterministic. The exact +/- 1 microsecond
            # boundary lives in tests/test_time_boundaries.py.
            assert second.expires_at == second.created_at + timedelta(seconds=1)
            second.expires_at = second.created_at + timedelta(microseconds=1)
            await session.flush()
            with pytest.raises(AppError) as expired:
                await complete_password_reset(
                    session,
                    token=expired_token,
                    new_password="expired-password-789",
                    settings=settings,
                )
            assert expired.value.code == "PASSWORD_RESET_INVALID"
            assert await session.scalar(select(func.count()).select_from(PasswordResetAttempt)) == 3

    asyncio.run(scenario())


def test_concurrent_password_reset_requests_obey_account_rate_limit(
    postgis_db_sessionmaker, settings
) -> None:
    advertiser = create_test_user(
        postgis_db_sessionmaker,
        email="recover-race-advertiser@example.com",
        role=UserRole.ADVERTISER,
    )
    limited = settings.model_copy(update={"password_reset_account_max_attempts": 1})

    async def request(client_ip: str) -> str:
        async with postgis_db_sessionmaker() as session:
            try:
                reset = await request_password_reset(
                    session,
                    email=advertiser.email,
                    client_ip=client_ip,
                    settings=limited,
                )
                await session.commit()
                return "issued" if reset is not None else "not_issued"
            except AppError as exc:
                await session.rollback()
                return exc.code

    async def scenario():
        outcomes = await asyncio.wait_for(
            asyncio.gather(request("127.0.0.11"), request("127.0.0.12")),
            timeout=10,
        )
        assert sorted(outcomes) == ["PASSWORD_RESET_RATE_LIMITED", "issued"]
        async with postgis_db_sessionmaker() as session:
            assert await session.scalar(select(func.count()).select_from(PasswordResetAttempt)) == 1
            assert await session.scalar(select(func.count()).select_from(PasswordResetToken)) == 1

    asyncio.run(scenario())


@pytest.mark.parametrize("change", ["phone", "blank", "malformed", "inactive", "role", "same"])
def test_contact_completion_checks_saved_account_and_preserves_completed_retry(
    db_sessionmaker, settings, change
):
    admin = create_test_user(db_sessionmaker, email="completion-current-admin@example.com")
    driver = create_test_user(
        db_sessionmaker, email="completion-current-driver@example.com", role=UserRole.DRIVER
    )
    profile = create_test_driver_profile(db_sessionmaker, user_id=driver.id)

    async def scenario():
        async with db_sessionmaker() as session:
            phone = await set_driver_phone(
                session, user_id=driver.id, phone="+447700900101", settings=settings
            )
            phone.verified_at = datetime.now(UTC)
            await session.flush()
            await grant_whatsapp_consent(
                session,
                user_id=driver.id,
                purpose="campaign_assignment_offer",
                notice_version="synthetic-approved-notice",
            )
            task = await create_manual_driver_contact_task(
                session,
                driver_profile_id=profile.id,
                event_key="synthetic:current:1",
                purpose="campaign_assignment_offer",
            )
            assert task is not None
            user = await session.get(User, driver.id)
            if change in {"phone", "blank", "malformed"}:
                user.phone = {"phone": "+447700900102", "blank": None, "malformed": "0"}[change]
            elif change == "inactive":
                user.status = UserStatus.DISABLED
            elif change == "role":
                user.role = UserRole.ADVERTISER
            else:
                user.phone = "+44 7700 900101"
            await session.commit()

            async def complete():
                return await complete_manual_driver_contact_task(
                    session,
                    task_id=task.id,
                    actor_user_id=admin.id,
                    outcome="reached",
                    note="Synthetic completed contact",
                    settings=settings,
                )

            if change != "same":
                with pytest.raises(AppError) as denied:
                    await complete()
                assert denied.value.code == "CONTACT_TASK_AUTHORITY_INACTIVE"
                await session.refresh(task)
                assert task.status == "open" and task.completed_at is None
                assert (
                    await session.scalar(
                        select(func.count(AuditEvent.id)).where(
                            AuditEvent.action == "operations.driver_contact_task.completed"
                        )
                    )
                    == 0
                )
            else:
                assert (await complete()).status == "completed"
                user.phone = "+447700900102"
                user.status = UserStatus.DISABLED
                user.role = UserRole.ADVERTISER
                await session.commit()
                assert (await complete()).status == "completed"
                assert (
                    await session.scalar(
                        select(func.count(AuditEvent.id)).where(
                            AuditEvent.action == "operations.driver_contact_task.completed"
                        )
                    )
                    == 1
                )

    asyncio.run(scenario())


@pytest.mark.parametrize("driver_first", [False, True])
@pytest.mark.parametrize("edit_first", [False, True])
def test_postgres_contact_completion_serializes_with_account_edit(
    postgis_db_sessionmaker, settings, driver_first, edit_first
):
    from app.schemas.users import UserUpdate
    from app.services.users import update_user

    factory = postgis_db_sessionmaker

    def assign_ids(_mapper, _connection, user):
        user.id = UUID(int=1 if (user.role == UserRole.DRIVER) == driver_first else 2)

    event.listen(User, "before_insert", assign_ids)
    try:
        admin = create_test_user(factory, email="contact-edit-admin@example.com")
        driver = create_test_user(
            factory, email="contact-edit-driver@example.com", role=UserRole.DRIVER
        )
    finally:
        event.remove(User, "before_insert", assign_ids)
    profile = create_test_driver_profile(factory, user_id=driver.id)

    async def scenario():
        async with factory() as session:
            phone = await set_driver_phone(
                session, user_id=driver.id, phone="+447700900101", settings=settings
            )
            phone.verified_at = datetime.now(UTC)
            await session.flush()
            await grant_whatsapp_consent(
                session,
                user_id=driver.id,
                purpose="campaign_assignment_offer",
                notice_version="synthetic-approved-notice",
            )
            task = await create_manual_driver_contact_task(
                session,
                driver_profile_id=profile.id,
                event_key="synthetic:edit:1",
                purpose="campaign_assignment_offer",
            )
            assert task is not None
            task_id = task.id
            await session.commit()

        async def complete(session):
            try:
                result = await complete_manual_driver_contact_task(
                    session,
                    task_id=task_id,
                    actor_user_id=admin.id,
                    outcome="reached",
                    note="Synthetic contact",
                    settings=settings,
                )
                return result.status
            except AppError as exc:
                return exc.code

        async def edit(session):
            await update_user(
                session,
                driver.id,
                UserUpdate(phone="+447700900102"),
                actor_user_id=admin.id,
                actor_session_version=admin.session_version,
            )
            return "edited"

        first, second = (edit, complete) if edit_first else (complete, edit)
        async with factory() as first_session, factory() as second_session:
            first_result = await first(first_session)
            second_task = asyncio.create_task(second(second_session))
            try:
                with pytest.raises(TimeoutError):
                    await asyncio.wait_for(asyncio.shield(second_task), timeout=0.1)
                await first_session.commit()
                second_result = await asyncio.wait_for(second_task, timeout=10)
                await second_session.commit()
            finally:
                if not second_task.done():
                    second_task.cancel()
                    await asyncio.gather(second_task, return_exceptions=True)
        completion = second_result if edit_first else first_result
        assert completion == ("CONTACT_TASK_AUTHORITY_INACTIVE" if edit_first else "completed")
        async with factory() as session:
            stored = await session.get(ManualDriverContactTask, task_id)
            assert stored.status == ("open" if edit_first else "completed")
            assert (await session.get(User, driver.id)).phone == "+447700900102"
            if not edit_first:
                assert await complete(session) == "completed"

    asyncio.run(scenario())
