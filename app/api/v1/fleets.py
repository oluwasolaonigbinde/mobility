from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.auth import limited_account_name_check
from app.api.v1.dependencies import (
    BankAdapterDependency,
    OwnFleetDependency,
    RegistrationRateLimiterDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.api.v1.payees import _crypto
from app.core.staff_access import Capability
from app.models.driver import DriverOnboardingStatus
from app.models.fleet import Fleet, FleetStatus
from app.models.user import User
from app.schemas.banks import AccountNameCheckRead, BankAccountNumber
from app.schemas.fleets import (
    AdminFleetListResponse,
    AdminFleetRead,
    FleetBankAccountConfirm,
    FleetBankAccountCreate,
    FleetBankAccountRefuse,
    FleetDriverRead,
    FleetPayRead,
    FleetRead,
    FleetStatusChange,
)
from app.services.fleet_changes import restore_fleet, suspend_fleet
from app.services.fleet_pay import fleet_pay
from app.services.fleets import (
    decide_fleet_bank_account,
    fleet_banks,
    fleet_drivers,
    list_fleets,
    replace_join_code,
    send_fleet_bank_account,
)
from app.services.payout_selection import accounts_that_refused

router = APIRouter(prefix="/fleet", tags=["Fleet"])
admin_router = APIRouter(prefix="/admin/fleets", tags=["Admin fleets"])


async def _own_response(session: AsyncSession, fleet: Fleet) -> FleetRead:
    bank = (await fleet_banks(session, [fleet]))[fleet.id]
    return FleetRead(
        name=fleet.name,
        status=FleetStatus(fleet.status),
        bank_account=bank.state,
        payment_returned=bool(
            bank.version_id and await accounts_that_refused(session, [bank.version_id])
        ),
        agreement_accepted=fleet.agreement_version is not None,
        join_code=fleet.join_code if fleet.status == FleetStatus.ACTIVE else None,
        drivers=[
            FleetDriverRead(
                driver_profile_id=profile.id,
                full_name=name,
                status=DriverOnboardingStatus(profile.onboarding_status),
                car=" ".join(filter(None, [car.make, car.model])) or None if car else None,
                plate=car.plate_number if car else None,
            )
            for profile, name, car in await fleet_drivers(session, fleet.id)
        ],
    )


@router.get("", response_model=FleetRead, summary="Read your fleet")
async def read_own_fleet(fleet: OwnFleetDependency, session: SessionDependency) -> FleetRead:
    return await _own_response(session, fleet)


@router.get("/pay", response_model=FleetPayRead, summary="Read your drivers' hours and pay")
async def read_own_fleet_pay(fleet: OwnFleetDependency, session: SessionDependency) -> FleetPayRead:
    return FleetPayRead.model_validate(await fleet_pay(session, fleet.id))


@router.post(
    "/bank-account/name-check",
    response_model=AccountNameCheckRead,
    summary="Check the name on your fleet's bank account",
)
async def check_own_account_name(
    payload: BankAccountNumber,
    fleet: OwnFleetDependency,
    settings: SettingsDependency,
    adapter: BankAdapterDependency,
    limiter: RegistrationRateLimiterDependency,
    request: Request,
) -> AccountNameCheckRead:
    return await limited_account_name_check(
        payload,
        user_id=fleet.owner_user_id,
        limit_key=f"bank-check:{fleet.id}",
        settings=settings,
        adapter=adapter,
        limiter=limiter,
        request=request,
    )


@router.post("/bank-account", response_model=FleetRead, summary="Send your fleet's bank details")
async def send_own_bank_account(
    payload: FleetBankAccountCreate,
    fleet: OwnFleetDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> FleetRead:
    fleet = await send_fleet_bank_account(
        session, fleet=fleet, payload=payload, crypto=_crypto(settings), settings=settings
    )
    await session.commit()
    return await _own_response(session, fleet)


@router.post("/join-code", response_model=FleetRead, summary="Replace your joining link")
async def replace_own_join_code(fleet: OwnFleetDependency, session: SessionDependency) -> FleetRead:
    fleet = await replace_join_code(session, fleet=fleet)
    await session.commit()
    return await _own_response(session, fleet)


async def _admin_responses(
    session: AsyncSession, fleets: list[tuple[Fleet, User]]
) -> list[AdminFleetRead]:
    banks = await fleet_banks(session, [fleet for fleet, _ in fleets])
    return [
        AdminFleetRead(
            id=fleet.id,
            name=fleet.name,
            status=FleetStatus(fleet.status),
            contact_name=owner.full_name,
            contact_email=owner.email,
            contact_phone=owner.phone,
            bank_account=banks[fleet.id].state,
            bank_account_version_id=banks[fleet.id].version_id,
            bank_account_sent_at=banks[fleet.id].sent_at,
        )
        for fleet, owner in fleets
    ]


async def _admin_response(session: AsyncSession, fleet: Fleet) -> AdminFleetRead:
    owner = await session.get_one(User, fleet.owner_user_id)
    return (await _admin_responses(session, [(fleet, owner)]))[0]


@admin_router.get("", response_model=AdminFleetListResponse, summary="List fleets")
async def admin_list_fleets(
    _: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    fleet_status: Annotated[FleetStatus | None, Query(alias="status")] = None,
    bank_check: bool = False,
    q: Annotated[str | None, Query(max_length=120)] = None,
) -> AdminFleetListResponse:
    """`bank_check` lists the fleets in Finance's bank checks, oldest first."""
    fleets, total = await list_fleets(
        session, limit=limit, offset=offset, fleet_status=fleet_status, bank_check=bank_check, q=q
    )
    return AdminFleetListResponse(
        items=await _admin_responses(session, fleets), total=total, limit=limit, offset=offset
    )


@admin_router.post(
    "/{fleet_id}/bank-account/confirm",
    response_model=AdminFleetRead,
    summary="Confirm a fleet's bank account",
)
async def admin_confirm_fleet_bank_account(
    fleet_id: UUID,
    payload: FleetBankAccountConfirm,
    current_user: Annotated[User, staff(Capability.BANK_MANAGE)],
    session: SessionDependency,
) -> AdminFleetRead:
    fleet = await decide_fleet_bank_account(
        session,
        fleet_id=fleet_id,
        bank_account_version_id=payload.bank_account_version_id,
        verification_reference=payload.verification_reference.get_secret_value(),
        actor_user_id=current_user.id,
    )
    await session.commit()
    return await _admin_response(session, fleet)


@admin_router.post(
    "/{fleet_id}/bank-account/refuse",
    response_model=AdminFleetRead,
    summary="Say a fleet's bank account couldn't be confirmed",
)
async def admin_refuse_fleet_bank_account(
    fleet_id: UUID,
    payload: FleetBankAccountRefuse,
    current_user: Annotated[User, staff(Capability.BANK_MANAGE)],
    session: SessionDependency,
) -> AdminFleetRead:
    fleet = await decide_fleet_bank_account(
        session,
        fleet_id=fleet_id,
        bank_account_version_id=payload.bank_account_version_id,
        verification_reference=None,
        actor_user_id=current_user.id,
    )
    await session.commit()
    return await _admin_response(session, fleet)


@admin_router.post("/{fleet_id}/suspend", response_model=AdminFleetRead, summary="Suspend a fleet")
async def admin_suspend_fleet(
    fleet_id: UUID,
    payload: FleetStatusChange,
    current_user: Annotated[User, staff(Capability.DRIVERS_STATUS)],
    session: SessionDependency,
) -> AdminFleetRead:
    fleet = await suspend_fleet(
        session, fleet_id=fleet_id, reason=payload.reason, actor_user_id=current_user.id
    )
    await session.commit()
    return await _admin_response(session, fleet)


@admin_router.post("/{fleet_id}/restore", response_model=AdminFleetRead, summary="Restore a fleet")
async def admin_restore_fleet(
    fleet_id: UUID,
    payload: FleetStatusChange,
    current_user: Annotated[User, staff(Capability.DRIVERS_STATUS)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdminFleetRead:
    """Repeat it on an active fleet to finish drivers who are still waiting."""
    await restore_fleet(
        session,
        fleet_id=fleet_id,
        reason=payload.reason,
        actor_user_id=current_user.id,
        settings=settings,
    )
    return await _admin_response(session, await session.get_one(Fleet, fleet_id))
