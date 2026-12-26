import hashlib
import json
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import and_, false, func, or_, select, true, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette import status

from app.core.errors import AppError
from app.core.outbox_enqueue import pending_job
from app.core.staff_access import StaffDepartment
from app.models.assignment_activity import (
    AssignmentActivityFlag,
)
from app.models.billing import BudgetCampaignTransition
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment
from app.models.contact import PasswordResetToken
from app.models.driver import DriverProfile
from app.models.driver_application import DriverAccountSetupToken, DriverApplicationAccessToken
from app.models.notification import (
    Notification,
    NotificationChannel,
    NotificationStatus,
    NotificationType,
)
from app.models.organization import (
    AdvertiserOrganization,
    AdvertiserOrganizationNotificationPreference,
    MembershipStatus,
    OrganizationMembership,
    OrganizationStatus,
)
from app.models.trip import TripSession
from app.models.trip_analytics import FraudFlag
from app.models.user import User, UserRole, UserStatus

_JOB_NOTICE_TYPES = {NotificationType.JOB_STOPPED, NotificationType.JOBS_NOT_CARRIED_ON}
_CAMPAIGN_NOTICE_TYPES = {
    NotificationType.ASSIGNMENT_OFFERED,
    NotificationType.ASSIGNMENT_ACCEPTED,
    NotificationType.DESIGN_CHANGING,
    NotificationType.JOB_END_CHANGED,
    NotificationType.JOB_CAMPAIGN_CANCELLED,
    *_JOB_NOTICE_TYPES,
    NotificationType.DRIVER_PAY_LIMIT_LOW,
    NotificationType.CAMPAIGN_APPROVED,
    NotificationType.CAMPAIGN_REJECTED,
    NotificationType.CREATIVE_APPROVED,
    NotificationType.CREATIVE_REJECTED,
    NotificationType.QUOTATION_READY,
    NotificationType.DESIGN_PRICE_READY,
    NotificationType.DESIGN_PRINTING,
    NotificationType.DESIGN_REQUEST_CLOSED,
    NotificationType.REPORT_READY,
    NotificationType.FUNDING_CONFIRMED,
    NotificationType.INVOICE_CHARGE_ADDED,
    NotificationType.INVOICE_CHARGE_REDUCED,
    NotificationType.PAYMENT_NOT_RECEIVED,
    NotificationType.REFUND_SENT,
    NotificationType.BUDGET_ALERT,
    NotificationType.BUDGET_URGENT_ALERT,
    NotificationType.CAMPAIGN_BUDGET_PAUSED,
    NotificationType.CAMPAIGN_BUDGET_RESUMED,
    NotificationType.CAMPAIGN_CANCELLED,
    NotificationType.PAYOUT_RELEASED,
    NotificationType.FRAUD_HOLD_RAISED,
    NotificationType.FRAUD_REVIEW_RESOLVED,
    NotificationType.FRAUD_DISPUTE_REPLIED,
    NotificationType.ASSIGNMENT_INACTIVE,
}


async def _notification_reference_scope(
    session: AsyncSession, payload: dict[str, Any]
) -> tuple[set[UUID], set[UUID]] | None:
    campaigns: set[UUID] = set()
    assignments: set[UUID] = set()
    models = {
        "campaign_id": Campaign,
        "assignment_id": CampaignAssignment,
        "trip_session_id": TripSession,
        "activity_flag_id": AssignmentActivityFlag,
        "fraud_flag_id": FraudFlag,
    }
    for key, model in models.items():
        if key not in payload:
            continue
        try:
            identity = UUID(str(payload[key]))
        except ValueError:
            return None
        row = await session.get(model, identity)
        if row is None:
            return None
        if isinstance(row, FraudFlag):
            row = await session.get(TripSession, row.trip_session_id)
            if row is None:
                return None
        campaigns.add(row.id if isinstance(row, Campaign) else row.campaign_id)
        if not isinstance(row, Campaign):
            assignments.add(row.id if isinstance(row, CampaignAssignment) else row.assignment_id)
    if len(campaigns) != 1 or len(assignments) > 1:
        return None
    return campaigns, assignments


async def notification_campaign_context(
    session: AsyncSession, *, notice: Notification, user: User
) -> tuple[str, str] | None:
    """Project authorized display context without changing immutable outbox facts."""
    if (
        notice.type_key not in _CAMPAIGN_NOTICE_TYPES
        or notice.recipient_user_id != user.id
        or user.status != UserStatus.ACTIVE
    ):
        return None
    scope = await _notification_reference_scope(session, notice.payload)
    if scope is None:
        return None
    campaign_ids, assignment_ids = scope
    campaign_id = next(iter(campaign_ids))
    campaign = await session.get(Campaign, campaign_id)
    if campaign is None:
        return None
    if user.role == UserRole.ADMIN:
        tab = "?tab=cars&jobs=all" if notice.type_key in _JOB_NOTICE_TYPES else ""
        if notice.type_key == NotificationType.DRIVER_PAY_LIMIT_LOW:
            tab = "?tab=money"
        return campaign.name, f"/admin/campaigns/{campaign.id}{tab}"
    if user.role == UserRole.ADVERTISER:
        from app.services.campaigns import get_advertiser_campaign

        try:
            campaign = await get_advertiser_campaign(
                session, user_id=user.id, campaign_id=campaign_id
            )
        except AppError:
            return None
        suffix = "/report" if notice.type_key == NotificationType.REPORT_READY else ""
        return campaign.name, f"/advertiser/campaigns/{campaign.id}{suffix}"
    assignment = await session.scalar(
        select(CampaignAssignment)
        .join(DriverProfile, CampaignAssignment.driver_profile_id == DriverProfile.id)
        .where(
            DriverProfile.user_id == user.id,
            CampaignAssignment.campaign_id == campaign_id,
            *([CampaignAssignment.id.in_(assignment_ids)] if assignment_ids else []),
        )
        .order_by(CampaignAssignment.offered_at.desc(), CampaignAssignment.id.desc())
        .limit(1)
    )
    if assignment is None:
        return None
    return campaign.name, f"/driver/assignments?assignment_id={assignment.id}"


def _canonical_payload(payload: dict[str, Any]) -> dict[str, Any]:
    try:
        return json.loads(json.dumps(payload, sort_keys=True, separators=(",", ":")))
    except (TypeError, ValueError) as exc:
        raise AppError(
            "INVALID_NOTIFICATION_PAYLOAD",
            "Notification payload must be JSON-compatible",
            status_code=status.HTTP_400_BAD_REQUEST,
        ) from exc


def notification_dedupe_fingerprint(
    *,
    recipient_user_id: UUID | None,
    type_key: NotificationType,
    template_version: str,
    channel: NotificationChannel,
    payload: dict[str, Any],
) -> str:
    document = {
        "recipient_user_id": str(recipient_user_id) if recipient_user_id else None,
        "type_key": type_key.value,
        "template_version": template_version,
        "channel": channel.value,
        "payload": _canonical_payload(payload),
    }
    return hashlib.sha256(
        json.dumps(document, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _dedupe_conflict() -> AppError:
    return AppError(
        "NOTIFICATION_DEDUPE_CONFLICT",
        "The notification retry does not match the original delivery",
        status_code=status.HTTP_409_CONFLICT,
    )


def _not_found() -> AppError:
    return AppError(
        "NOTIFICATION_NOT_FOUND",
        "Notification was not found",
        status_code=status.HTTP_404_NOT_FOUND,
    )


async def create_notification(
    session: AsyncSession,
    *,
    recipient_user_id: UUID | None,
    type_key: NotificationType,
    payload: dict[str, Any],
    dedupe_key: str | None,
    channel: NotificationChannel = NotificationChannel.IN_APP,
    template_version: str = "v1",
    staff_department: str | None = None,
) -> Notification:
    """Persist one logical recipient/channel delivery in the caller's transaction.

    Only a company registration's email has no recipient user (REQ-406).

    `staff_department` marks a staff notice with the department it belongs to
    (or ALL_STAFF); it is rechecked whenever the notice is listed, counted or
    marked read (REQ-346).
    """
    channel = NotificationChannel(channel)
    canonical_payload = _canonical_payload(payload)
    fingerprint = notification_dedupe_fingerprint(
        recipient_user_id=recipient_user_id,
        type_key=type_key,
        template_version=template_version,
        channel=channel,
        payload=canonical_payload,
    )
    existing = None
    if dedupe_key is not None:
        existing = await session.scalar(
            select(Notification).where(
                Notification.recipient_user_id == recipient_user_id,
                Notification.channel == channel.value,
                Notification.dedupe_key == dedupe_key,
            )
        )
    if existing is not None:
        if existing.dedupe_fingerprint != fingerprint:
            raise _dedupe_conflict()
        return existing

    is_in_app = channel is NotificationChannel.IN_APP
    notice = Notification(
        recipient_user_id=recipient_user_id,
        type_key=type_key.value,
        template_version=template_version,
        channel=channel.value,
        status=(NotificationStatus.SENT if is_in_app else NotificationStatus.PENDING).value,
        payload=canonical_payload,
        dedupe_key=dedupe_key,
        dedupe_fingerprint=fingerprint,
        sent_at=datetime.now(UTC) if is_in_app else None,
        staff_department=staff_department,
    )
    try:
        async with session.begin_nested():
            session.add(notice)
            await session.flush()
    except IntegrityError:
        if dedupe_key is None:
            raise
        existing = await session.scalar(
            select(Notification).where(
                Notification.recipient_user_id == recipient_user_id,
                Notification.channel == channel.value,
                Notification.dedupe_key == dedupe_key,
            )
        )
        if existing is None:
            raise
        if existing.dedupe_fingerprint != fingerprint:
            raise _dedupe_conflict() from None
        return existing
    if not is_in_app:
        pending_job(session, "deliver_email", notice.id)
    return notice


async def create_advertiser_email_notification(
    session: AsyncSession,
    *,
    advertiser_organization_id: UUID,
    recipient_user_id: UUID,
    type_key: NotificationType,
    payload: dict[str, Any],
    dedupe_key: str,
    template_version: str = "v1",
) -> Notification | None:
    """Create an email row only for an active member while the org preference permits it."""
    member = await session.scalar(
        select(OrganizationMembership.id)
        .join(User, User.id == OrganizationMembership.user_id)
        .join(
            AdvertiserOrganization,
            AdvertiserOrganization.id == OrganizationMembership.organization_id,
        )
        .where(
            OrganizationMembership.organization_id == advertiser_organization_id,
            OrganizationMembership.user_id == recipient_user_id,
            OrganizationMembership.status == MembershipStatus.ACTIVE.value,
            AdvertiserOrganization.status == OrganizationStatus.ACTIVE.value,
            User.role == UserRole.ADVERTISER.value,
            User.status == UserStatus.ACTIVE.value,
        )
    )
    if member is None:
        raise AppError(
            "INVALID_EMAIL_RECIPIENT",
            "Email recipient is not an active member of this advertiser organization",
            status_code=status.HTTP_409_CONFLICT,
        )
    enabled = await session.scalar(
        select(AdvertiserOrganizationNotificationPreference.transactional_email_enabled).where(
            AdvertiserOrganizationNotificationPreference.advertiser_organization_id
            == advertiser_organization_id
        )
    )
    if enabled is False:
        return None
    bounded_payload = dict(payload)
    bounded_payload["advertiser_organization_id"] = str(advertiser_organization_id)
    return await create_notification(
        session,
        recipient_user_id=recipient_user_id,
        type_key=type_key,
        payload=bounded_payload,
        dedupe_key=dedupe_key,
        channel=NotificationChannel.TRANSACTIONAL_EMAIL,
        template_version=template_version,
    )


async def _recipient_for_flag(session: AsyncSession, flag: FraudFlag) -> UUID:
    user_id = await session.scalar(
        select(DriverProfile.user_id).where(DriverProfile.id == flag.driver_profile_id)
    )
    if user_id is None:
        raise RuntimeError("fraud flag driver profile is missing")
    return user_id


async def _create_notice(
    session: AsyncSession,
    *,
    recipient_user_id: UUID,
    type_key: NotificationType,
    payload: dict[str, str],
    dedupe_key: str,
) -> Notification:
    return await create_notification(
        session,
        recipient_user_id=recipient_user_id,
        type_key=type_key,
        payload=payload,
        dedupe_key=dedupe_key,
    )


async def create_advertiser_business_notifications(
    session: AsyncSession,
    *,
    advertiser_organization_id: UUID,
    type_key: NotificationType,
    event_key: str,
    payload: dict[str, Any],
) -> list[Notification]:
    """Create in-app plus preference-governed email rows from one authoritative event key."""
    recipients = list(
        await session.scalars(
            select(User)
            .join(OrganizationMembership, OrganizationMembership.user_id == User.id)
            .join(
                AdvertiserOrganization,
                AdvertiserOrganization.id == OrganizationMembership.organization_id,
            )
            .where(
                OrganizationMembership.organization_id == advertiser_organization_id,
                OrganizationMembership.status == MembershipStatus.ACTIVE.value,
                AdvertiserOrganization.status == OrganizationStatus.ACTIVE.value,
                User.role == UserRole.ADVERTISER.value,
                User.status == UserStatus.ACTIVE.value,
            )
            .order_by(User.id)
        )
    )
    notices: list[Notification] = []
    for recipient in recipients:
        notices.append(
            await create_notification(
                session,
                recipient_user_id=recipient.id,
                type_key=type_key,
                payload=payload,
                dedupe_key=f"{event_key}:in_app",
            )
        )
        email = await create_advertiser_email_notification(
            session,
            advertiser_organization_id=advertiser_organization_id,
            recipient_user_id=recipient.id,
            type_key=type_key,
            payload=payload,
            dedupe_key=f"{event_key}:transactional_email",
        )
        if email is not None:
            notices.append(email)
    return notices


async def create_driver_business_notification(
    session: AsyncSession,
    *,
    driver_profile_id: UUID,
    type_key: NotificationType,
    event_key: str,
    payload: dict[str, Any],
    manual_contact_purpose: str | None = None,
) -> Notification:
    recipient_user_id = await session.scalar(
        select(DriverProfile.user_id).where(DriverProfile.id == driver_profile_id)
    )
    if recipient_user_id is None:
        raise RuntimeError("driver business notification has no driver profile")
    notice = await create_notification(
        session,
        recipient_user_id=recipient_user_id,
        type_key=type_key,
        payload=payload,
        dedupe_key=f"{event_key}:in_app",
    )
    if manual_contact_purpose is not None:
        from app.services.contacts import create_manual_driver_contact_task

        await create_manual_driver_contact_task(
            session,
            driver_profile_id=driver_profile_id,
            event_key=event_key,
            purpose=manual_contact_purpose,
        )
    if type_key == NotificationType.ASSIGNMENT_OFFERED:
        await create_notification(
            session,
            recipient_user_id=recipient_user_id,
            type_key=type_key,
            payload=payload,
            dedupe_key=f"{event_key}:transactional_email",
            channel=NotificationChannel.TRANSACTIONAL_EMAIL,
        )
    return notice


async def create_budget_policy_notices(
    session: AsyncSession,
    *,
    campaign: Campaign,
    evaluation,
    epoch_id: UUID | None = None,
) -> list[Notification]:
    type_key = {
        "alert_threshold": NotificationType.BUDGET_ALERT,
        "urgent_threshold": NotificationType.BUDGET_URGENT_ALERT,
        "pause_threshold": NotificationType.CAMPAIGN_BUDGET_PAUSED,
    }.get(evaluation.state)
    if type_key is None:
        return []
    if evaluation.state == "pause_threshold" and not evaluation.pause_applied:
        # A funded approved draft is not a running campaign that was paused.
        return []
    # One notice at each threshold per confirmed budget/resume epoch, rather than
    # another warning for every spend change while within the same level.
    identity = {
        "campaign": str(campaign.id),
        "epoch": str(epoch_id),
        "state": evaluation.state,
        "budget": str(evaluation.campaign_budget_amount),
        "currency": evaluation.currency,
    }
    event_key = (
        "budget:" + hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    )
    payload = {
        "campaign_id": str(campaign.id),
        "budget_state": evaluation.state,
        "currency": evaluation.currency,
    }
    notices = await create_advertiser_business_notifications(
        session,
        advertiser_organization_id=campaign.organization_id,
        type_key=type_key,
        event_key=event_key,
        payload=payload,
    )
    # Terrax Media staff are told too (client answer #3: "everybody"), in the app only.
    for admin_id in await staff_notice_recipients(session, ALL_STAFF):
        notices.append(
            await create_notification(
                session,
                recipient_user_id=admin_id,
                type_key=type_key,
                payload=payload,
                dedupe_key=f"{event_key}:in_app",
                staff_department=ALL_STAFF,
            )
        )
    return notices


async def create_budget_resume_notices(
    session: AsyncSession, *, campaign: Campaign, transition: BudgetCampaignTransition
) -> list[Notification]:
    return await create_advertiser_business_notifications(
        session,
        advertiser_organization_id=campaign.organization_id,
        type_key=NotificationType.CAMPAIGN_BUDGET_RESUMED,
        event_key=f"budget:resume:v1:{transition.id}",
        payload={
            "campaign_id": str(campaign.id),
            "budget_transition_id": str(transition.id),
            "campaign_status": transition.new_status,
        },
    )


ALL_STAFF = "all_staff"
BUDGET_NOTICE_TYPES = frozenset(
    {
        NotificationType.BUDGET_ALERT.value,
        NotificationType.BUDGET_URGENT_ALERT.value,
        NotificationType.CAMPAIGN_BUDGET_PAUSED.value,
    }
)


async def staff_notice_recipients(session: AsyncSession, department: str) -> list[UUID]:
    """Active staff a department's notice goes to (REQ-346).

    The department's active members, else the active Super Admins so nothing is
    unowned; ALL_STAFF is every active staff login with a department.
    """
    active_staff = (
        User.role == UserRole.ADMIN.value,
        User.status == UserStatus.ACTIVE.value,
        func.cardinality(User.staff_departments) > 0,
    )
    if department == ALL_STAFF:
        return list(await session.scalars(select(User.id).where(*active_staff).order_by(User.id)))
    members = list(
        await session.scalars(
            select(User.id)
            .where(*active_staff, User.staff_departments.contains([department]))
            .order_by(User.id)
        )
    )
    if members or department == StaffDepartment.SUPER_ADMIN.value:
        return members
    return await staff_notice_recipients(session, StaffDepartment.SUPER_ADMIN.value)


async def staff_notice_visibility(session: AsyncSession, recipient_user_id: UUID):
    """Notice filter rechecked on every list, count and read (REQ-346 B7).

    Staff see a department notice only while they hold that department (Super
    Admin sees all); notices from before departments (no department) are Super
    Admin's, except budget warnings, which every staff member keeps seeing.
    """
    recipient = (
        await session.execute(
            select(User.role, User.staff_departments).where(User.id == recipient_user_id)
        )
    ).one_or_none()
    if recipient is None or recipient.role != UserRole.ADMIN.value:
        return Notification.staff_department.is_(None)
    departments = list(recipient.staff_departments or [])
    if StaffDepartment.SUPER_ADMIN.value in departments:
        return true()
    if not departments:
        return false()
    return or_(
        Notification.staff_department == ALL_STAFF,
        Notification.staff_department.in_(departments),
        and_(
            Notification.staff_department.is_(None),
            Notification.type_key.in_(BUDGET_NOTICE_TYPES),
        ),
    )


async def create_active_admin_notices(
    session: AsyncSession,
    *,
    type_key: NotificationType,
    event_key: str,
    payload: dict[str, str],
    department: StaffDepartment,
    exclude_user_id: UUID | None = None,
) -> list[Notification]:
    """In-app staff notices for the department that owns the event (REQ-346)."""
    notices: list[Notification] = []
    for admin_id in await staff_notice_recipients(session, department.value):
        if admin_id == exclude_user_id:
            continue
        notices.append(
            await create_notification(
                session,
                recipient_user_id=admin_id,
                type_key=type_key,
                payload=payload,
                dedupe_key=f"{event_key}:in_app",
                staff_department=department.value,
            )
        )
    return notices


async def create_password_reset_notification(
    session: AsyncSession, *, user: User, reset: PasswordResetToken
) -> Notification:
    payload = {"password_reset_request_id": str(reset.id)}
    dedupe_key = f"password_reset:v1:{reset.id}:transactional_email"
    return await create_notification(
        session,
        recipient_user_id=user.id,
        type_key=NotificationType.PASSWORD_RESET_REQUESTED,
        payload=payload,
        dedupe_key=dedupe_key,
        channel=NotificationChannel.TRANSACTIONAL_EMAIL,
    )


async def create_driver_onboarding_access_notification(
    session: AsyncSession, *, user: User, access: DriverApplicationAccessToken
) -> Notification:
    return await create_notification(
        session,
        recipient_user_id=user.id,
        type_key=NotificationType.DRIVER_ONBOARDING_ACCESS_REQUESTED,
        payload={"driver_application_access_id": str(access.id)},
        dedupe_key=f"driver_onboarding_access:v1:{access.id}:transactional_email",
        channel=NotificationChannel.TRANSACTIONAL_EMAIL,
    )


async def create_driver_account_setup_notification(
    session: AsyncSession, *, user: User, setup: DriverAccountSetupToken
) -> Notification:
    return await create_notification(
        session,
        recipient_user_id=user.id,
        type_key=NotificationType.DRIVER_ACCOUNT_SETUP_REQUESTED,
        payload={"driver_account_setup_id": str(setup.id)},
        dedupe_key=f"driver_account_setup:v1:{setup.id}:transactional_email",
        channel=NotificationChannel.TRANSACTIONAL_EMAIL,
    )


async def create_account_email(
    session: AsyncSession,
    *,
    recipient_user_id: UUID,
    type_key: NotificationType,
    event_id: UUID,
    facts: dict[str, Any] | None = None,
) -> Notification:
    """Tell a fleet owner or driver by email that their own account changed (D235)."""
    return await create_notification(
        session,
        recipient_user_id=recipient_user_id,
        type_key=type_key,
        payload={"event_id": str(event_id), **(facts or {})},
        dedupe_key=f"{type_key.value}:v1:{event_id}:transactional_email",
        channel=NotificationChannel.TRANSACTIONAL_EMAIL,
    )


async def create_fraud_hold_raised_notice(session: AsyncSession, flag: FraudFlag) -> Notification:
    return await _create_notice(
        session,
        recipient_user_id=await _recipient_for_flag(session, flag),
        type_key=NotificationType.FRAUD_HOLD_RAISED,
        payload={"fraud_flag_id": str(flag.id), "trip_session_id": str(flag.trip_session_id)},
        dedupe_key=f"fraud_hold_raised:v1:{flag.id}",
    )


async def create_fraud_review_resolved_notice(
    session: AsyncSession, flag: FraudFlag
) -> Notification:
    return await _create_notice(
        session,
        recipient_user_id=await _recipient_for_flag(session, flag),
        type_key=NotificationType.FRAUD_REVIEW_RESOLVED,
        payload={
            "fraud_flag_id": str(flag.id),
            "trip_session_id": str(flag.trip_session_id),
            "outcome": flag.status,
        },
        dedupe_key=f"fraud_review_resolved:v1:{flag.id}:{flag.status}",
    )


async def create_fraud_dispute_replied_notice(
    session: AsyncSession, *, flag: FraudFlag, dispute_id: UUID
) -> Notification:
    return await _create_notice(
        session,
        recipient_user_id=await _recipient_for_flag(session, flag),
        type_key=NotificationType.FRAUD_DISPUTE_REPLIED,
        payload={
            "fraud_flag_id": str(flag.id),
            "trip_session_id": str(flag.trip_session_id),
            "fraud_dispute_id": str(dispute_id),
        },
        dedupe_key=f"fraud_dispute_replied:v1:{dispute_id}",
    )


async def create_activity_flag_notice(
    session: AsyncSession,
    *,
    flag: AssignmentActivityFlag,
) -> list[Notification]:
    """One staff notice when inactivity opens; closing needs no extra notice."""
    return await create_active_admin_notices(
        session,
        type_key=NotificationType.ASSIGNMENT_INACTIVE,
        event_key=f"assignment-inactive:{flag.id}",
        payload={"activity_flag_id": str(flag.id), "assignment_id": str(flag.assignment_id)},
        department=StaffDepartment.OPERATIONS,
    )


async def list_current_user_notifications(
    session: AsyncSession, *, recipient_user_id: UUID, limit: int, offset: int
) -> tuple[list[Notification], int]:
    from app.services.driver_review_notifications import review_notification_visibility

    visible = and_(
        await review_notification_visibility(session, recipient_user_id),
        await staff_notice_visibility(session, recipient_user_id),
    )
    query = select(Notification).where(
        visible,
        Notification.recipient_user_id == recipient_user_id,
        Notification.channel == NotificationChannel.IN_APP.value,
        Notification.read_at.is_(None),
    )
    total = int(await session.scalar(select(func.count()).select_from(query.subquery())) or 0)
    notices = list(
        (
            await session.scalars(
                query.order_by(Notification.created_at.desc(), Notification.id.desc())
                .limit(limit)
                .offset(offset)
            )
        ).all()
    )
    return notices, total


async def unread_notification_count(session: AsyncSession, *, recipient_user_id: UUID) -> int:
    from app.services.driver_review_notifications import review_notification_visibility

    visible = and_(
        await review_notification_visibility(session, recipient_user_id),
        await staff_notice_visibility(session, recipient_user_id),
    )
    return int(
        await session.scalar(
            select(func.count())
            .select_from(Notification)
            .where(
                visible,
                Notification.recipient_user_id == recipient_user_id,
                Notification.channel == NotificationChannel.IN_APP.value,
                Notification.read_at.is_(None),
            )
        )
        or 0
    )


async def mark_notification_read(
    session: AsyncSession, *, recipient_user_id: UUID, notification_id: UUID
) -> Notification:
    from app.services.driver_review_notifications import review_notification_visibility

    visible = and_(
        await review_notification_visibility(session, recipient_user_id),
        await staff_notice_visibility(session, recipient_user_id),
    )
    read_at = func.statement_timestamp()
    notice = await session.scalar(
        update(Notification)
        .where(
            visible,
            Notification.id == notification_id,
            Notification.recipient_user_id == recipient_user_id,
            Notification.channel == NotificationChannel.IN_APP.value,
            Notification.read_at.is_(None),
        )
        .values(read_at=read_at)
        .returning(Notification)
    )
    if notice is not None:
        return notice
    notice = await session.scalar(
        select(Notification).where(
            visible,
            Notification.id == notification_id,
            Notification.recipient_user_id == recipient_user_id,
            Notification.channel == NotificationChannel.IN_APP.value,
        )
    )
    if notice is None:
        raise _not_found()
    return notice


async def mark_all_notifications_read(session: AsyncSession, *, recipient_user_id: UUID) -> int:
    from app.services.driver_review_notifications import review_notification_visibility

    visible = and_(
        await review_notification_visibility(session, recipient_user_id),
        await staff_notice_visibility(session, recipient_user_id),
    )
    read_at = func.statement_timestamp()
    result = await session.execute(
        update(Notification)
        .where(
            visible,
            Notification.recipient_user_id == recipient_user_id,
            Notification.channel == NotificationChannel.IN_APP.value,
            Notification.read_at.is_(None),
        )
        .values(read_at=read_at)
    )
    return int(result.rowcount or 0)


async def notices_for_driver_flags(
    session: AsyncSession, *, recipient_user_id: UUID, flag_ids: set[UUID]
) -> dict[UUID, list[Notification]]:
    if not flag_ids:
        return {}
    rows = list(
        (
            await session.scalars(
                select(Notification)
                .where(
                    Notification.recipient_user_id == recipient_user_id,
                    Notification.channel == NotificationChannel.IN_APP.value,
                )
                .order_by(Notification.created_at, Notification.id)
            )
        ).all()
    )
    result: dict[UUID, list[Notification]] = {flag_id: [] for flag_id in flag_ids}
    for notice in rows:
        raw_id = notice.payload.get("fraud_flag_id")
        try:
            flag_id = UUID(raw_id) if isinstance(raw_id, str) else None
        except ValueError:
            flag_id = None
        if flag_id in result:
            result[flag_id].append(notice)
    return result
