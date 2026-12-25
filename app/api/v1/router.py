from fastapi import APIRouter

from app.api.v1.admin import router as admin_router
from app.api.v1.advertiser_organizations import router as advertiser_organizations_router
from app.api.v1.advertiser_reports import router as advertiser_reports_router
from app.api.v1.audit import activity_router
from app.api.v1.audit import router as audit_router
from app.api.v1.auth import router as auth_router
from app.api.v1.automatic_payouts import router as automatic_payouts_router
from app.api.v1.billing import router as billing_router
from app.api.v1.campaign_assignments import router as campaign_assignments_router
from app.api.v1.campaign_cancellations import router as campaign_cancellations_router
from app.api.v1.campaign_changes import router as campaign_changes_router
from app.api.v1.campaign_engagement import router as campaign_engagement_router
from app.api.v1.campaign_enquiries import router as campaign_enquiries_router
from app.api.v1.campaign_guarantees import router as campaign_guarantees_router
from app.api.v1.campaign_reports import router as campaign_reports_router
from app.api.v1.campaign_zones import router as campaign_zones_router
from app.api.v1.campaigns import router as campaigns_router
from app.api.v1.complaints import router as complaints_router
from app.api.v1.contacts import router as contacts_router
from app.api.v1.design_changes import router as design_changes_router
from app.api.v1.disbursements import lines_router as payout_lines_router
from app.api.v1.disbursements import router as disbursements_router
from app.api.v1.driver_documents import router as driver_documents_router
from app.api.v1.driver_profiles import router as driver_profiles_router
from app.api.v1.fleets import admin_router as admin_fleets_router
from app.api.v1.fleets import router as fleets_router
from app.api.v1.fraud_disputes import router as fraud_disputes_router
from app.api.v1.health import router as health_router
from app.api.v1.heatmaps import router as heatmaps_router
from app.api.v1.impressions import router as impressions_router
from app.api.v1.installation_evidence import router as installation_evidence_router
from app.api.v1.kyc import router as kyc_router
from app.api.v1.me import router as me_router
from app.api.v1.navigation import router as navigation_router
from app.api.v1.notifications import router as notifications_router
from app.api.v1.payees import router as payees_router
from app.api.v1.payouts import router as payouts_router
from app.api.v1.project_feedback import router as project_feedback_router
from app.api.v1.report_issuances import router as report_issuances_router
from app.api.v1.staff_trips import router as staff_trips_router
from app.api.v1.stored_files import router as stored_files_router
from app.api.v1.trip_analytics import router as trip_analytics_router
from app.api.v1.trips import router as trips_router
from app.api.v1.vehicles import router as vehicles_router
from app.api.v1.webhooks import router as webhooks_router

api_router = APIRouter()
api_router.include_router(navigation_router)
api_router.include_router(auth_router)
api_router.include_router(billing_router)
api_router.include_router(me_router)
api_router.include_router(notifications_router)
api_router.include_router(payees_router)
api_router.include_router(design_changes_router)
api_router.include_router(disbursements_router)
api_router.include_router(payout_lines_router)
api_router.include_router(automatic_payouts_router)
api_router.include_router(admin_router)
api_router.include_router(audit_router)
api_router.include_router(activity_router)
api_router.include_router(advertiser_organizations_router)
api_router.include_router(advertiser_reports_router)
api_router.include_router(campaign_reports_router)
api_router.include_router(campaigns_router)
api_router.include_router(campaign_assignments_router)
api_router.include_router(campaign_cancellations_router)
api_router.include_router(campaign_changes_router)
api_router.include_router(campaign_guarantees_router)
api_router.include_router(campaign_enquiries_router)
api_router.include_router(campaign_engagement_router)
api_router.include_router(campaign_zones_router)
api_router.include_router(complaints_router)
api_router.include_router(contacts_router)
api_router.include_router(heatmaps_router)
api_router.include_router(impressions_router)
api_router.include_router(installation_evidence_router)
api_router.include_router(kyc_router)
api_router.include_router(payouts_router)
api_router.include_router(project_feedback_router)
api_router.include_router(report_issuances_router)
api_router.include_router(stored_files_router)
api_router.include_router(trip_analytics_router)
api_router.include_router(staff_trips_router)
api_router.include_router(trips_router)
api_router.include_router(driver_profiles_router)
api_router.include_router(driver_documents_router)
api_router.include_router(fleets_router)
api_router.include_router(admin_fleets_router)
api_router.include_router(fraud_disputes_router)
api_router.include_router(vehicles_router)
api_router.include_router(webhooks_router)
api_router.include_router(health_router)
