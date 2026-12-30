"""REQ-406: an advertiser registers their own company through an emailed link."""

import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from conftest import (
    auth_headers,
    create_test_organization,
    create_test_user,
    fetch_audit_events,
)
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from test_req234_report_ready import CaptureEmail

from app.api.v1.dependencies import get_company_registration_rate_limiter
from app.core.errors import AppError
from app.core.rate_limit import (
    InMemoryRegistrationRateLimiter,
    RedisRegistrationRateLimiter,
    build_registration_rate_limiter,
)
from app.jobs.data_lifecycle import purge_expired_company_registrations
from app.models.audit import AuditEvent, AuditEventSubjectResolution
from app.models.company_registration import CompanyRegistration, CompanyRegistrationKind
from app.models.data_purge import DataPurgeAudit
from app.models.notification import Notification, NotificationType
from app.models.organization import AdvertiserOrganization, OrganizationMembership
from app.models.user import User, UserRole, UserStatus
from app.schemas.organizations import CompanyRegistrationCreate
from app.services import email_delivery
from app.services.company_registrations import (
    REGISTRATION_RESPONSE,
    complete_company_registration,
    registration_token_for_delivery,
    request_company_registration,
)
from app.services.email_availability import REGISTRATION_UNAVAILABLE
from app.services.email_delivery import process_email_notification
from app.services.email_templates import render_email_template

REGISTER = "/api/v1/auth/register-advertiser"
FINISH = "/api/v1/auth/company-registration/complete"
PASSWORD = "chosen-long-password"
EMAIL = "ada@sunrise.example"
DETAILS = {
    "company_name": "Sunrise Foods",
    "contact_name": "Ada Obi",
    "email": EMAIL,
    "phone": "+2348012345678",
}


@pytest.fixture
def web(db_client, settings):
    """The public site with a working limiter; a test may replace it."""
    db_client.app.dependency_overrides[get_company_registration_rate_limiter] = lambda: limiter
    limiter = InMemoryRegistrationRateLimiter()
    settings.public_origin = "http://localhost:3221"
    return db_client


def run(maker, work):
    async def inside():
        async with maker() as session:
            result = await work(session)
            await session.commit()
            return result

    return asyncio.run(inside())


def rows(maker, model):
    async def read(session):
        return list(await session.scalars(select(model)))

    return run(maker, read)


def counts(maker):
    async def read(session):
        return tuple(
            [
                await session.scalar(select(func.count()).select_from(model))
                for model in (
                    CompanyRegistration,
                    Notification,
                    User,
                    AdvertiserOrganization,
                    OrganizationMembership,
                    AuditEvent,
                )
            ]
        )

    return run(maker, read)


def shift(maker, **age):
    """Make the pending registration older by the given time."""
    delta = timedelta(**age)
    run(
        maker,
        lambda session: session.execute(
            update(CompanyRegistration).values(
                created_at=CompanyRegistration.created_at - delta,
                expires_at=CompanyRegistration.expires_at - delta,
            )
        ),
    )


def token_of(maker, settings):
    [row] = rows(maker, CompanyRegistration)
    return registration_token_for_delivery(row, settings)


def deliver(maker, settings, notice_id):
    mail = CaptureEmail()
    result = asyncio.run(
        process_email_notification(
            maker,
            notification_id=notice_id,
            settings=settings,
            email_adapter=mail,
            now=datetime.now(UTC),
        )
    )
    return result, mail.messages


def finish(client, token, password=PASSWORD):
    return client.post(FINISH, json={"token": token, "new_password": password})


def test_registering_creates_nothing_until_the_emailed_link_is_used(web, db_sessionmaker, settings):
    staff = create_test_user(db_sessionmaker, email="staff@example.test")
    added, _ = create_test_organization(db_sessionmaker, name="Added By Staff Ltd")
    before = counts(db_sessionmaker)

    sent = web.post(
        REGISTER, json=DETAILS | {"email": f"  {EMAIL.upper()} ", "company_name": " Sunrise Foods "}
    )
    assert sent.status_code == 202, sent.text
    assert sent.json() == {"message": REGISTRATION_RESPONSE}
    after = counts(db_sessionmaker)
    assert after[:2] == (1, 1) and after[2:5] == before[2:5]

    [pending] = rows(db_sessionmaker, CompanyRegistration)
    [notice] = rows(db_sessionmaker, Notification)
    assert pending.email == EMAIL and pending.company_name == "Sunrise Foods"
    assert pending.expires_at - pending.created_at == timedelta(days=7)
    assert notice.recipient_user_id is None
    assert notice.payload == {"company_registration_id": str(pending.id)}
    assert notice.dedupe_key == f"company_registration:v1:{pending.id}"

    result, [message] = deliver(db_sessionmaker, settings, notice.id)
    assert result == "sent" and message.recipient == EMAIL
    for typed in ("Sunrise", "Ada", DETAILS["phone"], EMAIL):
        assert typed not in message.subject + message.text_body + message.html_body
    link = urlsplit(message.text_body.split("Choose password: ", 1)[1])
    assert link.path == "/register/password" and not link.query
    [token] = parse_qs(link.fragment)["token"]
    assert pending.token_hash == hashlib.sha256(token.encode()).hexdigest()

    # Nothing can be done with the link but finishing; a short password keeps it usable.
    assert web.get(FINISH).status_code == 405
    assert finish(web, token, "short").json()["error"]["code"] == "PASSWORD_TOO_SHORT"
    assert finish(web, token + "x").status_code == 400
    assert counts(db_sessionmaker) == after

    done = finish(web, token)
    assert done.status_code == 200, done.text
    # They are signed in at once; the website keeps the session (D241).
    assert done.json()["user"]["role"] == "advertiser" and "set-cookie" not in done.headers
    signed_in = {"Authorization": f"Bearer {done.json()['access_token']}"}
    assert web.get("/api/v1/me", headers=signed_in).json()["user"]["email"] == EMAIL
    replayed = finish(web, token)
    assert replayed.status_code == 400 and "access_token" not in replayed.text
    assert rows(db_sessionmaker, CompanyRegistration) == []
    [user] = [row for row in rows(db_sessionmaker, User) if row.email == EMAIL]
    assert (user.role, user.status, user.full_name) == ("advertiser", "active", "Ada Obi")
    assert user.must_change_password is False
    [company] = [
        row for row in rows(db_sessionmaker, AdvertiserOrganization) if row.name == "Sunrise Foods"
    ]
    assert (company.status, company.currency) == ("active", "NGN")
    assert (
        company.operational_contact_name,
        company.operational_contact_email,
        company.operational_contact_phone,
        company.billing_contact_name,
        company.billing_contact_phone,
        company.billing_email,
    ) == ("Ada Obi", EMAIL, DETAILS["phone"], "Ada Obi", DETAILS["phone"], EMAIL)
    [membership] = rows(db_sessionmaker, OrganizationMembership)
    assert (membership.user_id, membership.organization_id, membership.status) == (
        user.id,
        company.id,
        "active",
    )

    # The new advertiser also signs in with the password they chose.
    me = web.get("/api/v1/me", headers=auth_headers(web, EMAIL, PASSWORD)).json()
    assert me["advertiser_organization"]["name"] == "Sunrise Foods"

    # Staff see it in Companies, and how each company joined.
    headers = auth_headers(web, staff.email)
    url = "/api/v1/admin/advertiser-organizations"
    listed = web.get(url, headers=headers, params={"q": "Ada Obi", "login": "active"}).json()
    assert [item["id"] for item in listed["items"]] == [str(company.id)]
    assert web.get(f"{url}/{company.id}", headers=headers).json()["joined"] == "registered_online"
    assert web.get(f"{url}/{added.id}", headers=headers).json()["joined"] == "added_by_staff"
    activity = web.get(
        "/api/v1/admin/activity",
        headers=headers,
        params={"record_type": "company", "record_id": str(company.id)},
    ).json()
    assert [item["action"] for item in activity["items"]] == ["advertiser_organization.created"]

    # The audit trail names records only, and the lookup by person finds the new user.
    events = [
        event
        for event in fetch_audit_events(db_sessionmaker)
        if event.action.startswith(("company.registration", "advertiser_organization"))
    ]
    assert sorted((event.action, event.entity_id, event.actor_user_id) for event in events) == [
        ("advertiser_organization.created", str(company.id), user.id),
        ("company.registration.completed", str(pending.id), user.id),
        ("company.registration.requested", str(pending.id), None),
    ]
    assert {event.action: event.event_metadata for event in events} == {
        "company.registration.requested": {},
        "company.registration.completed": {"advertiser_organization_id": str(company.id)},
        "advertiser_organization.created": {"source": "self_registration"},
    }
    outcomes = {
        row.outcome
        for row in rows(db_sessionmaker, AuditEventSubjectResolution)
        if row.audit_event_id in {event.id for event in events}
    }
    assert "unresolved" not in outcomes


def test_every_email_gets_the_same_answer(web, db_sessionmaker, settings):
    known = {
        "driver@example.test": (UserRole.DRIVER, UserStatus.ACTIVE),
        "staff@example.test": (UserRole.ADMIN, UserStatus.ACTIVE),
        "advertiser@example.test": (UserRole.ADVERTISER, UserStatus.ACTIVE),
        "invited@example.test": (UserRole.ADVERTISER, UserStatus.INVITED),
        "disabled@example.test": (UserRole.ADVERTISER, UserStatus.DISABLED),
    }
    for email, (role, status) in known.items():
        create_test_user(db_sessionmaker, email=email, role=role, user_status=status)

    def users():
        return {
            row.email: (row.password_hash, row.status, row.session_version, row.full_name)
            for row in rows(db_sessionmaker, User)
        }

    accounts = users()
    answers = [web.post(REGISTER, json=DETAILS | {"email": email}) for email in known]
    # A new email, then the same one again while its registration is pending.
    answers += [web.post(REGISTER, json=DETAILS) for _ in range(2)]
    assert {(answer.status_code, answer.text) for answer in answers} == {
        (202, answers[0].text),
    }
    # Every address got the same writes, and no user changed.
    assert counts(db_sessionmaker)[:2] == (len(known) + 1,) * 2 and users() == accounts


def test_an_email_with_an_account_is_told_so_and_gets_no_link(web, db_sessionmaker, settings):
    """Whatever the role; either form, and at most once in ten minutes for both."""
    create_test_user(db_sessionmaker, email=EMAIL, role=UserRole.DRIVER)
    fleet_form = "/api/v1/auth/register-fleet"
    for form in (REGISTER, fleet_form, REGISTER):
        assert web.post(form, json=DETAILS).status_code == 202
    [notice] = rows(db_sessionmaker, Notification)
    result, [message] = deliver(db_sessionmaker, settings, notice.id)
    assert (result, message.recipient) == ("sent", EMAIL)
    assert message.subject == "You already have a Terrax Media account"
    assert message.text_body == (
        "Someone used this email address to register with Terrax Media, but it already has an "
        "account. Sign in, or reset your password from the sign-in page. To register a company "
        "or fleet as well, use a different email address. If you can't sign in, contact Terrax "
        "Media. If this wasn't you, you can ignore this email.\n"
        "Sign in: http://localhost:3221/login"
    )
    # Nothing the visitor typed, no role and no way to finish a registration.
    for private in ("Sunrise", "Ada", DETAILS["phone"], EMAIL, "driver", "token"):
        assert private not in message.subject + message.text_body + message.html_body
    assert finish(web, token_of(db_sessionmaker, settings)).status_code == 400

    shift(db_sessionmaker, minutes=11)
    assert web.post(fleet_form, json=DETAILS).status_code == 202
    assert len(rows(db_sessionmaker, Notification)) == 2
    assert len(rows(db_sessionmaker, User)) == 1


def test_the_answer_never_waits_for_the_queue(web, db_sessionmaker, monkeypatch):
    create_test_user(db_sessionmaker, email="known@example.test", role=UserRole.ADVERTISER)
    order = []

    async def queue(_settings, hints):
        order.append(("queued", len(hints)))

    async def watched(scope, receive, send):
        async def seen(message):
            if message["type"] == "http.response.body" and not message.get("more_body"):
                order.append("answered")
            await send(message)

        await web.app(scope, receive, seen)

    monkeypatch.setattr("app.api.v1.auth.enqueue_outbox_jobs", queue)
    client = TestClient(watched)
    for email in ("known@example.test", EMAIL, EMAIL):  # known, new, then cooling down
        order.clear()
        assert client.post(REGISTER, json=DETAILS | {"email": email}).status_code == 202
        assert order == ["answered", ("queued", 1)]


def test_cooldown_then_a_new_link_replaces_the_old_one(web, db_sessionmaker, settings):
    assert web.post(REGISTER, json=DETAILS).status_code == 202
    first_token = token_of(db_sessionmaker, settings)
    [first] = rows(db_sessionmaker, Notification)

    # Inside ten minutes nothing changes, whatever is typed.
    shift(db_sessionmaker, minutes=9)
    again = DETAILS | {"company_name": "Another Name"}
    unchanged = counts(db_sessionmaker)
    assert web.post(REGISTER, json=again).status_code == 202
    assert counts(db_sessionmaker) == unchanged
    [pending] = rows(db_sessionmaker, CompanyRegistration)
    assert pending.company_name == "Sunrise Foods"

    shift(db_sessionmaker, minutes=2)
    assert web.post(REGISTER, json=again).status_code == 202
    [replacement] = rows(db_sessionmaker, CompanyRegistration)
    assert replacement.id != pending.id and replacement.company_name == "Another Name"
    assert len(rows(db_sessionmaker, Notification)) == 2

    # The replaced link's mail is dropped, and the link itself no longer works.
    assert deliver(db_sessionmaker, settings, first.id) == ("skipped", [])
    [dropped] = [row for row in rows(db_sessionmaker, Notification) if row.id == first.id]
    assert (dropped.status, dropped.last_error_code) == ("failed", "registration_inactive")
    refused = finish(web, first_token)
    assert refused.status_code == 400
    assert refused.json()["error"]["message"] == "This link is no longer valid."
    assert finish(web, token_of(db_sessionmaker, settings)).status_code == 200


def test_mail_replaced_between_claim_and_render_is_dropped(
    web, db_sessionmaker, settings, monkeypatch
):
    assert web.post(REGISTER, json=DETAILS).status_code == 202
    [notice] = rows(db_sessionmaker, Notification)
    claim = email_delivery._claim

    async def claim_then_lose_the_row(maker, **values):
        claimed = await claim(maker, **values)
        async with maker() as session:
            for row in await session.scalars(select(CompanyRegistration)):
                await session.delete(row)
            await session.commit()
        return claimed

    monkeypatch.setattr(email_delivery, "_claim", claim_then_lose_the_row)
    assert deliver(db_sessionmaker, settings, notice.id) == ("failed", [])
    [dropped] = rows(db_sessionmaker, Notification)
    assert dropped.last_error_code == "registration_inactive"


def test_no_mail_leaves_for_a_row_whose_link_does_not_match_its_stored_hash(
    web, db_sessionmaker, settings
):
    assert web.post(REGISTER, json=DETAILS).status_code == 202
    run(
        db_sessionmaker,
        lambda session: session.execute(update(CompanyRegistration).values(token_hash="0" * 64)),
    )
    [notice] = rows(db_sessionmaker, Notification)
    assert deliver(db_sessionmaker, settings, notice.id) == ("failed", [])
    [dropped] = rows(db_sessionmaker, Notification)
    assert dropped.last_error_code == "registration_evidence_mismatch"


def test_the_email_is_never_written_without_its_link():
    with pytest.raises(ValueError, match="company_registration_link_missing"):
        render_email_template(NotificationType.COMPANY_REGISTRATION.value, "v1", {})


def test_an_expired_link_is_refused_and_registering_again_needs_no_staff(
    web, db_sessionmaker, settings
):
    assert web.post(REGISTER, json=DETAILS).status_code == 202
    token = token_of(db_sessionmaker, settings)
    [notice] = rows(db_sessionmaker, Notification)
    shift(db_sessionmaker, days=7)
    assert finish(web, token).status_code == 400
    assert deliver(db_sessionmaker, settings, notice.id) == ("skipped", [])
    assert web.post(REGISTER, json=DETAILS).status_code == 202
    assert finish(web, token_of(db_sessionmaker, settings)).status_code == 200


def test_finishing_twice_or_at_once_creates_one_company(web, db_sessionmaker, settings):
    assert web.post(REGISTER, json=DETAILS).status_code == 202
    token = token_of(db_sessionmaker, settings)

    async def attempt():
        async with db_sessionmaker() as session:
            try:
                await complete_company_registration(
                    session, token=token, new_password=PASSWORD, settings=settings
                )
                await session.commit()
                return "done"
            except AppError as exc:
                return exc.code

    async def together():
        return await asyncio.wait_for(asyncio.gather(*(attempt() for _ in range(3))), timeout=30)

    invalid = "COMPANY_REGISTRATION_INVALID"
    assert sorted(asyncio.run(together())) == [invalid, invalid, "done"]
    assert finish(web, token).json()["error"]["code"] == invalid
    assert len(rows(db_sessionmaker, AdvertiserOrganization)) == 1
    assert len(rows(db_sessionmaker, User)) == 1


def test_two_submits_at_once_send_one_mail(db_sessionmaker, settings):
    payload = CompanyRegistrationCreate(**DETAILS)

    async def submit():
        async with db_sessionmaker() as session:
            await request_company_registration(
                session,
                kind=CompanyRegistrationKind.ADVERTISER,
                payload=payload,
                settings=settings,
            )
            await session.commit()

    async def together():
        await asyncio.wait_for(asyncio.gather(*(submit() for _ in range(4))), timeout=30)

    asyncio.run(together())
    assert counts(db_sessionmaker)[:2] == (1, 1)


def test_submitting_while_finishing_only_tells_the_new_user_they_have_an_account(
    db_sessionmaker, settings
):
    payload = CompanyRegistrationCreate(**DETAILS)

    async def exercise():
        async with db_sessionmaker() as session:
            await request_company_registration(
                session,
                kind=CompanyRegistrationKind.ADVERTISER,
                payload=payload,
                settings=settings,
            )
            await session.execute(
                update(CompanyRegistration).values(
                    created_at=CompanyRegistration.created_at - timedelta(minutes=11)
                )
            )
            await session.commit()
            row = await session.scalar(select(CompanyRegistration))
            token = registration_token_for_delivery(row, settings)

        async def submit():
            async with db_sessionmaker() as session:
                await request_company_registration(
                    session,
                    kind=CompanyRegistrationKind.ADVERTISER,
                    payload=payload,
                    settings=settings,
                )
                await session.commit()

        async with db_sessionmaker() as finishing:
            await complete_company_registration(
                finishing, token=token, new_password=PASSWORD, settings=settings
            )
            waiting = asyncio.create_task(submit())
            await asyncio.sleep(0.5)
            assert not waiting.done()  # held by the email's lock until the user exists
            await finishing.commit()
            await asyncio.wait_for(waiting, timeout=10)

    asyncio.run(exercise())
    assert counts(db_sessionmaker)[:4] == (1, 2, 1, 1)
    [row] = rows(db_sessionmaker, CompanyRegistration)
    [notice] = [
        notice
        for notice in rows(db_sessionmaker, Notification)
        if notice.payload == {"company_registration_id": str(row.id)}
    ]
    _, [message] = deliver(db_sessionmaker, settings, notice.id)
    assert message.subject == "You already have a Terrax Media account"


@pytest.mark.parametrize("while_finishing", [False, True])
def test_a_user_who_appears_meanwhile_is_never_touched(
    web, db_sessionmaker, settings, monkeypatch, while_finishing
):
    assert web.post(REGISTER, json=DETAILS).status_code == 202
    token = token_of(db_sessionmaker, settings)

    async def appear():
        async with db_sessionmaker() as session:
            session.add(
                User(
                    email=EMAIL,
                    password_hash="theirs",
                    full_name="Driver",
                    role="driver",
                    status="active",
                )
            )
            await session.commit()

    if while_finishing:

        async def hash_after_they_appear(_password):
            await appear()
            return "ours"

        monkeypatch.setattr(
            "app.services.company_registrations.hash_password_async", hash_after_they_appear
        )
    else:
        asyncio.run(appear())
    refused = finish(web, token)
    assert refused.status_code == 400
    assert refused.json()["error"]["message"] == "This link is no longer valid."
    [user] = rows(db_sessionmaker, User)
    assert (user.password_hash, user.role) == ("theirs", "driver")
    # A link that can no longer work is not sent: the email says they have an account.
    [notice] = rows(db_sessionmaker, Notification)
    _, [message] = deliver(db_sessionmaker, settings, notice.id)
    assert "already has an account" in message.text_body and "token" not in message.text_body
    assert rows(db_sessionmaker, AdvertiserOrganization) == []


def test_limits_come_first_and_refuse_when_the_limiter_is_down(web, db_sessionmaker, settings):
    override = web.app.dependency_overrides
    limited = InMemoryRegistrationRateLimiter(ip_limit=10, email_limit=1)
    override[get_company_registration_rate_limiter] = lambda: limited
    settings.email_provider = ""
    # The limiter counts an attempt even while email is off.
    assert web.post(REGISTER, json=DETAILS).status_code == 503
    assert web.post(REGISTER, json=DETAILS | {"email": EMAIL.upper()}).status_code == 429
    [event] = fetch_audit_events(db_sessionmaker)
    assert event.action == "company.registration.rate_limited"
    assert event.event_metadata == {"bucket": "email", "retry_after_seconds": 60}

    settings.email_provider = "smtp"
    override.pop(get_company_registration_rate_limiter)  # no Redis in these settings
    down = web.post(REGISTER, json=DETAILS | {"email": "other@example.test"})
    assert down.status_code == 503 and down.json()["error"]["code"] == "RATE_LIMIT_UNAVAILABLE"
    assert counts(db_sessionmaker)[:4] == (0, 0, 0, 0)


def test_advertisers_have_their_own_limit_counters(settings):
    settings.redis_url = "redis://localhost:6399/0"
    driver = build_registration_rate_limiter(settings)
    advertiser = build_registration_rate_limiter(settings, "company-registration")
    assert isinstance(advertiser, RedisRegistrationRateLimiter) and advertiser is not driver
    by_ip, by_email = advertiser.keys("203.0.113.9", " Ada@Example.test ")
    assert by_ip == "ratelimit:company-registration:ip:203.0.113.9"
    # One counter per address however it is typed, and the address itself is not stored.
    assert by_email == advertiser.keys("203.0.113.9", "ada@example.test")[1]
    assert by_email != advertiser.keys("203.0.113.9", "bola@example.test")[1]
    assert "ada" not in by_email and "@" not in by_email
    assert not set(advertiser.keys("a", "b")) & set(driver.keys("a", "b"))
    assert get_company_registration_rate_limiter(settings) is advertiser


def test_email_off_answers_the_same_for_known_and_unknown_emails(web, db_sessionmaker, settings):
    create_test_user(db_sessionmaker, email="known@example.test", role=UserRole.ADVERTISER)
    settings.email_provider = ""
    before = counts(db_sessionmaker)
    replies = [
        web.post(REGISTER, json=DETAILS | {"email": email}, headers={"X-Request-ID": "same"})
        for email in ("known@example.test", "unknown@example.test")
    ]
    assert [reply.status_code for reply in replies] == [503, 503]
    assert replies[0].json() == replies[1].json()
    assert replies[0].json()["error"]["message"] == REGISTRATION_UNAVAILABLE
    assert counts(db_sessionmaker) == before


@pytest.mark.parametrize(
    "change",
    [
        {"email": "a,victim@example.test"},
        {"email": '"a"@example.test'},
        {"email": "a@b@example.test"},
        {"email": "no-domain@example"},
        {"email": "a\x00@example.test"},
        {"company_name": "   "},
        {"company_name": "Two\nlines"},
        {"contact_name": "Nul\x00"},
        {"phone": ""},
        {"phone": "0" * 33},
        {"phone": "12"},
        {"phone": "call me"},
        {"status": "active"},
    ],
)
def test_details_that_cannot_be_used_are_refused(change):
    with pytest.raises(ValidationError):
        CompanyRegistrationCreate.model_validate(DETAILS | change)


def test_the_daily_sweep_deletes_expired_registrations_and_records_the_count(
    db_sessionmaker, settings
):
    async def submit(email):
        async with db_sessionmaker() as session:
            await request_company_registration(
                session,
                kind=CompanyRegistrationKind.ADVERTISER,
                payload=CompanyRegistrationCreate(**DETAILS | {"email": email}),
                settings=settings,
            )
            await session.commit()

    for email in ("one@example.test", "two@example.test"):
        asyncio.run(submit(email))
    shift(db_sessionmaker, days=7)
    asyncio.run(submit("current@example.test"))

    sweep = {"sessionmaker": db_sessionmaker, "settings": settings}
    assert asyncio.run(purge_expired_company_registrations(sweep)) == {"purged": 2}
    [left] = rows(db_sessionmaker, CompanyRegistration)
    assert left.email == "current@example.test"
    # A run with nothing to delete records nothing.
    assert asyncio.run(purge_expired_company_registrations(sweep)) == {"purged": 0}
    [evidence] = rows(db_sessionmaker, DataPurgeAudit)
    assert (evidence.event, evidence.row_count, evidence.partition_name) == (
        "company_registrations_purged",
        2,
        None,
    )


@pytest.mark.parametrize("registration", [True, False])
def test_only_a_registration_email_has_no_recipient_user(db_sessionmaker, registration):
    user = create_test_user(db_sessionmaker, email="someone@example.test")
    kind = (
        NotificationType.COMPANY_REGISTRATION
        if registration
        else NotificationType.ADVERTISER_LOGIN_INVITE
    )

    async def add(session):
        session.add(
            Notification(
                recipient_user_id=user.id if registration else None,
                type_key=kind.value,
                channel="transactional_email",
                dedupe_fingerprint="0" * 64,
            )
        )
        await session.flush()

    with pytest.raises(IntegrityError, match="ck_notifications_recipient_required"):
        run(db_sessionmaker, add)
