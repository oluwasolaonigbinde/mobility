"""REQ-409: a fleet registers, sends its bank account and Finance checks it (D235)."""

import asyncio
from datetime import UTC, datetime

import pytest
from conftest import auth_headers, create_test_driver_profile, create_test_user, create_test_vehicle
from fleet_fixtures import (
    CRYPTO,
    PASSWORD,
    add_fleet,
    code_of,
    emails,
    get,
    in_turn,
    put_in_fleet,
    rows,
    run,
    set_fleet,
    staff,
)
from test_req234_report_ready import CaptureEmail

from app.adapters.crypto import EnvelopeCryptoProvider
from app.api.v1.dependencies import (
    get_company_registration_rate_limiter,
    get_registration_rate_limiter,
)
from app.core.config import get_settings
from app.core.errors import AppError
from app.core.rate_limit import InMemoryRegistrationRateLimiter
from app.models.company_registration import CompanyRegistration
from app.models.driver import DriverOnboardingStatus
from app.models.fleet import Fleet, FleetStatus
from app.models.notification import NotificationType
from app.models.organization import AdvertiserOrganization
from app.models.payee import Payee, PayeeBankAccountPayoutVerification, PayeeBankAccountVersion
from app.models.user import User, UserRole, UserStatus
from app.models.vehicle import VehicleStatus
from app.schemas.fleets import FleetBankAccountCreate
from app.services.company_registrations import registration_token_for_delivery
from app.services.email_delivery import process_email_notification
from app.services.fleets import decide_fleet_bank_account, send_fleet_bank_account
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_verified_bank_account_version,
    rewrap_bank_account,
    verify_bank_account_version_for_payout,
)

CHANGED = NotificationType.FLEET_BANK_ACCOUNT_CHANGED
REFUSED = NotificationType.FLEET_BANK_ACCOUNT_REFUSED
READY = NotificationType.FLEET_READY


@pytest.fixture
def web(db_client, settings):
    limiter = InMemoryRegistrationRateLimiter()
    db_client.app.dependency_overrides[get_settings] = lambda: settings
    for dependency in (get_registration_rate_limiter, get_company_registration_rate_limiter):
        db_client.app.dependency_overrides[dependency] = lambda: limiter
    settings.public_origin = "http://localhost:3221"
    return db_client


def details(client, headers, *, number="0123456789", **changes):
    checked = client.post(
        "/api/v1/fleet/bank-account/name-check",
        headers=headers,
        json={"bank_code": "058", "account_number": number},
    )
    assert checked.status_code == 200, checked.text
    return {
        "bank_code": "058",
        "account_number": number,
        "account_name": checked.json()["account_name"] or "Sunrise Cabs Ltd",
        "account_name_confirmed": True,
        "bank_check_receipt": checked.json()["bank_check_receipt"],
        "agreement_version": "1",
    } | changes


def send(client, headers, **changes):
    return client.post(
        "/api/v1/fleet/bank-account", headers=headers, json=details(client, headers, **changes)
    )


def listed(client, headers, **params):
    return client.get("/api/v1/admin/fleets", headers=headers, params=params).json()["items"]


def confirm(client, headers, fleet, **changes):
    return client.post(
        f"/api/v1/admin/fleets/{fleet['id']}/bank-account/confirm",
        headers=headers,
        json={
            "bank_account_version_id": fleet["bank_account_version_id"],
            "verification_reference": "TRF-0001",
        }
        | changes,
    )


def refuse(client, headers, fleet):
    return client.post(
        f"/api/v1/admin/fleets/{fleet['id']}/bank-account/refuse",
        headers=headers,
        json={"bank_account_version_id": fleet["bank_account_version_id"]},
    )


def sent_email(maker, settings, notice):
    """The message this notice becomes."""
    mail = CaptureEmail()
    asyncio.run(
        process_email_notification(
            maker,
            notification_id=notice.id,
            settings=settings,
            email_adapter=mail,
            now=datetime.now(UTC),
        )
    )
    [message] = mail.messages
    return message


def waiting(client, headers) -> int:
    badges = client.get("/api/v1/admin/badge-summary", headers=headers).json()
    return badges["source_counts"]["bank_checks"]


def test_a_fleet_registers_and_becomes_active_when_finance_confirms_its_account(
    web, db_sessionmaker, settings
):
    email = "ada@sunrise.example"
    answer = web.post(
        "/api/v1/auth/register-fleet",
        json={
            "company_name": "Sunrise Cabs",
            "contact_name": "Ada Obi",
            "email": email,
            "phone": "+2348012345678",
        },
    )
    assert answer.status_code == 202, answer.text
    [pending] = rows(db_sessionmaker, CompanyRegistration)
    assert pending.kind == "fleet"
    token = registration_token_for_delivery(pending, settings)
    done = web.post(
        "/api/v1/auth/company-registration/complete",
        json={"token": token, "new_password": PASSWORD},
    )
    assert done.status_code == 200, done.text
    [user] = rows(db_sessionmaker, User)
    assert (user.role, user.status, user.phone) == ("fleet_owner", "active", "+2348012345678")
    assert rows(db_sessionmaker, AdvertiserOrganization) == []

    # They are signed in at once (D241).
    assert done.json()["user"]["role"] == "fleet_owner"
    owner = {"Authorization": f"Bearer {done.json()['access_token']}"}
    empty = web.get("/api/v1/fleet", headers=owner).json()
    assert empty == {
        "name": "Sunrise Cabs",
        "status": "pending",
        "bank_account": "not_sent",
        "payment_returned": False,
        "agreement_accepted": False,
        "join_code": None,
        "drivers": [],
    }
    # A fleet that isn't active has no joining link to give or replace.
    assert code_of(web.post("/api/v1/fleet/join-code", headers=owner)) == "FLEET_NOT_ACTIVE"

    # The first bank details carry the agreement, or nothing is saved.
    unsigned = send(web, owner, agreement_version=None)
    assert (unsigned.status_code, code_of(unsigned)) == (422, "FLEET_AGREEMENT_REQUIRED")
    assert rows(db_sessionmaker, Payee) == rows(db_sessionmaker, PayeeBankAccountVersion) == []
    # A receipt for another account saves nothing either, the agreement included.
    assert send(web, owner, account_number="0123456780").status_code == 422
    assert web.get("/api/v1/fleet", headers=owner).json() == empty

    sent = send(web, owner)
    assert sent.status_code == 200, sent.text
    assert (sent.json()["bank_account"], sent.json()["agreement_accepted"]) == ("waiting", True)
    assert sent.json()["status"] == "pending"
    [notice] = emails(db_sessionmaker, CHANGED)
    assert notice.recipient_user_id == user.id and set(notice.payload) == {"event_id"}
    message = sent_email(db_sessionmaker, settings, notice)
    assert message.subject == "We received your fleet's bank details"
    assert message.text_body.startswith(
        "We received bank details for your fleet and will check them before we pay into that "
        "account. If you didn't send them, contact Terrax Media now."
    )

    finance = staff(web, db_sessionmaker, "finance")
    assert waiting(web, finance) == 1
    [fleet] = listed(web, finance, bank_check=True)
    assert (
        fleet["name"],
        fleet["contact_name"],
        fleet["contact_email"],
        fleet["contact_phone"],
    ) == (
        "Sunrise Cabs",
        "Ada Obi",
        email,
        "+2348012345678",
    )
    shown = web.post(
        f"/api/v1/admin/payees/bank-account-versions/{fleet['bank_account_version_id']}/reveal",
        headers=finance,
        json={"purpose": "bank_check"},
    )
    assert shown.json()["account_number"] == "0123456789"

    # Operations can read the fleet but not decide its account.
    operations = staff(web, db_sessionmaker, "operations")
    assert [item["id"] for item in listed(web, operations)] == [fleet["id"]]
    assert confirm(web, operations, fleet).status_code == 403
    assert refuse(web, operations, fleet).status_code == 403

    assert emails(db_sessionmaker, READY) == []
    confirmed = confirm(web, finance, fleet)
    assert confirmed.status_code == 200, confirmed.text
    # The owner is told, once, that drivers can join.
    [ready] = emails(db_sessionmaker, READY)
    message = sent_email(db_sessionmaker, settings, ready)
    assert message.recipient == email
    assert "Your fleet is ready. Share your joining link with your drivers." in message.text_body
    assert message.text_body.endswith("http://localhost:3221/fleet")
    assert (confirmed.json()["status"], confirmed.json()["bank_account"]) == ("active", "checked")
    assert waiting(web, finance) == 0 and listed(web, finance, bank_check=True) == []
    code = web.get("/api/v1/fleet", headers=owner).json()["join_code"]
    assert web.get(f"/api/v1/auth/fleets/{code}").json() == {"name": "Sunrise Cabs"}

    # New bank details later need no agreement and leave the fleet active.
    changed = send(web, owner, number="0123456780", agreement_version=None)
    assert changed.status_code == 200, changed.text
    assert (changed.json()["status"], changed.json()["bank_account"]) == ("active", "waiting")
    assert len(emails(db_sessionmaker, CHANGED)) == 2 and waiting(web, finance) == 1
    [fleet] = listed(web, finance, bank_check=True)
    assert confirm(web, finance, fleet).status_code == 200
    assert len(emails(db_sessionmaker, READY)) == 1


def test_an_account_that_cannot_be_confirmed_waits_for_new_details(web, db_sessionmaker, settings):
    fleet = add_fleet(db_sessionmaker, status=FleetStatus.PENDING)
    owner = auth_headers(web, fleet.email, PASSWORD)
    finance = staff(web, db_sessionmaker, "finance")
    missing = {"id": str(fleet.id), "bank_account_version_id": str(fleet.id)}
    assert code_of(refuse(web, finance, missing)) == "BANK_ACCOUNT_VERSION_STALE"
    assert send(web, owner).status_code == 200
    [first] = listed(web, finance, bank_check=True)

    assert refuse(web, finance, first).json()["bank_account"] == "refused"
    # The owner is told; the fleet leaves the queue until new details come.
    [notice] = emails(db_sessionmaker, REFUSED)
    message = sent_email(db_sessionmaker, settings, notice)
    assert message.recipient == fleet.email
    assert message.text_body.endswith("http://localhost:3221/fleet/bank-account")
    assert waiting(web, finance) == 0 and listed(web, finance, bank_check=True) == []
    assert web.get("/api/v1/fleet", headers=owner).json()["bank_account"] == "refused"

    assert send(web, owner, number="0123456780").status_code == 200
    [second] = listed(web, finance, bank_check=True)
    # A page still showing the first account can neither confirm nor refuse it.
    for decide in (confirm, refuse):
        stale = decide(web, finance, first)
        assert (stale.status_code, code_of(stale)) == (409, "BANK_ACCOUNT_VERSION_STALE")
    assert rows(db_sessionmaker, PayeeBankAccountPayoutVerification) == []
    assert confirm(web, finance, second).json()["status"] == "active"
    assert code_of(refuse(web, finance, second)) == "BANK_ACCOUNT_ALREADY_CHECKED"
    unknown = second | {"id": second["bank_account_version_id"]}
    assert code_of(confirm(web, finance, unknown)) == "FLEET_NOT_FOUND"


@pytest.mark.parametrize("kinds", [("advertiser", "fleet"), ("fleet", "advertiser")])
def test_registering_as_the_other_kind_at_once_replaces_the_mistaken_link(
    web, db_sessionmaker, settings, kinds
):
    paths = {"advertiser": "register-advertiser", "fleet": "register-fleet"}
    form = {
        "company_name": "Sunrise Cabs",
        "contact_name": "Ada Obi",
        "email": "ada@sunrise.example",
        "phone": "+2348012345678",
    }

    def finish(token):
        return web.post(
            "/api/v1/auth/company-registration/complete",
            json={"token": token, "new_password": PASSWORD},
        )

    tokens = []
    for kind in kinds:
        assert web.post(f"/api/v1/auth/{paths[kind]}", json=form).status_code == 202
        [pending] = rows(db_sessionmaker, CompanyRegistration)
        assert pending.kind == kind
        tokens.append(registration_token_for_delivery(pending, settings))
    assert finish(tokens[0]).status_code == 400
    assert finish(tokens[1]).status_code == 200
    [user] = rows(db_sessionmaker, User)
    assert user.role == {"advertiser": "advertiser", "fleet": "fleet_owner"}[kinds[1]]


def test_a_refused_account_stays_refused_when_it_is_encrypted_again(web, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)
    owner = auth_headers(web, fleet.email, PASSWORD)
    finance = staff(web, db_sessionmaker, "finance")
    assert send(web, owner).status_code == 200
    [sent] = listed(web, finance, bank_check=True)
    assert refuse(web, finance, sent).status_code == 200
    [version] = rows(db_sessionmaker, PayeeBankAccountVersion)
    admin = create_test_user(db_sessionmaker, email="tools@example.com", role=UserRole.ADMIN)
    rotating = EnvelopeCryptoProvider(
        keys={1: bytes(range(32)), 2: b"h" * 32}, active_key_version=2
    )

    async def rewrap(session):
        return await rewrap_bank_account(
            session,
            bank_account_id=version.bank_account_id,
            actor_user_id=admin.id,
            crypto=rotating,
        )

    assert run(db_sessionmaker, rewrap).id != version.id
    assert web.get("/api/v1/fleet", headers=owner).json()["bank_account"] == "refused"
    assert listed(web, finance, bank_check=True) == []


def test_a_suspended_fleet_stays_suspended_when_its_account_is_confirmed(web, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)
    assert send(web, auth_headers(web, fleet.email, PASSWORD)).status_code == 200
    set_fleet(db_sessionmaker, fleet.id, status="suspended")
    finance = staff(web, db_sessionmaker, "finance")
    [item] = listed(web, finance, bank_check=True)
    confirmed = confirm(web, finance, item).json()
    assert (confirmed["status"], confirmed["bank_account"]) == ("suspended", "checked")
    assert emails(db_sessionmaker, READY) == []
    assert code_of(web.get(f"/api/v1/auth/fleets/{fleet.code}")) == "FLEET_LINK_INVALID"


def test_the_driver_bank_routes_refuse_a_fleet(web, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)
    assert send(web, auth_headers(web, fleet.email, PASSWORD)).status_code == 200
    [payee] = rows(db_sessionmaker, Payee)
    [version] = rows(db_sessionmaker, PayeeBankAccountVersion)
    assert (payee.payee_type, payee.subject_id, payee.tenant_id) == (
        "fleet",
        fleet.id,
        fleet.owner.id,
    )
    admin = create_test_user(db_sessionmaker, email="finance@staff.example")

    async def refused(work):
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as error:
                await work(session)
            return error.value.code

    added = asyncio.run(
        refused(
            lambda session: add_verified_bank_account_version(
                session,
                payee_id=payee.id,
                details=VerifiedBankAccountDetails("Ada", "0123456789", "058"),
                verification_reference="TRF-0002",
                actor_user_id=admin.id,
                crypto=CRYPTO,
            )
        )
    )
    checked = asyncio.run(
        refused(
            lambda session: verify_bank_account_version_for_payout(
                session,
                bank_account_version_id=version.id,
                verification_reference="TRF-0002",
                actor_user_id=admin.id,
            )
        )
    )
    assert added == checked == "FLEET_BANK_ACCOUNT"
    assert rows(db_sessionmaker, PayeeBankAccountPayoutVerification) == []


@pytest.mark.parametrize("first", ["check", "details"])
def test_new_details_and_finances_check_take_their_turn(web, db_sessionmaker, settings, first):
    """Whichever holds the fleet first, the other waits: the check never covers details
    Finance didn't see, and neither order deadlocks."""
    fleet = add_fleet(db_sessionmaker, status=FleetStatus.PENDING)
    owner = auth_headers(web, fleet.email, PASSWORD)
    assert send(web, owner).status_code == 200
    [version] = rows(db_sessionmaker, PayeeBankAccountVersion)
    admin = create_test_user(db_sessionmaker, email="finance@staff.example")
    body = details(web, owner, number="0123456780")
    payload = FleetBankAccountCreate(**body)

    async def check(session):
        await decide_fleet_bank_account(
            session,
            fleet_id=fleet.id,
            bank_account_version_id=version.id,
            verification_reference="TRF-0001",
            actor_user_id=admin.id,
        )

    async def new_details(session):
        await send_fleet_bank_account(
            session,
            fleet=await session.get_one(Fleet, fleet.id),
            payload=payload,
            crypto=CRYPTO,
            settings=settings,
        )

    steps = [check, new_details] if first == "check" else [new_details, check]
    outcome = in_turn(db_sessionmaker, *steps)
    assert outcome == (None if first == "check" else "BANK_ACCOUNT_VERSION_STALE")
    status = get(db_sessionmaker, Fleet, fleet.id).status
    assert status == ("active" if first == "check" else "pending")
    assert web.get("/api/v1/fleet", headers=owner).json()["bank_account"] == "waiting"


def test_two_staff_confirming_at_once_check_the_account_once(web, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker, status=FleetStatus.PENDING)
    assert send(web, auth_headers(web, fleet.email, PASSWORD)).status_code == 200
    [version] = rows(db_sessionmaker, PayeeBankAccountVersion)
    people = [
        create_test_user(db_sessionmaker, email=f"finance{number}@staff.example")
        for number in (1, 2)
    ]

    async def attempt(person):
        async with db_sessionmaker() as session:
            try:
                await decide_fleet_bank_account(
                    session,
                    fleet_id=fleet.id,
                    bank_account_version_id=version.id,
                    verification_reference=f"TRF-{person.email}",
                    actor_user_id=person.id,
                )
                await session.commit()
            except AppError as error:
                return error.code

    async def together():
        return await asyncio.wait_for(asyncio.gather(*map(attempt, people)), timeout=20)

    assert sorted(map(str, asyncio.run(together())))[1] == "None"
    assert len(rows(db_sessionmaker, PayeeBankAccountPayoutVerification)) == 1
    assert get(db_sessionmaker, Fleet, fleet.id).status == "active"


def test_the_owner_reads_only_names_standing_car_and_plate_of_their_own_drivers(
    web, db_sessionmaker
):
    mine, other = add_fleet(db_sessionmaker), add_fleet(db_sessionmaker, "Harbour Cars")

    def driver(name, fleet, standing=DriverOnboardingStatus.ACTIVE, *cars):
        user = create_test_user(
            db_sessionmaker,
            email=f"{name.lower()}@driver.example",
            full_name=name,
            role=UserRole.DRIVER,
            phone="+2348099999999",
        )
        profile = create_test_driver_profile(
            db_sessionmaker, user_id=user.id, onboarding_status=standing
        )
        put_in_fleet(db_sessionmaker, profile.id, fleet.id)
        for plate, status in cars:
            create_test_vehicle(
                db_sessionmaker,
                driver_profile_id=profile.id,
                plate_number=plate,
                vehicle_status=status,
            )
        return str(profile.id)

    bola = driver(
        "Bola",
        mine,
        DriverOnboardingStatus.ACTIVE,
        ("OLD-1", VehicleStatus.INACTIVE),
        ("SPARE-2", VehicleStatus.PENDING),
        ("NOW-3", VehicleStatus.ACTIVE),
    )
    ade = driver("Ade", mine, DriverOnboardingStatus.SUSPENDED, ("GONE-4", VehicleStatus.INACTIVE))
    driver("Chidi", other)
    response = web.get("/api/v1/fleet", headers=auth_headers(web, mine.email, PASSWORD))
    assert response.json()["drivers"] == [
        {
            "driver_profile_id": ade,
            "full_name": "Ade",
            "status": "suspended",
            "car": None,
            "plate": None,
        },
        {
            "driver_profile_id": bola,
            "full_name": "Bola",
            "status": "active",
            "car": "Toyota Corolla",
            "plate": "NOW-3",
        },
    ]
    assert "+2348099999999" not in response.text and "@driver.example" not in response.text


def test_staff_list_fleets_by_status(web, db_sessionmaker):
    active = add_fleet(db_sessionmaker)
    pending = add_fleet(db_sessionmaker, "Moonlight Cars", status=FleetStatus.PENDING)
    headers = staff(web, db_sessionmaker, "operations")

    def found(**params):
        return {fleet["id"] for fleet in listed(web, headers, **params)}

    assert found() == {str(active.id), str(pending.id)}
    assert found(status="pending") == {str(pending.id)}
    assert found(status="suspended") == set()


def test_a_new_joining_link_stops_the_old_one(web, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)
    owner = auth_headers(web, fleet.email, PASSWORD)
    replaced = web.post("/api/v1/fleet/join-code", headers=owner)
    assert replaced.status_code == 200, replaced.text
    assert code_of(web.get(f"/api/v1/auth/fleets/{fleet.code}")) == "FLEET_LINK_INVALID"
    fresh = replaced.json()["join_code"]
    assert web.get(f"/api/v1/auth/fleets/{fresh}").status_code == 200


def test_who_may_use_the_fleet_pages(web, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)
    owner = auth_headers(web, fleet.email, PASSWORD)
    for role, email in ((UserRole.DRIVER, "d@x.example"), (UserRole.ADVERTISER, "a@x.example")):
        create_test_user(db_sessionmaker, email=email, role=role)
        other = auth_headers(web, email, PASSWORD)
        assert web.get("/api/v1/fleet", headers=other).status_code == 403
        assert web.get("/api/v1/fleet/pay", headers=other).status_code == 403
        assert web.get("/api/v1/admin/fleets", headers=other).status_code == 403
    for path in ("/admin/fleets", "/admin/drivers", "/driver/profile", "/driver/documents"):
        assert web.get(f"/api/v1{path}", headers=owner).status_code == 403
    assert web.get("/api/v1/me", headers=owner).json()["user"]["role"] == "fleet_owner"


def test_a_fleet_owner_can_reset_a_forgotten_password(web, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)
    gone = create_test_user(
        db_sessionmaker,
        email="gone@fleet.example",
        role=UserRole.FLEET_OWNER,
        user_status=UserStatus.SUSPENDED,
    )
    for email in (fleet.email, gone.email):
        assert (
            web.post("/api/v1/auth/password-reset/request", json={"email": email}).status_code
            == 202
        )
    sent = emails(db_sessionmaker, NotificationType.PASSWORD_RESET_REQUESTED)
    assert [notice.recipient_user_id for notice in sent] == [fleet.owner.id]


def test_operations_edits_a_fleet_owners_contact_details(web, db_sessionmaker):
    fleet = add_fleet(db_sessionmaker)
    path = f"/api/v1/admin/users/{fleet.owner.id}"
    change = {"phone": "+2348000000000"}
    finance = staff(web, db_sessionmaker, "finance")
    assert web.patch(path, headers=finance, json=change).status_code == 403
    operations = staff(web, db_sessionmaker, "operations")
    assert web.patch(path, headers=operations, json=change).status_code == 200
    assert get(db_sessionmaker, User, fleet.owner.id).phone == "+2348000000000"


def test_an_account_email_is_not_sent_to_a_closed_login(web, db_sessionmaker, settings):
    fleet = add_fleet(db_sessionmaker)
    assert send(web, auth_headers(web, fleet.email, PASSWORD)).status_code == 200
    [notice] = emails(db_sessionmaker, CHANGED)

    async def close(session):
        (await session.get_one(User, fleet.owner.id)).status = UserStatus.SUSPENDED.value

    run(db_sessionmaker, close)
    mail = CaptureEmail()
    asyncio.run(
        process_email_notification(
            db_sessionmaker,
            notification_id=notice.id,
            settings=settings,
            email_adapter=mail,
            now=datetime.now(UTC),
        )
    )
    assert mail.messages == []
