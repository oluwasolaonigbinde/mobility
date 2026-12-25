import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./client";
import {
  askTerraxToCancelCampaign,
  cancelCampaignAsStaff,
  continueDriverApplication,
  readCampaignCancellationRequests,
  readCampaignPerformance,
  readDriverJobArtwork,
  rerunCampaignReport,
} from "./audit-batch2";

function fakeApi() {
  const GET = vi.fn(async () => ({ data: {} }));
  const POST = vi.fn(async () => ({ data: {} }));
  return { api: { GET, POST } as unknown as ApiClient, GET, POST };
}

describe("audit-batch2 requests", () => {
  it("cancels as staff with a reason and request id only", async () => {
    const { api, POST } = fakeApi();
    await cancelCampaignAsStaff(api, "c1", { reason: "Advertiser asked", clientRequestId: "r1" });
    expect(POST).toHaveBeenCalledWith("/api/v1/admin/campaigns/{campaign_id}/cancel", {
      params: { path: { campaign_id: "c1" } },
      body: { reason: "Advertiser asked", client_request_id: "r1" },
    });
  });

  it("asks Terrax to cancel as a campaign cancellation conversation", async () => {
    const { api, POST } = fakeApi();
    await askTerraxToCancelCampaign(api, "c1", "Budget cut", "r2");
    expect(POST).toHaveBeenCalledWith("/api/v1/advertiser/complaints", {
      body: {
        category: "campaign_cancellation",
        message: "Budget cut",
        reference_type: "campaign",
        reference_id: "c1",
        client_request_id: "r2",
      },
    });
  });

  it("reads and re-runs reports, requests and artwork at their routes", async () => {
    const { api, GET, POST } = fakeApi();
    await readCampaignPerformance(api, "c1");
    await readCampaignCancellationRequests(api, "c1");
    await rerunCampaignReport(api, "c1", "r3");
    await continueDriverApplication(api, "token");
    await readDriverJobArtwork(api, "a1", "c1");
    expect(GET).toHaveBeenCalledWith("/api/v1/advertiser/campaigns/{campaign_id}/report", {
      params: { path: { campaign_id: "c1" } },
    });
    expect(GET).toHaveBeenCalledWith("/api/v1/advertiser/complaints", {
      params: { query: { campaign_id: "c1" } },
    });
    expect(POST).toHaveBeenCalledWith("/api/v1/admin/campaigns/{campaign_id}/reports/re-run", {
      params: { path: { campaign_id: "c1" } },
      body: { client_request_id: "r3" },
    });
    expect(POST).toHaveBeenCalledWith("/api/v1/auth/driver-onboarding/continue", {
      body: { application_access_token: "token" },
    });
    expect(POST).toHaveBeenCalledWith(
      "/api/v1/driver/campaign-assignments/{assignment_id}/artwork/download",
      { params: { path: { assignment_id: "a1" }, query: { creative_id: "c1" } } },
    );
  });
});
