import { describe, expect, it } from "vitest";
import { campaignClosed, isCancellableCampaign } from "./cancellation";

describe("isCancellableCampaign", () => {
  it.each(["approved", "active", "paused"])("allows %s", (status) =>
    expect(isCancellableCampaign(status)).toBe(true),
  );
  it.each([
    "scheduled",
    "draft",
    "pending_review",
    "rejected",
    "completed",
    "cancelled",
    "unknown",
  ])("refuses %s", (status) => expect(isCancellableCampaign(status)).toBe(false));
});

describe("campaignClosed", () => {
  it("names a cancelled or ended campaign, and nothing for a running one", () => {
    expect(campaignClosed("cancelled")).toBe("This campaign was cancelled.");
    expect(campaignClosed("finished")).toBe("This campaign has ended.");
    expect(campaignClosed("active")).toBeUndefined();
    expect(campaignClosed(undefined)).toBeUndefined();
  });
});
