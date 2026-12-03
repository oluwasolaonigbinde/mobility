"""Staff work sources: records waiting for a staff action, by owning department.

One predicate per source serves its count, its oldest waiting time and (where
the source has its own list filter) its list, so a menu count, a department's
"waiting" figure and the list behind it agree (REQ-346 R4).

"Waiting" means a staff action is possible now: a record waiting on the driver,
the advertiser or another department, or on a cancelled or ended campaign, is
in no source (REQ-346 round 2).

Oldest uses the time the record entered its waiting state where one is stored:
people and bank checks the identity-and-bank submission's creation time; cars
their latest submission's; enquiries, complaints, disputes, changes,
corrections, alerts, contact tasks and artwork their creation time; photos
their submission time; jobs to start the photo approval time; changes waiting
for funding their decision time; trips the flag's detection time; quotes the
request time; budget pauses the pause transition's time; campaigns in review
their latest submission for review.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, and_, case, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.core.staff_access import StaffDepartment
from app.models.assignment_activity import AssignmentActivityFlag
from app.models.billing import BudgetCampaignTransition, CommercialQuoteRequest
from app.models.campaign import Campaign, CampaignCreative, CampaignReviewEvent
from app.models.campaign_assignment import CampaignAssignment
from app.models.campaign_change import CampaignChangeRequest
from app.models.campaign_enquiry import CampaignEnquiry
from app.models.complaint import Complaint
from app.models.disbursement import PayoutAutomaticAlert, PayoutBatch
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
from app.models.payee import PayeeBankAccountPayoutVerification
from app.models.payout import PayoutCorrectionOrder
from app.models.trip_analytics import FraudFlag
from app.models.user import User
from app.models.vehicle import Vehicle
from app.services.billing.quotes import open_quote_request_clause
from app.services.campaign_lifecycle import campaign_status_expression
from app.services.contacts import list_manual_driver_contact_tasks
from app.services.payout_operations import payout_batch_waiting_clause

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
    "jobs_to_start": D.OPERATIONS,
    "tracking_alerts": D.OPERATIONS,
    "bank_checks": D.FINANCE,
    "quotes": D.FINANCE,
    "batches": D.FINANCE,
    "payment_alerts": D.FINANCE,
    "corrections": D.FINANCE,
    "budget_paused": D.FINANCE,
    "changes_funding": D.FINANCE,
    "complaints": D.CUSTOMER_SERVICE,
    "contacts": D.CUSTOMER_SERVICE,
    "disputes": D.CUSTOMER_SERVICE,
    "enquiries": D.CUSTOMER_SERVICE,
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
    waiting = (
        select(DriverKycSubmission.id)
        .where(
            DriverKycSubmission.id == _latest_kyc_submission_id(),
            DriverKycSubmission.status == KycSubmissionStatus.PENDING_REVIEW.value,
            verified if bank_checked else ~verified,
        )
        .correlate(DriverProfile)
        .exists()
    )
    return and_(DriverProfile.onboarding_status != "rejected", waiting)


def person_review_ready_clause() -> ColumnElement[bool]:
    """Compliance's people (DriverProfile rows): the driver's latest
    identity-and-bank submission awaits review and Finance has checked its bank
    account. Applicants and renewals of approved drivers alike."""
    return _person_submission_waiting(bank_checked=True)


def bank_check_waiting_clause() -> ColumnElement[bool]:
    """Finance's bank checks (DriverProfile rows): the latest submission awaits
    review and its bank account has no payout check yet."""
    return _person_submission_waiting(bank_checked=False)


def person_waiting_since() -> Any:
    return (
        select(DriverKycSubmission.created_at)
        .where(DriverKycSubmission.id == _latest_kyc_submission_id())
        .correlate(DriverProfile)
        .scalar_subquery()
    )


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
            CampaignAssignment.status.in_(("accepted", "active")),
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
    activation treats it), with approved installation photos, current or
    expired. The automatic start takes the ready ones; the rest stay with
    their blocker."""
    started = (
        exists()
        .where(
            Campaign.id == CampaignAssignment.campaign_id,
            campaign_status_expression().not_in(("cancelled", "finished")),
            or_(Campaign.start_at.is_(None), Campaign.start_at <= func.now()),
        )
        .correlate_except(Campaign)
    )
    return and_(
        CampaignAssignment.status == "accepted",
        started,
        _latest_approved_installation(InstallationEvidenceSubmission.id).is_not(None),
    )


def jobs_to_start_since() -> Any:
    return _latest_approved_installation(InstallationEvidenceSubmission.reviewed_at)


def _job_running() -> ColumnElement[bool]:
    from app.services.campaign_lifecycle import assignment_window_open

    return and_(CampaignAssignment.status == "active", assignment_window_open())


def inactive_car_clause() -> ColumnElement[bool]:
    """A running job (active, campaign open) with an open inactivity flag.
    Flags on ended or cancelled jobs are neither counted nor listed."""
    flagged = (
        exists()
        .where(
            AssignmentActivityFlag.assignment_id == CampaignAssignment.id,
            AssignmentActivityFlag.status == "open",
        )
        .correlate_except(AssignmentActivityFlag)
    )
    return and_(_job_running(), flagged)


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


def _current_job() -> ColumnElement[bool]:
    """An accepted or active job on a campaign that has neither ended nor been
    cancelled (CampaignAssignment rows)."""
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
    "suspended",
    "not_approved",
    "other",
)


def driver_stage_expression() -> Any:
    """One stage per driver (DriverProfile joined to its User). The Overview's
    four pipeline stages are applied, approved, available and on_a_job."""
    return case(
        (applying_clause(), "applied"),
        (DriverProfile.onboarding_status == "suspended", "suspended"),
        (DriverProfile.onboarding_status == "rejected", "not_approved"),
        (DriverProfile.onboarding_status != "active", "other"),
        (on_a_job_clause(), "on_a_job"),
        (User.status == "active", "available"),
        (User.status == "invited", "approved"),
        else_="other",
    )


def _alert_clause(owner: StaffDepartment) -> ColumnElement[bool]:
    from app.services.automatic_payouts import alert_department_expression

    return and_(
        PayoutAutomaticAlert.resolved_at.is_(None),
        alert_department_expression() == owner.value,
    )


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
        "jobs_to_start": (count, jobs_to_start_clause(), jobs_to_start_since()),
        "bank_checks": (count, bank_check_waiting_clause(), person_waiting_since()),
        "quotes": (count, open_quote_request_clause(), CommercialQuoteRequest.requested_at),
        "batches": (count, payout_batch_waiting_clause(), PayoutBatch.created_at),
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
        "complaints": (count, Complaint.status == "open", Complaint.created_at),
        "disputes": (count, FraudDispute.status == "open", FraudDispute.created_at),
        "enquiries": (count, CampaignEnquiry.organization_id.is_(None), CampaignEnquiry.created_at),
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
    session: AsyncSession, *, departments: frozenset[StaffDepartment] | None = None
) -> list[WorkSource]:
    """Every work source (or only those the given departments own), in order.

    Super Admin owns every source, so passing a set that contains it returns all.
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
    if "contacts" in wanted:
        rows, total = await list_manual_driver_contact_tasks(
            session, limit=1, offset=0, history=False, open_only=True, oldest_first=True
        )
        results["contacts"] = (total, rows[0][0].created_at if rows else None)
    return [
        WorkSource(source_id, SOURCE_DEPARTMENTS[source_id], *results[source_id])
        for source_id in wanted
    ]
