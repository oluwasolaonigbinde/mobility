import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  guard: vi.fn(),
  cancel: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: mocks.guard }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("./[campaignId]/cancellation-actions", () => ({ cancelWholeCampaign: mocks.cancel }));

import { ApiError } from "@/lib/api/errors";
import {
  cancelCampaignAction,
  closeDesignChangeAction,
  decideCampaignAction,
  decideChangeAction,
  finishDesignChangeAction,
  giveFreeExtensionAction,
  keepRunningAction,
  restartCampaignAction,
  startPrintingAction,
  startProductionAction,
} from "./actions";

const id = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.post.mockResolvedValue({ data: {} });
});

describe("decideCampaignAction", () => {
  it("approves", async () => {
    expect(await decideCampaignAction(form({ campaign_id: id, intent: "approve" }))).toEqual({
      done: "Campaign approved",
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/campaigns/{campaign_id}/approve", {
      params: { path: { campaign_id: id } },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/campaigns", "layout");
  });

  it("needs a reason to send a campaign back", async () => {
    expect(
      await decideCampaignAction(form({ campaign_id: id, intent: "reject", reason: " " })),
    ).toEqual({ error: "Say what needs to change." });
    expect(mocks.post).not.toHaveBeenCalled();
    expect(
      await decideCampaignAction(
        form({ campaign_id: id, intent: "reject", reason: " New artwork " }),
      ),
    ).toEqual({ done: "Sent to advertiser" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/campaigns/{campaign_id}/reject", {
      params: { path: { campaign_id: id } },
      body: { reason: "New artwork" },
    });
  });

  it("refuses a stale decision in plain words", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(409, { code: "CAMPAIGN_REVIEW_STATE_CONFLICT", message: "x" }),
    );
    expect(await decideCampaignAction(form({ campaign_id: id, intent: "approve" }))).toEqual({
      error: "This changed since you opened it. Reload the page.",
    });
  });
});

describe("startProductionAction", () => {
  it("sends the advertiser's early-start agreement when there is one", async () => {
    expect(await startProductionAction(form({ campaign_id: id, waiver_id: other }))).toEqual({
      done: "Production started",
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaigns/{campaign_id}/production-start",
      { params: { path: { campaign_id: id } }, body: { waiver_id: other } },
    );
  });

  it("sends no agreement when the field is empty", async () => {
    await startProductionAction(form({ campaign_id: id, waiver_id: "" }));
    expect(mocks.post.mock.calls[0]?.[1].body).toEqual({ waiver_id: null });
  });

  it.each([
    ["PRODUCTION_WAIT_ACTIVE", "The 24-hour wait hasn't ended yet."],
    ["PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED", "The advertiser must accept a quotation first."],
    ["FUNDING_APPROVAL_REQUIRED", "Waiting for Finance's funding approval."],
    [
      "CAMPAIGN_PRICE_ZERO",
      "The price is ₦0. Finance must add a debit note, and the advertiser pay it.",
    ],
    ["FULL_FUNDING_REQUIRED", "The advertiser must pay the full price first."],
  ])("refuses %s in plain words", async (code, error) => {
    mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "x" }));
    expect(await startProductionAction(form({ campaign_id: id }))).toEqual({ error });
  });
});

describe("restartCampaignAction", () => {
  it("says what a refused restart needs", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(409, { code: "BUDGET_RESUME_NOT_AUTHORIZED", message: "x" }),
    );
    expect(await restartCampaignAction(form({ campaign_id: id, reason: "Paid" }))).toEqual({
      error:
        "Resuming needs a new payment or a bigger budget since the pause, enough to cover what's booked.",
    });
  });

  it("lifts a budget pause with a reason", async () => {
    expect(
      await restartCampaignAction(form({ campaign_id: id, reason: " Funding topped up " })),
    ).toEqual({ done: "Campaign resumed" });
    expect(mocks.guard).toHaveBeenCalledWith("admin");
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaigns/{campaign_id}/budget-policy-resume",
      { params: { path: { campaign_id: id } }, body: { reason: "Funding topped up" } },
    );
  });

  it("needs a reason", async () => {
    expect(await restartCampaignAction(form({ campaign_id: id, reason: "" }))).toEqual({
      error: "Enter a reason.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe("cancelCampaignAction", () => {
  it("cancels once with the dialog's request id", async () => {
    mocks.cancel.mockResolvedValue({});
    expect(
      await cancelCampaignAction(
        form({ campaign_id: id, reason: " Advertiser withdrew ", client_request_id: other }),
      ),
    ).toEqual({ done: "Campaign cancelled" });
    expect(mocks.cancel).toHaveBeenCalledWith({
      campaignId: id,
      reason: "Advertiser withdrew",
      requestId: other,
    });
  });

  it("passes the refusal through", async () => {
    mocks.cancel.mockResolvedValue({ error: "This campaign has ended." });
    expect(
      await cancelCampaignAction(form({ campaign_id: id, reason: "x", client_request_id: other })),
    ).toEqual({ error: "This campaign has ended." });
  });
});

describe("keepRunningAction", () => {
  const third = "00000000-0000-4000-8000-000000000003";
  const keep = () => form({ campaign_id: id, complaint_id: other, client_request_id: third });

  it("answers the request once with the dialog's request id", async () => {
    expect(await keepRunningAction(keep())).toEqual({ done: "Kept running" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/complaints/{complaint_id}/keep-running",
      {
        params: { path: { complaint_id: other } },
        body: { client_request_id: third },
      },
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/customer-service");
  });

  it("says plainly when the request was already answered", async () => {
    mocks.post.mockRejectedValue(
      new ApiError(409, { code: "COMPLAINT_NOT_WITH_OPERATIONS", message: "internal" }),
    );
    expect(await keepRunningAction(keep())).toEqual({
      error: "This request was already answered.",
      refresh: true,
    });
    mocks.post.mockRejectedValue(new Error("offline"));
    expect((await keepRunningAction(keep())).error).toBe(
      "We couldn't confirm this was saved. Refresh the page to check before trying again.",
    );
  });

  it("treats a malformed form as a stale page", async () => {
    expect(await keepRunningAction(form({ campaign_id: id }))).toEqual({
      error: "This changed since you opened it. Reload the page.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe("decideChangeAction", () => {
  const change = (intent: string) =>
    form({ request_id: other, campaign_id: id, intent, reason: " Fine " });

  it("says when an approved change waits for funding", async () => {
    mocks.post.mockResolvedValueOnce({ data: { status: "pending_funding" } });
    expect(await decideChangeAction(change("approve"))).toEqual({
      done: "Change approved, now waiting for funding",
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaign-change-requests/{request_id}/approve",
      { params: { path: { request_id: other } }, body: { reason: "Fine" } },
    );
  });

  it("says an approval came too late for the requested dates", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(400, { code: "CAMPAIGN_CHANGE_RETROACTIVE_DATE", message: "x" }),
    );
    expect(await decideChangeAction(change("approve"))).toEqual({
      error: "The requested dates have passed. Reject this request.",
    });
  });

  it("rejects a change", async () => {
    expect(await decideChangeAction(change("reject"))).toEqual({ done: "Change rejected" });
    expect(mocks.post.mock.calls[0]?.[0]).toBe(
      "/api/v1/admin/campaign-change-requests/{request_id}/reject",
    );
  });
});

describe("giveFreeExtensionAction", () => {
  const extra = (over: Record<string, string> = {}) =>
    form({
      campaign_id: id,
      client_request_id: other,
      end_date: "2027-01-20",
      reason: " Cars broke down ",
      ...over,
    });

  it.each([
    ["applied", "Extra time given"],
    ["pending_funding", "Extra time waits for Finance to raise the driver pay limit"],
  ])("gives the time, and says what happens when it is %s", async (status, done) => {
    mocks.post.mockResolvedValueOnce({ data: { status } });
    expect(await giveFreeExtensionAction(extra())).toEqual({ done });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaigns/{campaign_id}/free-extension",
      {
        params: { path: { campaign_id: id } },
        body: { client_request_id: other, end_date: "2027-01-20", reason: "Cars broke down" },
      },
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/campaigns", "layout");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/finance");
  });

  it.each([
    [{ end_date: "" }, "Choose the new last day."],
    [{ reason: " " }, "Enter a reason."],
    [{ client_request_id: "x" }, "This changed since you opened it. Reload the page."],
  ])("refuses %o before asking the server", async (over, error) => {
    expect(await giveFreeExtensionAction(extra(over))).toEqual({ error });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each([
    [
      "GUARANTEE_NOT_SHORT",
      "The guaranteed car-days have all been delivered. No extra time is due.",
    ],
    ["FREE_EXTENSION_NOT_LATER", "Choose a day after the campaign ends now."],
    [
      "FREE_EXTENSION_WAITING",
      "Free extra time is already waiting. To give different extra time, reject that one on the Changes tab first.",
    ],
  ])("puts %s in plain words", async (code, error) => {
    mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "x" }));
    expect(await giveFreeExtensionAction(extra())).toEqual({ error });
  });
});

describe("a new design", () => {
  const design = { campaign_id: id, change_id: other };

  it.each([
    [startPrintingAction, "start-printing", "Printing started"],
    [finishDesignChangeAction, "finish", "Design change finished"],
  ] as const)("runs step %#", async (action, step, done) => {
    expect(await action(form(design))).toEqual({ done });
    expect(mocks.post).toHaveBeenCalledWith(`/api/v1/admin/design-changes/{change_id}/${step}`, {
      params: { path: { change_id: other } },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/campaigns", "layout");
    mocks.post.mockClear();
    expect(await action(form({ campaign_id: id }))).toEqual({
      error: "This changed since you opened it. Reload the page.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("closes a request only with a reason", async () => {
    expect(await closeDesignChangeAction(form({ ...design, reason: " " }))).toHaveProperty("error");
    expect(mocks.post).not.toHaveBeenCalled();
    expect(await closeDesignChangeAction(form({ ...design, reason: " Not needed " }))).toEqual({
      done: "Request closed",
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/design-changes/{change_id}/close", {
      params: { path: { change_id: other } },
      body: { reason: "Not needed" },
    });
  });

  it.each([
    ["DESIGN_CHANGE_NOT_PAID", "The full payment isn't in yet. Printing can start once it is."],
    [
      "DESIGN_NOT_APPROVED",
      "The new design isn't approved, or its file no longer passes the safety check. Ask Compliance.",
    ],
    ["CAMPAIGN_NOT_RUNNING", "This campaign has ended, so the new design can't be printed."],
    ["DESIGN_CHANGE_CLOSED", "This request was already closed. A new design needs a new request."],
    ["DESIGN_CHANGE_NOT_PRINTED", "Start printing first."],
    [
      "DESIGN_CHANGE_CARS_LEFT",
      "Some offers or cars are still on the old design. Finish once none is left.",
    ],
    [
      "DESIGN_CHANGE_PRINTING_STARTED",
      "Printing has started, so this request can't be closed. Finish it once every car is changed.",
    ],
    [
      "DESIGN_CHANGE_STILL_OWED",
      "The advertiser still owes this price. Ask Finance to credit it to zero first.",
    ],
    [
      "DESIGN_CHANGE_MONEY_HELD",
      "Money received for this design is still held, so this request can't be closed. Ask Finance.",
    ],
  ])("says what to do next on %s", async (code, error) => {
    mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "x" }));
    expect(await closeDesignChangeAction(form({ ...design, reason: "Not needed" }))).toEqual({
      error,
    });
  });
});
