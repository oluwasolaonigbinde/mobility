from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.admin import (
    _admin_person_payee_response,
    _admin_vehicle_response,
    _progress_only,
)
from app.api.v1.dependencies import (
    DriverUserDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.api.v1.kyc import _crypto
from app.core.errors import AppError
from app.core.staff_access import Capability
from app.models.driver import DriverProfile
from app.models.user import User
from app.models.vehicle import Vehicle, VehicleStatus
from app.schemas.driver_onboarding import (
    AdminDriverDocumentsRead,
    AdminPersonPayeeStageRead,
    AdminVehicleStageRead,
    DriverDocumentsRead,
    PersonPayeeRenewalCreate,
    PersonPayeeReviewDecisionCreate,
    PersonPayeeStageRead,
    VehicleReviewDecisionCreate,
    VehicleStageRead,
)
from app.services.driver_applications import evidence_review_closed
from app.services.driver_onboarding import (
    PersonPayeeView,
    _view_for_profile,
    review_application_person_payee,
    submit_application_person_payee,
)
from app.services.kyc import _driver_profile
from app.services.payout_rule_serialization import database_clock
from app.services.vehicle_onboarding import (
    VehicleStageView,
    _documents,
    _latest_decision,
    _latest_submission,
    review_application_vehicle,
)

router = APIRouter(tags=["Driver document renewals"])


async def _stages(
    session: AsyncSession, profile_id: UUID
) -> tuple[PersonPayeeView, list[VehicleStageView]]:
    person = await _view_for_profile(session, profile_id=profile_id)
    vehicles = list(
        await session.scalars(
            select(Vehicle).where(Vehicle.driver_profile_id == profile_id).order_by(Vehicle.id)
        )
    )
    stages: list[VehicleStageView] = []
    for vehicle in vehicles:
        submission = await _latest_submission(session, vehicle.id, lock=False)
        decision = (
            await _latest_decision(session, submission.id, lock=False) if submission else None
        )
        documents = await _documents(session, submission.id) if submission else {}
        stages.append(VehicleStageView(vehicle, submission, decision, documents))
    return person, stages


@router.get(
    "/driver/documents",
    response_model=DriverDocumentsRead,
    response_model_exclude={"person_payee": {"masked_nin"}},
)
async def driver_documents(
    user: DriverUserDependency, session: SessionDependency
) -> DriverDocumentsRead:
    profile = await _driver_profile(session, actor_user_id=user.id, lock=False)
    person, vehicles = await _stages(session, profile.id)
    now = await database_clock(session)
    vehicle_reads = []
    for stage in vehicles:
        # A retired car takes no more papers, so its driver is asked for none.
        if stage.vehicle is None or stage.vehicle.status == VehicleStatus.INACTIVE:
            continue
        read = _admin_vehicle_response(stage, now)
        if read.status == "approved":
            from app.services.vehicle_onboarding import _vehicle_approved

            approved, _, _ = await _vehicle_approved(
                session, vehicle=stage.vehicle, now=now, lock=False
            )
            if not approved:
                read = read.model_copy(update={"status": "expired"})
        vehicle_reads.append(
            VehicleStageRead(**read.model_dump(exclude={"document_file_ids", "decided_by_user_id"}))
        )
    person_read = _admin_person_payee_response(person, now)
    if person_read.status == "approved" and any(
        item.status == "expired" for item in person_read.documents.values()
    ):
        person_read = person_read.model_copy(update={"status": "expired"})
    return DriverDocumentsRead(
        person_payee=PersonPayeeStageRead(
            **person_read.model_dump(
                exclude={
                    "document_file_ids",
                    "bank_account_version_id",
                    "encryption_algorithm",
                    "encryption_key_version",
                    "decided_by_user_id",
                }
            )
        ),
        vehicles=vehicle_reads,
    )


@router.post(
    "/driver/documents/person-payee",
    response_model=PersonPayeeStageRead,
    response_model_exclude={"masked_nin"},
    status_code=status.HTTP_201_CREATED,
)
async def renew_person_payee(
    payload: PersonPayeeRenewalCreate,
    user: DriverUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
) -> PersonPayeeStageRead:
    try:
        view = await submit_application_person_payee(
            session,
            actor_user_id=user.id,
            payload=payload,
            crypto=_crypto(settings),
            settings=settings,
        )
    except AppError as exc:
        if exc.code in {"PERSON_PAYEE_RETRY_CONFLICT", "KYC_RETRY_CONFLICT"}:
            await session.commit()
        raise
    await session.commit()
    return PersonPayeeStageRead(
        **_admin_person_payee_response(view).model_dump(
            exclude={
                "document_file_ids",
                "bank_account_version_id",
                "encryption_algorithm",
                "encryption_key_version",
                "decided_by_user_id",
            }
        )
    )


@router.get("/admin/drivers/{driver_profile_id}/documents", response_model=AdminDriverDocumentsRead)
async def admin_documents(
    driver_profile_id: UUID,
    _: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> AdminDriverDocumentsRead:
    if await session.get(DriverProfile, driver_profile_id) is None:
        raise AppError("DRIVER_PROFILE_NOT_FOUND", "Driver profile was not found", status_code=404)
    person, vehicles = await _stages(session, driver_profile_id)
    person_read = _admin_person_payee_response(person)
    vehicle_reads = [_admin_vehicle_response(stage) for stage in vehicles]
    closed = await evidence_review_closed(session, driver_profile_id)
    if closed:
        person_read = _progress_only(person_read)
        vehicle_reads = [_progress_only(stage) for stage in vehicle_reads]
    return AdminDriverDocumentsRead(
        review_open=not closed, person_payee=person_read, vehicles=vehicle_reads
    )


@router.post(
    "/admin/drivers/{driver_profile_id}/documents/person-payee-decision",
    response_model=AdminPersonPayeeStageRead,
)
async def admin_person_decision(
    driver_profile_id: UUID,
    payload: PersonPayeeReviewDecisionCreate,
    user: Annotated[User, staff(Capability.IDENTITY_DECIDE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdminPersonPayeeStageRead:
    view = await review_application_person_payee(
        session,
        driver_profile_id=driver_profile_id,
        actor_user_id=user.id,
        payload=payload,
        settings=settings,
    )
    await session.commit()
    return _admin_person_payee_response(view)


@router.post(
    "/admin/drivers/{driver_profile_id}/vehicles/{vehicle_id}/submissions/{submission_id}/decision",
    response_model=AdminVehicleStageRead,
)
async def admin_vehicle_decision(
    driver_profile_id: UUID,
    vehicle_id: UUID,
    submission_id: UUID,
    payload: VehicleReviewDecisionCreate,
    user: Annotated[User, staff(Capability.VEHICLE_DOCUMENTS_DECIDE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdminVehicleStageRead:
    view = await review_application_vehicle(
        session,
        driver_profile_id=driver_profile_id,
        vehicle_id=vehicle_id,
        submission_id=submission_id,
        actor_user_id=user.id,
        payload=payload,
        settings=settings,
    )
    await session.commit()
    return _admin_vehicle_response(view)
