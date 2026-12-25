"""Staff work sources: records waiting for a staff action, by owning department.

One predicate per source serves its count, its oldest waiting time and (where
the source has its own list filter) its list, so a menu count, a department's
"waiting" figure and the list behind it agree (REQ-346 R4).

"Waiting" means a staff action is possible now: a record waiting on the driver,
the advertiser or another department, or on a cancelled or ended campaign, is
in no source (REQ-346 round 2). A first application is in none until both its
Details and its Car have been sent, nor once it is turned down (D229). First jobs to
fit are the exception: their 72 hours run while production is blocked, so a
blocked job is listed with its block (D233). Pay that only a bank account holds up is
listed in To pay with that reason, so it is never unpaid without a word (D235).

Oldest uses the time the record entered its waiting state where one is stored:
people and bank checks the identity-and-bank submission's creation time; cars
their latest submission's; enquiries, complaints, disputes, changes,
corrections, alerts, contact tasks and artwork their creation time; photos
their submission time; jobs to fit their acceptance time, or the start of printing
for a new design; new designs to print their last payment, and paid ones that won't
be printed their invoice's issue time; jobs to start the
photo approval time; changes waiting for funding their decision time; trips
the flag's detection time; quotes the request time; budget pauses the pause
transition's time; campaigns in review their latest submission for review.
"""

from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, and_, case, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.core.staff_access import StaffDepartment
from app.models.assignment_activity import AssignmentActivityFlag
from app.models.billing import (
    BudgetCampaignTransition,
    CampaignFinancialAuthorization,
    CommercialQuoteRequest,
    CommercialTerms,
    FinancialAuthorityType,
    FinancialAuthorizationAllocation,
    Invoice,
    InvoiceCorrection,
    InvoiceCorrectionType,
    InvoiceStatus,
    PaymentClass,
    ReceiptAllocation,
    ReceiptLifecycleEvent,
)
from app.models.campaign import Campaign, CampaignCreative, CampaignReviewEvent
from app.models.campaign_assignment import CampaignAssignment
from app.models.campaign_cancellation import CampaignCancellation
from app.models.campaign_change import CampaignChangeRequest
from app.models.campaign_design_change import CampaignDesignChange
from app.models.campaign_enquiry import CampaignEnquiry
from app.models.complaint import Complaint
from app.models.contact import PasswordResetToken
from app.models.disbursement import (
    PayoutAutomaticAlert,
    PayoutAutomaticAlertKind,
    PayoutBatchLine,
)
from app.models.driver import DriverProfile
from app.models.driver_application import DriverApplication
from app.models.fraud_dispute import FraudDispute
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.models.kyc import (
    DriverKycSubmission,
    KycSubmissionStatus,
    VehicleEvidenceReviewDecision,
    VehicleEvidenceSubmission,
)
from app.models.organization import AdvertiserOrganization, OrganizationMembership
from app.models.payee import PayeeBankAccountPayoutVerification
from app.models.payout import PayoutCorrectionOrder
from app.models.trip_analytics import FraudFlag
from app.models.user import User
from app.models.vehicle import Vehicle
from app.services.billing.queries import terms_money_held_clause
from app.services.billing.quotes import open_quote_request_clause
from app.services.campaign_lifecycle import OPEN_CAMPAIGN_STATUSES, campaign_status_expression
from app.services.contacts import list_manual_driver_contact_tasks
from app.services.disbursements import failed_payments_waiting
from app.services.driver_applications import evidence_review_closed_clause
from app.services.fleets import fleet_bank_check_waiting_clause, fleet_bank_sent_at
from app.services.offer_eligibility import clean_creative_clause
from app.services.payees import own_accounts_still_owed

D = StaffDepartment

# Source id -> owning department, in display order.
SOURCE_DEPARTMENTS: dict[str, StaffDepartment] = {
    "people": D.COMPLIANCE,
    "cars": D.COMPLIANCE,
    "artwork": D.COMPLIANCE,
    "photos": D.COMPLIANCE,
    "trips": D.COMPLIANCE,
    "campaigns": D.OPERATIONS,
    "changes": D.OPERATIONS,
    "designs_to_print": D.OPERATIONS,
    "jobs_to_fit": D.OPERATIONS,
    "jobs_to_start": D.OPERATIONS,
    "tracking_alerts": D.OPERATIONS,
    "cancellation_requests": D.OPERATIONS,
    "bank_checks": D.FINANCE,
    "quotes": D.FINANCE,
    "to_pay": D.FINANCE,
    "failed_payments": D.FINANCE,
    "payment_alerts": D.FINANCE,
    "corrections": D.FINANCE,
    "budget_paused": D.FINANCE,
    "changes_funding": D.FINANCE,
    "to_invoice": D.FINANCE,
    "to_fund": D.FINANCE,
    "designs_not_printed": D.FINANCE,
    "refunds_due": D.FINANCE,
    "complaints": D.CUSTOMER_SERVICE,
    "contacts": D.CUSTOMER_SERVICE,
    "disputes": D.CUSTOMER_SERVICE,
    "enquiries": D.CUSTOMER_SERVICE,
    "invites": D.CUSTOMER_SERVICE,
    "system_alerts": D.SUPER_ADMIN,
}

ALERT_SOURCES = {
    "payment_alerts": D.FINANCE,
    "tracking_alerts": D.OPERATIONS,
    "system_alerts": D.SUPER_ADMIN,
}


@dataclass(frozen=True)
class WorkSource:
    id: str
    department: StaffDepartment
    count: int
    oldest_at: datetime | None


def latest_budget_transition_action() -> Any:
    return (
        select(BudgetCampaignTransition.action)
        .where(BudgetCampaignTransition.campaign_id == Campaign.id)
        .order_by(BudgetCampaignTransition.created_at.desc(), BudgetCampaignTransition.id.desc())
        .limit(1)
        .correlate(Campaign)
        .scalar_subquery()
    )


def _still_paused() -> ColumnElement[bool]:
    """Stored as paused and not past its end date: a campaign past its end date
    is ended, not paused (D118)."""
    return campaign_status_expression() == "paused"


def budget_paused_clause() -> ColumnElement[bool]:
    """Paused by budget enforcement: the test the budget restart uses."""
    return and_(_still_paused(), latest_budget_transition_action() == "pause")


def _open_campaign(campaign_id: Any) -> ColumnElement[bool]:
    """The campaign is neither cancelled nor ended (D118), correlated by id."""
    return (
        exists()
        .where(
            Campaign.id == campaign_id,
            campaign_status_expression().not_in(("cancelled", "finished")),
        )
        .correlate_except(Campaign)
    )


def _latest_kyc_submission_id() -> Any:
    return (
        select(DriverKycSubmission.id)
        .where(DriverKycSubmission.driver_profile_id == DriverProfile.id)
        .order_by(DriverKycSubmission.version.desc())
        .limit(1)
        .correlate(DriverProfile)
        .scalar_subquery()
    )


def _person_submission_waiting(*, bank_checked: bool) -> ColumnElement[bool]:
    verified = (
        select(PayeeBankAccountPayoutVerification.id)
        .where(
            PayeeBankAccountPayoutVerification.bank_account_version_id
            == DriverKycSubmission.bank_account_version_id
        )
        .correlate(DriverKycSubmission)
        .exists()
    )
    # A fleet driver's papers have no account to check: their fleet is paid (D235).
    ready = or_(DriverProfile.fleet_id.is_not(None), verified)
    waiting = (
        select(DriverKycSubmission.id)
        .where(
            DriverKycSubmission.id == _latest_kyc_submission_id(),
            DriverKycSubmission.status == KycSubmissionStatus.PENDING_REVIEW.value,
            ready if bank_checked else ~ready,
        )
        .correlate(DriverProfile)
        .exists()
    )
    return and_(
        DriverProfile.onboarding_status != "rejected",
        waiting,
        ~evidence_review_closed_clause(DriverProfile.id),
    )


def person_review_ready_clause() -> ColumnElement[bool]:
    """Compliance's people (DriverProfile rows): the driver's latest
    identity-and-bank submission awaits review and Finance has checked its bank
    account, if it needs one. Applicants and renewals of approved drivers alike."""
    return _person_submission_waiting(bank_checked=True)


def person_waiting_since() -> Any:
    return (
        select(DriverKycSubmission.created_at)
        .where(DriverKycSubmission.id == _latest_kyc_submission_id())
        .correlate(DriverProfile)
        .scalar_subquery()
    )


async def driver_bank_checks(
    session: AsyncSession, *, driver_ids: Collection[UUID] | None = None
) -> tuple[ColumnElement[bool], Any]:
    """Finance's bank checks (DriverProfile rows) and since when: the latest submission
    awaits review and its bank account has no payout check yet, or a fleet driver is
    still owed pay of their own and their newest account is unchecked. `driver_ids`: when
    only these drivers are asked about."""
    waiting, since = _person_submission_waiting(bank_checked=False), person_waiting_since()
    if own := await own_accounts_still_owed(session, driver_ids=driver_ids, unchecked=True):
        waiting = or_(waiting, DriverProfile.id.in_(own))
        since = case(
            {driver_id: account.sent_at for driver_id, account in own.items()},
            value=DriverProfile.id,
            else_=since,
        )
    return waiting, since


def _latest_vehicle_submission(column: Any) -> Any:
    return (
        select(column)
        .where(VehicleEvidenceSubmission.vehicle_id == Vehicle.id)
        .order_by(VehicleEvidenceSubmission.version.desc())
        .limit(1)
        .correlate(Vehicle)
        .scalar_subquery()
    )


def car_waiting_since() -> Any:
    """When a waiting car entered Compliance's cars: its latest submission's
    submitted time (the row `car_review_ready_clause` keys on)."""
    return _latest_vehicle_submission(VehicleEvidenceSubmission.created_at)


def car_review_ready_clause() -> ColumnElement[bool]:
    """Compliance's cars (Vehicle rows): a pending car whose latest submission
    awaits review, for a driver not rejected. A car with no submission waits on
    the driver (D157 as amended in round 2)."""
    driver_not_rejected = (
        exists()
        .where(
            DriverProfile.id == Vehicle.driver_profile_id,
            DriverProfile.onboarding_status != "rejected",
        )
        .correlate_except(DriverProfile)
    )
    return and_(
        Vehicle.status == "pending",
        _latest_vehicle_submission(VehicleEvidenceSubmission.status)
        == KycSubmissionStatus.PENDING_REVIEW.value,
        driver_not_rejected,
        ~evidence_review_closed_clause(Vehicle.driver_profile_id),
    )


def artwork_waiting_clause() -> ColumnElement[bool]:
    return and_(
        CampaignCreative.status == "pending_review",
        _open_campaign(CampaignCreative.campaign_id),
    )


def photos_waiting_clause() -> ColumnElement[bool]:
    """Installation photos awaiting review on an unfinished job of an open campaign."""
    live_job = (
        exists()
        .where(
            CampaignAssignment.id == InstallationEvidenceSubmission.assignment_id,
            _current_job(),
        )
        .correlate_except(CampaignAssignment)
    )
    return and_(
        InstallationEvidenceSubmission.status == "pending_review",
        live_job,
        _open_campaign(InstallationEvidenceSubmission.campaign_id),
    )


def changes_waiting_clause() -> ColumnElement[bool]:
    return and_(
        CampaignChangeRequest.status == "pending_admin",
        _open_campaign(CampaignChangeRequest.campaign_id),
    )


def changes_funding_clause() -> ColumnElement[bool]:
    return and_(
        CampaignChangeRequest.status == "pending_funding",
        _open_campaign(CampaignChangeRequest.campaign_id),
    )


def _latest_approved_installation(column: Any) -> Any:
    """The revision activation uses: the newest approved photos for this job's
    campaign, driver and car (current or expired). A newer replacement still
    in review does not hide it."""
    return (
        select(column)
        .where(
            InstallationEvidenceSubmission.assignment_id == CampaignAssignment.id,
            InstallationEvidenceSubmission.campaign_id == CampaignAssignment.campaign_id,
            InstallationEvidenceSubmission.driver_profile_id
            == CampaignAssignment.driver_profile_id,
            InstallationEvidenceSubmission.vehicle_id == CampaignAssignment.vehicle_id,
            InstallationEvidenceSubmission.status == "approved",
        )
        .order_by(
            InstallationEvidenceSubmission.revision.desc(),
            InstallationEvidenceSubmission.id.desc(),
        )
        .limit(1)
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )


def jobs_to_start_clause() -> ColumnElement[bool]:
    """Operations' jobs to start (CampaignAssignment rows): accepted, on a
    campaign that is open and has started (no start date counts as started, as
    activation treats it), its own end not passed, with approved installation
    photos, current or expired. The automatic start takes the ready ones; the
    rest stay with their blocker."""
    started = (
        exists()
        .where(
            Campaign.id == CampaignAssignment.campaign_id,
            campaign_status_expression().not_in(("cancelled", "finished")),
            or_(Campaign.start_at.is_(None), Campaign.start_at <= func.now()),
        )
        .correlate_except(Campaign)
    )
    from app.services.campaign_lifecycle import assignment_window_open

    return and_(
        CampaignAssignment.status == "accepted",
        assignment_window_open(),
        started,
        _latest_approved_installation(InstallationEvidenceSubmission.id).is_not(None),
    )


def jobs_to_start_since() -> Any:
    return _latest_approved_installation(InstallationEvidenceSubmission.reviewed_at)


# D233: the wrap is fitted within this many hours of the driver accepting the job.
FITTING_HOURS = 72


def first_fitting_clause() -> ColumnElement[bool]:
    """A job waiting for its first wrap (CampaignAssignment rows): accepted, on an open
    campaign, with no fitting photos waiting for review or ever approved. Photos
    sent back put the job in again; its time never moves."""
    from app.services.campaign_lifecycle import assignment_window_open

    fitted = (
        exists()
        .where(
            InstallationEvidenceSubmission.assignment_id == CampaignAssignment.id,
            InstallationEvidenceSubmission.status != "rejected",
        )
        .correlate_except(InstallationEvidenceSubmission)
    )
    return and_(
        CampaignAssignment.status == "accepted",
        CampaignAssignment.accepted_at.is_not(None),
        assignment_window_open(),
        ~fitted,
    )


def car_to_change_clause() -> ColumnElement[bool]:
    """A current job whose car still wears a design that another now replaces
    (CampaignAssignment rows), with no fitting photos waiting for review."""
    from app.services.design_changes import new_design

    in_review = (
        exists()
        .where(
            InstallationEvidenceSubmission.assignment_id == CampaignAssignment.id,
            InstallationEvidenceSubmission.status == "pending_review",
            InstallationEvidenceSubmission.creative_id == new_design(),
        )
        .correlate_except(InstallationEvidenceSubmission)
    )
    return and_(_current_job(), new_design().is_not(None), ~in_review)


def jobs_to_fit_clause() -> ColumnElement[bool]:
    """Operations' jobs to fit (CampaignAssignment rows): the first wrap, or a new
    design to put on in its place."""
    return or_(first_fitting_clause(), car_to_change_clause())


def jobs_to_fit_since() -> Any:
    """When the wait began: accepting the job for the first wrap, printing for a new design."""
    from app.services.design_changes import new_design

    return case(
        (first_fitting_clause(), CampaignAssignment.accepted_at),
        else_=new_design(CampaignDesignChange.printing_started_at),
    )


def designs_to_print_clause() -> ColumnElement[bool]:
    """New designs paid in full that Start printing accepts (CampaignDesignChange rows)."""
    printable = (
        exists()
        .where(CampaignCreative.id == CampaignDesignChange.creative_id, clean_creative_clause())
        .correlate_except(CampaignCreative)
    )
    paid = (
        exists()
        .where(
            CommercialTerms.design_change_id == CampaignDesignChange.id,
            _paid_in_full(),
            _design_paid_at().is_not(None),
        )
        .correlate_except(CommercialTerms)
    )
    running = (
        exists()
        .where(
            Campaign.id == CampaignDesignChange.campaign_id,
            campaign_status_expression().in_(OPEN_CAMPAIGN_STATUSES),
        )
        .correlate_except(Campaign)
    )
    return and_(
        CampaignDesignChange.printing_started_at.is_(None),
        CampaignDesignChange.closed_at.is_(None),
        printable,
        running,
        paid,
    )


def designs_not_printed_clause() -> ColumnElement[bool]:
    """Money held for a new design whose printing never started, on a campaign cancelled
    or ended (Invoice rows)."""
    held = (
        exists()
        .where(
            CommercialTerms.id == Invoice.commercial_terms_id,
            CampaignDesignChange.id == CommercialTerms.design_change_id,
            CampaignDesignChange.printing_started_at.is_(None),
            terms_money_held_clause(),
        )
        .correlate_except(CommercialTerms, CampaignDesignChange)
    )
    return and_(
        Invoice.status.in_((InvoiceStatus.ISSUED.value, InvoiceStatus.VOID.value)),
        ~_open_campaign(Invoice.campaign_id),
        held,
    )


def _design_paid_at() -> Any:
    return (
        select(func.max(ReceiptAllocation.allocated_at))
        .join(CommercialTerms, CommercialTerms.id == ReceiptAllocation.commercial_terms_id)
        .where(CommercialTerms.design_change_id == CampaignDesignChange.id, _active_allocation())
        .correlate(CampaignDesignChange)
        .scalar_subquery()
    )


def _job_running() -> ColumnElement[bool]:
    from app.services.campaign_lifecycle import assignment_window_open

    return and_(CampaignAssignment.status == "active", assignment_window_open())


def inactive_car_clause() -> ColumnElement[bool]:
    """A running job (active, campaign open) with an open inactivity flag.
    Flags on ended or cancelled jobs are neither counted nor listed. Nor are
    jobs on a paused campaign: no trip can start there, so the car is not at
    fault and a call to the driver changes nothing (REQ-374)."""
    campaign_paused = (
        select(Campaign.id)
        .where(Campaign.id == CampaignAssignment.campaign_id, Campaign.status == "paused")
        .correlate(CampaignAssignment)
        .exists()
    )
    flagged = (
        exists()
        .where(
            AssignmentActivityFlag.assignment_id == CampaignAssignment.id,
            AssignmentActivityFlag.status == "open",
        )
        .correlate_except(AssignmentActivityFlag)
    )
    return and_(_job_running(), flagged, ~campaign_paused)


def inactive_car_since() -> Any:
    return (
        select(func.min(AssignmentActivityFlag.created_at))
        .where(
            AssignmentActivityFlag.assignment_id == CampaignAssignment.id,
            AssignmentActivityFlag.status == "open",
        )
        .correlate(CampaignAssignment)
        .scalar_subquery()
    )


def vehicle_approval_end(vehicle_id: Any) -> Any:
    """When a car's approval ends: its newest approved revision, the revision
    the work gate reads. An older approval with a later date never counts. An
    expired approval keeps its end; a newer revision that is still waiting or
    was sent back does not hide it."""
    return (
        select(VehicleEvidenceReviewDecision.valid_until)
        .join(
            VehicleEvidenceSubmission,
            VehicleEvidenceSubmission.id == VehicleEvidenceReviewDecision.submission_id,
        )
        .where(
            VehicleEvidenceSubmission.vehicle_id == vehicle_id,
            VehicleEvidenceReviewDecision.decision == "approved",
        )
        .order_by(
            VehicleEvidenceSubmission.version.desc(),
            VehicleEvidenceReviewDecision.sequence.desc(),
        )
        .limit(1)
        .correlate_except(VehicleEvidenceSubmission, VehicleEvidenceReviewDecision)
        .scalar_subquery()
    )


def car_approval_valid_until() -> Any:
    """The approval end of the job's car (CampaignAssignment rows)."""
    return vehicle_approval_end(CampaignAssignment.vehicle_id)


def car_approval_expired_clause() -> ColumnElement[bool]:
    """A running job whose car approval has passed its end."""
    return and_(_job_running(), car_approval_valid_until() <= func.now())


def running_job_clause() -> ColumnElement[bool]:
    """A running job (CampaignAssignment rows): stored Active, on a campaign that
    is Active (not paused), neither past its end date. "Cars on running jobs",
    "Cars that drove today", the campaign list's running cars and the campaign
    record's "Cars on jobs" all use it (REQ-359 K3). The attention queues keep
    their own rules."""
    running_campaign = (
        exists()
        .where(
            Campaign.id == CampaignAssignment.campaign_id,
            campaign_status_expression() == "active",
        )
        .correlate_except(Campaign)
    )
    return and_(_job_running(), running_campaign)


def open_offer_clause() -> ColumnElement[bool]:
    """An offer waiting for the driver (CampaignAssignment rows): offered, not
    expired, on a campaign neither ended nor cancelled. The "Offers waiting"
    figure and Jobs > Offer sent both use it (REQ-359 K4)."""
    return and_(
        CampaignAssignment.status == "offered",
        or_(CampaignAssignment.expires_at.is_(None), CampaignAssignment.expires_at > func.now()),
        _open_campaign(CampaignAssignment.campaign_id),
    )


def current_job_or_offer_clause() -> ColumnElement[bool]:
    """A campaign record's Current cars (CampaignAssignment rows): offered (not
    expired), accepted or active, on a campaign neither ended nor cancelled; a
    paused campaign's jobs are current (REQ-359 T)."""
    from app.services.campaign_lifecycle import assignment_window_open

    return and_(
        CampaignAssignment.status.in_(("offered", "accepted", "active")),
        or_(
            CampaignAssignment.status != "offered",
            CampaignAssignment.expires_at.is_(None),
            CampaignAssignment.expires_at > func.now(),
        ),
        assignment_window_open(),
    )


# D117: a flagged trip not decided within this many days is late.
TRIP_REVIEW_DAYS = 7


def trip_review_late_clause(now: Any) -> ColumnElement[bool]:
    """An open flag detected at least seven days before `now` (FraudFlag rows):
    the Overview's "past the 7-day review" count and Reviews > Trips' Late
    filter (REQ-359 K1)."""
    return and_(
        FraudFlag.status == "open",
        FraudFlag.detected_at <= now - timedelta(days=TRIP_REVIEW_DAYS),
    )


def _current_job() -> ColumnElement[bool]:
    """An accepted or active job that has not ended, on a campaign that has neither ended
    nor been cancelled (CampaignAssignment rows)."""
    from app.services.campaign_lifecycle import assignment_window_open

    return and_(CampaignAssignment.status.in_(("accepted", "active")), assignment_window_open())


def on_a_job_clause() -> ColumnElement[bool]:
    """The driver (DriverProfile rows) holds a current job."""
    return (
        exists()
        .where(CampaignAssignment.driver_profile_id == DriverProfile.id, _current_job())
        .correlate_except(CampaignAssignment)
    )


async def current_jobs(
    session: AsyncSession, column: InstrumentedAttribute[UUID], identities: list[UUID]
) -> dict[UUID, dict[str, Any]]:
    """Each driver's or car's current job for a page of rows (`column` is the
    assignment's driver or vehicle id): a started job first, then the latest
    accepted. `started_at` is null until the job starts."""
    if not identities:
        return {}
    rows = await session.execute(
        select(
            column.label("owner_id"),
            CampaignAssignment.id.label("assignment_id"),
            CampaignAssignment.campaign_id,
            Campaign.name.label("campaign_name"),
            CampaignAssignment.vehicle_id,
            Vehicle.plate_number.label("plate"),
            CampaignAssignment.driver_profile_id,
            User.full_name.label("driver_name"),
            CampaignAssignment.activated_at.label("started_at"),
        )
        .join(Campaign, Campaign.id == CampaignAssignment.campaign_id)
        .join(Vehicle, Vehicle.id == CampaignAssignment.vehicle_id)
        .join(DriverProfile, DriverProfile.id == CampaignAssignment.driver_profile_id)
        .join(User, User.id == DriverProfile.user_id)
        .where(column.in_(identities), _current_job())
        .distinct(column)
        .order_by(
            column,
            (CampaignAssignment.status == "active").desc(),
            CampaignAssignment.accepted_at.desc().nulls_last(),
            CampaignAssignment.id,
        )
    )
    return {row["owner_id"]: dict(row) for row in rows.mappings()}


def campaign_submitted_at() -> Any:
    """When a campaign in review was last submitted (Campaign rows)."""
    submitted = (
        select(func.max(CampaignReviewEvent.created_at))
        .where(
            CampaignReviewEvent.campaign_id == Campaign.id,
            CampaignReviewEvent.new_status == "pending_review",
        )
        .correlate(Campaign)
        .scalar_subquery()
    )
    return func.coalesce(submitted, Campaign.updated_at)


def applying_clause() -> ColumnElement[bool]:
    """The applicants list population, per profile (DriverProfile rows): a
    pending application, or a staff-added pending profile with no application."""
    application = (
        select(DriverApplication.id)
        .where(DriverApplication.driver_profile_id == DriverProfile.id)
        .correlate_except(DriverApplication)
    )
    pending_application = application.where(DriverApplication.status == "pending").exists()
    no_application = ~application.exists()
    return or_(
        pending_application, and_(DriverProfile.onboarding_status == "pending", no_application)
    )


DRIVER_STAGES = (
    "applied",
    "approved",
    "available",
    "on_a_job",
    "needs_renewal",
    "suspended",
    "not_approved",
    "other",
)


def needs_renewal_clause() -> ColumnElement[bool]:
    """An approved (Active) driver whose approvals are not current (D221):
    they keep their standing but cannot take jobs until a document or car is
    renewed (DriverProfile rows)."""
    from app.services.vehicle_onboarding import driver_approvals_current_clause

    return and_(DriverProfile.onboarding_status == "active", ~driver_approvals_current_clause())


def driver_stage_expression() -> Any:
    """One stage per driver (DriverProfile joined to its User). The Overview's
    four pipeline stages are applied, approved, available and on_a_job, and
    each of them means the driver can work. `other` is an approved driver whose
    fleet is not active, or whose login is suspended or disabled."""
    from app.services.vehicle_onboarding import fleet_can_work_clause

    return case(
        (applying_clause(), "applied"),
        (DriverProfile.onboarding_status == "suspended", "suspended"),
        (DriverProfile.onboarding_status == "rejected", "not_approved"),
        (DriverProfile.onboarding_status != "active", "other"),
        (~fleet_can_work_clause(), "other"),
        (needs_renewal_clause(), "needs_renewal"),
        (User.status.not_in(("active", "invited")), "other"),
        (on_a_job_clause(), "on_a_job"),
        (User.status == "active", "available"),
        else_="approved",
    )


def _alert_clause(owner: StaffDepartment) -> ColumnElement[bool]:
    """Open alerts the department owns. A failed payment is counted once, in
    `failed_payments`, not again as an alert (REQ-346 round 3 F10)."""
    from app.services.automatic_payouts import alert_department_expression

    return and_(
        PayoutAutomaticAlert.resolved_at.is_(None),
        alert_department_expression() == owner.value,
        PayoutAutomaticAlert.kind != PayoutAutomaticAlertKind.FAILED_PAYMENT.value,
    )


def failed_payment_since() -> Any:
    return func.coalesce(PayoutBatchLine.last_provider_evidence_at, PayoutBatchLine.created_at)


def cancellation_request_clause() -> ColumnElement[bool]:
    """Operations' cancellation requests (Complaint rows): an unresolved
    request to cancel a campaign that can still be cancelled (approved, active
    or paused, not past its end, not cancelled). While this holds the request
    is Operations', whatever Customer Service replied (REQ-346 round 3 A7)."""
    cancellable = (
        exists()
        .where(
            Campaign.id == Complaint.campaign_id,
            Campaign.status.in_(("approved", "active", "paused")),
            campaign_status_expression().not_in(("cancelled", "finished")),
            ~exists().where(CampaignCancellation.campaign_id == Campaign.id),
        )
        .correlate_except(Campaign, CampaignCancellation)
    )
    return and_(
        Complaint.category == "campaign_cancellation",
        Complaint.status != "resolved",
        cancellable,
    )


def complaint_needs_reply_clause() -> ColumnElement[bool]:
    """Customer Service's complaints: open and not with Operations."""
    return and_(Complaint.status == "open", ~cancellation_request_clause())


def enquiry_waiting_clause() -> ColumnElement[bool]:
    return and_(CampaignEnquiry.organization_id.is_(None), CampaignEnquiry.closed_at.is_(None))


def _terms_campaign_open(*, finished_counts: bool) -> ColumnElement[bool]:
    closed = ("cancelled", "finished") if finished_counts else ("cancelled",)
    return (
        exists()
        .where(
            Campaign.id == CommercialTerms.campaign_id,
            campaign_status_expression().not_in(closed),
        )
        .correlate_except(Campaign)
    )


def to_invoice_clause() -> ColumnElement[bool]:
    """Finance's invoices to issue (CommercialTerms rows): accepted terms on a
    campaign not cancelled, with no issued invoice. A void invoice
    holds the terms' one invoice place, so it leaves the queue too. One-step
    Issue takes exactly these rows (anything else is INVOICE_NOT_DUE)."""
    invoiced = (
        exists()
        .where(
            Invoice.commercial_terms_id == CommercialTerms.id,
            Invoice.status.in_((InvoiceStatus.ISSUED.value, InvoiceStatus.VOID.value)),
        )
        .correlate_except(Invoice)
    )
    return and_(_terms_campaign_open(finished_counts=False), ~invoiced)


def _current_authorization_id() -> Any:
    """The authority in effect now for the terms' campaign (CommercialTerms rows)."""
    return (
        select(CampaignFinancialAuthorization.id)
        .where(
            CampaignFinancialAuthorization.campaign_id == CommercialTerms.campaign_id,
            CampaignFinancialAuthorization.effective_from <= func.now(),
        )
        .order_by(
            CampaignFinancialAuthorization.effective_from.desc(),
            CampaignFinancialAuthorization.revision_number.desc(),
        )
        .limit(1)
        .correlate(CommercialTerms)
        .scalar_subquery()
    )


def _active_allocation() -> ColumnElement[bool]:
    """A ReceiptAllocation whose receipt is confirmed and not reversed."""
    confirmed = exists().where(
        ReceiptLifecycleEvent.receipt_id == ReceiptAllocation.receipt_id,
        ReceiptLifecycleEvent.status == "confirmed",
    )
    reversed_ = exists().where(
        ReceiptLifecycleEvent.receipt_id == ReceiptAllocation.receipt_id,
        ReceiptLifecycleEvent.status == "reversed",
    )
    return and_(confirmed, ~reversed_)


def _uncovered_allocation() -> Any:
    """Active payment allocations to the terms (confirmed, not reversed) that the
    authority in effect now does not include (CommercialTerms rows)."""
    covered = exists().where(
        FinancialAuthorizationAllocation.receipt_allocation_id == ReceiptAllocation.id,
        FinancialAuthorizationAllocation.authorization_id == _current_authorization_id(),
    )
    return select(ReceiptAllocation.allocated_at).where(
        ReceiptAllocation.commercial_terms_id == CommercialTerms.id,
        _active_allocation(),
        ~covered,
    )


def _paid_in_full() -> ColumnElement[bool]:
    """Active payments cover the invoice after its credit and debit notes
    (CommercialTerms rows). The SQL twin of `billing.authority._fully_funded_at`."""
    paid = (
        select(func.coalesce(func.sum(ReceiptAllocation.amount), 0))
        .where(ReceiptAllocation.commercial_terms_id == CommercialTerms.id, _active_allocation())
        .correlate(CommercialTerms)
        .scalar_subquery()
    )
    signed_note = case(
        (
            InvoiceCorrection.correction_type == InvoiceCorrectionType.CREDIT_NOTE.value,
            -InvoiceCorrection.gross_amount,
        ),
        else_=InvoiceCorrection.gross_amount,
    )
    notes = (
        select(func.coalesce(func.sum(signed_note), 0))
        .where(InvoiceCorrection.invoice_id == Invoice.id)
        .correlate(Invoice)
        .scalar_subquery()
    )
    invoiced = (
        select(Invoice.gross_amount + notes)
        .where(Invoice.commercial_terms_id == CommercialTerms.id)
        .correlate(CommercialTerms)
        .scalar_subquery()
    )
    return paid >= func.coalesce(invoiced, CommercialTerms.gross_amount)


def to_fund_clause() -> ColumnElement[bool]:
    """Finance's funding to record (the campaign's own CommercialTerms rows), on a
    campaign not cancelled or finished: prepaid terms with an active payment allocation the
    authority in effect now does not include (so cash that replaced a reversed
    payment needs a new approval), or credit terms with no credit authority in
    effect now (an expired one does not count unless the invoice is paid in
    full, D207). The actions that clear it are the funding approvals (REQ-346
    round 3 A8, A13(8))."""
    credit_in_effect = exists().where(
        CampaignFinancialAuthorization.id == _current_authorization_id(),
        CampaignFinancialAuthorization.authority_type
        == FinancialAuthorityType.APPROVED_CREDIT.value,
        or_(CampaignFinancialAuthorization.credit_due_at > func.now(), _paid_in_full()),
    )
    return and_(
        CommercialTerms.design_change_id.is_(None),
        _terms_campaign_open(finished_counts=True),
        or_(
            and_(
                CommercialTerms.payment_class == PaymentClass.STANDARD_PREPAID.value,
                _uncovered_allocation().correlate(CommercialTerms).exists(),
            ),
            and_(
                CommercialTerms.payment_class == PaymentClass.APPROVED_CORPORATE_CREDIT.value,
                ~credit_in_effect,
            ),
        ),
    )


def to_fund_since() -> Any:
    first_uncovered = (
        _uncovered_allocation()
        .with_only_columns(func.min(ReceiptAllocation.allocated_at))
        .correlate(CommercialTerms)
        .scalar_subquery()
    )
    return func.coalesce(first_uncovered, CommercialTerms.accepted_at)


def _active_login() -> Any:
    return exists().where(
        OrganizationMembership.organization_id == AdvertiserOrganization.id,
        OrganizationMembership.status == "active",
    )


def _usable_invite() -> Any:
    """An unused, unexpired login link for one of the company's invited logins."""
    return exists().where(
        PasswordResetToken.organization_id == AdvertiserOrganization.id,
        PasswordResetToken.purpose == "advertiser_invite",
        PasswordResetToken.used_at.is_(None),
        PasswordResetToken.expires_at > func.now(),
        exists().where(
            OrganizationMembership.organization_id == AdvertiserOrganization.id,
            OrganizationMembership.user_id == PasswordResetToken.user_id,
            OrganizationMembership.status == "invited",
        ),
    )


def company_login_expression() -> Any:
    """One login state per company (AdvertiserOrganization rows): `suspended`
    (the login user is suspended), `active`, `invited` (a usable link),
    `expired` (only links that ran out), `none` (never invited). The record's
    login actions read it."""
    suspended = exists().where(
        OrganizationMembership.organization_id == AdvertiserOrganization.id,
        OrganizationMembership.status == "active",
        User.id == OrganizationMembership.user_id,
        User.status != "active",
    )
    invited = exists().where(
        OrganizationMembership.organization_id == AdvertiserOrganization.id,
        OrganizationMembership.status == "invited",
    )
    return case(
        (and_(_active_login(), suspended), "suspended"),
        (_active_login(), "active"),
        (_usable_invite(), "invited"),
        (invited, "expired"),
        else_="none",
    )


def company_status_expression() -> Any:
    """The one status word staff see for a company (AdvertiserOrganization
    rows), the company's own state first (REQ-359 V): `suspended`, `disabled`,
    then its login state (`company_login_expression`)."""
    return case(
        (AdvertiserOrganization.status == "suspended", "suspended"),
        (AdvertiserOrganization.status == "disabled", "disabled"),
        else_=company_login_expression(),
    )


def invite_needed_clause() -> ColumnElement[bool]:
    """Customer Service's invites (AdvertiserOrganization rows): an active
    company with no active login and no usable login link (expired, or none
    ever sent)."""
    return and_(
        AdvertiserOrganization.status == "active",
        ~_active_login(),
        ~_usable_invite(),
    )


def invite_needed_since() -> Any:
    last_expiry = (
        select(func.max(PasswordResetToken.expires_at))
        .where(
            PasswordResetToken.organization_id == AdvertiserOrganization.id,
            PasswordResetToken.purpose == "advertiser_invite",
        )
        .correlate(AdvertiserOrganization)
        .scalar_subquery()
    )
    return func.coalesce(last_expiry, AdvertiserOrganization.created_at)


def _sql_sources() -> dict[str, tuple[Any, ColumnElement[bool], Any]]:
    """Source id -> (count expression, waiting predicate, entered-waiting column)."""
    count = func.count()
    return {
        "people": (count, person_review_ready_clause(), person_waiting_since()),
        "cars": (
            count,
            car_review_ready_clause(),
            car_waiting_since(),
        ),
        "artwork": (count, artwork_waiting_clause(), CampaignCreative.created_at),
        "photos": (
            count,
            photos_waiting_clause(),
            InstallationEvidenceSubmission.submitted_at,
        ),
        "trips": (
            func.count(func.distinct(FraudFlag.trip_session_id)),
            FraudFlag.status == "open",
            FraudFlag.detected_at,
        ),
        "campaigns": (count, Campaign.status == "pending_review", campaign_submitted_at()),
        "changes": (count, changes_waiting_clause(), CampaignChangeRequest.created_at),
        "designs_to_print": (count, designs_to_print_clause(), _design_paid_at()),
        "jobs_to_fit": (count, jobs_to_fit_clause(), jobs_to_fit_since()),
        "jobs_to_start": (count, jobs_to_start_clause(), jobs_to_start_since()),
        "quotes": (count, open_quote_request_clause(), CommercialQuoteRequest.requested_at),
        "corrections": (
            count,
            PayoutCorrectionOrder.status == "draft",
            PayoutCorrectionOrder.created_at,
        ),
        "budget_paused": (count, budget_paused_clause(), _budget_paused_since()),
        "changes_funding": (
            count,
            changes_funding_clause(),
            func.coalesce(CampaignChangeRequest.reviewed_at, CampaignChangeRequest.created_at),
        ),
        "to_invoice": (count, to_invoice_clause(), CommercialTerms.accepted_at),
        "to_fund": (count, to_fund_clause(), to_fund_since()),
        "designs_not_printed": (count, designs_not_printed_clause(), Invoice.issued_at),
        "cancellation_requests": (count, cancellation_request_clause(), Complaint.created_at),
        "complaints": (count, complaint_needs_reply_clause(), Complaint.created_at),
        "disputes": (count, FraudDispute.status == "open", FraudDispute.created_at),
        "enquiries": (count, enquiry_waiting_clause(), CampaignEnquiry.created_at),
        "invites": (count, invite_needed_clause(), invite_needed_since()),
        **{
            source: (count, _alert_clause(owner), PayoutAutomaticAlert.created_at)
            for source, owner in ALERT_SOURCES.items()
        },
    }


def _budget_paused_since() -> Any:
    return (
        select(BudgetCampaignTransition.created_at)
        .where(BudgetCampaignTransition.campaign_id == Campaign.id)
        .order_by(BudgetCampaignTransition.created_at.desc(), BudgetCampaignTransition.id.desc())
        .limit(1)
        .correlate(Campaign)
        .scalar_subquery()
    )


async def work_sources(
    session: AsyncSession,
    *,
    departments: frozenset[StaffDepartment] | None = None,
    failed_payments: list[UUID] | None = None,
) -> list[WorkSource]:
    """Every work source (or only those the given departments own), in order.

    Super Admin owns every source, so passing a set that contains it returns all.
    `failed_payments` passes the failed payments already worked out in the
    same request (the Overview), so they are not worked out twice.
    """
    wanted = [
        source_id
        for source_id, owner in SOURCE_DEPARTMENTS.items()
        if departments is None or D.SUPER_ADMIN in departments or owner in departments
    ]
    sql = _sql_sources()
    selected = [source_id for source_id in wanted if source_id in sql]
    results: dict[str, tuple[int, datetime | None]] = {}
    if selected:
        columns = []
        for source_id in selected:
            count_expr, predicate, since = sql[source_id]
            subquery = select(count_expr.label("n"), func.min(since).label("oldest")).where(
                predicate
            )
            row = subquery.subquery(source_id)
            columns.append(select(row.c.n).scalar_subquery().label(f"{source_id}__n"))
            columns.append(select(row.c.oldest).scalar_subquery().label(f"{source_id}__o"))
        values = (await session.execute(select(*columns))).one()._mapping
        for source_id in selected:
            results[source_id] = (int(values[f"{source_id}__n"]), values[f"{source_id}__o"])
    if "bank_checks" in wanted:
        checks = [
            (await session.execute(select(func.count(), func.min(since)).where(waiting))).one()
            for waiting, since in (
                await driver_bank_checks(session),
                (fleet_bank_check_waiting_clause(), fleet_bank_sent_at()),
            )
        ]
        results["bank_checks"] = (
            sum(count for count, _ in checks),
            min((oldest for _, oldest in checks if oldest), default=None),
        )
    if "to_pay" in wanted:
        from app.services.payout_operations import payable_driver_rows

        to_pay = await payable_driver_rows(session, manual=True)
        results["to_pay"] = (len(to_pay), min((row["oldest_at"] for row in to_pay), default=None))
    if "failed_payments" in wanted:
        failed = (
            failed_payments
            if failed_payments is not None
            else list(await failed_payments_waiting(session))
        )
        since = (
            await session.scalar(
                select(func.min(failed_payment_since())).where(PayoutBatchLine.id.in_(failed))
            )
            if failed
            else None
        )
        results["failed_payments"] = (len(failed), since)
    if "refunds_due" in wanted:
        from app.services.finance_reads import refunds_due_rows

        refunds = await refunds_due_rows(session)
        results["refunds_due"] = (
            len(refunds),
            min((row["since"] for row in refunds), default=None),
        )
    if "contacts" in wanted:
        rows, total = await list_manual_driver_contact_tasks(
            session, limit=1, offset=0, history=False, open_only=True, oldest_first=True
        )
        results["contacts"] = (total, rows[0][0].created_at if rows else None)
    return [
        WorkSource(source_id, SOURCE_DEPARTMENTS[source_id], *results[source_id])
        for source_id in wanted
    ]
