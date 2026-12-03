"""Finance controls for automatic payout approval (D39(c), Batch C)."""

from datetime import UTC, date, datetime
from typing import Annotated, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Query

from app.api.v1.dependencies import SessionDependency, SettingsDependency, staff
from app.api.v1.disbursements import DisbursementDependency
from app.core import clock
from app.core.staff_access import Capability, StaffDepartment, alert_departments_visible_to
from app.models.user import User
from app.schemas.automatic_payouts import (
    AutomaticPayoutAlertListRead,
    AutomaticPayoutAlertRead,
    AutomaticPayoutAlertResolve,
    AutomaticPayoutReason,
    AutomaticPayoutReleaseRead,
    AutomaticPayoutStatusRead,
    AutomaticReconciliationRead,
)
from app.services.automatic_payouts import (
    automatic_payout_status,
    automatic_reconciliation_day,
    list_automatic_payout_alerts,
    release_unsent_automatic_payments,
    resolve_automatic_payout_alert,
    set_automatic_payouts_paused,
)
from app.services.business_health import stale_trip_total
from app.services.payouts.common import lagos_day_for

router = APIRouter(prefix="/admin/payouts/automatic", tags=["Admin automatic payouts"])


async def _status(session, adapter, user: User) -> AutomaticPayoutStatusRead:
    # REQ-346 R4: count only the open alerts the caller's departments own.
    return AutomaticPayoutStatusRead.model_validate(
        await automatic_payout_status(
            session,
            adapter=adapter,
            alert_owners=alert_departments_visible_to(user.staff_departments),
        )
    )


@router.get("/status", response_model=AutomaticPayoutStatusRead)
async def admin_automatic_payout_status(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    adapter: DisbursementDependency,
) -> AutomaticPayoutStatusRead:
    return await _status(session, adapter, current_user)


@router.post("/pause", response_model=AutomaticPayoutStatusRead)
async def admin_pause_automatic_payouts(
    payload: AutomaticPayoutReason,
    current_user: Annotated[User, staff(Capability.PAYOUTS_AUTOMATIC)],
    session: SessionDependency,
    adapter: DisbursementDependency,
) -> AutomaticPayoutStatusRead:
    await set_automatic_payouts_paused(
        session, paused=True, reason=payload.reason, actor_user_id=current_user.id
    )
    await session.commit()
    return await _status(session, adapter, current_user)


@router.post("/resume", response_model=AutomaticPayoutStatusRead)
async def admin_resume_automatic_payouts(
    payload: AutomaticPayoutReason,
    current_user: Annotated[User, staff(Capability.PAYOUTS_AUTOMATIC)],
    session: SessionDependency,
    adapter: DisbursementDependency,
) -> AutomaticPayoutStatusRead:
    await set_automatic_payouts_paused(
        session, paused=False, reason=payload.reason, actor_user_id=current_user.id
    )
    await session.commit()
    return await _status(session, adapter, current_user)


@router.post("/release-unsent", response_model=AutomaticPayoutReleaseRead)
async def admin_release_unsent_automatic_payments(
    payload: AutomaticPayoutReason,
    current_user: Annotated[User, staff(Capability.PAYOUTS_AUTOMATIC)],
    session: SessionDependency,
) -> AutomaticPayoutReleaseRead:
    result = await release_unsent_automatic_payments(
        session, reason=payload.reason, actor_user_id=current_user.id
    )
    await session.commit()
    return AutomaticPayoutReleaseRead.model_validate(result)


@router.get("/alerts", response_model=AutomaticPayoutAlertListRead)
async def admin_automatic_payout_alerts(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    settings: SettingsDependency,
    alert_status: Literal["open", "resolved", "all"] = Query(default="open"),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    oldest_first: bool = False,
    department: StaffDepartment | None = None,
) -> AutomaticPayoutAlertListRead:
    # REQ-346 R4: only alerts the caller's departments own; `department`
    # narrows to one owner (System uses super_admin).
    owners = alert_departments_visible_to(current_user.staff_departments)
    if department is not None:
        owners = owners & {department}
    listed = await list_automatic_payout_alerts(
        session,
        oldest_first=oldest_first,
        alert_status=alert_status,
        limit=limit,
        offset=offset,
        owners=owners,
    )
    items = cast(list[dict[str, object]], listed["items"])
    if any(item["list"] == "trips_not_reporting" for item in items):
        # The same predicate and count as GET /admin/trips?attention=not_reporting.
        live = await stale_trip_total(session, clock.now(), settings)
        for item in items:
            if item["list"] == "trips_not_reporting":
                item["live_count"] = live
    return AutomaticPayoutAlertListRead.model_validate(listed)


@router.post("/alerts/{alert_id}/resolve", response_model=AutomaticPayoutAlertRead)
async def admin_resolve_automatic_payout_alert(
    alert_id: UUID,
    payload: AutomaticPayoutAlertResolve,
    current_user: Annotated[
        User,
        staff(Capability.PAYOUTS_AUTOMATIC, Capability.CAMPAIGNS_OPERATE, Capability.SYSTEM_TOOLS),
    ],
    session: SessionDependency,
) -> AutomaticPayoutAlertRead:
    alert = await resolve_automatic_payout_alert(
        session, alert_id=alert_id, note=payload.note, actor_user_id=current_user.id
    )
    await session.commit()
    listed = await list_automatic_payout_alerts(
        session, alert_status="all", limit=1, alert_id=alert.id
    )
    return AutomaticPayoutAlertRead.model_validate(listed["items"][0])


@router.get("/reconciliation", response_model=AutomaticReconciliationRead)
async def admin_automatic_payout_reconciliation(
    _: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    day: date | None = None,
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> AutomaticReconciliationRead:
    return AutomaticReconciliationRead.model_validate(
        await automatic_reconciliation_day(
            session,
            day=day or lagos_day_for(datetime.now(UTC)),
            limit=limit,
            offset=offset,
        )
    )
