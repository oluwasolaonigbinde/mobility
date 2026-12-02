from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request, status

from app.adapters.messaging.email import email_is_available
from app.api.v1.dependencies import (
    RateLimiterDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core.errors import AppError
from app.core.rate_limit import login_client_ip
from app.core.staff_access import Capability, StaffDepartment
from app.models.driver_application import DriverApplication
from app.models.kyc import VehicleReviewReason
from app.models.user import User, UserRole, UserStatus
from app.models.vehicle import VehicleType
from app.schemas.driver_applications import (
    DriverAccountSetupInitiate,
    DriverAccountSetupRead,
    DriverApplicationAdminListResponse,
    DriverApplicationAdminRead,
)
from app.schemas.driver_onboarding import (
    AdminPersonPayeeStageRead,
    AdminVehicleStageRead,
    PersonPayeeReviewDecisionCreate,
    VehicleReviewDecisionCreate,
)
from app.schemas.organizations import (
    AdminOrganizationCreate,
    AdminOrganizationCreateResponse,
    AdminOrganizationListItemRead,
    AdminOrganizationListResponse,
    AdminOrganizationMemberListResponse,
    AdminOrganizationMemberRead,
    AdvertiserLoginInviteCreate,
    AdvertiserLoginInviteRead,
    AdvertiserOrganizationRead,
    OrganizationMembershipRead,
)
from app.schemas.users import (
    AdminUserDetailRead,
    AdminUserRead,
    UserCreate,
    UserListResponse,
    UserRead,
    UserUpdate,
)
from app.services.admin_authorization import require_active_admin
from app.services.advertiser_invites import (
    create_company_with_invite,
    login_invite_available,
    send_login_invite,
)
from app.services.audit import create_audit_event
from app.services.driver_account_setup import initiate_driver_account_setup, setup_state
from app.services.driver_applications import list_driver_applications
from app.services.driver_onboarding import (
    application_person_payee_view,
    review_application_person_payee,
)
from app.services.organizations import (
    get_company_profile,
    list_advertiser_organizations,
    list_organization_members,
)
from app.services.users import (
    AUTOMATIC_ACCOUNT_IDS,
    create_user,
    get_user_by_id,
    list_users,
    staff_change_permissions,
    update_user,
)
from app.services.vehicle_onboarding import (
    VehicleStageView,
    application_vehicle_view,
    review_application_vehicle,
)

router = APIRouter(prefix="/admin", tags=["Admin Users"])


def _admin_person_payee_response(view, now=None) -> AdminPersonPayeeStageRead:
    from app.services.document_reviews import retained_document_outcomes

    submission = view.submission
    decision = view.decision
    if submission is None:
        return AdminPersonPayeeStageRead(status="not_submitted")
    return AdminPersonPayeeStageRead(
        agreement_version=submission.agreement_version,
        agreement_accepted_at=submission.agreement_accepted_at,
        status=submission.status,
        documents=retained_document_outcomes(
            decision,
            view.document_file_ids,
            ("driver_license", "driver_photo"),
            now,
        ),
        replace_nin=submission.purged_at is not None
        or bool(decision and decision.reason_code == "identity_mismatch"),
        replace_bank=submission.purged_at is not None
        or bool(decision and decision.reason_code == "bank_account_mismatch"),
        submission_id=submission.id,
        version=submission.version,
        masked_nin=f"*******{submission.nin_last_four}" if submission.purged_at is None else None,
        purged_at=submission.purged_at,
        bank_account_verified=view.bank_account_verified,
        reason_code=decision.reason_code if decision else None,
        created_at=submission.created_at,
        decided_at=decision.created_at if decision else None,
        document_file_ids=view.document_file_ids,
        bank_account_version_id=submission.bank_account_version_id,
        encryption_algorithm=submission.encryption_algorithm,
        encryption_key_version=submission.encryption_key_version,
        decided_by_user_id=decision.decided_by_user_id if decision else None,
    )


def _admin_vehicle_response(view: VehicleStageView, now=None) -> AdminVehicleStageRead:
    from app.services.document_reviews import retained_document_outcomes

    vehicle = view.vehicle
    submission = view.submission
    decision = view.decision
    if vehicle is None:
        return AdminVehicleStageRead()
    if submission is None:
        return AdminVehicleStageRead(
            vehicle_id=vehicle.id,
            plate_number=vehicle.plate_number,
            plate_country_code=vehicle.plate_country_code,
            vehicle_type=VehicleType(vehicle.vehicle_type),
            make=vehicle.make,
            model=vehicle.model,
            year=vehicle.year,
            color=vehicle.color,
        )
    return AdminVehicleStageRead(
        status=submission.status,
        documents=retained_document_outcomes(
            decision, view.document_file_ids, ("registration", "insurance", "vehicle_photo"), now
        ),
        purged_at=submission.purged_at,
        vehicle_id=vehicle.id,
        submission_id=submission.id,
        version=submission.version,
        plate_number=vehicle.plate_number
        if submission.purged_at
        else submission.plate_number_snapshot,
        plate_country_code=vehicle.plate_country_code
        if submission.purged_at
        else submission.plate_country_code_snapshot,
        vehicle_type=VehicleType(vehicle.vehicle_type)
        if submission.purged_at
        else (
            VehicleType(submission.vehicle_type_snapshot)
            if submission.vehicle_type_snapshot
            else None
        ),
        make=vehicle.make if submission.purged_at else submission.make_snapshot,
        model=vehicle.model if submission.purged_at else submission.model_snapshot,
        year=vehicle.year if submission.purged_at else submission.year_snapshot,
        color=vehicle.color if submission.purged_at else submission.color_snapshot,
        valid_until=decision.valid_until if decision else None,
        reason_code=VehicleReviewReason(decision.reason_code) if decision else None,
        created_at=submission.created_at,
        decided_at=decision.created_at if decision else None,
        document_file_ids=view.document_file_ids,
        decided_by_user_id=decision.decided_by_user_id if decision else None,
    )


@router.get(
    "/advertiser-organizations",
    response_model=AdminOrganizationListResponse,
    summary="List advertiser companies",
)
async def admin_list_advertiser_organizations(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    q: Annotated[str | None, Query(max_length=120)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AdminOrganizationListResponse:
    del current_user
    organizations, total = await list_advertiser_organizations(
        session, q=q, limit=limit, offset=offset
    )
    from app.services.billing.invoices import outstanding_invoice_totals
    from app.services.list_counts import organization_list_counts

    identities = [org.id for org in organizations]
    counts = await organization_list_counts(session, identities)
    outstanding = await outstanding_invoice_totals(session, identities)
    return AdminOrganizationListResponse(
        items=[
            AdminOrganizationListItemRead.model_validate(
                {
                    **AdvertiserOrganizationRead.model_validate(org).model_dump(),
                    **counts[org.id],
                    "outstanding": outstanding[org.id],
                    "billing_contact_name": org.billing_contact_name,
                    "operational_contact_name": org.operational_contact_name,
                    "operational_contact_email": org.operational_contact_email,
                }
            )
            for org in organizations
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/users",
    response_model=AdminUserRead,
    status_code=status.HTTP_201_CREATED,
    summary="Create a user",
)
async def admin_create_user(
    payload: UserCreate,
    current_user: Annotated[User, staff(Capability.STAFF_MANAGE, Capability.DRIVERS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    rate_limiter: RateLimiterDependency,
) -> AdminUserRead:
    user = await create_user(
        session,
        payload,
        settings,
        actor_user_id=current_user.id,
        actor_session_version=request.state.authenticated_session_version,
        rate_limiter=rate_limiter,
        client_ip=login_client_ip(request, settings),
    )
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.user.created",
        entity_type="user",
        entity_id=str(user.id),
        metadata={
            "email": user.email,
            "role": user.role,
            "status": user.status,
            "staff_departments": list(user.staff_departments),
        },
    )
    await session.commit()
    return AdminUserRead.model_validate(user)


@router.get(
    "/advertiser-organizations/{organization_id}/members",
    response_model=AdminOrganizationMemberListResponse,
    summary="List company sign-in accounts",
)
async def admin_list_organization_members(
    organization_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AdminOrganizationMemberListResponse:
    organization = await get_company_profile(
        session, actor_user_id=current_user.id, organization_id=organization_id
    )
    rows, total = await list_organization_members(
        session, organization_id=organization_id, limit=limit, offset=offset
    )
    return AdminOrganizationMemberListResponse(
        items=[
            AdminOrganizationMemberRead(
                user=UserRead.model_validate(user),
                membership=OrganizationMembershipRead.model_validate(membership),
            )
            for membership, user in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
        login_invite_available=await login_invite_available(session, organization),
    )


@router.post(
    "/advertiser-organizations/{organization_id}/login-invite",
    response_model=AdvertiserLoginInviteRead,
)
async def admin_send_login_invite(
    organization_id: UUID,
    payload: AdvertiserLoginInviteCreate,
    current_user: Annotated[User, staff(Capability.ADVERTISERS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
) -> AdvertiserLoginInviteRead:
    await send_login_invite(
        session,
        organization_id=organization_id,
        actor_user_id=current_user.id,
        email=payload.email,
        settings=settings,
        actor_session_version=request.state.authenticated_session_version,
    )
    await session.commit()
    return AdvertiserLoginInviteRead()


@router.get("/users", response_model=UserListResponse, summary="List users")
async def admin_list_users(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    role: UserRole | None = None,
    status: UserStatus | None = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
    department: StaffDepartment | None = None,
) -> UserListResponse:
    del current_user
    users, total = await list_users(
        session,
        limit=limit,
        offset=offset,
        role=role,
        user_status=status,
        q=q,
        department=department,
    )
    return UserListResponse(
        items=[AdminUserRead.model_validate(user) for user in users],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/users/{user_id}", response_model=AdminUserDetailRead, summary="Read a login")
async def admin_get_user(
    user_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_MANAGE)],
    session: SessionDependency,
) -> AdminUserDetailRead:
    user = await get_user_by_id(session, user_id)
    if user is None or user.id in AUTOMATIC_ACCOUNT_IDS:
        raise AppError("USER_NOT_FOUND", "User not found", status_code=status.HTTP_404_NOT_FOUND)
    can_change_departments, can_change_status = await staff_change_permissions(
        session, target=user, actor_user_id=current_user.id
    )
    return AdminUserDetailRead(
        **AdminUserRead.model_validate(user).model_dump(),
        can_change_departments=can_change_departments,
        can_change_status=can_change_status,
    )


@router.get(
    "/driver-applications",
    response_model=DriverApplicationAdminListResponse,
    summary="List pending public driver applications",
)
async def admin_list_driver_applications(
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    q: Annotated[str | None, Query(max_length=120)] = None,
    history: bool = False,
    user_id: UUID | None = None,
    driver_profile_id: UUID | None = None,
    oldest_first: bool = False,
    include_staff_added: bool = False,
    bank_check_waiting: bool = False,
) -> DriverApplicationAdminListResponse:
    if include_staff_added:
        from app.schemas.driver_applications import AdminApplicantRead
        from app.services.admin_authorization import require_active_admin
        from app.services.admin_worklist_reads import applicants

        await require_active_admin(session, current_user.id, capability=Capability.STAFF_READ)
        rows, total = await applicants(
            session,
            q=q,
            limit=limit,
            offset=offset,
            oldest_first=oldest_first,
            bank_check_waiting=bank_check_waiting,
        )
        return DriverApplicationAdminListResponse(
            items=[],
            applicants=[AdminApplicantRead.model_validate(row) for row in rows],
            total=total,
            limit=limit,
            offset=offset,
        )
    applications, total = await list_driver_applications(
        session,
        oldest_first=oldest_first,
        bank_check_waiting=bank_check_waiting,
        admin_user_id=current_user.id,
        limit=limit,
        offset=offset,
        q=q,
        history=history,
        user_id=user_id,
        driver_profile_id=driver_profile_id,
    )
    items = []
    for application in applications:
        person_payee = await application_person_payee_view(session, application=application)
        vehicle = await application_vehicle_view(session, application=application)
        items.append(
            DriverApplicationAdminRead.model_validate(application).model_copy(
                update={
                    "person_payee": _admin_person_payee_response(person_payee),
                    "vehicle": _admin_vehicle_response(vehicle),
                }
            )
        )
    return DriverApplicationAdminListResponse(
        items=items,
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/driver-applications/{application_id}", response_model=DriverApplicationAdminRead)
async def admin_get_driver_application(
    application_id: UUID,
    current_user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> DriverApplicationAdminRead:
    application = await session.get(DriverApplication, application_id)
    if application is None:
        raise AppError("DRIVER_APPLICATION_NOT_FOUND", "Application was not found", status_code=404)
    person_payee = await application_person_payee_view(session, application=application)
    vehicle = await application_vehicle_view(session, application=application)
    return DriverApplicationAdminRead.model_validate(application).model_copy(
        update={
            "person_payee": _admin_person_payee_response(person_payee),
            "vehicle": _admin_vehicle_response(vehicle),
        }
    )


@router.post(
    "/driver-applications/{application_id}/person-payee-decision",
    response_model=AdminPersonPayeeStageRead,
)
async def admin_review_driver_person_payee(
    application_id: UUID,
    payload: PersonPayeeReviewDecisionCreate,
    current_user: Annotated[User, staff(Capability.IDENTITY_DECIDE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdminPersonPayeeStageRead:
    view = await review_application_person_payee(
        session,
        application_id=application_id,
        actor_user_id=current_user.id,
        payload=payload,
        settings=settings,
    )
    await session.commit()
    return _admin_person_payee_response(view)


@router.post(
    "/driver-applications/{application_id}/vehicles/{vehicle_id}/submissions/"
    "{submission_id}/decision",
    response_model=AdminVehicleStageRead,
)
async def admin_review_driver_vehicle(
    application_id: UUID,
    vehicle_id: UUID,
    submission_id: UUID,
    payload: VehicleReviewDecisionCreate,
    current_user: Annotated[User, staff(Capability.VEHICLE_DOCUMENTS_DECIDE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> AdminVehicleStageRead:
    view = await review_application_vehicle(
        session,
        application_id=application_id,
        vehicle_id=vehicle_id,
        submission_id=submission_id,
        actor_user_id=current_user.id,
        payload=payload,
        settings=settings,
    )
    await session.commit()
    return _admin_vehicle_response(view)


@router.post(
    "/driver-applications/{application_id}/account-setup",
    response_model=DriverAccountSetupRead,
    status_code=status.HTTP_201_CREATED,
    summary="Initiate approved driver account setup",
)
async def admin_initiate_driver_account_setup(
    application_id: UUID,
    payload: DriverAccountSetupInitiate,
    current_user: Annotated[User, staff(Capability.DRIVERS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
) -> DriverAccountSetupRead:
    await require_active_admin(session, current_user.id, capability=Capability.DRIVERS_MANAGE)
    application = await session.get(DriverApplication, application_id)
    if application is None:
        raise AppError(
            "DRIVER_APPLICATION_NOT_FOUND",
            "Application was not found",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    setup = await initiate_driver_account_setup(
        session,
        application_id=application_id,
        actor_user_id=current_user.id,
        client_request_id=payload.client_request_id,
        settings=settings,
    )
    await session.commit()
    return DriverAccountSetupRead(
        id=setup.id,
        application_id=setup.application_id,
        expires_at=setup.expires_at,
        state=setup_state(setup),
    )


@router.patch("/users/{user_id}", response_model=AdminUserRead, summary="Update a user")
async def admin_update_user(
    user_id: UUID,
    payload: UserUpdate,
    current_user: Annotated[
        User,
        staff(
            Capability.STAFF_MANAGE,
            Capability.DRIVERS_MANAGE,
            Capability.DRIVERS_STATUS,
            Capability.ADVERTISERS_MANAGE,
        ),
    ],
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    rate_limiter: RateLimiterDependency,
) -> AdminUserRead:
    result = await update_user(
        session,
        user_id,
        payload,
        actor_user_id=current_user.id,
        actor_session_version=request.state.authenticated_session_version,
        rate_limiter=rate_limiter,
        client_ip=login_client_ip(request, settings),
    )
    await create_audit_event(
        session,
        actor_user_id=current_user.id,
        action="admin.user.updated",
        entity_type="user",
        entity_id=str(result.user.id),
        metadata={
            "changed_fields": result.changed_fields,
            "sessions_revoked": result.sessions_revoked,
            **(
                {
                    "staff_departments_before": result.departments_before,
                    "staff_departments_after": result.departments_after,
                }
                if result.departments_before != result.departments_after
                else {}
            ),
        },
    )
    await session.commit()
    return AdminUserRead.model_validate(result.user)


@router.post(
    "/advertiser-organizations",
    response_model=AdminOrganizationCreateResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create an advertiser organization",
)
async def admin_create_advertiser_organization(
    payload: AdminOrganizationCreate,
    current_user: Annotated[User, staff(Capability.ADVERTISERS_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
) -> AdminOrganizationCreateResponse:
    organization = await create_company_with_invite(
        session,
        payload=payload,
        settings=settings,
        actor_user_id=current_user.id,
        actor_session_version=request.state.authenticated_session_version,
    )
    await session.commit()
    return AdminOrganizationCreateResponse(
        organization=organization,
        login_invite_sent=email_is_available(settings),
    )
