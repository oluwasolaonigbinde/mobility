"""Fleets, their owners and their drivers for the fleet tests (REQ-409)."""

import asyncio
from types import SimpleNamespace
from uuid import uuid4

from conftest import auth_headers, create_test_user
from sqlalchemy import select

from app.adapters.crypto import EnvelopeCryptoProvider
from app.core.errors import AppError
from app.models.driver import DriverProfile
from app.models.fleet import Fleet, FleetStatus
from app.models.notification import Notification
from app.models.payee import PayeeBankAccountPayoutVerification, PayeeType
from app.models.user import UserRole
from app.services.fleets import create_fleet
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_own_bank_account_version,
    create_payee,
)

PASSWORD = "long-secure-password"
CRYPTO = EnvelopeCryptoProvider(keys={1: bytes(range(32))}, active_key_version=1)


def run(maker, work):
    """Run one piece of work in its own committed session."""

    async def inside():
        async with maker() as session:
            result = await work(session)
            await session.commit()
            return result

    return asyncio.run(inside())


def in_turn(maker, first, second):
    """Hold the first piece of work open and start the second, which has to wait for it.
    Returns the second's refusal code, or None when it went through."""

    async def follow():
        async with maker() as session:
            try:
                await second(session)
                await session.commit()
            except AppError as error:
                return error.code

    async def exercise():
        async with maker() as session:
            await first(session)
            waits = asyncio.create_task(follow())
            await asyncio.sleep(0.5)
            assert not waits.done()
            await session.commit()
        return await asyncio.wait_for(waits, timeout=20)

    return asyncio.run(exercise())


def rows(maker, model, *where):
    async def read(session):
        return list(await session.scalars(select(model).where(*where)))

    return run(maker, read)


def get(maker, model, record_id):
    return run(maker, lambda session: session.get_one(model, record_id))


def add_fleet(maker, name="Sunrise Cabs", *, status=FleetStatus.ACTIVE) -> SimpleNamespace:
    """A fleet, by default already checked by Finance, and its owner."""
    email = f"{name.split()[0].lower()}-{uuid4().hex[:6]}@fleet.example"
    owner = create_test_user(
        maker,
        email=email,
        full_name=f"{name} Owner",
        phone="+2348012345678",
        role=UserRole.FLEET_OWNER,
    )

    async def create(session):
        fleet = await create_fleet(session, owner=owner, name=name)
        fleet.status = status.value
        await session.flush()
        return SimpleNamespace(
            id=fleet.id, name=name, code=fleet.join_code, owner=owner, email=email
        )

    return run(maker, create)


def add_fleet_account(maker, fleet, *, number="0123456789", checked=True) -> SimpleNamespace:
    """The bank account the fleet's owner sends, by default checked; a later call
    replaces it."""

    async def create(session):
        payee, version = await create_payee(
            session,
            payee_type=PayeeType.FLEET,
            subject_id=fleet.id,
            owner_user_id=fleet.owner.id,
            actor_user_id=fleet.owner.id,
            audit_action="fleet.payee.created",
        )
        account = await add_own_bank_account_version(
            session,
            payee_id=payee.id,
            details=VerifiedBankAccountDetails(
                account_name=fleet.name, account_number=number, bank_code="058"
            ),
            verification_reference=f"owner-{uuid4().hex}",
            actor_user_id=fleet.owner.id,
            crypto=CRYPTO,
        )
        if checked:
            session.add(
                PayeeBankAccountPayoutVerification(
                    bank_account_version_id=account.id,
                    verification_reference_sha256=uuid4().hex * 2,
                    verified_by_user_id=fleet.owner.id,
                )
            )
        return SimpleNamespace(payee=payee.id, version=version.id, account=account.id)

    return run(maker, create)


def set_fleet(maker, fleet_id, **values) -> None:
    async def change(session):
        fleet = await session.get_one(Fleet, fleet_id)
        for field, value in values.items():
            setattr(fleet, field, value)

    run(maker, change)


def put_in_fleet(maker, driver_profile_id, fleet_id) -> None:
    async def change(session):
        profile = await session.get_one(DriverProfile, driver_profile_id)
        profile.fleet_id = fleet_id

    run(maker, change)


def staff(client, maker, *departments):
    """Headers of a new staff member of these departments."""
    email = f"{'-'.join(departments)}-{uuid4().hex[:6]}@staff.example"
    create_test_user(maker, email=email, staff_departments=list(departments))
    return auth_headers(client, email, PASSWORD)


def emails(maker, *types) -> list[Notification]:
    return [
        notice
        for notice in rows(maker, Notification)
        if notice.channel == "transactional_email" and notice.type_key in types
    ]


def code_of(response) -> str:
    return response.json()["error"]["code"]
