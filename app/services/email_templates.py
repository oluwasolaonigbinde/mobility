from collections.abc import Callable
from dataclasses import dataclass
from html import escape
from typing import Any

from app.models.notification import NotificationType
from app.services.money_notices import MONEY_NOTICES


@dataclass(frozen=True, slots=True)
class RenderedEmail:
    subject: str
    text_body: str
    html_body: str


def _linked(subject: str, body: str, action: str | None, label: str) -> RenderedEmail:
    text = body + (f"\n{label}: {action}" if action else "")
    html = f"<p>{escape(body)}</p>"
    if action:
        from urllib.parse import urlsplit

        if urlsplit(action).scheme not in {"https", "http"}:
            raise ValueError("email_action_url_invalid")
        html += f'<p><a href="{escape(action, quote=True)}">{escape(label)}</a></p>'
    return RenderedEmail(subject=subject, text_body=text, html_body=html)


def _static(subject: str, body: str) -> Callable[[dict[str, Any]], RenderedEmail]:
    def render(payload: dict[str, Any]) -> RenderedEmail:
        name = payload.get("campaign_name")
        content = f"{name}: {body}" if name else body
        return _linked(subject, content, payload.get("action_url"), "Open Cardvert")

    return render


def _campaign_approved(payload: dict[str, Any]) -> RenderedEmail:
    body = (
        "Your campaign has been approved. We're preparing your quotation and will email you "
        "when it's ready."
        if payload.get("quotation_requested")
        else "Your campaign has been approved."
    )
    return _static("Campaign approved", body)(payload)


def _password_reset(payload: dict[str, Any]) -> RenderedEmail:
    action = payload.get("reset_action")
    if not isinstance(action, str) or not action:
        raise ValueError("password_reset_action_missing")
    return _linked(
        "Reset your Cardvert password",
        "Choose a new password. This link works once, for 30 minutes.",
        action,
        "Choose password",
    )


def _advertiser_login_invite(payload: dict[str, Any]) -> RenderedEmail:
    action = payload.get("reset_action")
    if not isinstance(action, str) or not action:
        raise ValueError("advertiser_invite_action_missing")
    return _linked(
        "Your Cardvert login invite",
        # No duration: the email is written when it is sent, and an older invite keeps
        # the deadline it was given.
        "Terrax Media has invited you to Cardvert. Choose a password, then sign in. "
        "This link works once. If it has expired, ask Terrax Media for a new invite.",
        action,
        "Set password",
    )


def _company_registration(payload: dict[str, Any]) -> RenderedEmail:
    action = payload.get("action_url")
    if not isinstance(action, str) or not action:
        raise ValueError("company_registration_link_missing")
    # Anyone can type anyone's email, so nothing the visitor typed appears here, nor what
    # kind of account the address has.
    if payload["has_account"]:
        return _linked(
            "You already have a Terrax Media account",
            "Someone used this email address to register with Terrax Media, but it already "
            "has an account. Sign in, or reset your password from the sign-in page. To "
            "register a company or fleet as well, use a different email address. If you "
            "can't sign in, contact Terrax Media. If this wasn't you, you can ignore this "
            "email.",
            action,
            "Sign in",
        )
    return _linked(
        "Finish registering your company",
        "Use this link to choose a password and finish registering your company with "
        "Terrax Media. It works once, for 7 days. After that, register again on our website. "
        "If you didn't ask for this, you can ignore this email.",
        action,
        "Choose password",
    )


def _report_ready(payload: dict[str, Any]) -> RenderedEmail:
    kind = payload.get("report_kind")
    name = payload.get("campaign_name")
    if (
        not isinstance(kind, str)
        or kind not in {"weekly", "final"}
        or not isinstance(name, str)
        or not name
    ):
        raise ValueError("report_ready_context_missing")
    return _linked(
        "Your Cardvert report is ready",
        f"Your {kind} report for {name} is ready",
        payload.get("action_url"),
        "View report",
    )


def _driver_onboarding_access(payload: dict[str, Any]) -> RenderedEmail:
    action = payload.get("action_url")
    if not isinstance(action, str) or not action:
        raise ValueError("driver_onboarding_link_missing")
    return _linked(
        "Continue your Terrax Media driver application",
        "Thanks for applying to drive with Terrax Media. Use this link to continue your "
        "application. It is valid for 24 hours. If it has expired, request a new link on Apply.",
        action,
        "Continue your application",
    )


def _driver_account_setup(payload: dict[str, Any]) -> RenderedEmail:
    action = payload.get("setup_action")
    return _linked(
        "Set up your Terrax Media driver account",
        "You have been accepted. There is no waiting list. "
        "Pay starts only once a campaign is running on your car. "
        + (
            "Choose a password to finish setting up your driver account. "
            "This link works once, for 24 hours."
            if action
            else "Ask Terrax Media to resend your account setup link."
        ),
        action,
        "Choose password",
    )


def _driver_fleet_changed(payload: dict[str, Any]) -> RenderedEmail:
    # Never names a fleet: the reader sees it on their own profile or application.
    if payload["applying"]:
        return _linked(
            "Your driver application has changed",
            (
                "Terrax Media has moved you to a fleet. Pay from your jobs goes to your fleet. "
                "Ask them for your share. "
                if payload["in_fleet"]
                else "You are no longer in a fleet. Pay from your jobs goes to you. "
            )
            + "Open the link we sent you for your application: it shows what we still need. "
            "If you sent a car before, send it again. If the link has expired, request a new "
            "one on Apply.",
            None,
            "",
        )
    return _linked(
        "Who gets paid for your new jobs has changed",
        (
            "Terrax Media has moved you to a fleet. Pay from jobs you accept from now on "
            "goes to your fleet. Ask them for your share. "
            if payload["in_fleet"]
            else "You are no longer in a fleet. Pay from jobs you accept from now on goes to "
            "you. Send your bank details so we can check them. "
        )
        + "Jobs you accepted before are paid as before. Your car needs new papers before "
        "your next job: contact Terrax Media to add it.",
        payload.get("action_url"),
        "Open your profile",
    )


def _driver_review(payload: dict[str, Any]) -> RenderedEmail:
    return _linked(payload["title"], payload["body"], payload["action_url"], "Continue")


def _money(subject: str, words: Callable[[dict[str, Any]], str]) -> Callable[..., RenderedEmail]:
    return lambda payload: _static(subject, words(payload))(payload)


_TEMPLATES: dict[NotificationType, Callable[[dict[str, Any]], RenderedEmail]] = {
    **{key: _money(title, words) for key, (title, words) in MONEY_NOTICES.items()},
    NotificationType.DRIVER_ID_APPROVED: _driver_review,
    NotificationType.DRIVER_ID_REJECTED: _driver_review,
    NotificationType.DRIVER_CAR_APPROVED: _driver_review,
    NotificationType.DRIVER_CAR_REJECTED: _driver_review,
    NotificationType.ASSIGNMENT_OFFERED: _static(
        "A new job offer", "You have a new job offer. Open Jobs to accept or decline."
    ),
    NotificationType.PASSWORD_RESET_REQUESTED: _password_reset,
    NotificationType.ADVERTISER_LOGIN_INVITE: _advertiser_login_invite,
    NotificationType.COMPANY_REGISTRATION: _company_registration,
    NotificationType.DRIVER_ONBOARDING_ACCESS_REQUESTED: _driver_onboarding_access,
    NotificationType.DRIVER_ACCOUNT_SETUP_REQUESTED: _driver_account_setup,
    NotificationType.CAMPAIGN_APPROVED: _campaign_approved,
    NotificationType.CAMPAIGN_REJECTED: _static(
        "Campaign needs changes",
        "Your campaign needs changes. Sign in to read the reason, update it and resubmit.",
    ),
    NotificationType.CREATIVE_APPROVED: _static(
        "Campaign artwork approved", "Campaign artwork has been approved."
    ),
    NotificationType.CREATIVE_REJECTED: _static(
        "Campaign artwork needs changes",
        "Campaign artwork was not approved. Sign in to read the reason.",
    ),
    NotificationType.QUOTATION_READY: _static(
        "Quotation ready for review", "A quotation is ready for your review. Sign in to review it."
    ),
    NotificationType.DESIGN_PRICE_READY: _static(
        "Price for your new design",
        "The price for printing and fitting your new design is ready. Sign in to accept it.",
    ),
    NotificationType.DESIGN_PRINTING: _static(
        "Your new design is being printed",
        "Printing of your new design has started. Cars keep showing the old design until each "
        "one is changed.",
    ),
    NotificationType.DESIGN_REQUEST_CLOSED: _static(
        "Your new design request was closed",
        "Terrax Media closed your request for a new design. Sign in to read why.",
    ),
    NotificationType.REPORT_READY: _report_ready,
    NotificationType.BUDGET_ALERT: _static(
        "Campaign budget warning", "A campaign has used most of its budget."
    ),
    NotificationType.BUDGET_URGENT_ALERT: _static(
        "Campaign budget nearly used",
        "A campaign has almost used its budget and will pause when it runs out.",
    ),
    NotificationType.CAMPAIGN_BUDGET_PAUSED: _static(
        "Campaign paused for budget", "Cardvert paused a campaign because its budget is used up."
    ),
    NotificationType.CAMPAIGN_BUDGET_RESUMED: _static(
        "Campaign resumed", "Terrax Media resumed a campaign that was paused for budget."
    ),
    NotificationType.FRAUD_HOLD_RAISED: _static(
        "Trip payment on hold", "A trip payment is on hold while it is reviewed."
    ),
    NotificationType.FRAUD_REVIEW_RESOLVED: _static(
        "Your trip check is finished",
        "Terrax Media has finished checking your trip. Open Earnings to see the result.",
    ),
    NotificationType.FRAUD_DISPUTE_REPLIED: _static(
        "Reply about your trip",
        "Terrax Media has replied about your trip. Open Earnings to read it.",
    ),
    NotificationType.COMPLAINT_REPLIED: _static(
        "Terrax Media replied to your message",
        "Terrax Media replied to your message. Sign in to read it.",
    ),
    NotificationType.COMPLAINT_RESOLVED: _static(
        "Your request is resolved",
        "Terrax Media marked your request as resolved. Sign in to read it "
        "or reply if you still need help.",
    ),
    NotificationType.FLEET_BANK_ACCOUNT_CHANGED: _static(
        "We received your fleet's bank details",
        "We received bank details for your fleet and will check them before we pay into "
        "that account. If you didn't send them, contact Terrax Media now.",
    ),
    NotificationType.FLEET_BANK_ACCOUNT_REFUSED: _static(
        "We couldn't confirm your fleet's bank account",
        "We couldn't confirm the bank details you sent. Check them and send them again.",
    ),
    NotificationType.FLEET_READY: _static(
        "Your fleet is ready",
        "Your fleet is ready. Share your joining link with your drivers.",
    ),
    NotificationType.FLEET_SUSPENDED: _static(
        "Your fleet is suspended",
        "Terrax Media has suspended your fleet. Your drivers can't take jobs or start "
        "trips, and your joining link doesn't work. A trip already running can finish, and "
        "pay already earned is still sent. If you have a question, contact Terrax Media.",
    ),
    NotificationType.FLEET_RESTORED: _static(
        "Your fleet is active again",
        "Your fleet is active again. Drivers whose papers are approved can take jobs and "
        "start trips, and your joining link works. Pay already earned was not affected. If "
        "you have a question, contact Terrax Media.",
    ),
    NotificationType.DRIVER_FLEET_CHANGED: _driver_fleet_changed,
    NotificationType.DRIVER_BANK_ACCOUNT_ADDED: _static(
        "Your bank details were changed",
        "Terrax Media added a new bank account for your own pay. If you didn't ask for "
        "this, contact Terrax Media now.",
    ),
}


def render_email_template(
    type_key: str, template_version: str, payload: dict[str, Any]
) -> RenderedEmail:
    if template_version != "v1":
        raise ValueError("unsupported_email_template_version")
    try:
        renderer = _TEMPLATES[NotificationType(type_key)]
    except (KeyError, ValueError) as exc:
        raise ValueError("unsupported_email_notification_type") from exc
    return renderer(payload)
