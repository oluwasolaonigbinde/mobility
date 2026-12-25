"""A fleet's own account: its company, joining link, agreement and bank account (D235).

Who may work for it is the one work rule in vehicle_onboarding; moving a driver and
suspending a fleet are in fleet_changes.
"""

import secrets
from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import ColumnElement, and_, case, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.adapters.crypto import CryptoProvider
from app.core.config import Settings
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.driver import DriverProfile
from app.models.driver_application import DriverApplication, DriverApplicationStatus
from app.models.fleet import Fleet, FleetStatus
from app.models.kyc import DriverKycSubmission
from app.models.notification import NotificationType
from app.models.payee import (
    Payee,
    PayeeBankAccount,
    PayeeBankAccountPayoutVerification,
    PayeeBankAccountVersion,
    PayeeType,
)
from app.models.user import User
from app.models.vehicle import Vehicle, VehicleStatus
from app.schemas.fleets import BankState, FleetBankAccountCreate
from app.services.admin_authorization import require_active_admin
from app.services.audit import create_audit_event
from app.services.bank_capture import require_bank_check
from app.services.notifications import create_account_email
from app.services.operator_search import operator_search
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_own_bank_account_version,
    create_payee,
    current_bank_account_version,
    record_payout_verification,
    verification_reference_hash,
)
from app.services.payout_rule_serialization import database_clock
from app.services.users import _lock_users

FLEET_AGREEMENT_VERSION = "1"


def new_join_code() -> str:
    return secrets.token_urlsafe(16)


async def create_fleet(session: AsyncSession, *, owner: User, name: str) -> Fleet:
    fleet = Fleet(
        id=uuid4(),
        owner_user_id=owner.id,
        name=name,
        join_code=new_join_code(),
        status=FleetStatus.PENDING.value,
    )
    session.add(fleet)
    await session.flush()
    return fleet


async def fleet_for_joining(session: AsyncSession, join_code: str) -> Fleet:
    fleet = await session.scalar(
        select(Fleet).where(Fleet.join_code == join_code, Fleet.status == FleetStatus.ACTIVE.value)
    )
    if fleet is None:
        raise AppError(
            "FLEET_LINK_INVALID",
            "This joining link no longer works. Ask the fleet for a new one.",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return fleet


async def lock_fleet(session: AsyncSession, fleet_id: UUID) -> Fleet:
    """Lock a fleet's row. Its owner's login is locked before it, and the payee and
    account after it."""
    fleet = await session.scalar(
        select(Fleet)
        .where(Fleet.id == fleet_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if fleet is None:
        raise fleet_not_found()
    return fleet


def fleet_not_found() -> AppError:
    return AppError("FLEET_NOT_FOUND", "Fleet was not found", status_code=status.HTTP_404_NOT_FOUND)


async def lock_fleet_for_staff(
    session: AsyncSession, fleet_id: UUID, *, actor_user_id: UUID, capability: Capability
) -> Fleet:
    owner_user_id = await session.scalar(select(Fleet.owner_user_id).where(Fleet.id == fleet_id))
    if owner_user_id is None:
        raise fleet_not_found()
    await _lock_users(session, {actor_user_id, owner_user_id})
    await require_active_admin(session, actor_user_id, capability=capability)
    return await lock_fleet(session, fleet_id)


async def replace_join_code(session: AsyncSession, *, fleet: Fleet) -> Fleet:
    fleet = await lock_fleet(session, fleet.id)
    if fleet.status != FleetStatus.ACTIVE:
        raise AppError(
            "FLEET_NOT_ACTIVE",
            "Your fleet isn't active, so it has no joining link",
            status_code=status.HTTP_409_CONFLICT,
        )
    fleet.join_code = new_join_code()
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=fleet.owner_user_id,
        action="fleet.join_code.replaced",
        entity_type="fleet",
        entity_id=str(fleet.id),
    )
    return fleet


# --- the bank account -------------------------------------------------------------


def _newest_bank_version_id() -> Any:
    return (
        select(PayeeBankAccountVersion.id)
        .join(PayeeBankAccount, PayeeBankAccount.id == PayeeBankAccountVersion.bank_account_id)
        .join(Payee, Payee.id == PayeeBankAccount.payee_id)
        .where(Payee.payee_type == PayeeType.FLEET.value, Payee.subject_id == Fleet.id)
        .order_by(PayeeBankAccountVersion.version.desc())
        .limit(1)
        .correlate(Fleet)
        .scalar_subquery()
    )


def fleet_bank_check_waiting_clause() -> ColumnElement[bool]:
    """Finance's fleets (Fleet rows): the newest account is neither checked nor refused."""
    newest = _newest_bank_version_id()
    return and_(
        newest.is_not(None),
        newest.is_distinct_from(Fleet.refused_bank_version_id),
        ~exists().where(PayeeBankAccountPayoutVerification.bank_account_version_id == newest),
    )


def fleet_bank_sent_at() -> Any:
    sent = PayeeBankAccountVersion
    return (
        select(sent.created_at)
        .where(sent.id == _newest_bank_version_id())
        .correlate(Fleet)
        .scalar_subquery()
    )


async def send_fleet_bank_account(
    session: AsyncSession,
    *,
    fleet: Fleet,
    payload: FleetBankAccountCreate,
    crypto: CryptoProvider,
    settings: Settings,
) -> Fleet:
    """Save the owner's bank details, and with the first ones their agreement."""
    owner_user_id = fleet.owner_user_id
    await _lock_users(session, {owner_user_id})
    fleet = await lock_fleet(session, fleet.id)
    if fleet.agreement_version is None:
        if payload.agreement_version != FLEET_AGREEMENT_VERSION:
            raise AppError(
                "FLEET_AGREEMENT_REQUIRED",
                "Read and accept the current fleet agreement",
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            )
        fleet.agreement_version = payload.agreement_version
        fleet.agreement_accepted_at = await database_clock(session)
    receipt = require_bank_check(payload, user_id=owner_user_id, settings=settings)
    payee, _ = await create_payee(
        session,
        payee_type=PayeeType.FLEET,
        subject_id=fleet.id,
        owner_user_id=owner_user_id,
        actor_user_id=owner_user_id,
        audit_action="fleet.payee.created",
    )
    version = await add_own_bank_account_version(
        session,
        payee_id=payee.id,
        details=VerifiedBankAccountDetails(
            account_name=payload.account_name.get_secret_value().strip(),
            account_number=payload.account_number.get_secret_value(),
            bank_code=payload.bank_code.get_secret_value(),
        ),
        verification_reference=f"fleet-bank-capture-v1:{receipt}",
        actor_user_id=owner_user_id,
        crypto=crypto,
    )
    await create_account_email(
        session,
        recipient_user_id=owner_user_id,
        type_key=NotificationType.FLEET_BANK_ACCOUNT_CHANGED,
        event_id=version.id,
    )
    return fleet


async def decide_fleet_bank_account(
    session: AsyncSession,
    *,
    fleet_id: UUID,
    bank_account_version_id: UUID,
    verification_reference: str | None,
    actor_user_id: UUID,
) -> Fleet:
    """Finance confirms a fleet's newest account with a test transfer's reference, or
    could not confirm it (no reference). A pending fleet becomes active when confirmed;
    a suspended one stays suspended."""
    fleet = await lock_fleet_for_staff(
        session, fleet_id, actor_user_id=actor_user_id, capability=Capability.BANK_MANAGE
    )
    account = await session.scalar(
        select(PayeeBankAccount)
        .join(Payee, Payee.id == PayeeBankAccount.payee_id)
        .where(Payee.payee_type == PayeeType.FLEET.value, Payee.subject_id == fleet.id)
    )
    if account is not None:
        await session.execute(
            select(Payee.id).where(Payee.id == account.payee_id).with_for_update()
        )
        await session.execute(
            select(PayeeBankAccount.id).where(PayeeBankAccount.id == account.id).with_for_update()
        )
    newest = await current_bank_account_version(session, account.id) if account else None
    if newest is None or newest.id != bank_account_version_id:
        raise AppError(
            "BANK_ACCOUNT_VERSION_STALE",
            "The fleet has sent newer bank details. Refresh the page and check those.",
            status_code=status.HTTP_409_CONFLICT,
        )
    if verification_reference is not None:
        await record_payout_verification(
            session,
            account_version=newest,
            verification_hash=verification_reference_hash(verification_reference),
            actor_user_id=actor_user_id,
        )
        fleet.refused_bank_version_id = None
        if fleet.status == FleetStatus.PENDING:
            fleet.status = FleetStatus.ACTIVE.value
            await create_account_email(
                session,
                recipient_user_id=fleet.owner_user_id,
                type_key=NotificationType.FLEET_READY,
                event_id=newest.id,
            )
        action = "confirmed"
    else:
        checked = await session.scalar(
            select(PayeeBankAccountPayoutVerification.id).where(
                PayeeBankAccountPayoutVerification.bank_account_version_id == newest.id
            )
        )
        if checked is not None:
            raise AppError(
                "BANK_ACCOUNT_ALREADY_CHECKED",
                "This account has already been confirmed. Refresh the page.",
                status_code=status.HTTP_409_CONFLICT,
            )
        fleet.refused_bank_version_id = newest.id
        await create_account_email(
            session,
            recipient_user_id=fleet.owner_user_id,
            type_key=NotificationType.FLEET_BANK_ACCOUNT_REFUSED,
            event_id=newest.id,
        )
        action = "refused"
    await session.flush()
    await create_audit_event(
        session,
        actor_user_id=actor_user_id,
        action=f"admin.fleet.bank_account_{action}",
        entity_type="fleet",
        entity_id=str(fleet.id),
        metadata={"bank_account_version_id": str(newest.id), "fleet_status": fleet.status},
    )
    return fleet


# --- reads ------------------------------------------------------------------------


@dataclass(frozen=True)
class FleetBank:
    version_id: UUID | None
    sent_at: datetime | None
    state: BankState


async def fleet_banks(session: AsyncSession, fleets: Collection[Fleet]) -> dict[UUID, FleetBank]:
    newest = _newest_bank_version_id()
    state = case(
        (newest.is_(None), "not_sent"),
        (fleet_bank_check_waiting_clause(), "waiting"),
        (newest == Fleet.refused_bank_version_id, "refused"),
        else_="checked",
    )
    rows = await session.execute(
        select(Fleet.id, newest, fleet_bank_sent_at(), state).where(
            Fleet.id.in_([fleet.id for fleet in fleets])
        )
    )
    return {fleet_id: FleetBank(*facts) for fleet_id, *facts in rows.tuples()}


async def fleet_drivers(
    session: AsyncSession, fleet_id: UUID
) -> list[tuple[DriverProfile, str, Vehicle | None]]:
    """The fleet's drivers by name, each with the car they use. An applicant is listed
    only once they have sent their details through their own emailed link: before that
    anyone could have typed their email with the fleet's code."""
    unproven = exists().where(
        DriverApplication.driver_profile_id == DriverProfile.id,
        DriverApplication.status != DriverApplicationStatus.APPROVED.value,
        ~exists()
        .where(DriverKycSubmission.driver_profile_id == DriverProfile.id)
        .correlate(DriverProfile),
    )
    rows = (
        await session.execute(
            select(DriverProfile, User.full_name)
            .join(User, User.id == DriverProfile.user_id)
            .where(DriverProfile.fleet_id == fleet_id, ~unproven)
            .order_by(func.lower(User.full_name), DriverProfile.id)
        )
    ).tuples()
    drivers = list(rows)
    cars: dict[UUID, Vehicle] = {}
    # Active before waiting and suspended ("active" sorts first), then the newest.
    for car in await session.scalars(
        select(Vehicle)
        .where(
            Vehicle.driver_profile_id.in_([profile.id for profile, _ in drivers]),
            Vehicle.status != VehicleStatus.INACTIVE.value,
        )
        .order_by(Vehicle.status, Vehicle.created_at.desc(), Vehicle.id)
    ):
        cars.setdefault(car.driver_profile_id, car)
    return [(profile, name, cars.get(profile.id)) for profile, name in drivers]


async def list_fleets(
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
    fleet_status: FleetStatus | None,
    bank_check: bool,
    q: str | None,
) -> tuple[list[tuple[Fleet, User]], int]:
    filters = []
    if fleet_status is not None:
        filters.append(Fleet.status == fleet_status.value)
    if bank_check:
        filters.append(fleet_bank_check_waiting_clause())
    if q and q.strip():
        filters.append(operator_search(q, Fleet.name, User.full_name, User.email))
    query = select(Fleet, User).join(User, User.id == Fleet.owner_user_id).where(*filters)
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    order = fleet_bank_sent_at() if bank_check else func.lower(Fleet.name)
    rows = await session.execute(query.order_by(order, Fleet.id).limit(limit).offset(offset))
    return list(rows.tuples()), int(total or 0)
