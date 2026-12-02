"""Staff work sources: records waiting for a staff action, by owning department.

One predicate per source serves its count, its oldest waiting time and (where
the source has its own list filter) its list, so a menu count, a department's
"waiting" figure and the list behind it agree (REQ-346 R4).

Oldest uses the time the record entered its waiting state where one is stored:
applications, enquiries, complaints, disputes, changes, corrections, alerts,
contact tasks and car evidence use their creation time; photos their
submission time; trips the flag's detection time; quotes the request time;
bank checks the identity-and-bank submission's creation time; budget pauses
the pause transition's time. Campaigns in review and other pauses have no
stored entry time, so their last update time stands in.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import ColumnElement, and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.staff_access import StaffDepartment
from app.models.billing import BudgetCampaignTransition, CommercialQuoteRequest
from app.models.campaign import Campaign, CampaignCreative
from app.models.campaign_change import CampaignChangeRequest
from app.models.campaign_enquiry import CampaignEnquiry
from app.models.complaint import Complaint
from app.models.disbursement import PayoutAutomaticAlert, PayoutBatch
from app.models.driver_application import DriverApplication
from app.models.fraud_dispute import FraudDispute
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.models.kyc import DriverKycSubmission, KycSubmissionStatus, VehicleEvidenceSubmission
from app.models.payee import PayeeBankAccountPayoutVerification
from app.models.payout import PayoutCorrectionOrder
from app.models.trip_analytics import FraudFlag
from app.models.vehicle import Vehicle
from app.services.billing.quotes import open_quote_request_clause
from app.services.campaign_lifecycle import campaign_status_expression
from app.services.contacts import list_manual_driver_contact_tasks
from app.services.payout_operations import payout_batch_waiting_clause
from app.services.vehicles import pending_vehicle_review_clause

D = StaffDepartment

# Source id -> owning department, in display order.
SOURCE_DEPARTMENTS: dict[str, StaffDepartment] = {
    "applications": D.COMPLIANCE,
    "cars": D.COMPLIANCE,
    "artwork": D.COMPLIANCE,
    "photos": D.COMPLIANCE,
    "trips": D.COMPLIANCE,
    "campaigns": D.OPERATIONS,
    "changes": D.OPERATIONS,
    "paused": D.OPERATIONS,
    "tracking_alerts": D.OPERATIONS,
    "bank_checks": D.FINANCE,
    "quotes": D.FINANCE,
    "batches": D.FINANCE,
    "payment_alerts": D.FINANCE,
    "corrections": D.FINANCE,
    "budget_paused": D.FINANCE,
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


def other_paused_clause() -> ColumnElement[bool]:
    action = latest_budget_transition_action()
    return and_(_still_paused(), or_(action.is_(None), action != "pause"))


def _latest_kyc_submission() -> Any:
    return (
        select(DriverKycSubmission.id)
        .where(DriverKycSubmission.driver_profile_id == DriverApplication.driver_profile_id)
        .order_by(DriverKycSubmission.version.desc())
        .limit(1)
        .correlate(DriverApplication)
        .scalar_subquery()
    )


def bank_check_waiting_clause() -> ColumnElement[bool]:
    """A pending application whose current identity-and-bank submission awaits
    review and whose bank account version has no payout verification yet."""
    verified = (
        select(PayeeBankAccountPayoutVerification.id)
        .where(
            PayeeBankAccountPayoutVerification.bank_account_version_id
            == DriverKycSubmission.bank_account_version_id
        )
        .correlate(DriverKycSubmission)
        .exists()
    )
    waiting_submission = (
        select(DriverKycSubmission.id)
        .where(
            DriverKycSubmission.id == _latest_kyc_submission(),
            DriverKycSubmission.status == KycSubmissionStatus.PENDING_REVIEW.value,
            ~verified,
        )
        .correlate(DriverApplication)
        .exists()
    )
    return and_(DriverApplication.status == "pending", waiting_submission)


def _bank_check_since() -> Any:
    return (
        select(DriverKycSubmission.created_at)
        .where(DriverKycSubmission.id == _latest_kyc_submission())
        .correlate(DriverApplication)
        .scalar_subquery()
    )


def _vehicle_waiting_since() -> Any:
    latest = (
        select(VehicleEvidenceSubmission.created_at)
        .where(VehicleEvidenceSubmission.vehicle_id == Vehicle.id)
        .order_by(VehicleEvidenceSubmission.version.desc())
        .limit(1)
        .correlate(Vehicle)
        .scalar_subquery()
    )
    return func.coalesce(latest, Vehicle.created_at)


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
        "applications": (
            count,
            DriverApplication.status == "pending",
            DriverApplication.created_at,
        ),
        "cars": (count, pending_vehicle_review_clause(), _vehicle_waiting_since()),
        "artwork": (
            count,
            CampaignCreative.status == "pending_review",
            CampaignCreative.created_at,
        ),
        "photos": (
            count,
            InstallationEvidenceSubmission.status == "pending_review",
            InstallationEvidenceSubmission.submitted_at,
        ),
        "trips": (
            func.count(func.distinct(FraudFlag.trip_session_id)),
            FraudFlag.status == "open",
            FraudFlag.detected_at,
        ),
        "campaigns": (count, Campaign.status == "pending_review", Campaign.updated_at),
        "changes": (
            count,
            CampaignChangeRequest.status == "pending_admin",
            CampaignChangeRequest.created_at,
        ),
        "paused": (count, other_paused_clause(), Campaign.updated_at),
        "bank_checks": (count, bank_check_waiting_clause(), _bank_check_since()),
        "quotes": (count, open_quote_request_clause(), CommercialQuoteRequest.requested_at),
        "batches": (count, payout_batch_waiting_clause(), PayoutBatch.created_at),
        "corrections": (
            count,
            PayoutCorrectionOrder.status == "draft",
            PayoutCorrectionOrder.created_at,
        ),
        "budget_paused": (count, budget_paused_clause(), _budget_paused_since()),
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
