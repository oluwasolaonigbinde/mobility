"""What an applicant and a driver are told about a review (D94, D229): a rejected
part of an application sends one email with the link they already have; an approved
part tells them nothing; an active driver hears about both outcomes of a renewal."""

import asyncio
import re
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from conftest import auth_headers
from database_guards import lift_guards
from sqlalchemy import select, update
from test_driver_person_payee_onboarding import (
    PASSWORD,
    _complete_admin_review,
    _current_access_token,
    _current_submission_id,
    _person_payee_payload,
    _seed_clean_kyc_files,
    _send_car,
)
from test_driver_vehicle_approval import (
    _applicant_with_details,
    _approve_details,
    _approve_vehicle,
    _approved_car,
    _decision_path,
    _review_files,
    _seed_vehicle_files,
    _waiting_details_files,
)
from test_email_delivery import RecordingEmailAdapter

from app.api.v1.notifications import current_feed_item
from app.core.errors import AppError
from app.core.security import hash_password
from app.models.driver_application import DriverApplicationAccessToken
from app.models.kyc import (
    DriverKycReviewDecision,
    VehicleEvidenceReviewDecision,
    VehicleEvidenceSubmission,
)
from app.models.notification import Notification, NotificationType
from app.models.user import User
from app.services import payout_rule_serialization
from app.services.driver_review_notifications import review_notice_context
from app.services.email_delivery import process_email_notification
from app.services.notifications import (
    create_notification,
    list_current_user_notifications,
    mark_all_notifications_read,
    mark_notification_read,
    unread_notification_count,
)

KEPT = {"status": "accepted"}
LAPSED = {"status": "accepted", "expires_on": "2020-01-01"}


def _record_reviews(maker, decision_model, reviews: dict, **ended) -> None:
    """The one approval recorded these outcomes for its documents."""

    async def record() -> None:
        async with maker() as session:
            await lift_guards(session, decision_model)
            decision = await session.scalar(select(decision_model))
            decision.document_reviews = reviews
            for field, value in ended.items():
                setattr(decision, field, value)
            await session.commit()

    asyncio.run(record())


def _notices(maker, application, type_key: str) -> dict[str, Notification]:
    """The one in-app and one email notice of a decision; neither holds a link."""

    async def read():
        async with maker() as session:
            return list(
                await session.scalars(
                    select(Notification).where(
                        Notification.recipient_user_id == application.user_id,
                        Notification.type_key == type_key,
                    )
                )
            )

    rows = asyncio.run(read())
    assert len(rows) == 2
    assert all("token" not in str(row.payload) for row in rows)
    found = {row.channel: row for row in rows}
    assert set(found["in_app"].payload) == {"review_decision_id"}
    return {"in_app": found["in_app"], "email": found["transactional_email"]}


def _deliver(maker, settings, notice):
    adapter = RecordingEmailAdapter()
    result = asyncio.run(
        process_email_notification(
            maker,
            notification_id=notice.id,
            settings=settings,
            email_adapter=adapter,
            now=datetime.now(UTC),
        )
    )
    return result, adapter.messages


async def _purge_payload(db_sessionmaker, submission_id: str) -> None:
    async with db_sessionmaker() as session:
        # Materialize a lawful retained-metadata/purged-payload state.
        values = {
            column.name: None
            for column in VehicleEvidenceSubmission.__table__.columns
            if column.name.endswith("_snapshot")
        }
        await lift_guards(session, VehicleEvidenceSubmission)
        await session.execute(
            update(VehicleEvidenceSubmission)
            .where(VehicleEvidenceSubmission.id == UUID(submission_id))
            .values(purged_at=datetime.now(UTC), **values)
        )
        await session.commit()


async def _assert_hidden(db_sessionmaker, application, type_key) -> None:
    async with db_sessionmaker() as session:
        target = await session.scalar(
            select(Notification).where(
                Notification.recipient_user_id == application.user_id,
                Notification.type_key == type_key,
                Notification.channel == "in_app",
            )
        )
        for index in range(2):
            await create_notification(
                session,
                recipient_user_id=application.user_id,
                type_key=NotificationType.ASSIGNMENT_OFFERED,
                payload={},
                dedupe_key=f"visible:{index}",
            )
        notices, total = await list_current_user_notifications(
            session, recipient_user_id=application.user_id, limit=100, offset=0
        )
        assert total == len(notices)
        assert (
            await unread_notification_count(session, recipient_user_id=application.user_id) == total
        )
        assert all(row.id != target.id for row in notices)
        page, page_total = await list_current_user_notifications(
            session, recipient_user_id=application.user_id, limit=1, offset=1
        )
        assert page_total == total and [row.id for row in page] == [notices[1].id]
        with pytest.raises(AppError) as error:
            await mark_notification_read(
                session, recipient_user_id=application.user_id, notification_id=target.id
            )
        assert error.value.status_code == 404
        assert (
            await mark_all_notifications_read(session, recipient_user_id=application.user_id)
            == total
        )
        await session.refresh(target)
        assert target.read_at is None


async def _link_time(db_sessionmaker, application, *, set_to: timedelta | None = None):
    """How long the applicant's current link still works, after setting it if asked."""
    async with db_sessionmaker() as session:
        access = await session.scalar(
            select(DriverApplicationAccessToken).where(
                DriverApplicationAccessToken.application_id == application.id,
                DriverApplicationAccessToken.invalidated_at.is_(None),
            )
        )
        if set_to is not None:
            access.expires_at = datetime.now(UTC) + set_to
            await session.commit()
        return access.expires_at - datetime.now(UTC)


@pytest.mark.parametrize("stage", ["id", "car"])
@pytest.mark.parametrize("replaced", [False, True])
def test_a_rejected_part_emails_the_reason_and_the_link_the_applicant_has(
    db_client, db_sessionmaker, settings, stage, replaced
):
    suffix = f"notice-{stage}-{str(replaced).lower()}"
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix=suffix
    )
    car, _ = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix=suffix
    )
    decision = {"client_request_id": str(uuid4()), "decision": "rejected"}
    if stage == "car":
        path = _decision_path(
            application.driver_profile_id, car["vehicle_id"], car["submission_id"]
        )
        decision["reason_code"] = "not_roadworthy"
    else:
        path = (
            f"/api/v1/admin/drivers/{application.driver_profile_id}/documents/person-payee-decision"
        )
        decision["reason_code"] = "unreadable_evidence"
        # The reviewer marks the licence only: the photo and the rest stand.
        decision["document_reviews"] = {
            kind: {"status": "rejected", "reason_code": "unreadable_evidence"}
            if kind == "driver_license"
            else {"status": "on_file"}
            for kind in _waiting_details_files(db_sessionmaker, application=application)
        }
        decision["submission_id"] = _current_submission_id(
            db_sessionmaker, application.driver_profile_id
        )
    headers = auth_headers(db_client, admin.email, PASSWORD)
    # The link they applied with is about to run out.
    asyncio.run(_link_time(db_sessionmaker, application, set_to=timedelta(minutes=5)))
    for _ in range(2):  # an exact retry sends nothing more
        response = db_client.post(path, headers=headers, json=decision)
        assert response.status_code == 200, response.text
    if replaced:
        requested = db_client.post(
            "/api/v1/auth/driver-onboarding-access/request", json={"email": application.email}
        )
        assert requested.status_code == 202, requested.text
    type_key = f"driver_{stage}_rejected"
    notices = _notices(db_sessionmaker, application, type_key)
    result, messages = _deliver(db_sessionmaker, settings, notices["email"])
    assert result == "sent" and len(messages) == 1
    message = messages[0]
    assert message.recipient == application.email
    step = "car" if stage == "car" else "details"
    assert f'<a href="http://localhost:3000/apply?step={step}' in message.html_body
    assert "review_decision_id" not in message.text_body
    assert ("roadworthiness" if stage == "car" else "clearer copy") in message.text_body
    marked = "What to change: driver's licence."
    assert (marked in message.text_body) == (stage == "id")
    mailed = re.search(r"application_access_token=([^\s\"<]+)", message.text_body)
    if replaced:
        # They asked for a new link while this email waited, so it carries that one.
        assert mailed.group(1) != token
        token = _current_access_token(db_sessionmaker, settings, application)
    assert mailed.group(1) == token
    assert asyncio.run(_link_time(db_sessionmaker, application)) > timedelta(hours=23)
    continued = db_client.post(
        "/api/v1/auth/driver-onboarding/continue", json={"application_access_token": token}
    )
    assert continued.status_code == 200, continued.text
    assert continued.json()["step"] == step
    assert (marked in continued.json()["changes_reason"]) == (stage == "id")

    async def feed() -> None:
        async with db_sessionmaker() as session:
            reads = [
                (
                    await mark_notification_read(
                        session,
                        recipient_user_id=application.user_id,
                        notification_id=notices["in_app"].id,
                    )
                ).read_at
                for _ in range(2)
            ]
            assert reads[0] == reads[1]
            user = await session.get(User, application.user_id)
            copy = await current_feed_item(session, notices["in_app"], user)
            assert "application_access_token" not in (copy.action_url or "")
            assert "#" not in (copy.action_url or "")
            user.status = "suspended"
            assert await review_notice_context(session, notices["email"], user) is None

    asyncio.run(feed())
    # A corrected part, or a purged one, makes the notice stale.
    if stage == "id":
        files = _seed_clean_kyc_files(db_sessionmaker, email=application.email)
        replacement = db_client.post(
            "/api/v1/auth/driver-onboarding/person-payee",
            json=_person_payee_payload(token, files, db_client),
        )
        assert replacement.status_code == 201, replacement.text
    else:
        asyncio.run(_purge_payload(db_sessionmaker, car["submission_id"]))
    asyncio.run(_assert_hidden(db_sessionmaker, application, type_key))


def test_approving_a_part_of_an_application_tells_the_applicant_nothing(
    db_client, db_sessionmaker, settings
):
    token, application, admin = _applicant_with_details(
        db_client, db_sessionmaker, settings, suffix="notice-approved"
    )
    car, files = _send_car(
        db_client, db_sessionmaker, application=application, token=token, suffix="notice-approved"
    )

    async def told() -> list[str]:
        async with db_sessionmaker() as session:
            return list(
                await session.scalars(
                    select(Notification.type_key).where(
                        Notification.recipient_user_id == application.user_id,
                        Notification.type_key != "driver_onboarding_access_requested",
                    )
                )
            )

    _approve_details(db_client, db_sessionmaker, application=application, admin=admin)
    assert asyncio.run(told()) == []
    assert _current_access_token(db_sessionmaker, settings, application) == token
    _approve_vehicle(
        db_client, db_sessionmaker, application=application, admin=admin, submitted=car, files=files
    )
    assert asyncio.run(told()) == ["driver_account_setup_requested"]


@pytest.mark.parametrize("stage", ["id", "car"])
@pytest.mark.parametrize("expired", [False, True])
def test_an_approved_renewal_tells_the_active_driver_until_it_expires(
    db_client, db_sessionmaker, settings, stage, expired, monkeypatch
):
    application, admin, vehicle_id = _approved_car(
        db_client, db_sessionmaker, settings, suffix=f"renewal-{stage}"
    )

    async def signed_up() -> None:
        async with db_sessionmaker() as session:
            user = await session.get(User, application.user_id)
            user.status = "active"
            user.must_change_password = False
            user.password_hash = hash_password(PASSWORD)
            await session.commit()

    asyncio.run(signed_up())
    # Only a document past its date can be renewed: the licence, or the insurance.
    if stage == "car":
        _record_reviews(
            db_sessionmaker,
            VehicleEvidenceReviewDecision,
            {"insurance": LAPSED, "registration": KEPT, "vehicle_photo": KEPT},
            # An approval never outlasts the car's documents.
            valid_until=datetime(2020, 1, 1, tzinfo=UTC),
        )
        fresh = _seed_vehicle_files(db_sessionmaker, application=application, suffix="renewed")
    else:
        _record_reviews(
            db_sessionmaker,
            DriverKycReviewDecision,
            {"driver_license": LAPSED, "driver_photo": KEPT},
        )
        fresh = _seed_clean_kyc_files(db_sessionmaker, email=application.email)
    driver = auth_headers(db_client, application.email, PASSWORD)
    staff = auth_headers(db_client, admin.email, PASSWORD)
    current = db_client.get("/api/v1/driver/documents", headers=driver).json()
    accepted = {"status": "accepted", "expires_on": "2030-01-01"}
    decision = {
        "client_request_id": str(uuid4()),
        "decision": "approved",
        "reason_code": "complete_current_evidence",
        "documents_readable_confirmed": True,
    }
    if stage == "car":
        sent = db_client.post(
            f"/api/v1/driver/vehicles/{vehicle_id}/evidence-submissions",
            headers=driver,
            json={
                "client_request_id": str(uuid4()),
                "expected_submission_id": current["vehicles"][0]["submission_id"],
                "insurance_file_id": str(fresh["insurance"]),
            },
        )
        assert sent.status_code == 201, sent.text
        sid = sent.json()["id"]
        files = {kind: UUID(value) for kind, value in sent.json()["document_file_ids"].items()}
        _review_files(db_client, db_sessionmaker, admin=admin, submission_id=sid, files=files)
        path = _decision_path(application.driver_profile_id, vehicle_id, sid)
        decision |= {
            "owner_match_confirmed": True,
            "vehicle_identity_confirmed": True,
            "roadworthy_confirmed": True,
            "pilot_car_confirmed": True,
            "valid_until": "2029-01-01T00:00:00Z",
        }
    else:
        sent = db_client.post(
            "/api/v1/driver/documents/person-payee",
            headers=driver,
            json={
                "client_request_id": str(uuid4()),
                "expected_submission_id": current["person_payee"]["submission_id"],
                "driver_license_file_id": str(fresh["driver_license"]),
            },
        )
        assert sent.status_code == 201, sent.text
        files = _waiting_details_files(db_sessionmaker, application=application)
        _complete_admin_review(
            db_client,
            db_sessionmaker,
            admin=admin,
            application=application,
            files=files,
        )
        path = (
            f"/api/v1/admin/drivers/{application.driver_profile_id}/documents/person-payee-decision"
        )
        decision |= {
            "submission_id": _current_submission_id(db_sessionmaker, application.driver_profile_id),
            "identity_match_confirmed": True,
            "bank_account_match_confirmed": True,
        }
    decision["document_reviews"] = {kind: accepted for kind in files}
    approved = db_client.post(path, headers=staff, json=decision)
    assert approved.status_code == 200, approved.text
    type_key = f"driver_{stage}_approved"
    notices = _notices(db_sessionmaker, application, type_key)
    if expired:

        async def future_clock(_session):
            # Car validity ends before its documents; isolate that guard.
            return datetime(2029 if stage == "car" else 2100, 6, 1, tzinfo=UTC)

        monkeypatch.setattr(payout_rule_serialization, "database_clock", future_clock)
    result, messages = _deliver(db_sessionmaker, settings, notices["email"])
    if expired:
        assert (result, messages) == ("skipped", [])
        asyncio.run(_assert_hidden(db_sessionmaker, application, type_key))
        return
    assert result == "sent"
    assert "updated" in messages[0].text_body and "setup" not in messages[0].text_body
    assert "/driver/profile" in messages[0].html_body

    async def feed() -> None:
        async with db_sessionmaker() as session:
            user = await session.get(User, application.user_id)
            copy = await current_feed_item(session, notices["in_app"], user)
            assert copy.action_url == "/driver/profile" and "updated" in copy.body

    asyncio.run(feed())
