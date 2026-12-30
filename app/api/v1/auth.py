from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.adapters.banks import BankAdapter
from app.adapters.crypto import EnvelopeCryptoProvider
from app.api.v1.dependencies import (
    BankAdapterDependency,
    CompanyRegistrationRateLimiterDependency,
    CurrentUserDependency,
    RateLimiterDependency,
    RegistrationRateLimiterDependency,
    SessionDependency,
    SettingsDependency,
    StorageDependency,
    is_native_client,
    oauth2_scheme,
)
from app.core.config import Settings
from app.core.errors import AppError
from app.core.outbox_enqueue import enqueue_outbox_jobs
from app.core.rate_limit import (
    RegistrationRateLimiter,
    login_client_ip,
    registration_client_ip,
)
from app.models.company_registration import CompanyRegistrationKind
from app.schemas.auth import (
    ChangePasswordRequest,
    LoginRequest,
    LoginResponse,
    LoginUser,
    PasswordResetComplete,
    PasswordResetRequest,
    PasswordResetResponse,
)
from app.schemas.banks import (
    AccountNameCheckCreate,
    AccountNameCheckRead,
    BankAccountNumber,
    BankRead,
)
from app.schemas.driver_applications import (
    DriverAccountSetupComplete,
    DriverApplicationCreate,
    DriverApplicationSubmitResponse,
    DriverOnboardingAccessRequest,
    DriverPublicCommandResponse,
)
from app.schemas.driver_onboarding import (
    ApplicantFileUploadConfirm,
    ApplicantFileUploadCreate,
    ApplicantFileUploadRead,
    ApplicantStoredFileRead,
    ApplicantVehicleListRead,
    ApplicantVehicleOption,
    ApplicantVehicleSubmissionCreate,
    ApplicationContinuationRead,
    PersonPayeeStageRead,
    PersonPayeeSubmissionCreate,
    VehicleStageRead,
)
from app.schemas.fleets import FleetNameRead
from app.schemas.organizations import CompanyRegistrationCreate
from app.services.account_recovery import (
    PASSWORD_RESET_RESPONSE,
    complete_password_reset,
    request_password_reset,
)
from app.services.advertiser_invites import complete_login_invite
from app.services.audit import create_audit_event
from app.services.auth import (
    AuthCommandError,
    IssuedSession,
    change_user_password,
    issue_session,
    login_with_password,
    refresh_user_session,
    revoke_user_sessions,
)
from app.services.bank_capture import check_account_name
from app.services.company_registrations import (
    REGISTRATION_RESPONSE,
    complete_company_registration,
    request_company_registration,
)
from app.services.driver_account_setup import complete_driver_account_setup
from app.services.driver_applications import (
    PUBLIC_APPLICATION_MESSAGE,
    application_from_access_token,
    continue_driver_application,
    issue_driver_application_access,
    leave_fleet_before_details,
    renew_driver_application_access,
    submit_driver_application,
)
from app.services.driver_onboarding import (
    submit_application_person_payee,
)
from app.services.fleets import fleet_for_joining
from app.services.stored_files import (
    confirm_application_driver_upload,
    create_application_driver_upload_intent,
    get_application_driver_file,
)
from app.services.vehicle_onboarding import (
    VehicleStageView,
    applicant_vehicles,
    submit_application_vehicle,
)

router = APIRouter(prefix="/auth", tags=["Auth"])


@router.post("/driver-onboarding/continue", response_model=ApplicationContinuationRead)
async def continue_application(
    payload: ApplicantFileUploadConfirm,
    session: SessionDependency,
    settings: SettingsDependency,
) -> ApplicationContinuationRead:
    result = await continue_driver_application(
        session, token=payload.application_access_token.get_secret_value(), settings=settings
    )
    return ApplicationContinuationRead(**result)


@router.get(
    "/fleets/{join_code}", response_model=FleetNameRead, summary="Read a joining link's fleet"
)
async def read_joining_link(join_code: str, session: SessionDependency) -> FleetNameRead:
    return FleetNameRead(name=(await fleet_for_joining(session, join_code)).name)


@router.post(
    "/driver-onboarding/leave-fleet",
    response_model=ApplicationContinuationRead,
    summary="Say you don't drive for this fleet",
)
async def leave_fleet(
    payload: ApplicantFileUploadConfirm,
    session: SessionDependency,
    settings: SettingsDependency,
) -> ApplicationContinuationRead:
    token = payload.application_access_token.get_secret_value()
    await leave_fleet_before_details(session, token=token, settings=settings)
    result = await continue_driver_application(session, token=token, settings=settings)
    await session.commit()
    return ApplicationContinuationRead(**result)


@router.get("/driver-onboarding/banks", response_model=list[BankRead])
async def onboarding_banks(adapter: BankAdapterDependency) -> list[BankRead]:
    return [BankRead(code=bank.code, name=bank.name) for bank in await adapter.banks()]


@router.post("/driver-onboarding/account-name", response_model=AccountNameCheckRead)
async def onboarding_account_name(
    payload: AccountNameCheckCreate,
    session: SessionDependency,
    settings: SettingsDependency,
    adapter: BankAdapterDependency,
    limiter: RegistrationRateLimiterDependency,
    request: Request,
) -> AccountNameCheckRead:
    application = await application_from_access_token(
        session,
        token=payload.application_access_token.get_secret_value(),
        settings=settings,
        lock=False,
    )
    return await limited_account_name_check(
        payload,
        user_id=application.user_id,
        limit_key=f"bank-check:{application.id}",
        settings=settings,
        adapter=adapter,
        limiter=limiter,
        request=request,
    )


async def limited_account_name_check(
    payload: BankAccountNumber,
    *,
    user_id: UUID,
    limit_key: str,
    settings: Settings,
    adapter: BankAdapter,
    limiter: RegistrationRateLimiter,
    request: Request,
) -> AccountNameCheckRead:
    # Capability and local limiter failures never grant manual fallback.
    decision = await limiter.reserve(registration_client_ip(request, settings), limit_key)
    if not decision.storage_available or not decision.allowed:
        raise AppError(
            "BANK_CHECK_LIMITED",
            "Try checking your account again in a few minutes",
            status_code=429 if decision.storage_available else 503,
            headers={"Retry-After": str(max(decision.retry_after_seconds, 1))},
        )
    return await check_account_name(
        user_id=user_id,
        bank_code=payload.bank_code.get_secret_value(),
        account_number=payload.account_number.get_secret_value(),
        adapter=adapter,
        settings=settings,
    )


def _onboarding_crypto(settings: Settings) -> EnvelopeCryptoProvider:
    return EnvelopeCryptoProvider(
        keys=settings.payout_crypto_keys,
        active_key_version=settings.payout_crypto_key_version,
    )


def _person_payee_response(view) -> PersonPayeeStageRead:
    submission = view.submission
    decision = view.decision
    if submission is None:
        return PersonPayeeStageRead(status="not_submitted")
    return PersonPayeeStageRead(
        status=submission.status,
        submission_id=submission.id,
        version=submission.version,
        agreement_version=submission.agreement_version,
        agreement_accepted_at=submission.agreement_accepted_at,
        masked_nin=f"*******{submission.nin_last_four}" if submission.purged_at is None else None,
        purged_at=submission.purged_at,
        bank_account_verified=view.bank_account_verified,
        reason_code=decision.reason_code if decision else None,
        created_at=submission.created_at,
        decided_at=decision.created_at if decision else None,
    )


def _vehicle_stage_response(view: VehicleStageView) -> VehicleStageRead:
    vehicle = view.vehicle
    submission = view.submission
    decision = view.decision
    if vehicle is None or submission is None:
        return VehicleStageRead()
    return VehicleStageRead(
        status=submission.status,
        purged_at=submission.purged_at,
        vehicle_id=vehicle.id,
        submission_id=submission.id,
        version=submission.version,
        plate_number=submission.plate_number_snapshot,
        plate_country_code=submission.plate_country_code_snapshot,
        vehicle_type=submission.vehicle_type_snapshot,
        make=submission.make_snapshot,
        model=submission.model_snapshot,
        year=submission.year_snapshot,
        color=submission.color_snapshot,
        valid_until=decision.valid_until if decision else None,
        reason_code=decision.reason_code if decision else None,
        created_at=submission.created_at,
        decided_at=decision.created_at if decision else None,
    )


async def reserve_registration(
    *,
    session: SessionDependency,
    limiter: RegistrationRateLimiter,
    request: Request,
    settings: Settings,
    email: str,
    audit_action: str,
    refusal: str,
) -> None:
    """Count one public sign-up attempt, refusing when over a limit or the limiter is down."""
    decision = await limiter.reserve(registration_client_ip(request, settings), email)
    if decision.storage_available is False:
        raise AppError(
            "RATE_LIMIT_UNAVAILABLE",
            "Application service is temporarily unavailable",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            headers={"Retry-After": str(max(decision.retry_after_seconds, 1))},
        )
    if not decision.allowed:
        if decision.newly_blocked:
            await create_audit_event(
                session,
                actor_user_id=None,
                action=audit_action,
                entity_type="authentication",
                entity_id=None,
                metadata={
                    "bucket": decision.bucket,
                    "retry_after_seconds": decision.retry_after_seconds,
                },
            )
            await session.commit()
        raise AppError(
            "RATE_LIMITED",
            refusal,
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            details={"retry_after_seconds": decision.retry_after_seconds},
            headers={"Retry-After": str(max(decision.retry_after_seconds, 1))},
        )


def login_response(issued: IssuedSession) -> LoginResponse:
    return LoginResponse(
        access_token=issued.access_token,
        expires_in=issued.expires_in,
        user=LoginUser.model_validate(issued.user, from_attributes=True),
    )


@router.post(
    "/password-reset/request",
    response_model=PasswordResetResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def password_reset_request(
    payload: PasswordResetRequest,
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
) -> PasswordResetResponse:
    await request_password_reset(
        session,
        email=payload.email,
        client_ip=login_client_ip(request, settings),
        settings=settings,
    )
    await session.commit()
    return PasswordResetResponse(message=PASSWORD_RESET_RESPONSE)


@router.post("/password-reset/complete", response_model=PasswordResetResponse)
async def password_reset_complete(
    payload: PasswordResetComplete,
    session: SessionDependency,
    settings: SettingsDependency,
) -> PasswordResetResponse:
    await complete_password_reset(
        session,
        token=payload.token,
        new_password=payload.new_password,
        settings=settings,
    )
    await session.commit()
    return PasswordResetResponse(message="Password reset completed. Sign in again.")


@router.post("/advertiser-invite/complete", response_model=PasswordResetResponse)
async def advertiser_invite_complete(
    payload: PasswordResetComplete,
    session: SessionDependency,
    settings: SettingsDependency,
) -> PasswordResetResponse:
    await complete_login_invite(
        session, token=payload.token, new_password=payload.new_password, settings=settings
    )
    await session.commit()
    return PasswordResetResponse(message="Your login is ready. Sign in with your new password.")


@router.post(
    "/register-advertiser",
    response_model=PasswordResetResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Register an advertiser company",
    description=(
        "Email a link to finish registering, or tell an address that has an account to sign in. "
        "The answer is the same for every email address, and no user or company exists until the "
        "link is used."
    ),
)
async def register_advertiser(
    payload: CompanyRegistrationCreate,
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    limiter: CompanyRegistrationRateLimiterDependency,
    background: BackgroundTasks,
) -> PasswordResetResponse:
    return await _register_company(
        CompanyRegistrationKind.ADVERTISER, payload, session, settings, request, limiter, background
    )


@router.post(
    "/register-fleet",
    response_model=PasswordResetResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Register a fleet",
    description=(
        "Email a link to finish registering, or tell an address that has an account to sign in. "
        "The answer is the same for every email address, and no user or fleet exists until the "
        "link is used."
    ),
)
async def register_fleet(
    payload: CompanyRegistrationCreate,
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    limiter: CompanyRegistrationRateLimiterDependency,
    background: BackgroundTasks,
) -> PasswordResetResponse:
    return await _register_company(
        CompanyRegistrationKind.FLEET, payload, session, settings, request, limiter, background
    )


async def _register_company(
    kind: CompanyRegistrationKind,
    payload: CompanyRegistrationCreate,
    session: AsyncSession,
    settings: Settings,
    request: Request,
    limiter: RegistrationRateLimiter,
    background: BackgroundTasks,
) -> PasswordResetResponse:
    await reserve_registration(
        session=session,
        limiter=limiter,
        request=request,
        settings=settings,
        email=payload.email,
        audit_action="company.registration.rate_limited",
        refusal="Too many registrations",
    )
    await request_company_registration(session, kind=kind, payload=payload, settings=settings)
    # Every address leaves a queue hint, a dead one when nothing was kept. Sent after
    # the answer, so a slow queue cannot show which emails are known.
    hints = session.info.pop("outbox_jobs", set())
    await session.commit()
    background.add_task(enqueue_outbox_jobs, settings, hints)
    return PasswordResetResponse(message=REGISTRATION_RESPONSE)


@router.post(
    "/company-registration/complete",
    response_model=LoginResponse,
    summary="Finish registering a company and sign its owner in",
)
async def company_registration_complete(
    payload: PasswordResetComplete,
    session: SessionDependency,
    settings: SettingsDependency,
) -> LoginResponse:
    user = await complete_company_registration(
        session, token=payload.token, new_password=payload.new_password, settings=settings
    )
    await session.commit()
    return login_response(issue_session(user, settings))


@router.post(
    "/login",
    response_model=LoginResponse,
    summary="Log in with email and password",
    description="Exchange local demo or application credentials for a bearer access token.",
)
async def login(
    payload: LoginRequest,
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    rate_limiter: RateLimiterDependency,
) -> LoginResponse:
    client_ip = login_client_ip(request, settings)
    decision = await rate_limiter.reserve(client_ip, payload.email)
    if decision.storage_available is False:
        raise AppError(
            "RATE_LIMIT_UNAVAILABLE",
            "Authentication service is temporarily unavailable",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            headers={"Retry-After": str(max(decision.retry_after_seconds, 1))},
        )
    if not decision.allowed:
        if decision.newly_blocked:
            await create_audit_event(
                session,
                actor_user_id=None,
                action="auth.login.rate_limited",
                entity_type="authentication",
                entity_id=None,
                metadata={
                    "bucket": decision.bucket,
                    "retry_after_seconds": decision.retry_after_seconds,
                    "ip": client_ip,
                    "email": payload.email.lower() if decision.bucket == "account" else None,
                },
            )
            await session.commit()
        raise AppError(
            "RATE_LIMITED",
            "Too many login attempts",
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            details={"retry_after_seconds": decision.retry_after_seconds},
            headers={"Retry-After": str(decision.retry_after_seconds)},
        )
    try:
        user = await login_with_password(
            session,
            email=payload.email,
            password=payload.password,
            driver_only=is_native_client(request),
        )
    except AuthCommandError as exc:
        if exc.credentials_proven:
            # D177: a right password refused by the driver app is not a guess;
            # refund it like a success so the website sign-in is not locked out.
            await rate_limiter.release_success(client_ip, payload.email)
        else:
            await rate_limiter.record_failure(client_ip, payload.email)
        # The rejection's audit event lives in this transaction; commit it before
        # the error leaves, or the evidence rolls back with the request.
        if exc.audited:
            await session.commit()
        raise exc.error from exc

    await rate_limiter.release_success(client_ip, payload.email)
    await session.commit()
    return login_response(issue_session(user, settings))


@router.post(
    "/register-driver",
    response_model=DriverApplicationSubmitResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Submit a public driver application",
    description=(
        "Submit the minimal contact fields for a pending driver application. "
        "The cohort-gated response does not create a session or grant work access."
    ),
)
async def register_driver(
    payload: DriverApplicationCreate,
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    limiter: RegistrationRateLimiterDependency,
) -> DriverApplicationSubmitResponse:
    from app.services.email_availability import APPLICATION_UNAVAILABLE, require_email

    require_email(settings, APPLICATION_UNAVAILABLE)
    await reserve_registration(
        session=session,
        limiter=limiter,
        request=request,
        settings=settings,
        email=payload.email,
        audit_action="auth.driver_registration.rate_limited",
        refusal="Too many applications",
    )
    result = await submit_driver_application(session, payload)
    if result.application is not None:
        await create_audit_event(
            session,
            actor_user_id=None,
            action="auth.driver_application.created",
            entity_type="driver_application",
            entity_id=str(result.application.id),
            metadata={"status": result.application.status, "source": "public"},
        )
    if result.access_application is not None:
        await issue_driver_application_access(
            session,
            application=result.access_application,
            settings=settings,
        )
    if result.application is not None or result.access_application is not None:
        await session.commit()
    return DriverApplicationSubmitResponse(
        message=PUBLIC_APPLICATION_MESSAGE,
        application_reference=result.reference,
    )


@router.post(
    "/driver-onboarding-access/request",
    response_model=DriverPublicCommandResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Request renewed driver-onboarding access",
)
async def request_driver_onboarding_access(
    payload: DriverOnboardingAccessRequest,
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    limiter: RegistrationRateLimiterDependency,
) -> DriverPublicCommandResponse:
    from app.services.email_availability import APPLICATION_LINK_UNAVAILABLE, require_email

    require_email(settings, APPLICATION_LINK_UNAVAILABLE)
    await reserve_registration(
        session=session,
        limiter=limiter,
        request=request,
        settings=settings,
        email=payload.email,
        audit_action="auth.driver_onboarding_access.rate_limited",
        refusal="Too many access requests",
    )
    access = await renew_driver_application_access(
        session,
        email=payload.email,
        settings=settings,
    )
    if access is not None:
        await session.commit()
    return DriverPublicCommandResponse(
        message="If a pending application exists, access instructions will be sent."
    )


@router.post(
    "/driver-account-setup/complete",
    response_model=DriverPublicCommandResponse,
    summary="Complete approved driver account setup",
)
async def complete_driver_setup(
    payload: DriverAccountSetupComplete,
    session: SessionDependency,
    settings: SettingsDependency,
) -> DriverPublicCommandResponse:
    await complete_driver_account_setup(
        session,
        token=payload.token,
        new_password=payload.new_password,
        settings=settings,
    )
    await session.commit()
    return DriverPublicCommandResponse(message="Driver account setup completed. Sign in.")


@router.post(
    "/driver-onboarding/files/uploads",
    response_model=ApplicantFileUploadRead,
    status_code=status.HTTP_201_CREATED,
)
async def create_driver_onboarding_upload(
    payload: ApplicantFileUploadCreate,
    session: SessionDependency,
    settings: SettingsDependency,
    storage: StorageDependency,
) -> ApplicantFileUploadRead:
    application = await application_from_access_token(
        session,
        token=payload.application_access_token.get_secret_value(),
        settings=settings,
        lock=True,
    )
    intent, post = await create_application_driver_upload_intent(
        session,
        actor_user_id=application.user_id,
        payload=payload.upload,
        storage=storage,
        settings=settings,
    )
    await session.commit()
    return ApplicantFileUploadRead(
        upload_id=intent.id,
        expires_at=intent.expires_at,
        upload={"url": post.url, "fields": post.fields},
    )


@router.post(
    "/driver-onboarding/files/uploads/{upload_id}/confirm",
    response_model=ApplicantStoredFileRead,
    status_code=status.HTTP_201_CREATED,
)
async def confirm_driver_onboarding_upload(
    upload_id: UUID,
    payload: ApplicantFileUploadConfirm,
    session: SessionDependency,
    settings: SettingsDependency,
    storage: StorageDependency,
) -> ApplicantStoredFileRead:
    application = await application_from_access_token(
        session,
        token=payload.application_access_token.get_secret_value(),
        settings=settings,
        lock=True,
    )
    stored_file = await confirm_application_driver_upload(
        session,
        actor_user_id=application.user_id,
        upload_id=upload_id,
        storage=storage,
        settings=settings,
    )
    await session.commit()
    return ApplicantStoredFileRead(id=stored_file.id, scan_status=stored_file.scan_status)


@router.post(
    "/driver-onboarding/files/{file_id}/status",
    response_model=ApplicantStoredFileRead,
)
async def get_driver_onboarding_file_status(
    file_id: UUID,
    payload: ApplicantFileUploadConfirm,
    session: SessionDependency,
    settings: SettingsDependency,
) -> ApplicantStoredFileRead:
    application = await application_from_access_token(
        session,
        token=payload.application_access_token.get_secret_value(),
        settings=settings,
        lock=False,
    )
    stored_file = await get_application_driver_file(
        session,
        actor_user_id=application.user_id,
        file_id=file_id,
    )
    return ApplicantStoredFileRead(id=stored_file.id, scan_status=stored_file.scan_status)


@router.post(
    "/driver-onboarding/person-payee",
    response_model=PersonPayeeStageRead,
    status_code=status.HTTP_201_CREATED,
)
async def submit_driver_onboarding_person_payee(
    payload: PersonPayeeSubmissionCreate,
    session: SessionDependency,
    settings: SettingsDependency,
) -> PersonPayeeStageRead:
    try:
        view = await submit_application_person_payee(
            session,
            payload=payload,
            crypto=_onboarding_crypto(settings),
            settings=settings,
        )
    except AppError as exc:
        # Comparing with what was sent decrypts only after capability authorization.
        # Preserve its redacted read audit even when the compared payload is refused.
        if exc.code in {
            "PERSON_PAYEE_RETRY_CONFLICT",
            "KYC_RETRY_CONFLICT",
            "PERSON_PAYEE_NIN_REQUIRED",
            "PERSON_PAYEE_BANK_DETAILS_REQUIRED",
        }:
            await session.commit()
        raise
    await session.commit()
    # The link may carry only a photo: it never reads back what was sent before (D243).
    return _person_payee_response(view).model_copy(
        update=dict.fromkeys(("masked_nin", "agreement_version", "agreement_accepted_at"))
    )


@router.post(
    "/driver-onboarding/vehicle",
    response_model=VehicleStageRead,
    status_code=status.HTTP_201_CREATED,
)
async def submit_driver_onboarding_vehicle(
    payload: ApplicantVehicleSubmissionCreate,
    session: SessionDependency,
    settings: SettingsDependency,
) -> VehicleStageRead:
    view = await submit_application_vehicle(session, payload=payload, settings=settings)
    await session.commit()
    return _vehicle_stage_response(view)


@router.post(
    "/driver-onboarding/vehicles",
    response_model=ApplicantVehicleListRead,
    summary="List the applicant's own cars by plate",
)
async def list_driver_onboarding_vehicles(
    payload: ApplicantFileUploadConfirm,
    session: SessionDependency,
    settings: SettingsDependency,
) -> ApplicantVehicleListRead:
    rows = await applicant_vehicles(
        session, token=payload.application_access_token.get_secret_value(), settings=settings
    )
    return ApplicantVehicleListRead(
        items=[
            ApplicantVehicleOption(
                vehicle_id=vehicle.id,
                plate_number=vehicle.plate_number,
                status=submission.status if submission is not None else "not_submitted",
            )
            for vehicle, submission in rows
        ]
    )


@router.post(
    "/change-password",
    response_model=LoginResponse,
    summary="Change the current user's password",
)
async def change_password(
    payload: ChangePasswordRequest,
    current_user: CurrentUserDependency,
    session: SessionDependency,
    settings: SettingsDependency,
    request: Request,
    rate_limiter: RateLimiterDependency,
) -> LoginResponse:
    # A stolen session cookie must not be convertible into the account password
    # by brute force: current-password guesses share the login failure buckets.
    client_ip = login_client_ip(request, settings)
    decision = await rate_limiter.reserve(client_ip, current_user.email)
    if decision.storage_available is False:
        raise AppError(
            "RATE_LIMIT_UNAVAILABLE",
            "Authentication service is temporarily unavailable",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            headers={"Retry-After": str(max(decision.retry_after_seconds, 1))},
        )
    if not decision.allowed:
        if decision.newly_blocked:
            await create_audit_event(
                session,
                actor_user_id=current_user.id,
                action="auth.password.change_rate_limited",
                entity_type="user",
                entity_id=str(current_user.id),
                metadata={
                    "bucket": decision.bucket,
                    "retry_after_seconds": decision.retry_after_seconds,
                    "ip": client_ip,
                },
            )
            await session.commit()
        raise AppError(
            "RATE_LIMITED",
            "Too many password change attempts",
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            details={"retry_after_seconds": decision.retry_after_seconds},
            headers={"Retry-After": str(decision.retry_after_seconds)},
        )
    try:
        user = await change_user_password(
            session,
            user_id=current_user.id,
            # get_current_user already proved this equals the bearer's `sv`
            # claim, so it is the version the caller is authorised to replace.
            expected_session_version=current_user.session_version,
            current_password=payload.current_password,
            new_password=payload.new_password,
            settings=settings,
            client_ip=client_ip,
        )
    except AuthCommandError as exc:
        # Only a failed current-password guess may consume the shared login
        # buckets; every other rejection refunds the reservation.
        if exc.error.code != "CURRENT_PASSWORD_INCORRECT":
            await rate_limiter.release_success(client_ip, current_user.email)
        else:
            await rate_limiter.record_failure(client_ip, current_user.email)
        if exc.audited:
            await session.commit()
        raise exc.error from exc

    await rate_limiter.release_success(client_ip, current_user.email)
    await session.commit()
    return login_response(issue_session(user, settings))


@router.post(
    "/refresh",
    response_model=LoginResponse,
    summary="Refresh an active session",
)
async def refresh_session(
    current_user: CurrentUserDependency,
    session: SessionDependency,
    token: Annotated[str, Depends(oauth2_scheme)],
    settings: SettingsDependency,
) -> LoginResponse:
    try:
        issued = await refresh_user_session(
            session,
            user=current_user,
            token=token,
            settings=settings,
        )
    except AuthCommandError as exc:
        # Refresh has no audited rejection: both refusals are decided before any
        # event is written, so there is nothing to commit before returning.
        raise exc.error from exc

    await session.commit()
    return login_response(issued)


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    include_in_schema=False,
)
async def logout_session(
    current_user: CurrentUserDependency,
    session: SessionDependency,
    token: Annotated[str, Depends(oauth2_scheme)],
    settings: SettingsDependency,
) -> Response:
    """Revoke the current global session authority for the private BFF."""
    try:
        await revoke_user_sessions(
            session,
            user=current_user,
            token=token,
            settings=settings,
        )
    except AuthCommandError as exc:
        raise exc.error from exc
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
