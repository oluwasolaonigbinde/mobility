import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ POST: mocks.post, GET: mocks.get }),
}));

import { ApiError } from "@/lib/api/errors";
import { campaignArtworkAction, cancelJobAction, offerJobAction, startJobAction } from "./actions";

const id = "00000000-0000-4000-8000-000000000001";
const JOB = "00000000-0000-4000-8000-00000000000a";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("offerJobAction", () => {
  function offer(expiry = "2026-11-19T00:00") {
    return form({
      campaign_id: id,
      driver_profile_id: id,
      vehicle_id: id,
      creative_id: id,
      expires_at: expiry,
      name: "Ada Obi",
      recommendation_vehicle_type: "car",
      recommendation_matching_version: "matching_v2",
      recommendation_fingerprint: "a".repeat(64),
    });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.post.mockResolvedValue({ data: {} });
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-18T22:30:00Z"));
  });
  afterEach(() => vi.restoreAllMocks());

  it("sends the recommendation and converts midnight Nigeria time to UTC", async () => {
    expect(await offerJobAction(offer())).toEqual({ done: "Offer sent to Ada Obi" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments", {
      body: {
        campaign_id: id,
        driver_profile_id: id,
        vehicle_id: id,
        creative_id: id,
        expires_at: "2026-11-18T23:00:00.000Z",
        recommendation_context: {
          vehicle_type: "car",
          matching_version: "matching_v2",
          fingerprint: "a".repeat(64),
        },
      },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/drivers", "layout");
  });

  it("sends a direct offer without recommendation context", async () => {
    const data = offer();
    for (const key of [...data.keys()].filter((key) => key.startsWith("recommendation_")))
      data.delete(key);
    await offerJobAction(data);
    expect(mocks.post.mock.calls[0]?.[1].body.recommendation_context).toBeUndefined();
  });

  it("refuses an expiry that is not in the future", async () => {
    expect(await offerJobAction(offer("2026-11-18T23:30"))).toEqual({
      error: "Choose an expiry in the future.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("asks for a current recommendation when its evidence is incomplete", async () => {
    const data = offer();
    data.delete("recommendation_vehicle_type");
    expect(await offerJobAction(data)).toEqual({
      error: "Find drivers again and choose a current recommendation.",
    });
  });

  it("asks for every choice when one is missing", async () => {
    const data = offer();
    data.delete("creative_id");
    expect(await offerJobAction(data)).toEqual({ error: "Choose a campaign, car and artwork." });
  });

  it.each([
    ["DRIVER_LOGIN_NOT_ACTIVE", "This driver's login isn't active."],
    [
      "DRIVER_WEEKLY_AMOUNT_CONFLICT",
      "This driver's other job pays a different weekly amount. Offer again when that job has ended.",
    ],
    ["FROZEN_PAYOUT_TERMS_REQUIRED", "Set pay terms that are in effect before offering jobs."],
    [
      "VEHICLE_BOOKED_FOR_THESE_DATES",
      "This car already has a job on some of these dates. Choose another car.",
    ],
    ["UNRECOGNISED_CODE", "That didn't work. Try again."],
  ])("refuses %s in plain words", async (code, error) => {
    mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "Internal detail" }));
    expect(await offerJobAction(offer())).toEqual({ error });
  });

  it("reports an unreachable server", async () => {
    mocks.post.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await offerJobAction(offer())).toEqual({
      error: "We couldn't confirm this was saved. Refresh the page to check before trying again.",
    });
  });
});

describe("cancelJobAction and startJobAction", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.post.mockResolvedValue({ data: {} });
  });

  it("requires a reason and sends it trimmed", async () => {
    expect(await cancelJobAction(form({ assignment_id: JOB, reason: "  " }))).toEqual({
      error: "Enter a reason.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
    expect(await cancelJobAction(form({ assignment_id: JOB, reason: " Car sold " }))).toEqual({
      done: "Removed from campaign",
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaign-assignments/{assignment_id}/cancel",
      { params: { path: { assignment_id: JOB } }, body: { reason: "Car sold" } },
    );
  });

  it("words a withdrawn offer as such, through the same cancel call", async () => {
    expect(
      await cancelJobAction(
        form({ assignment_id: JOB, reason: "Found another car", intent: "withdraw" }),
      ),
    ).toEqual({ done: "Offer withdrawn" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaign-assignments/{assignment_id}/cancel",
      { params: { path: { assignment_id: JOB } }, body: { reason: "Found another car" } },
    );
  });

  it("starts an accepted job", async () => {
    expect(await startJobAction(form({ assignment_id: JOB }))).toEqual({ done: "Job started" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaign-assignments/{assignment_id}/activate",
      { params: { path: { assignment_id: JOB } }, body: {} },
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/operations");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/jobs");
  });

  it.each([
    ["INVALID_ASSIGNMENT_TRANSITION", "This changed since you opened it. Reload the page."],
    ["DRIVER_LOGIN_NOT_ACTIVE", "This driver's login isn't active."],
    [
      "ASSIGNMENT_FUNDING_REQUIRED",
      "Driver pay limit too low. Finance raises it on the Money tab.",
    ],
    ["PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED", "Start production for this campaign first."],
    ["INSTALLATION_EVIDENCE_EXPIRED", "New installation photos are needed."],
    ["VEHICLE_APPROVAL_REQUIRED", "The car's documents need approving first."],
  ])("refuses to start a job with %s in plain words", async (code, error) => {
    mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "x" }));
    expect(await startJobAction(form({ assignment_id: JOB }))).toEqual({ error });
  });
});

describe("campaignArtworkAction", () => {
  beforeEach(() => vi.resetAllMocks());

  it("asks the server for only the artwork an offer can carry", async () => {
    mocks.get.mockResolvedValue({
      data: { items: [{ id: "a", name: "Front", status: "approved", scan_status: "clean" }] },
    });
    expect(await campaignArtworkAction(id)).toEqual({ items: [{ id: "a", name: "Front" }] });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaigns/{campaign_id}/creatives", {
      params: { path: { campaign_id: id }, query: { offerable: true, limit: 100 } },
    });
  });

  it("says so when the artwork cannot be loaded", async () => {
    mocks.get.mockRejectedValue(new Error("down"));
    expect(await campaignArtworkAction(id)).toEqual({ error: "Couldn't load the artwork." });
  });

  it("returns nothing for an invalid campaign", async () => {
    expect(await campaignArtworkAction("nope")).toEqual({ items: [] });
    expect(mocks.get).not.toHaveBeenCalled();
  });
});
