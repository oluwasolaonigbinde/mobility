import type { ApiClient } from "./client";
import type { components } from "./schema";

export type ApplicationContinuation = components["schemas"]["ApplicationContinuationRead"];

export const readCampaignPerformance = (api: ApiClient, campaignId: string) =>
  api.GET("/api/v1/advertiser/campaigns/{campaign_id}/report", {
    params: { path: { campaign_id: campaignId } },
  });
export const rerunCampaignReport = (api: ApiClient, campaignId: string, clientRequestId: string) =>
  api.POST("/api/v1/admin/campaigns/{campaign_id}/reports/re-run", {
    params: { path: { campaign_id: campaignId } },
    body: { client_request_id: clientRequestId },
  });
export const continueDriverApplication = (api: ApiClient, applicationAccessToken: string) =>
  api.POST("/api/v1/auth/driver-onboarding/continue", {
    body: { application_access_token: applicationAccessToken },
  });

export const readDriverJobArtwork = (api: ApiClient, assignmentId: string) =>
  api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/artwork/download", {
    params: { path: { assignment_id: assignmentId } },
  });

export const askTerraxToCancelCampaign = (
  api: ApiClient,
  campaignId: string,
  reason: string,
  clientRequestId: string,
) =>
  api.POST("/api/v1/advertiser/complaints", {
    body: {
      category: "campaign_cancellation",
      message: reason,
      reference_type: "campaign",
      reference_id: campaignId,
      client_request_id: clientRequestId,
    },
  });

/**
 * REQ-194: this campaign's support threads. A request is pending while it is a
 * campaign_cancellation, not resolved, and the campaign is neither cancelled nor completed.
 */
export const readCampaignCancellationRequests = (api: ApiClient, campaignId: string) =>
  api.GET("/api/v1/advertiser/complaints", { params: { query: { campaign_id: campaignId } } });

export const cancelCampaignAsStaff = (
  api: ApiClient,
  campaignId: string,
  input: { reason: string; clientRequestId: string },
) =>
  api.POST("/api/v1/admin/campaigns/{campaign_id}/cancel", {
    params: { path: { campaign_id: campaignId } },
    body: { reason: input.reason, client_request_id: input.clientRequestId },
  });
