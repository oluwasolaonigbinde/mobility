"""Route-table-driven audit coverage (S4, §6.4.9).

Every mutating route must appear in exactly one of:
- AUDITED: writes audit_events in the same transaction as its mutation;
- EXEMPT: a named, reasoned exemption (approved architecture exception);
- KNOWN_UNAUDITED: pre-existing gaps outside S4's approved backfill scope
  (trips/trip_analytics/impressions were the documented §6.4.9 note; these
  were discovered during S4 and are recorded in the residual honesty note).

An unregistered mutating route fails this test, so future omissions are
impossible to add silently.
"""

import asyncio
from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi.routing import APIRoute
from sqlalchemy import func, select
from starlette import status as http_status
from test_trips import (
    create_trip_ready_graph,
    driver_headers,
    ping_payload,
    start_trip,
)

from app.main import create_app
from app.models.audit import AuditEvent
from app.schemas.trips import TripEvidenceManifestEntryCreate
from app.services.audit import create_audit_event
from app.services.trip_evidence import manifest_root

AUDITED = {
    ("POST", "/api/v1/auth/advertiser-invite/complete"): "advertiser.login_invite.completed",
    ("POST", "/api/v1/auth/register-advertiser"): "company.registration.requested",
    ("POST", "/api/v1/auth/register-fleet"): "company.registration.requested",
    ("POST", "/api/v1/auth/driver-onboarding/leave-fleet"): "driver.fleet_left",
    ("POST", "/api/v1/fleet/bank-account"): "fleet.bank_account.captured",
    ("POST", "/api/v1/fleet/join-code"): "fleet.join_code.replaced",
    ("POST", "/api/v1/admin/fleets/{fleet_id}/bank-account/confirm"): (
        "admin.fleet.bank_account_confirmed"
    ),
    ("POST", "/api/v1/admin/fleets/{fleet_id}/bank-account/refuse"): (
        "admin.fleet.bank_account_refused"
    ),
    ("POST", "/api/v1/admin/fleets/{fleet_id}/suspend"): "admin.fleet.suspended",
    ("POST", "/api/v1/admin/fleets/{fleet_id}/restore"): "admin.fleet.restored",
    ("POST", "/api/v1/admin/drivers/{driver_profile_id}/fleet"): "admin.driver.fleet_changed",
    ("POST", "/api/v1/auth/company-registration/complete"): ("company.registration.completed"),
    (
        "POST",
        "/api/v1/admin/advertiser-organizations/{organization_id}/login-invite",
    ): "advertiser.login_invite.sent",
    # S9/S10/D118: one report; retained issued-file downloads above remain.
    ("POST", "/api/v1/advertiser/reports"): "campaign_report.requested",
    (
        "POST",
        "/api/v1/advertiser/reports/{report_id}/artifacts/{artifact_format}/download",
    ): "stored_file.read|campaign_report.downloaded",
    (
        "POST",
        "/api/v1/admin/reports/{report_id}/artifacts/{artifact_format}/download",
    ): "stored_file.read|campaign_report.downloaded",
    ("POST", "/api/v1/admin/earnings-ledger/{entry_id}/negative-adjustments"): (
        "admin.earnings.negative_adjustment"
    ),
    (
        "PUT",
        "/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}/website",
    ): "creative.website_updated",
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/cancel"): "admin.campaign.cancelled",
    (
        "POST",
        "/api/v1/driver/campaign-assignments/{assignment_id}/artwork/download",
    ): "stored_file.read",
    ("POST", "/api/v1/campaign-enquiries"): "campaign_enquiry.received",
    (
        "POST",
        "/api/v1/admin/campaign-enquiries/{enquiry_id}/create-advertiser",
    ): "campaign_enquiry.converted",
    ("POST", "/api/v1/admin/campaign-enquiries/{enquiry_id}/close"): (
        "admin.campaign_enquiry.closed"
    ),
    (
        "POST",
        "/api/v1/admin/campaigns/{campaign_id}/reports/re-run",
    ): "campaign_report.requested|campaign_report.rerun",
    ("POST", "/api/v1/auth/login"): "auth.login.*",
    ("POST", "/api/v1/auth/change-password"): "auth.password.*",
    ("POST", "/api/v1/auth/password-reset/request"): "auth.password_reset.requested",
    ("POST", "/api/v1/auth/password-reset/complete"): "auth.password_reset.completed",
    (
        "POST",
        "/api/v1/auth/driver-onboarding-access/request",
    ): "auth.driver_onboarding_access.renewed",
    (
        "POST",
        "/api/v1/auth/driver-account-setup/complete",
    ): "auth.driver_account_setup.completed",
    ("POST", "/api/v1/auth/refresh"): "auth.session.refreshed",
    ("POST", "/api/v1/auth/logout"): "auth.session.revoked",
    ("POST", "/api/v1/auth/register-driver"): "auth.driver_application.created",
    ("POST", "/api/v1/admin/users"): "admin.user.created",
    ("PATCH", "/api/v1/admin/users/{user_id}"): "admin.user.updated",
    (
        "POST",
        "/api/v1/admin/users/{user_id}/temporary-password",
    ): "admin.user.temporary_password_set",
    ("POST", "/api/v1/admin/advertiser-organizations"): ("admin.advertiser_organization.created"),
    ("POST", "/api/v1/admin/drivers"): "admin.driver_application.created",
    ("PATCH", "/api/v1/admin/drivers/{driver_profile_id}"): "admin.driver_profile.updated",
    (
        "POST",
        "/api/v1/admin/drivers/{driver_profile_id}/paintings",
    ): "admin.driver_painting.recorded",
    ("POST", "/api/v1/admin/drivers/{user_id}/vehicles"): "admin.vehicle.created",
    ("PATCH", "/api/v1/admin/vehicles/{vehicle_id}"): "admin.vehicle.updated",
    ("POST", "/api/v1/admin/campaign-assignments"): "admin.campaign_assignment.created",
    # An accepted or running job is cancelled; an offer not yet accepted is withdrawn.
    ("POST", "/api/v1/admin/campaign-assignments/{assignment_id}/cancel"): (
        "admin.campaign_assignment.cancelled",
        "admin.campaign_assignment.withdrawn",
    ),
    ("POST", "/api/v1/admin/campaign-assignments/{assignment_id}/activate"): (
        "admin.campaign_assignment.activated"
    ),
    ("POST", "/api/v1/advertiser/campaigns"): "advertiser.campaign.created",
    (
        "POST",
        "/api/v1/advertiser/campaigns/{campaign_id}/change-requests",
    ): "advertiser.campaign_change.requested|campaign.change.applied",
    (
        "POST",
        "/api/v1/admin/campaign-change-requests/{request_id}/approve",
    ): "campaign.change.applied|admin.campaign_change.pending_funding",
    (
        "POST",
        "/api/v1/admin/campaign-change-requests/{request_id}/reject",
    ): "admin.campaign_change.rejected",
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/free-extension"): (
        "admin.campaign.free_extension|campaign.change.applied"
    ),
    ("POST", "/api/v1/advertiser/campaigns/{campaign_id}/design-changes"): (
        "advertiser.campaign_design_change.requested"
    ),
    ("POST", "/api/v1/advertiser/design-changes/{change_id}/withdraw"): (
        "advertiser.campaign_design_change.withdrawn"
    ),
    ("POST", "/api/v1/admin/design-changes/{change_id}/close"): (
        "admin.campaign_design_change.closed"
    ),
    ("POST", "/api/v1/admin/design-changes/{change_id}/start-printing"): (
        "admin.campaign_design_change.printing_started"
    ),
    ("POST", "/api/v1/admin/design-changes/{change_id}/finish"): (
        "admin.campaign_design_change.finished"
    ),
    ("PATCH", "/api/v1/advertiser/campaigns/{campaign_id}"): "advertiser.campaign.updated",
    ("POST", "/api/v1/advertiser/campaigns/{campaign_id}/submit"): (
        "advertiser.campaign.submitted_for_review"
    ),
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/approve"): "admin.campaign.approved",
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/reject"): "admin.campaign.rejected",
    # The preference change is an organization-authority mutation and is
    # audited atomically by the notification-preference service.
    ("PATCH", "/api/v1/advertiser/notification-preferences"): (
        "advertiser_notification_preferences.updated"
    ),
    ("POST", "/api/v1/advertiser/campaigns/{campaign_id}/creatives"): (
        "advertiser.campaign_creative.created"
    ),
    ("POST", "/api/v1/advertiser/files/uploads"): "stored_file.upload_requested",
    (
        "POST",
        "/api/v1/advertiser/files/uploads/{upload_id}/confirm",
    ): "stored_file.confirmed",
    (
        "POST",
        "/api/v1/advertiser/files/{file_id}/download",
    ): "stored_file.read",
    ("POST", "/api/v1/admin/files/{file_id}/download"): "stored_file.read",
    ("POST", "/api/v1/driver/files/uploads"): "stored_file.upload_requested",
    (
        "POST",
        "/api/v1/driver/files/uploads/{upload_id}/confirm",
    ): "stored_file.confirmed",
    (
        "POST",
        "/api/v1/admin/campaign-assignments/{assignment_id}/files/uploads",
    ): "stored_file.upload_requested",
    (
        "POST",
        "/api/v1/admin/campaign-assignments/{assignment_id}/files/uploads/{upload_id}/confirm",
    ): "stored_file.confirmed",
    (
        "POST",
        "/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence",
    ): "installation_evidence.submitted",
    (
        "POST",
        "/api/v1/admin/campaign-assignments/{assignment_id}/installation-evidence",
    ): "installation_evidence.submitted",
    (
        "POST",
        "/api/v1/admin/installation-evidence/{submission_id}/approve",
    ): "installation_evidence.approved",
    (
        "POST",
        "/api/v1/admin/installation-evidence/{submission_id}/reject",
    ): "installation_evidence.rejected",
    (
        "POST",
        "/api/v1/admin/evidence-verifications/physical-spot-checks",
    ): "evidence_verification.spot_check_recorded",
    ("POST", "/api/v1/driver/kyc/submissions"): "driver.kyc.submitted",
    ("PATCH", "/api/v1/driver/profile"): "driver.profile.updated",
    ("POST", "/api/v1/driver/campaign-assignments/{assignment_id}/accept"): (
        "driver.campaign_assignment.accepted"
    ),
    ("POST", "/api/v1/driver/campaign-assignments/{assignment_id}/decline"): (
        "driver.campaign_assignment.declined"
    ),
    ("POST", "/api/v1/driver/campaign-assignments/{assignment_id}/deactivate"): (
        "driver.campaign_assignment.deactivated"
    ),
    ("POST", "/api/v1/driver/campaign-assignments/{assignment_id}/stop"): (
        "driver.campaign_assignment.stopped"
    ),
    ("POST", "/api/v1/admin/operations/file-kyc-retention"): ("file_kyc.retention_*"),
    (
        "POST",
        "/api/v1/driver/vehicles/{vehicle_id}/evidence-submissions",
    ): "driver.vehicle_evidence.submitted",
    (
        "POST",
        "/api/v1/admin/kyc/submissions/{submission_id}/nin/reveal",
    ): "admin.kyc.nin_read",
    (
        "POST",
        "/api/v1/admin/kyc/submissions/{submission_id}/nin/rewrap",
    ): "admin.kyc.nin_rewrapped",
    ("PATCH", "/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}"): (
        "advertiser.campaign_creative.updated"
    ),
    (
        "POST",
        "/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}/submit",
    ): "advertiser.campaign_creative.submitted_for_review",
    ("POST", "/api/v1/admin/creatives/{creative_id}/approve"): ("admin.campaign_creative.approved"),
    ("POST", "/api/v1/admin/creatives/{creative_id}/reject"): ("admin.campaign_creative.rejected"),
    ("POST", "/api/v1/advertiser/campaigns/{campaign_id}/zones"): (
        "advertiser.campaign_zone.created"
    ),
    ("PATCH", "/api/v1/advertiser/campaigns/{campaign_id}/zones/{zone_id}"): (
        "advertiser.campaign_zone.updated"
    ),
    ("DELETE", "/api/v1/advertiser/campaigns/{campaign_id}/zones/{zone_id}"): (
        "advertiser.campaign_zone.deleted"
    ),
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/payout-revisions"): (
        "admin.payout_rule_revision.created"
    ),
    ("POST", "/api/v1/admin/trips/{trip_id}/calculate-payout"): (
        "admin.payout_calculation.created"
    ),
    # D112 audited correction orders (Q22):
    ("POST", "/api/v1/admin/payouts/correction-orders"): ("admin.payout_correction_order.created"),
    ("POST", "/api/v1/admin/payouts/correction-orders/{order_id}/approve"): (
        "admin.payout_correction_order.approved"
    ),
    # S4 backfill (§6.4.9):
    ("POST", "/api/v1/driver/trips/start"): "driver.trip.started",
    ("POST", "/api/v1/driver/trips/{trip_id}/end"): "driver.trip.ended",
    ("POST", "/api/v1/driver/trips/{trip_id}/evidence/reconcile"): "trip.sealed",
    ("POST", "/api/v1/admin/trips/{trip_id}/recompute-analytics"): (
        "admin.trip_analytics.recomputed"
    ),
    ("POST", "/api/v1/admin/fraud-flags/{flag_id}/review/resolve"): ("admin.fraud_flag.resolved"),
    ("POST", "/api/v1/driver/fraud-holds/{flag_id}/disputes"): ("driver.fraud_dispute.created"),
    ("POST", "/api/v1/admin/fraud-disputes/{dispute_id}/reply"): ("admin.fraud_dispute.replied"),
    ("POST", "/api/v1/driver/complaints"): "driver.complaint.created",
    ("POST", "/api/v1/advertiser/complaints"): "advertiser.complaint.created",
    ("POST", "/api/v1/driver/complaints/{complaint_id}/messages"): (
        "driver.complaint.message_added"
    ),
    ("POST", "/api/v1/advertiser/complaints/{complaint_id}/messages"): (
        "advertiser.complaint.message_added"
    ),
    ("POST", "/api/v1/admin/complaints/{complaint_id}/messages"): "admin.complaint.replied",
    ("PATCH", "/api/v1/admin/complaints/{complaint_id}"): "admin.complaint.updated",
    ("POST", "/api/v1/admin/complaints/{complaint_id}/keep-running"): (
        "admin.cancellation_request.kept_running"
    ),
    ("POST", "/api/v1/admin/payees/drivers/{driver_profile_id}"): "admin.payee.created",
    ("POST", "/api/v1/admin/payees/{payee_id}/bank-account-versions"): (
        "admin.bank_account.verified"
    ),
    ("POST", "/api/v1/admin/payees/bank-account-versions/{version_id}/reveal"): (
        "admin.bank_account.read"
    ),
    ("POST", "/api/v1/admin/payees/bank-accounts/{bank_account_id}/rewrap"): (
        "admin.bank_account.rewrapped"
    ),
    ("POST", "/api/v1/admin/payout-batches/pay"): "admin.payout_batch.approved",
    ("POST", "/api/v1/admin/payout-batches/lines/{line_id}/poll"): (
        "provider.payout_line.reconciled"
    ),
    ("POST", "/api/v1/admin/payouts/automatic/pause"): "admin.payout_automatic.paused",
    ("POST", "/api/v1/admin/payouts/automatic/resume"): "admin.payout_automatic.resumed",
    ("POST", "/api/v1/admin/payouts/automatic/release-unsent"): (
        "admin.payout_automatic.released_to_manual"
    ),
    ("POST", "/api/v1/admin/payouts/automatic/alerts/{alert_id}/resolve"): (
        "admin.payout_automatic_alert.resolved"
    ),
    ("POST", "/api/v1/admin/trips/{trip_id}/estimate-impressions"): (
        "admin.impression_estimate.computed"
    ),
    ("PATCH", "/api/v1/advertiser/company"): "advertiser_company_profile.updated",
    (
        "PATCH",
        "/api/v1/admin/advertiser-organizations/{organization_id}/company",
    ): "advertiser_company_profile.updated",
    ("POST", "/api/v1/advertiser/campaigns/{campaign_id}/quote-request"): (
        "commercial.quote_request.created"
    ),
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/quote-request"): (
        "commercial.quote_request.created"
    ),
    ("POST", "/api/v1/admin/quote-requests/{quote_request_id}/revisions"): (
        "commercial.quotation_revision.recorded"
    ),
    ("POST", "/api/v1/advertiser/quotations/{revision_id}/accept"): ("commercial.terms.accepted"),
    ("POST", "/api/v1/admin/quotations/{revision_id}/accept-external"): (
        "commercial.terms.accepted"
    ),
    ("POST", "/api/v1/admin/billing/manual-transfers"): "billing.receipt.*",
    ("POST", "/api/v1/advertiser/invoices/{invoice_id}/checkout"): (
        "advertiser.payment_checkout.requested"
    ),
    ("POST", "/api/v1/admin/invoice-issuer-profiles"): ("billing.invoice_issuer_profile.recorded"),
    ("POST", "/api/v1/admin/commercial-terms/{terms_id}/invoice"): "billing.invoice.issued",
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/financial-authority"): (
        "billing.financial_authorization.recorded"
    ),
    ("POST", "/api/v1/advertiser/campaigns/{campaign_id}/expedited-waiver"): (
        "billing.expedited_waiver.accepted"
    ),
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/production-start"): (
        "billing.production.started"
    ),
    ("POST", "/api/v1/admin/receipts/{receipt_id}/reverse"): ("billing.receipt.reversed"),
    ("POST", "/api/v1/admin/receipts/{receipt_id}/not-received"): ("billing.receipt.not_received"),
    ("POST", "/api/v1/admin/invoices/{invoice_id}/corrections"): ("billing.invoice.corrected"),
    ("POST", "/api/v1/admin/refunds"): "billing.refund.recorded",
    ("POST", "/api/v1/admin/credit-settlements"): ("billing.credit_settlement.recorded"),
    ("POST", "/api/v1/admin/campaigns/{campaign_id}/budget-policy-resume"): (
        "billing.budget_policy.resumed"
    ),
    ("PUT", "/api/v1/driver/contact/phone"): "driver.contact.phone_version.recorded",
    ("POST", "/api/v1/driver/contact/phone-verification"): (
        "driver.contact.phone_verification.requested"
    ),
    ("POST", "/api/v1/admin/drivers/{driver_profile_id}/phone-verification"): (
        "admin.phone_verification.*"
    ),
    (
        "POST",
        "/api/v1/driver/documents/person-payee",
    ): "driver.kyc.submitted|driver.kyc.retry_read|driver_application.bank_account.*",
    (
        "POST",
        "/api/v1/admin/drivers/{driver_profile_id}/documents/person-payee-decision",
    ): "admin.driver_person_payee.*",
    (
        "POST",
        "/api/v1/admin/drivers/{driver_profile_id}/vehicles/{vehicle_id}/submissions/{submission_id}/decision",
    ): "admin.driver_vehicle.*|admin.driver_application.approved",
    ("POST", "/api/v1/driver/contact/whatsapp-consent"): (
        "driver.contact.whatsapp_consent.granted"
    ),
    ("POST", "/api/v1/driver/contact/whatsapp-consent/withdraw"): (
        "driver.contact.whatsapp_consent.withdrawn"
    ),
    ("POST", "/api/v1/admin/manual-driver-contact-tasks/{task_id}/complete"): (
        "operations.driver_contact_task.completed"
    ),
    # W3-04B/C driver-application onboarding and review (public applicant
    # capability token in the request body; each router commits once):
    ("POST", "/api/v1/auth/driver-onboarding/files/uploads"): ("stored_file.upload_requested"),
    (
        "POST",
        "/api/v1/auth/driver-onboarding/files/uploads/{upload_id}/confirm",
    ): "stored_file.confirmed",
    ("POST", "/api/v1/auth/driver-onboarding/person-payee"): (
        "driver_application.payee.created|driver_application.bank_account.captured"
        "|driver.kyc.submitted|driver_application.bank_account.retry_read"
        "|driver.kyc.retry_read"
    ),
    ("POST", "/api/v1/auth/driver-onboarding/vehicle"): ("driver.vehicle_profile.submitted"),
    (
        "POST",
        "/api/v1/admin/driver-applications/{application_id}/account-setup",
    ): "admin.driver_account_setup.initiated",
    ("POST", "/api/v1/admin/payees/bank-account-versions/{version_id}/payout-verification"): (
        "admin.bank_account.payout_verified"
    ),
    # Report issuance request/download (advertiser and admin share one service):
    (
        "POST",
        "/api/v1/advertiser/report-issuances/{issuance_id}/artifacts/{artifact_format}/download",
    ): "stored_file.read|report_artifact.downloaded",
    (
        "POST",
        "/api/v1/admin/report-issuances/{issuance_id}/artifacts/{artifact_format}/download",
    ): "stored_file.read|report_artifact.downloaded",
}

EXEMPT = {
    ("POST", "/api/v1/auth/driver-onboarding/continue"): (
        "D94/REQ-192: body-only capability validation returns current step and expiry, "
        "without consuming/extending access or changing application authority."
    ),
    ("POST", "/api/v1/auth/driver-onboarding/account-name"): (
        "D78, architecture section 23: capability-scoped account-name lookup keeps "
        "bank details in the body, performs no database mutation and returns a short-lived "
        "signed capture receipt. It cannot approve a bank account or authorize payment; "
        "the separately submitted person/payee capture and staff review are audited."
    ),
    ("POST", "/api/v1/fleet/bank-account/name-check"): (
        "D235: the same account-name lookup for a fleet's owner. It saves nothing; sending the "
        "bank details and Finance's check of them are audited."
    ),
    ("POST", "/api/v1/advertiser/campaigns/{campaign_id}/change-preview"): (
        "Read-only campaign-change preview: the proposal stays in the request body, while the "
        "service issues only SELECTs and returns a digest-bound projection. It creates no "
        "campaign, request, revision, allocation or audit row; the separately confirmed command "
        "is the audited authority mutation."
    ),
    ("POST", "/api/v1/webhooks/payments"): (
        "Provider-authenticated machine callback: the append-only payment_gateway_events row "
        "is the canonical ingestion evidence and downstream receipt/allocation mutations are "
        "audited by the async worker. Duplicate callbacks do not create another event."
    ),
    ("POST", "/api/v1/webhooks/paystack"): (
        "Paystack-signed machine callback: a Cardvert charge becomes the same append-only "
        "payment_gateway_events row as /webhooks/payments, audited downstream by the worker; "
        "every other signed event is acknowledged and writes nothing."
    ),
    ("POST", "/api/v1/advertiser/payment-checkouts/{reference}/verify"): (
        "Advertiser-triggered provider verification writes the same append-only "
        "payment_gateway_events evidence as the Paystack webhook; receipt and allocation "
        "mutations are audited by the asynchronous worker."
    ),
    ("POST", "/api/v1/driver/trips/{trip_id}/pings"): (
        "Approved architecture exception (S4): high-volume telemetry —"
        " one batch per ~10-15s per active vehicle would make the"
        " indefinitely-retained audit_events table >90% ping noise."
        " The immutable, idempotency-keyed, payload-hashed"
        " location_ping_batches row is the compensating ingestion"
        " evidence; its destruction is itself evidenced in"
        " data_purge_audit. Idempotent replays perform no mutation and"
        " create no audit event."
    ),
    ("POST", "/api/v1/auth/driver-onboarding/files/{file_id}/status"): (
        "Read-only scan-status probe: the applicant's capability token is a"
        " secret and must travel in the request body rather than the URL, so"
        " the read is POST-shaped. `get_application_driver_file` issues only"
        " SELECTs, the route never commits, and it returns the applicant's own"
        " file id and scan status without decrypting or presigning anything."
        " There is no authority mutation and no privileged disclosure to"
        " audit; the paired upload/confirm routes above carry the evidence."
    ),
    ("POST", "/api/v1/auth/driver-onboarding/vehicles"): (
        "Read-only car chooser: the capability token travels in the body, so"
        " the read is POST-shaped. `applicant_vehicles` issues only SELECTs,"
        " the route never commits, and it returns only the applicant's own"
        " plates and evidence status. The vehicle submission it feeds is"
        " audited as driver.vehicle_profile.submitted."
    ),
}

EXEMPT.update(
    {
        ("POST", "/api/v1/feedback"): (
            "REQ-336/D172: a test-version feedback note is itself the stored record; it "
            "carries no platform authority, money or personal-data access to audit."
        ),
        ("PATCH", "/api/v1/feedback/{feedback_id}/status"): (
            "REQ-336/D172/D173: open triage state (opened/resolved) on a test-version note, "
            "with no login to attribute; resolved_at records the change and no platform "
            "authority moves."
        ),
    }
)

KNOWN_UNAUDITED: dict[tuple[str, str], str] = {}

EXEMPT.update(
    {
        (
            "POST",
            "/api/v1/notifications/{notification_id}/read",
        ): "Recipient-local in-app read state is a UI projection and is not an authority mutation.",
        (
            "POST",
            "/api/v1/notifications/read-all",
        ): (
            "Recipient-local in-app read-all state is a UI projection and is not "
            "an authority mutation."
        ),
    }
)


def mutating_routes() -> set[tuple[str, str]]:
    routes: set[tuple[str, str]] = set()

    def collect(app_routes, prefix: str = "") -> None:
        for route in app_routes:
            if isinstance(route, APIRoute):
                for method in route.methods:
                    if method in {"POST", "PUT", "PATCH", "DELETE"}:
                        routes.add((method, f"{prefix}{route.path}"))
                continue
            original_router = getattr(route, "original_router", None)
            include_context = getattr(route, "include_context", None)
            if original_router is not None and include_context is not None:
                collect(original_router.routes, f"{prefix}{include_context.prefix}")

    collect(create_app().routes)
    return routes


def test_every_mutating_route_is_registered() -> None:
    actual = mutating_routes()
    registered = set(AUDITED) | set(EXEMPT) | set(KNOWN_UNAUDITED)
    unregistered = actual - registered
    stale = registered - actual
    assert not unregistered, (
        "Mutating routes without an audit-coverage decision (add an audit"
        f" event or a named, reasoned registry entry): {sorted(unregistered)}"
    )
    assert not stale, f"Registry entries for routes that no longer exist: {sorted(stale)}"


def test_registries_do_not_overlap_and_reasons_are_substantive() -> None:
    assert not (set(AUDITED) & set(EXEMPT))
    assert not (set(AUDITED) & set(KNOWN_UNAUDITED))
    assert not (set(EXEMPT) & set(KNOWN_UNAUDITED))
    for reason in list(EXEMPT.values()) + list(KNOWN_UNAUDITED.values()):
        assert len(reason) > 20


def test_audit_event_rolls_back_with_its_transaction(db_sessionmaker) -> None:
    async def scenario() -> int:
        async with db_sessionmaker() as session:
            await create_audit_event(
                session,
                actor_user_id=None,
                action="test.rollback.probe",
                entity_type="probe",
                entity_id="1",
                metadata={"at": datetime.now(UTC).isoformat()},
            )
            await session.rollback()
        async with db_sessionmaker() as session:
            count = await session.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.action == "test.rollback.probe")
            )
            return int(count or 0)

    assert asyncio.run(scenario()) == 0


def audit_actions(db_sessionmaker) -> list[str]:
    async def fetch() -> list[str]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(AuditEvent.action).order_by(AuditEvent.created_at, AuditEvent.id)
            )
            return [row[0] for row in result.all()]

    return asyncio.run(fetch())


def test_trip_start_and_end_write_audit_events_and_pings_stay_exempt(
    db_client, db_sessionmaker
) -> None:
    _, _, _, _, _, assignment = create_trip_ready_graph(db_sessionmaker)
    headers = driver_headers(db_client)

    trip_id = start_trip(db_client, assignment.id).json()["id"]
    recorded_at = datetime.now(UTC)
    recorded_at = recorded_at.replace(microsecond=recorded_at.microsecond // 1000 * 1000)
    payload = ping_payload(recorded_at)
    payload["batch_sequence"] = 0
    first = db_client.post(f"/api/v1/driver/trips/{trip_id}/pings", headers=headers, json=payload)
    assert first.status_code == http_status.HTTP_200_OK
    assert first.json()["duplicate"] is False
    replay = db_client.post(f"/api/v1/driver/trips/{trip_id}/pings", headers=headers, json=payload)
    assert replay.status_code == http_status.HTTP_200_OK
    assert replay.json()["duplicate"] is True
    batch = first.json()
    entry = TripEvidenceManifestEntryCreate(
        batch_sequence=batch["batch_sequence"],
        idempotency_key=payload["idempotency_key"],
        payload_hash_version=batch["payload_hash_version"],
        payload_hash=batch["payload_hash"],
        submitted_count=batch["submitted_count"],
    )
    end = db_client.post(
        f"/api/v1/driver/trips/{trip_id}/end",
        headers=headers,
        json={
            "end_reason": "driver_ended",
            "metadata": {},
            "evidence_manifest": {
                "version": 2,
                "root_sha256": manifest_root(trip_id=UUID(trip_id), entries=[entry], ping_count=1),
                "ping_count": 1,
                "complete": True,
                "entries": [entry.model_dump()],
            },
        },
    )
    assert end.status_code == http_status.HTTP_200_OK

    actions = audit_actions(db_sessionmaker)
    assert actions.count("driver.trip.started") == 1
    assert actions.count("driver.trip.ended") == 1
    # Approved exemption: neither the accepted batch nor the idempotent
    # replay creates any audit event.
    assert not [a for a in actions if "ping" in a]

    async def audited_trip_ids() -> set[str]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(AuditEvent.entity_id).where(
                    AuditEvent.action.in_(["driver.trip.started", "driver.trip.ended"])
                )
            )
            return {row[0] for row in result.all()}

    assert asyncio.run(audited_trip_ids()) == {trip_id}


def test_analytics_recompute_and_impression_estimate_write_audit_events(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    db_client, db_sessionmaker = postgis_db_client, postgis_db_sessionmaker
    from datetime import UTC as _UTC
    from datetime import datetime as _datetime
    from datetime import timedelta as _timedelta

    from conftest import (
        auth_headers,
        create_test_trip_session,
    )

    from app.models.trip import TripSessionStatus

    _, campaign, _, profile, vehicle, assignment = create_trip_ready_graph(
        db_sessionmaker,
        admin_email="audit-runtime-admin@example.com",
        advertiser_email="audit-runtime-advertiser@example.com",
        driver_email="audit-runtime-driver@example.com",
        plate_number="AUD-1",
    )
    started_at = _datetime.now(_UTC) - _timedelta(hours=2)
    ended_at = started_at + _timedelta(hours=1)
    trip = create_test_trip_session(
        db_sessionmaker,
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        started_by_user_id=profile.user_id,
        trip_status=TripSessionStatus.ENDED,
        started_at=started_at,
        ended_at=ended_at,
    )
    headers = auth_headers(db_client, "audit-runtime-admin@example.com", "long-secure-password")

    # Zero pings -> insufficient-data path, dialect-neutral; the mutation
    # (analytics upsert) still happens and must be audited.
    recompute = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/recompute-analytics", headers=headers, json={}
    )
    assert recompute.status_code == http_status.HTTP_200_OK, recompute.text
    analytics_id = recompute.json()["id"]

    # S10 / D118 uses fixed estimate factors, with no profile prerequisite.
    estimate = db_client.post(
        f"/api/v1/admin/trips/{trip.id}/estimate-impressions", headers=headers, json={}
    )
    assert estimate.status_code == http_status.HTTP_200_OK, estimate.text

    actions = audit_actions(db_sessionmaker)
    assert actions.count("admin.trip_analytics.recomputed") == 1
    assert actions.count("admin.impression_estimate.computed") == 1

    async def audited_entities(action: str) -> set[str]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(AuditEvent.entity_id).where(AuditEvent.action == action)
            )
            return {row[0] for row in result.all()}

    assert asyncio.run(audited_entities("admin.trip_analytics.recomputed")) == {analytics_id}
    assert asyncio.run(audited_entities("admin.impression_estimate.computed")) == {
        estimate.json()["id"]
    }


def test_applicant_file_status_probe_stays_exempt(db_client, db_sessionmaker, settings) -> None:
    from test_driver_person_payee_onboarding import _register
    from test_stored_files import FakeStorageProvider

    from app.adapters.storage import ObjectMetadata
    from app.api.v1.dependencies import get_storage_provider

    access_token, _ = _register(db_client, db_sessionmaker, settings, suffix="audit-status")
    storage = FakeStorageProvider()
    db_client.app.dependency_overrides[get_storage_provider] = lambda: storage
    created = db_client.post(
        "/api/v1/auth/driver-onboarding/files/uploads",
        json={
            "application_access_token": access_token,
            "upload": {
                "client_request_id": str(uuid4()),
                "purpose": "driver_kyc",
                "filename": "licence.png",
                "content_type": "image/png",
                "size_bytes": 68,
                "sha256": "a" * 64,
            },
        },
    )
    assert created.status_code == http_status.HTTP_201_CREATED, created.text
    key = created.json()["upload"]["fields"]["key"]
    storage.objects[key] = ObjectMetadata(
        object_key=key,
        size_bytes=68,
        content_type="image/png",
        checksum_sha256="a" * 64,
    )
    confirmed = db_client.post(
        f"/api/v1/auth/driver-onboarding/files/uploads/{created.json()['upload_id']}/confirm",
        json={"application_access_token": access_token},
    )
    assert confirmed.status_code == http_status.HTTP_201_CREATED, confirmed.text

    before = audit_actions(db_sessionmaker)
    assert before.count("stored_file.upload_requested") == 1
    assert before.count("stored_file.confirmed") == 1

    probe = db_client.post(
        f"/api/v1/auth/driver-onboarding/files/{confirmed.json()['id']}/status",
        json={"application_access_token": access_token},
    )
    assert probe.status_code == http_status.HTTP_200_OK, probe.text
    assert set(probe.json()) == {"id", "scan_status"}
    # Approved exemption: the read-only status probe mutates nothing and
    # writes no audit event.
    assert audit_actions(db_sessionmaker) == before
