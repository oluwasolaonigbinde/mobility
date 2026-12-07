from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.adapters.disbursement import DisbursementAdapter
from app.adapters.disbursement.paystack import build_disbursement_adapter
from app.api.v1.dependencies import SessionDependency, SettingsDependency, staff
from app.core.errors import AppError
from app.core.staff_access import Capability, capabilities_of
from app.db.session import get_engine
from app.models.driver import DriverProfile
from app.models.user import User
from app.schemas.disbursements import (
    CampaignMoneyPositionRead,
    DriverMoneyBalanceRead,
    PayableDriverListRead,
    PayoutLineRowListRead,
    PayoutLineRowRead,
    PayoutPaidRead,
    PayoutPay,
)
from app.services.disbursements import (
    pay_driver_entries,
    poll_payout_line,
    retry_failed_payout_line,
)
from app.services.payout_balances import driver_money_balance
from app.services.payout_operations import (
    campaign_money_position,
    eligible_driver_rows,
    payout_line_rows,
)
from app.services.paystack_disbursements import build_paystack_destination_resolver

router = APIRouter(prefix="/admin/payout-batches", tags=["Admin payout batches"])
lines_router = APIRouter(prefix="/admin/payout-lines", tags=["Admin payout batches"])


def get_disbursement_adapter(settings: SettingsDependency) -> DisbursementAdapter:
    if settings.paystack_secret_key is None:
        return build_disbursement_adapter(settings)
    sessionmaker = async_sessionmaker(get_engine(settings), expire_on_commit=False)
    return build_disbursement_adapter(
        settings,
        destination_resolver=build_paystack_destination_resolver(settings, sessionmaker),
    )


DisbursementDependency = Annotated[DisbursementAdapter, Depends(get_disbursement_adapter)]
CHECK_REASON = "Checked by Finance"


@router.get("/eligible", response_model=PayableDriverListRead)
async def admin_eligible_payment_entries(
    _: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    manual: bool = True,
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PayableDriverListRead:
    """To pay (`manual=true`, the `to_pay` count) or everything Pay would
    accept now (`manual=false`), one row per driver."""
    return PayableDriverListRead.model_validate(
        await eligible_driver_rows(session, manual=manual, search=q, limit=limit, offset=offset)
    )


@router.post("/pay", response_model=PayoutPaidRead)
async def admin_pay_driver_entries(
    payload: PayoutPay,
    current_user: Annotated[User, staff(Capability.PAYOUTS_PREPARE)],
    session: SessionDependency,
    adapter: DisbursementDependency,
) -> PayoutPaidRead:
    result = await pay_driver_entries(
        session,
        request_id=payload.request_id,
        ledger_entry_ids=tuple(payload.ledger_entry_ids),
        expected_total=payload.expected_total,
        currency=payload.currency,
        actor_user_id=current_user.id,
        adapter=adapter,
    )
    await session.commit()
    return PayoutPaidRead.model_validate(result)


@router.post("/lines/{line_id}/retry", response_model=PayoutPaidRead)
async def admin_retry_failed_payout_line(
    line_id: UUID,
    current_user: Annotated[User, staff(Capability.PAYOUTS_PREPARE)],
    session: SessionDependency,
    adapter: DisbursementDependency,
) -> PayoutPaidRead:
    batch, lines = await retry_failed_payout_line(
        session, line_id=line_id, actor_user_id=current_user.id, adapter=adapter
    )
    await session.commit()
    return PayoutPaidRead(
        line_count=len(lines),
        driver_count=1,
        total_amount=batch.total_amount,
        currency=batch.currency,
        queued=True,
    )


async def _line_row(session, line_id: UUID) -> PayoutLineRowRead:
    """The line just polled, as staff read it (the poll found and locked it)."""
    [row] = (await payout_line_rows(session, line_ids=(line_id,), limit=1))["items"]
    return PayoutLineRowRead.model_validate(row)


@router.post("/lines/{line_id}/poll", response_model=PayoutLineRowRead)
async def admin_poll_payout_line(
    line_id: UUID,
    current_user: Annotated[User, staff(Capability.PAYOUTS_PREPARE)],
    session: SessionDependency,
    adapter: DisbursementDependency,
) -> PayoutLineRowRead:
    await poll_payout_line(
        session,
        line_id=line_id,
        actor_user_id=current_user.id,
        adapter=adapter,
        reason=CHECK_REASON,
    )
    await session.commit()
    return await _line_row(session, line_id)


@lines_router.get("", response_model=PayoutLineRowListRead)
async def admin_payout_lines(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    state: Literal["paid", "sending", "failed", "stuck"],
    month: Literal["this", "last"] | None = None,
    driver_profile_id: UUID | None = None,
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PayoutLineRowListRead:
    """Payments to drivers by state: Paid, Problems and the driver page."""
    page = await payout_line_rows(
        session,
        state=state,
        month=month,
        driver_profile_id=driver_profile_id,
        search=q,
        limit=limit,
        offset=offset,
    )
    if Capability.PAYOUTS_PREPARE not in capabilities_of(current_user.staff_departments):
        # REQ-353 C3: the bank's failure reason is for Finance only.
        for item in page["items"]:
            item["failure_reason"] = None
    return PayoutLineRowListRead.model_validate(page)


@router.get("/campaigns/{campaign_id}/position", response_model=CampaignMoneyPositionRead)
async def admin_campaign_money_position(
    campaign_id: UUID,
    _: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> CampaignMoneyPositionRead:
    return CampaignMoneyPositionRead.model_validate(
        await campaign_money_position(session, campaign_id=campaign_id, limit=limit, offset=offset)
    )


@router.get(
    "/money-balances/{driver_profile_id}",
    response_model=DriverMoneyBalanceRead,
)
async def admin_get_driver_money_balance(
    driver_profile_id: UUID,
    _: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    currency: str = Query(min_length=3, max_length=3),
) -> DriverMoneyBalanceRead:
    if (
        await session.scalar(select(DriverProfile.id).where(DriverProfile.id == driver_profile_id))
        is None
    ):
        raise AppError(
            "DRIVER_PROFILE_NOT_FOUND",
            "Driver profile was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return DriverMoneyBalanceRead.model_validate(
        await driver_money_balance(
            session,
            driver_profile_id=driver_profile_id,
            currency=currency,
        ),
        from_attributes=True,
    )
