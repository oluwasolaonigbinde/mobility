"""Staff departments and the capabilities each one holds (REQ-346).

This is the one code table: every staff route and every in-transaction staff
check names a capability from here. Super Admin holds every capability. A
staff login with no department holds nothing. The two automatic accounts hold
no department; they keep their own identity-based authority.
"""

from collections.abc import Iterable
from enum import StrEnum

from starlette import status

from app.core.errors import AppError


class StaffDepartment(StrEnum):
    SUPER_ADMIN = "super_admin"
    OPERATIONS = "operations"
    COMPLIANCE = "compliance"
    FINANCE = "finance"
    CUSTOMER_SERVICE = "customer_service"


class Capability(StrEnum):
    STAFF_READ = "staff.read"
    STAFF_MANAGE = "staff.manage"
    AUDIT_READ_ALL = "audit.read_all"
    SYSTEM_TOOLS = "system.tools"
    OVERVIEW_READ = "overview.read"
    IDENTITY_DECIDE = "identity.decide"
    IDENTITY_REVEAL = "identity.reveal"
    VEHICLE_DOCUMENTS_DECIDE = "vehicle_documents.decide"
    ARTWORK_REVIEW = "artwork.review"
    INSTALLATION_REVIEW = "installation.review"
    TRIP_CHECKS_DECIDE = "trip_checks.decide"
    ROUTES_VIEW = "routes.view"
    REVIEW_FILES_VIEW = "review_files.view"
    DRIVERS_STATUS = "drivers.status"
    DRIVERS_MANAGE = "drivers.manage"
    ASSIGNMENTS_MANAGE = "assignments.manage"
    INSTALLATION_SUBMIT = "installation.submit"
    CAMPAIGNS_REVIEW = "campaigns.review"
    CAMPAIGNS_OPERATE = "campaigns.operate"
    CAMPAIGNS_CANCEL = "campaigns.cancel"
    REPORTS_DOWNLOAD = "reports.download"
    BANK_MANAGE = "bank.manage"
    BANK_REVEAL = "bank.reveal"
    QUOTES_MANAGE = "quotes.manage"
    INVOICES_MANAGE = "invoices.manage"
    RECEIPTS_MANAGE = "receipts.manage"
    SETTLEMENTS_RECORD = "settlements.record"
    FUNDING_APPROVE = "funding.approve"
    BUDGET_RESUME = "budget.resume"
    PAY_TERMS_MANAGE = "pay_terms.manage"
    PAYOUTS_PREPARE = "payouts.prepare"
    PAYOUTS_APPROVE = "payouts.approve"
    PAYOUTS_AUTOMATIC = "payouts.automatic"
    PAY_CORRECTIONS_MANAGE = "pay_corrections.manage"
    ADVERTISERS_BILLING_DETAILS = "advertisers.billing_details"
    ADVERTISERS_MANAGE = "advertisers.manage"
    COMPLAINTS_HANDLE = "complaints.handle"
    DISPUTES_REPLY = "disputes.reply"
    DRIVER_CONTACT_MANAGE = "driver_contact.manage"


C = Capability
_SHARED = frozenset({C.STAFF_READ, C.REVIEW_FILES_VIEW})

DEPARTMENT_CAPABILITIES: dict[StaffDepartment, frozenset[Capability]] = {
    StaffDepartment.SUPER_ADMIN: frozenset(Capability),
    StaffDepartment.OPERATIONS: _SHARED
    | {
        C.DRIVERS_STATUS,
        C.DRIVERS_MANAGE,
        C.ASSIGNMENTS_MANAGE,
        C.INSTALLATION_SUBMIT,
        C.CAMPAIGNS_REVIEW,
        C.CAMPAIGNS_OPERATE,
        C.CAMPAIGNS_CANCEL,
        C.REPORTS_DOWNLOAD,
    },
    StaffDepartment.COMPLIANCE: _SHARED
    | {
        C.IDENTITY_DECIDE,
        C.IDENTITY_REVEAL,
        C.VEHICLE_DOCUMENTS_DECIDE,
        C.ARTWORK_REVIEW,
        C.INSTALLATION_REVIEW,
        C.TRIP_CHECKS_DECIDE,
        C.ROUTES_VIEW,
        C.DRIVERS_STATUS,
    },
    StaffDepartment.FINANCE: _SHARED
    | {
        C.BANK_MANAGE,
        C.BANK_REVEAL,
        C.QUOTES_MANAGE,
        C.INVOICES_MANAGE,
        C.RECEIPTS_MANAGE,
        C.SETTLEMENTS_RECORD,
        C.FUNDING_APPROVE,
        C.BUDGET_RESUME,
        C.PAY_TERMS_MANAGE,
        C.PAYOUTS_PREPARE,
        C.PAYOUTS_APPROVE,
        C.PAYOUTS_AUTOMATIC,
        C.PAY_CORRECTIONS_MANAGE,
        C.ADVERTISERS_BILLING_DETAILS,
    },
    StaffDepartment.CUSTOMER_SERVICE: _SHARED
    | {
        C.REPORTS_DOWNLOAD,
        C.ADVERTISERS_BILLING_DETAILS,
        C.ADVERTISERS_MANAGE,
        C.COMPLAINTS_HANDLE,
        C.DISPUTES_REPLY,
        C.DRIVER_CONTACT_MANAGE,
    },
}

DEPARTMENT_VALUES: tuple[str, ...] = tuple(item.value for item in StaffDepartment)


def parse_departments(values: Iterable[str] | None) -> frozenset[StaffDepartment]:
    """Known departments from stored values; unknown values grant nothing."""
    known: set[StaffDepartment] = set()
    for value in values or ():
        try:
            known.add(StaffDepartment(value))
        except ValueError:
            continue
    return frozenset(known)


def capabilities_of(departments: Iterable[str] | None) -> frozenset[Capability]:
    held: set[Capability] = set()
    for department in parse_departments(departments):
        held |= DEPARTMENT_CAPABILITIES[department]
    return frozenset(held)


def holds(departments: Iterable[str] | None, capability: Capability) -> bool:
    return capability in capabilities_of(departments)


def departments_holding(capability: Capability) -> tuple[StaffDepartment, ...]:
    """Departments that hold a capability, most specific first (Super Admin last)."""
    owners = [
        department
        for department in StaffDepartment
        if department is not StaffDepartment.SUPER_ADMIN
        and capability in DEPARTMENT_CAPABILITIES[department]
    ]
    return (*owners, StaffDepartment.SUPER_ADMIN)


def sorted_departments(values: Iterable[str]) -> list[str]:
    """Stable order for storage and display: the enum order."""
    wanted = parse_departments(values)
    return [department.value for department in StaffDepartment if department in wanted]


# Automatic payout alerts: who owns each kind (and, for system health alerts,
# each check). Unknown kinds and checks belong to Super Admin (fail closed).
HEALTH_CHECKS_BY_DEPARTMENT: dict[StaffDepartment, frozenset[str]] = {
    StaffDepartment.FINANCE: frozenset(
        {"stuck_payouts", "paused_payouts", "stopped_payment_events"}
    ),
    # REQ-346 round 2: GPS-rate and GPS-telemetry alerts belong to Super Admin.
    StaffDepartment.OPERATIONS: frozenset({"stale_trips"}),
}
_FINANCE_ALERT_KINDS = frozenset(
    {
        "failed_payment",
        "duplicate_payment",
        "weekly_limit",
        "run_failed",
        "submission_blocked",
        "unpriced_trip",
    }
)


def alert_department(kind: str, check: object) -> StaffDepartment:
    if kind in _FINANCE_ALERT_KINDS:
        return StaffDepartment.FINANCE
    if kind == "business_health":
        for department, checks in HEALTH_CHECKS_BY_DEPARTMENT.items():
            if check in checks:
                return department
    return StaffDepartment.SUPER_ADMIN


ALERT_DEPARTMENT_CAPABILITY: dict[StaffDepartment, Capability] = {
    StaffDepartment.FINANCE: Capability.PAYOUTS_AUTOMATIC,
    StaffDepartment.OPERATIONS: Capability.CAMPAIGNS_OPERATE,
    StaffDepartment.SUPER_ADMIN: Capability.SYSTEM_TOOLS,
}


def alert_capability(kind: str, check: object) -> Capability:
    return ALERT_DEPARTMENT_CAPABILITY[alert_department(kind, check)]


def alert_departments_visible_to(departments: Iterable[str] | None) -> frozenset[StaffDepartment]:
    """Alert owners whose alerts this staff member may see and resolve."""
    held = capabilities_of(departments)
    return frozenset(
        owner for owner, capability in ALERT_DEPARTMENT_CAPABILITY.items() if capability in held
    )


def department_refusal(capabilities: Iterable[Capability]) -> AppError:
    """403 FORBIDDEN_DEPARTMENT naming the departments that own the action."""
    owners: list[str] = []
    for capability in capabilities:
        for department in departments_holding(capability):
            if department.value not in owners:
                owners.append(department.value)
    return AppError(
        "FORBIDDEN_DEPARTMENT",
        "This belongs to another department",
        status_code=status.HTTP_403_FORBIDDEN,
        details={"departments": sorted_departments(owners)},
    )
