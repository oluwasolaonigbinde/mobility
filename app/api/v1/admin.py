from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.adapters.messaging.email import email_is_available
from app.api.v1.dependencies import (
    RateLimiterDependency,
    SessionDependency,
    SettingsDependency,
    staff,
)
from app.core.districts import District
from app.core.errors import AppError
from app.core.rate_limit import login_client_ip
from app.core.staff_access import Capability, StaffDepartment, holds
from app.models.driver import DriverProfile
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
    CompanyRecordRead,
    OrganizationMembershipRead,
)
from app.schemas.users import (
    AdminUserDetailRead,
    AdminUserRead,
    TemporaryPasswordSet,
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
from app.services.driver_applications import evidence_review_closed, list_driver_applications
from app.services.driver_onboarding import (
    application_person_payee_view,
)
from app.services.organizations import (
    CompanySort,
    get_company_profile,
    list_advertiser_organizations,
    list_organization_members,
)
from app.services.users import (
    AUTOMATIC_ACCOUNT_IDS,
    can_set_temporary_password,
    create_user,
    get_user_by_id,
    list_users,
    set_temporary_password,
    staff_change_permissions,
    update_user,
)
from app.services.vehicle_onboarding import (
    VehicleStageView,
    application_vehicle_view,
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


def _progress_only[Stage: (AdminPersonPayeeStageRead, AdminVehicleStageRead)](
    stage: Stage,
) -> Stage:
    """What staff may see of a part while its evidence is closed to them (D229)."""
    return type(stage)(
        **stage.model_dump(
            include={"status", "created_at", "vehicle_id", "plate_number", "make", "model"}
        )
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
    login: Annotated[
        Literal["none", "invited", "expired", "active", "suspended", "disabled", "needs_invite"]
        | None,
        Query(),
    ] = None,
    sort: Annotated[CompanySort, Query()] = "name",
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AdminOrganizationListResponse:
    """`q` finds a company by its name or a contact's name or address (the
    contacts on its profile and its logins). `login` filters by the row's
    `login.company_status` or `needs_invite` (the menu's "needs an invite"
    count). `sort`: name A to Z, newest first, or most running campaigns
    first."""
    del current_user
    organizations, total = await list_advertiser_organizations(
        session, q=q, limit=limit, offset=offset, login=login, sort=sort
    )
    from app.services.billing.invoices import outstanding_invoice_totals
    from app.services.company_reads import company_logins
    from app.services.list_counts import organization_list_counts

    identities = [org.id for org in organizations]
    counts = await organization_list_counts(session, identities)
    outstanding = await outstanding_invoice_totals(session, identities)
    logins = await company_logins(session, identities)
    return AdminOrganizationListResponse(
        items=[
            AdminOrganizationListItemRead.model_validate(
                {
                    **AdvertiserOrganizationRead.model_validate(org).model_dump(),
                    **counts[org.id],
                    "login": logins[org.id],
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
    "/advertiser-organizations/{organization_id}",
    response_model=CompanyRecordRead,
    summary="Read an advertiser company's record",
)
async def admin_advertiser_organization_record(
    organization_id: UUID,
    _user: Annotated[User, staff(Capability.STAFF_READ)],
    session: SessionDependency,
) -> CompanyRecordRead:
    from app.services.company_reads import company_record

    return CompanyRecordRead.model_validate(await company_record(session, organization_id))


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
    """Staff logins are listed, and counted, only for a caller who manages staff
    (REQ-358 A8): a staff member's page is Super Admin's alone."""
    users, total = await list_users(
        session,
        limit=limit,
        offset=offset,
        role=role,
        user_status=status,
        q=q,
        department=department,
        include_staff=holds(current_user.staff_departments, Capability.STAFF_MANAGE),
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
        can_set_temporary_password=can_set_temporary_password(user, actor_user_id=current_user.id),
    )


@router.post(
    "/users/{user_id}/temporary-password",
    response_model=AdminUserRead,
    summary="Set a temporary password on a staff login",
)
async def admin_set_temporary_password(
    user_id: UUID,
    payload: TemporaryPasswordSet,
    current_user: Annotated[User, staff(Capability.STAFF_MANAGE)],
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    rate_limiter: RateLimiterDependency,
) -> AdminUserRead:
    user = await set_temporary_password(
        session,
        user_id,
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
        action="admin.user.temporary_password_set",
        entity_type="user",
        entity_id=str(user.id),
        metadata={"sessions_revoked": True},
    )
    await session.commit()
    return AdminUserRead.model_validate(user)


async def _application_response(
    session: AsyncSession, application: DriverApplication
) -> DriverApplicationAdminRead:
    """An application with its two parts, and the areas its driver profile holds."""
    person_payee = _admin_person_payee_response(
        await application_person_payee_view(session, application=application)
    )
    vehicle = _admin_vehicle_response(
        await application_vehicle_view(session, application=application)
    )
    if await evidence_review_closed(session, application.driver_profile_id):
        person_payee, vehicle = _progress_only(person_payee), _progress_only(vehicle)
    profile = await session.get(DriverProfile, application.driver_profile_id)
    return DriverApplicationAdminRead.model_validate(application).model_copy(
        update={
            "person_payee": person_payee,
            "vehicle": vehicle,
            "usual_areas": [District(area) for area in profile.usual_areas] if profile else [],
        }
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
        admin_user_id=current_user.id,
        limit=limit,
        offset=offset,
        q=q,
        history=history,
        user_id=user_id,
        driver_profile_id=driver_profile_id,
    )
    items = [await _application_response(session, application) for application in applications]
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
    return await _application_response(session, application)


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
