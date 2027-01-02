from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query
from sqlalchemy import select

from app.api.v1.dependencies import (
    AdvertiserUserDependency,
    CurrentUserDependency,
    SessionDependency,
)
from app.core.staff_access import StaffDepartment
from app.models.driver import DriverProfile
from app.models.notification import Notification, NotificationType
from app.models.user import User, UserRole
from app.schemas.notifications import (
    AdvertiserNotificationPreferenceRead,
    AdvertiserNotificationPreferenceUpdate,
    DriverNotificationRead,
    NotificationFeedItemRead,
    NotificationFeedListRead,
    NotificationUnreadCountRead,
)
from app.services.money_notices import MONEY_NOTICES
from app.services.notifications import (
    list_current_user_notifications,
    mark_all_notifications_read,
    mark_notification_read,
    notification_campaign_context,
    unread_notification_count,
)
from app.services.organizations import (
    get_notification_preference,
    update_notification_preference,
)
from app.services.payout_eligibility import LAGOS_TZ

router = APIRouter(tags=["Notifications"])


def driver_notification_response(notice: Notification) -> DriverNotificationRead:
    # Persisted JSON is never returned wholesale. Legacy or malformed payloads
    # fail closed at the DTO boundary instead of leaking future/internal keys.
    return DriverNotificationRead(
        id=notice.id,
        type_key=notice.type_key,
        template_version=notice.template_version,
        fraud_flag_id=notice.payload.get("fraud_flag_id"),
        trip_session_id=notice.payload.get("trip_session_id"),
        activity_flag_id=notice.payload.get("activity_flag_id"),
        assignment_id=notice.payload.get("assignment_id"),
        outcome=(
            notice.payload.get("outcome")
            if notice.payload.get("outcome") in {"confirmed", "dismissed"}
            else None
        ),
        fraud_dispute_id=notice.payload.get("fraud_dispute_id"),
        created_at=notice.created_at,
    )


def _moment(notice: Notification, key: str) -> datetime | None:
    try:
        return datetime.fromisoformat(str(notice.payload.get(key))).astimezone(LAGOS_TZ)
    except ValueError:
        return None


def _day(at: datetime) -> str:
    """A job's end as the website's `formatEnd` gives it: "11 January, 00:00", or the day
    alone when it ends in that day's last minute."""
    day = f"{at.day} {at:%B}"
    return day if (at.hour, at.minute) == (23, 59) else f"{day}, {at:%H:%M}"


def _new_end(notice: Notification) -> str:
    """A job's new end, and until when the driver may stop earlier if it was carried on."""
    ends, stops, until = (_moment(notice, key) for key in ("ends_at", "stops_at", "stop_until"))
    if ends is None:
        return "Open Jobs to see when your job ends."
    if until is None:
        return f"Your job now ends on {_day(ends)}."
    if stops is None:
        choice = "You can stop now instead."
    elif stops < until:
        choice = f"You can stop on {_day(stops)} instead, or at once after that."
    else:
        choice = f"You can stop on {_day(stops)} instead."
    return (
        f"This campaign now runs to {_day(ends)}, so your job does too, at the same "
        f"weekly pay. {choice} To choose this, open Jobs before "
        f"{until:%a} {until.day} {until:%b}, {until:%H:%M}."
    )


def _stopped_end(notice: Notification) -> str:
    stops = _moment(notice, "stops_at")
    ends = f"on {_day(stops)}" if stops else "on their earlier date"
    return (
        f"The campaign was extended, but this driver's job ends {ends}. "
        "Open the campaign's cars to see it, or to offer the job to another car."
    )


def notification_feed_response(
    notice: Notification, context: tuple[str, str] | None = None
) -> NotificationFeedItemRead:
    """Render from the small approved type allowlist, never from JSON payload."""
    rendered = {
        **{
            key.value: (title, words(notice.payload))
            for key, (title, words) in MONEY_NOTICES.items()
            if key == notice.type_key
        },
        NotificationType.ASSIGNMENT_OFFERED.value: (
            "New job offer",
            "You have a new job offer. Open Jobs to accept or decline.",
        ),
        NotificationType.ASSIGNMENT_ACCEPTED.value: (
            "Job accepted",
            "Send installation photos.",
        ),
        NotificationType.DESIGN_CHANGING.value: (
            "Your car is getting a new design",
            "We'll contact you to fit it. If your car already has the old design, "
            "keep driving with it until then.",
        ),
        NotificationType.JOB_END_CHANGED.value: ("Your job's end date changed", _new_end(notice)),
        NotificationType.JOB_CAMPAIGN_CANCELLED.value: (
            "Your job has ended",
            "This campaign was cancelled, so your job on it has ended. "
            "Trips you drove before that are still paid.",
        ),
        NotificationType.JOB_STOPPED.value: (
            "A driver chose to stop",
            _stopped_end(notice),
        ),
        NotificationType.JOBS_NOT_CARRIED_ON.value: (
            "Some jobs keep their old end date",
            "The campaign was extended, but not every job could carry on. "
            "Open the campaign's cars to see which, and why.",
        ),
        NotificationType.CAMPAIGN_APPROVED.value: (
            "Campaign approved",
            "Your campaign has been approved."
            + (
                " We're preparing your quotation."
                if notice.payload.get("quotation_requested")
                else ""
            ),
        ),
        NotificationType.CAMPAIGN_REJECTED.value: (
            "Campaign needs changes",
            "Your campaign was not approved. Open it to read the reason, update it and resubmit.",
        ),
        NotificationType.CREATIVE_APPROVED.value: (
            "Artwork approved",
            "Campaign artwork has been approved.",
        ),
        NotificationType.CREATIVE_REJECTED.value: (
            "Artwork needs changes",
            "Campaign artwork was not approved. Open the campaign to read the reason.",
        ),
        NotificationType.QUOTATION_READY.value: (
            "Quotation ready",
            "A quotation is ready for your review in the campaign.",
        ),
        NotificationType.DESIGN_PRICE_READY.value: (
            "Price for your new design",
            "The price for printing and fitting your new design is ready. Open the campaign to "
            "accept it.",
        ),
        NotificationType.DESIGN_PRINTING.value: (
            "Your new design is being printed",
            "Printing has started. Cars keep showing the old design until each one is changed.",
        ),
        NotificationType.DESIGN_REQUEST_CLOSED.value: (
            "Your new design request was closed",
            "Terrax Media closed your request for a new design. Open the campaign to read why.",
        ),
        NotificationType.BUDGET_ALERT.value: (
            "Campaign budget warning",
            "A campaign has used most of its budget.",
        ),
        NotificationType.BUDGET_URGENT_ALERT.value: (
            "Campaign budget nearly used",
            "A campaign has almost used its budget and will pause when it runs out.",
        ),
        NotificationType.CAMPAIGN_BUDGET_PAUSED.value: (
            "Campaign paused",
            "Cardvert paused a campaign because its budget is used up.",
        ),
        NotificationType.CAMPAIGN_BUDGET_RESUMED.value: (
            "Campaign resumed",
            "Terrax Media resumed a campaign that was paused for budget.",
        ),
        NotificationType.PAYOUT_RELEASED.value: (
            "Pay ready",
            "Pay for this trip is ready. Paid every week, usually on Monday, "
            "for the week that ended on Sunday.",
        ),
        NotificationType.FRAUD_HOLD_RAISED.value: (
            "Trip pay on hold",
            "Pay for one of your trips is on hold while Terrax Media checks it. "
            "Open Earnings to see why.",
        ),
        NotificationType.FRAUD_REVIEW_RESOLVED.value: (
            "Trip check finished",
            "Terrax Media finished checking your trip. Open Earnings to see the result.",
        ),
        NotificationType.FRAUD_DISPUTE_REPLIED.value: (
            "Reply about your trip",
            "Terrax Media replied to what you said about your trip. Open Earnings to read it.",
        ),
        NotificationType.ASSIGNMENT_INACTIVE.value: (
            "No trips for 7 days",
            "No verified trips were recorded for this job for 7 days. Follow up with the driver.",
        ),
        NotificationType.DRIVER_PAINTING_EARNED.value: (
            "Free car painting earned",
            "Arrange it, then record it on the driver's page once it is done.",
        ),
        NotificationType.PAYOUT_AUTOMATIC_ALERT.value: (
            "Automatic payout needs attention",
            "Cardvert found a problem with automatic driver payouts. "
            "Open Driver payouts to follow it up.",
        ),
        NotificationType.PAYOUT_AUTOMATIC_PAUSED.value: (
            "Automatic payouts paused",
            "Terrax Media paused automatic driver payouts. Open Driver payouts to see why.",
        ),
        NotificationType.PAYOUT_AUTOMATIC_RESUMED.value: (
            "Automatic payouts resumed",
            "Terrax Media resumed automatic driver payouts.",
        ),
        NotificationType.COMPLAINT_RECEIVED.value: (
            "Message waiting",
            "A driver or advertiser sent a message.",
        ),
        NotificationType.COMPLAINT_REPLIED.value: (
            "Reply to your message",
            "Terrax Media replied to your message. Open Help to read it.",
        ),
        NotificationType.COMPLAINT_RESOLVED.value: (
            "Request resolved",
            "Terrax Media marked your request as resolved. Open Help to read it or reply.",
        ),
    }
    title, body = rendered.get(
        notice.type_key,
        ("Account notification", "You have a new account notification."),
    )
    if notice.type_key == NotificationType.REPORT_READY:
        title = "Report ready"
        kind = notice.payload.get("report_kind")
        label = (
            f"{kind} report" if isinstance(kind, str) and kind in {"weekly", "final"} else "report"
        )
        body = f"Your {label} for {context[0]} is ready" if context else "Your report is ready."
    return NotificationFeedItemRead(
        id=notice.id,
        type_key=notice.type_key,
        channel=notice.channel,
        title=f"{context[0]} · {title}" if context else title,
        body=body,
        campaign_name=context[0] if context else None,
        action_url=context[1] if context else None,
        created_at=notice.created_at,
        read_at=notice.read_at,
    )


ALERT_VIEW_BY_DEPARTMENT = {
    StaffDepartment.FINANCE.value: "/admin/finance/payouts?tab=problems",
    StaffDepartment.OPERATIONS.value: "/admin/tracking",
    StaffDepartment.SUPER_ADMIN.value: "/admin/administration/system",
}


async def closed_offer_wording(
    session, notice: Notification, campaign_name: str | None
) -> dict[str, str] | None:
    """An offer notice asks the driver to act only while the offer is open."""
    if notice.type_key != NotificationType.ASSIGNMENT_OFFERED:
        return None
    wording = await _closed_offer_text(session, notice)
    if wording is None:
        return None
    title, body = wording
    return {"title": f"{campaign_name} · {title}" if campaign_name else title, "body": body}


async def _closed_offer_text(session, notice: Notification) -> tuple[str, str] | None:
    from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
    from app.services.payout_rule_serialization import database_clock

    try:
        assignment_id = UUID(str(notice.payload.get("assignment_id")))
    except ValueError:
        return None
    assignment = await session.get(CampaignAssignment, assignment_id)
    if assignment is None:
        return None
    if assignment.status == CampaignAssignmentStatus.OFFERED.value:
        if assignment.expires_at is None or assignment.expires_at > await database_clock(session):
            return None
        return ("Job offer expired", "This job offer expired. There is nothing to do.")
    if (
        assignment.status == CampaignAssignmentStatus.CANCELLED.value
        and assignment.accepted_at is None
    ):
        return (
            "Job offer withdrawn",
            "Terrax Media withdrew this job offer. There is nothing to do.",
        )
    if assignment.status == CampaignAssignmentStatus.DECLINED.value:
        return ("Job offer declined", "You declined this job offer.")
    if assignment.status == CampaignAssignmentStatus.EXPIRED.value:
        return ("Job offer expired", "This job offer expired. There is nothing to do.")
    return ("Job offer accepted", "You accepted this job offer. Open Jobs to see it.")


def _complaint_notice_link(payload: dict) -> str | None:
    """A staff complaint notice opens the complaint in Customer Service; a
    cancellation request Operations holds opens its campaign (REQ-346 round 3)."""
    for key, path in (
        ("campaign_id", "/admin/campaigns/{}"),
        ("complaint_id", "/admin/customer-service?open={}"),
    ):
        if isinstance(payload.get(key), str):
            return _link_to(payload, key, path)
    return None


def _link_to(payload: dict, key: str, path: str) -> str | None:
    try:
        return path.format(UUID(payload[key]))
    except (KeyError, TypeError, ValueError, AttributeError):
        return None


async def _naming_the_driver(
    session, notice: Notification, item: NotificationFeedItemRead
) -> NotificationFeedItemRead:
    driver = notice.payload["driver_profile_id"]
    name = await session.scalar(
        select(User.full_name)
        .join(DriverProfile, DriverProfile.user_id == User.id)
        .where(DriverProfile.id == UUID(driver))
    )
    if notice.type_key == NotificationType.JOB_STOPPED:
        title = f"{item.campaign_name} · {name} chose to stop"
        return item.model_copy(update={"title": title}) if name else item
    title = f"{name} · {item.title}" if name else item.title
    return item.model_copy(update={"title": title, "action_url": f"/admin/drivers/{driver}"})


def _own_link(notice, user, item: NotificationFeedItemRead) -> str | None:
    """Where a driver's or advertiser's own notice opens, when that isn't its campaign."""
    if notice.type_key in {
        NotificationType.COMPLAINT_REPLIED,
        NotificationType.COMPLAINT_RESOLVED,
    }:
        portal = "driver" if user.role == UserRole.DRIVER else "advertiser"
        return _link_to(notice.payload, "complaint_id", f"/{portal}/help/{{}}")
    if user.role == UserRole.DRIVER and notice.type_key == NotificationType.PAYOUT_RELEASED:
        return "/driver/earnings" if item.action_url else None
    return None


async def current_feed_item(session, notice, user) -> NotificationFeedItemRead:
    from app.core.errors import AppError
    from app.services.driver_review_notifications import REVIEW_TYPES, review_notice_context

    review = await review_notice_context(session, notice, user)
    if notice.type_key in REVIEW_TYPES and review is None:
        raise AppError("NOTIFICATION_NOT_FOUND", "Notification was not found", status_code=404)
    item = notification_feed_response(
        notice, await notification_campaign_context(session, notice=notice, user=user)
    )
    override = (
        {"title": review["title"], "body": review["body"], "action_url": review["action_path"]}
        if review
        else await closed_offer_wording(session, notice, item.campaign_name)
    )
    if override:
        return item.model_copy(update=override)
    if notice.recipient_user_id == user.id and user.role == UserRole.ADMIN:
        if notice.type_key == NotificationType.COMPLAINT_RECEIVED:
            link = _complaint_notice_link(notice.payload)
            update: dict[str, str] = {"action_url": link} if link else {}
            if isinstance(notice.payload.get("campaign_id"), str):
                # Only a cancellation request Operations holds names its campaign
                # (walk W3): its own plain title, not "Message waiting".
                update |= {
                    "title": "Cancellation request",
                    "body": "An advertiser asked to cancel a campaign.",
                }
            return item.model_copy(update=update) if update else item
        elif notice.type_key == NotificationType.PAYOUT_AUTOMATIC_ALERT:
            # REQ-346 R4: an alert notice opens the view of the department that owns it.
            view = ALERT_VIEW_BY_DEPARTMENT.get(
                notice.staff_department or "",
                ALERT_VIEW_BY_DEPARTMENT[StaffDepartment.SUPER_ADMIN.value],
            )
            return item.model_copy(update={"action_url": view})
        elif notice.type_key in {
            NotificationType.JOB_STOPPED,
            NotificationType.DRIVER_PAINTING_EARNED,
        }:
            return await _naming_the_driver(session, notice, item)
        elif notice.type_key in {
            NotificationType.PAYOUT_AUTOMATIC_PAUSED,
            NotificationType.PAYOUT_AUTOMATIC_RESUMED,
        }:
            # The automatic switch sits in the Driver payouts header.
            return item.model_copy(update={"action_url": "/admin/finance/payouts"})
    if notice.recipient_user_id == user.id and (link := _own_link(notice, user, item)):
        return item.model_copy(update={"action_url": link})
    return item


@router.get("/notifications", response_model=NotificationFeedListRead)
async def current_user_notifications(
    user: CurrentUserDependency,
    session: SessionDependency,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> NotificationFeedListRead:
    notices, total = await list_current_user_notifications(
        session,
        recipient_user_id=user.id,
        limit=limit,
        offset=offset,
    )
    return NotificationFeedListRead(
        items=[await current_feed_item(session, notice, user) for notice in notices],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/notifications/unread-count", response_model=NotificationUnreadCountRead)
async def current_user_unread_notification_count(
    user: CurrentUserDependency, session: SessionDependency
) -> NotificationUnreadCountRead:
    return NotificationUnreadCountRead(
        unread_count=await unread_notification_count(session, recipient_user_id=user.id)
    )


@router.post("/notifications/{notification_id}/read", response_model=NotificationFeedItemRead)
async def read_notification(
    notification_id: UUID,
    user: CurrentUserDependency,
    session: SessionDependency,
) -> NotificationFeedItemRead:
    notice = await mark_notification_read(
        session,
        recipient_user_id=user.id,
        notification_id=notification_id,
    )
    await session.commit()
    return await current_feed_item(session, notice, user)


@router.post("/notifications/read-all", response_model=NotificationUnreadCountRead)
async def read_all_notifications(
    user: CurrentUserDependency, session: SessionDependency
) -> NotificationUnreadCountRead:
    await mark_all_notifications_read(session, recipient_user_id=user.id)
    remaining = await unread_notification_count(session, recipient_user_id=user.id)
    await session.commit()
    return NotificationUnreadCountRead(unread_count=remaining)


@router.get(
    "/advertiser/notification-preferences",
    response_model=AdvertiserNotificationPreferenceRead,
)
async def advertiser_notification_preferences(
    user: AdvertiserUserDependency, session: SessionDependency
) -> AdvertiserNotificationPreferenceRead:
    preference = await get_notification_preference(session, actor_user_id=user.id)
    await session.commit()
    return AdvertiserNotificationPreferenceRead.model_validate(preference)


@router.patch(
    "/advertiser/notification-preferences",
    response_model=AdvertiserNotificationPreferenceRead,
)
async def advertiser_update_notification_preferences(
    payload: AdvertiserNotificationPreferenceUpdate,
    user: AdvertiserUserDependency,
    session: SessionDependency,
) -> AdvertiserNotificationPreferenceRead:
    preference = await update_notification_preference(
        session,
        actor_user_id=user.id,
        organization_id=None,
        transactional_email_enabled=payload.transactional_email_enabled,
    )
    await session.commit()
    return AdvertiserNotificationPreferenceRead.model_validate(preference)
