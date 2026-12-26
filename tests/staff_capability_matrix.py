"""Hand-written staff route -> capability table (REQ-346 stage 1).

Written from the stage 1 capability map, not read from the app. The test in
test_staff_department_matrix.py asserts it equals the running app exactly, both
ways: a staff route missing here, or declaring other capabilities, fails.
Mixed routes (M1-M7) list every capability that may enter; the service then
requires the exact one(s) the request implicates.
"""

P = "/api/v1/admin"

STAFF_ROUTE_CAPABILITIES: dict[tuple[str, str], frozenset[str]] = {
    ("GET", P + "/advertiser-organizations"): frozenset({"staff.read"}),
    ("GET", P + "/advertiser-organizations/{organization_id}"): frozenset({"staff.read"}),
    # M1
    ("POST", P + "/users"): frozenset({"staff.manage", "drivers.manage"}),
    ("GET", P + "/advertiser-organizations/{organization_id}/members"): frozenset({"staff.read"}),
    ("POST", P + "/advertiser-organizations/{organization_id}/login-invite"): frozenset(
        {"advertisers.manage"}
    ),
    ("GET", P + "/users"): frozenset({"staff.read"}),
    ("GET", P + "/driver-applications"): frozenset({"staff.read"}),
    ("GET", P + "/driver-applications/{application_id}"): frozenset({"staff.read"}),
    ("POST", P + "/driver-applications/{application_id}/account-setup"): frozenset(
        {"drivers.manage"}
    ),
    # M2
    ("PATCH", P + "/users/{user_id}"): frozenset(
        {"staff.manage", "drivers.manage", "drivers.status", "advertisers.manage"}
    ),
    ("POST", P + "/advertiser-organizations"): frozenset({"advertisers.manage"}),
    ("GET", P + "/audit-events"): frozenset({"audit.read_all"}),
    ("GET", P + "/payouts/automatic/status"): frozenset({"staff.read"}),
    ("POST", P + "/payouts/automatic/pause"): frozenset({"payouts.automatic"}),
    ("POST", P + "/payouts/automatic/resume"): frozenset({"payouts.automatic"}),
    ("POST", P + "/payouts/automatic/release-unsent"): frozenset({"payouts.automatic"}),
    ("GET", P + "/payouts/automatic/alerts"): frozenset({"staff.read"}),
    # M6
    ("POST", P + "/payouts/automatic/alerts/{alert_id}/resolve"): frozenset(
        {"payouts.automatic", "campaigns.operate", "system.tools"}
    ),
    ("GET", P + "/advertiser-organizations/{organization_id}/company"): frozenset({"staff.read"}),
    # M7
    ("PATCH", P + "/advertiser-organizations/{organization_id}/company"): frozenset(
        {"advertisers.billing_details", "advertisers.manage", "staff.manage"}
    ),
    ("POST", P + "/campaigns/{campaign_id}/quote-request"): frozenset({"quotes.manage"}),
    ("GET", P + "/quote-requests/open"): frozenset({"staff.read"}),
    ("POST", P + "/quote-requests/{quote_request_id}/revisions"): frozenset({"quotes.manage"}),
    ("POST", P + "/quotations/{revision_id}/accept-external"): frozenset({"quotes.manage"}),
    ("GET", P + "/campaigns/{campaign_id}/commercial"): frozenset({"staff.read"}),
    ("GET", P + "/billing"): frozenset({"staff.read"}),
    ("POST", P + "/billing/manual-transfers"): frozenset({"receipts.manage"}),
    ("POST", P + "/invoice-issuer-profiles"): frozenset({"invoices.manage"}),
    ("POST", P + "/commercial-terms/{terms_id}/invoice"): frozenset({"invoices.manage"}),
    ("GET", P + "/invoices"): frozenset({"staff.read"}),
    ("GET", P + "/receipts"): frozenset({"staff.read"}),
    ("GET", P + "/money-queues"): frozenset({"staff.read"}),
    ("GET", P + "/finance-summary"): frozenset({"staff.read"}),
    ("POST", P + "/campaigns/{campaign_id}/financial-authority"): frozenset({"funding.approve"}),
    ("POST", P + "/campaigns/{campaign_id}/production-start"): frozenset({"campaigns.operate"}),
    ("POST", P + "/receipts/{receipt_id}/reverse"): frozenset({"receipts.manage"}),
    ("POST", P + "/receipts/{receipt_id}/not-received"): frozenset({"receipts.manage"}),
    ("POST", P + "/invoices/{invoice_id}/corrections"): frozenset({"invoices.manage"}),
    ("POST", P + "/refunds"): frozenset({"settlements.record"}),
    ("POST", P + "/credit-settlements"): frozenset({"settlements.record"}),
    ("POST", P + "/campaigns/{campaign_id}/budget-policy-resume"): frozenset({"budget.resume"}),
    ("POST", P + "/campaign-assignments"): frozenset({"assignments.manage"}),
    ("GET", P + "/campaign-assignments"): frozenset({"staff.read"}),
    ("GET", P + "/campaign-assignments/recommendations"): frozenset({"staff.read"}),
    ("GET", P + "/campaign-assignments/{assignment_id}"): frozenset({"staff.read"}),
    ("POST", P + "/campaign-assignments/{assignment_id}/cancel"): frozenset({"assignments.manage"}),
    ("GET", P + "/campaign-assignments/{assignment_id}/readiness"): frozenset({"staff.read"}),
    ("POST", P + "/campaign-assignments/{assignment_id}/activate"): frozenset(
        {"assignments.manage"}
    ),
    ("POST", P + "/campaigns/{campaign_id}/cancel"): frozenset({"campaigns.cancel"}),
    ("GET", P + "/campaigns/{campaign_id}/design-changes"): frozenset({"staff.read"}),
    ("POST", P + "/design-changes/{change_id}/close"): frozenset({"campaigns.operate"}),
    ("POST", P + "/design-changes/{change_id}/start-printing"): frozenset({"campaigns.operate"}),
    ("POST", P + "/design-changes/{change_id}/finish"): frozenset({"campaigns.operate"}),
    ("GET", P + "/campaign-change-requests/pending"): frozenset({"staff.read"}),
    ("GET", P + "/campaigns/{campaign_id}/guarantee"): frozenset({"staff.read"}),
    ("POST", P + "/campaigns/{campaign_id}/free-extension"): frozenset({"campaigns.operate"}),
    ("POST", P + "/campaign-change-requests/{request_id}/approve"): frozenset(
        {"campaigns.operate"}
    ),
    ("POST", P + "/campaign-change-requests/{request_id}/reject"): frozenset({"campaigns.operate"}),
    ("GET", P + "/campaign-enquiries"): frozenset({"staff.read"}),
    ("GET", P + "/campaign-enquiries/{enquiry_id}"): frozenset({"staff.read"}),
    ("POST", P + "/campaign-enquiries/{enquiry_id}/close"): frozenset({"advertisers.manage"}),
    ("POST", P + "/campaign-enquiries/{enquiry_id}/create-advertiser"): frozenset(
        {"advertisers.manage"}
    ),
    ("GET", P + "/reports"): frozenset({"staff.read"}),
    ("POST", P + "/reports/{report_id}/artifacts/{artifact_format}/download"): frozenset(
        {"reports.download"}
    ),
    ("POST", P + "/campaigns/{campaign_id}/reports/re-run"): frozenset({"campaigns.operate"}),
    ("POST", P + "/creatives/{creative_id}/approve"): frozenset({"artwork.review"}),
    ("POST", P + "/creatives/{creative_id}/reject"): frozenset({"artwork.review"}),
    ("GET", P + "/creatives/{creative_id}/review-history"): frozenset({"staff.read"}),
    ("GET", P + "/creatives/pending-review"): frozenset({"staff.read"}),
    ("GET", P + "/campaigns"): frozenset({"staff.read"}),
    ("GET", P + "/campaigns/{campaign_id}/creatives"): frozenset({"staff.read"}),
    ("GET", P + "/campaigns/pending-review"): frozenset({"staff.read"}),
    ("POST", P + "/campaigns/{campaign_id}/approve"): frozenset({"campaigns.review"}),
    ("POST", P + "/campaigns/{campaign_id}/reject"): frozenset({"campaigns.review"}),
    ("GET", P + "/campaigns/{campaign_id}/review-history"): frozenset({"staff.read"}),
    ("GET", P + "/campaigns/{campaign_id}"): frozenset({"staff.read"}),
    ("GET", P + "/complaints"): frozenset({"staff.read"}),
    ("GET", P + "/complaints/{complaint_id}"): frozenset({"staff.read"}),
    ("POST", P + "/complaints/{complaint_id}/messages"): frozenset({"complaints.handle"}),
    ("PATCH", P + "/complaints/{complaint_id}"): frozenset({"complaints.handle"}),
    ("POST", P + "/complaints/{complaint_id}/keep-running"): frozenset({"campaigns.operate"}),
    ("POST", P + "/drivers/{driver_profile_id}/phone-verification"): frozenset(
        {"driver_contact.manage"}
    ),
    ("GET", P + "/phone-verification-challenges"): frozenset({"staff.read"}),
    ("GET", P + "/manual-driver-contact-tasks"): frozenset({"staff.read"}),
    ("POST", P + "/manual-driver-contact-tasks/{task_id}/complete"): frozenset(
        {"driver_contact.manage"}
    ),
    ("GET", P + "/payout-batches/eligible"): frozenset({"staff.read"}),
    ("POST", P + "/payout-batches/pay"): frozenset({"payouts.prepare"}),
    ("GET", P + "/payout-lines"): frozenset({"staff.read"}),
    ("GET", P + "/payout-batches/campaigns/{campaign_id}/position"): frozenset({"staff.read"}),
    ("GET", P + "/payout-batches/money-balances/{driver_profile_id}"): frozenset({"staff.read"}),
    ("POST", P + "/payout-batches/lines/{line_id}/poll"): frozenset({"payouts.prepare"}),
    ("GET", P + "/drivers/{driver_profile_id}/documents"): frozenset({"staff.read"}),
    ("POST", P + "/drivers/{driver_profile_id}/documents/person-payee-decision"): frozenset(
        {"identity.decide"}
    ),
    (
        "POST",
        P
        + "/drivers/{driver_profile_id}/vehicles/{vehicle_id}/submissions/{submission_id}/decision",
    ): frozenset({"vehicle_documents.decide"}),
    ("POST", P + "/drivers"): frozenset({"drivers.manage"}),
    ("GET", P + "/drivers"): frozenset({"staff.read"}),
    ("GET", P + "/drivers/{driver_profile_id}"): frozenset({"staff.read"}),
    # M3
    ("PATCH", P + "/drivers/{driver_profile_id}"): frozenset({"drivers.status", "drivers.manage"}),
    ("GET", P + "/fraud-disputes"): frozenset({"staff.read"}),
    ("POST", P + "/fraud-disputes/{dispute_id}/reply"): frozenset({"disputes.reply"}),
    ("GET", P + "/heatmap"): frozenset({"staff.read"}),
    ("POST", P + "/trips/{trip_id}/estimate-impressions"): frozenset({"system.tools"}),
    ("GET", P + "/impression-estimates"): frozenset({"staff.read"}),
    ("POST", P + "/campaign-assignments/{assignment_id}/files/uploads"): frozenset(
        {"installation.submit"}
    ),
    (
        "POST",
        P + "/campaign-assignments/{assignment_id}/files/uploads/{upload_id}/confirm",
    ): frozenset({"installation.submit"}),
    ("POST", P + "/campaign-assignments/{assignment_id}/installation-evidence"): frozenset(
        {"installation.submit"}
    ),
    ("GET", P + "/installation-evidence/pending"): frozenset({"staff.read"}),
    ("GET", P + "/campaign-assignments/{assignment_id}/installation-evidence"): frozenset(
        {"staff.read"}
    ),
    ("POST", P + "/installation-evidence/{submission_id}/approve"): frozenset(
        {"installation.review"}
    ),
    ("POST", P + "/installation-evidence/{submission_id}/reject"): frozenset(
        {"installation.review"}
    ),
    ("GET", P + "/evidence-verifications"): frozenset({"staff.read"}),
    ("POST", P + "/evidence-verifications/physical-spot-checks"): frozenset({"trip_checks.decide"}),
    ("POST", P + "/kyc/submissions/{submission_id}/nin/reveal"): frozenset({"identity.reveal"}),
    ("POST", P + "/kyc/submissions/{submission_id}/nin/rewrap"): frozenset({"system.tools"}),
    ("POST", P + "/operations/file-kyc-retention"): frozenset({"system.tools"}),
    ("GET", P + "/badge-summary"): frozenset({"staff.read"}),
    ("POST", P + "/payees/drivers/{driver_profile_id}"): frozenset({"bank.manage"}),
    ("POST", P + "/payees/{payee_id}/bank-account-versions"): frozenset({"bank.manage"}),
    ("POST", P + "/payees/bank-account-versions/{version_id}/payout-verification"): frozenset(
        {"bank.manage"}
    ),
    # M5
    ("POST", P + "/payees/bank-account-versions/{version_id}/reveal"): frozenset(
        {"bank.reveal", "identity.decide"}
    ),
    ("POST", P + "/payees/bank-accounts/{bank_account_id}/rewrap"): frozenset({"system.tools"}),
    ("GET", P + "/campaigns/{campaign_id}/payout-rules"): frozenset({"staff.read"}),
    ("GET", P + "/campaigns/{campaign_id}/payout-rules/{rule_id}"): frozenset({"staff.read"}),
    ("POST", P + "/campaigns/{campaign_id}/payout-revisions"): frozenset({"pay_terms.manage"}),
    ("GET", P + "/campaigns/{campaign_id}/payout-rules/{rule_id}/revisions"): frozenset(
        {"staff.read"}
    ),
    ("POST", P + "/trips/{trip_id}/calculate-payout"): frozenset({"pay_corrections.manage"}),
    ("GET", P + "/payout-calculations"): frozenset({"staff.read"}),
    ("GET", P + "/payouts/week-projection"): frozenset({"staff.read"}),
    ("POST", P + "/payouts/correction-orders"): frozenset({"pay_corrections.manage"}),
    ("GET", P + "/payouts/correction-orders"): frozenset({"staff.read"}),
    ("GET", P + "/payouts/correction-orders/{order_id}"): frozenset({"staff.read"}),
    ("POST", P + "/earnings-ledger/{entry_id}/negative-adjustments"): frozenset(
        {"pay_corrections.manage"}
    ),
    ("POST", P + "/payouts/correction-orders/{order_id}/approve"): frozenset(
        {"pay_corrections.manage"}
    ),
    ("POST", P + "/report-issuances/{issuance_id}/artifacts/{artifact_format}/download"): frozenset(
        {"reports.download"}
    ),
    # M4
    ("POST", P + "/files/{file_id}/download"): frozenset(
        {"identity.reveal", "review_files.view", "system.tools"}
    ),
    ("POST", P + "/trips/{trip_id}/recompute-analytics"): frozenset({"system.tools"}),
    ("GET", P + "/trips/{trip_id}/analytics"): frozenset({"staff.read"}),
    ("GET", P + "/fraud-flags"): frozenset({"staff.read"}),
    ("GET", P + "/fraud-flags/{flag_id}/route"): frozenset({"routes.view"}),
    ("POST", P + "/fraud-flags/{flag_id}/review/resolve"): frozenset({"trip_checks.decide"}),
    ("POST", P + "/drivers/{user_id}/vehicles"): frozenset({"drivers.manage"}),
    ("POST", P + "/drivers/{driver_profile_id}/paintings"): frozenset({"drivers.manage"}),
    ("POST", P + "/drivers/{driver_profile_id}/fleet"): frozenset({"drivers.manage"}),
    ("GET", P + "/fleets"): frozenset({"staff.read"}),
    ("POST", P + "/fleets/{fleet_id}/bank-account/confirm"): frozenset({"bank.manage"}),
    ("POST", P + "/fleets/{fleet_id}/bank-account/refuse"): frozenset({"bank.manage"}),
    ("POST", P + "/fleets/{fleet_id}/suspend"): frozenset({"drivers.status"}),
    ("POST", P + "/fleets/{fleet_id}/restore"): frozenset({"drivers.status"}),
    ("GET", P + "/vehicles"): frozenset({"staff.read"}),
    ("GET", P + "/vehicles/{vehicle_id}"): frozenset({"staff.read"}),
    ("PATCH", P + "/vehicles/{vehicle_id}"): frozenset({"drivers.manage"}),
    # New in stage 1
    ("GET", P + "/overview-summary"): frozenset({"overview.read"}),
    ("GET", P + "/users/{user_id}"): frozenset({"staff.manage"}),
    # REQ-365
    ("POST", P + "/users/{user_id}/temporary-password"): frozenset({"staff.manage"}),
    # New in round 2
    ("GET", P + "/operations-summary"): frozenset({"staff.read"}),
    ("GET", P + "/activity"): frozenset({"staff.read"}),
    ("GET", P + "/trips"): frozenset({"staff.read"}),
}

MIXED_ROUTES = frozenset(
    key for key, capabilities in STAFF_ROUTE_CAPABILITIES.items() if len(capabilities) > 1
)
