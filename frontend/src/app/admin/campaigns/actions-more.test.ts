import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  cancel: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("./[campaignId]/cancellation-actions", () => ({ cancelWholeCampaign: mocks.cancel }));

import { ApiError } from "@/lib/api/errors";
import {
  cancelCampaignAction,
  decideCampaignAction,
  decideChangeAction,
  restartCampaignAction,
  startProductionAction,
} from "./actions";

const STALE = "This changed since you opened it. Reload the page.";
const id = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.post.mockResolvedValue({ data: {} });
});

it.each([
  [
    "a campaign decision",
    () => decideCampaignAction(form({ campaign_id: "nope", intent: "approve" })),
  ],
  ["an unknown decision", () => decideCampaignAction(form({ campaign_id: id, intent: "archive" }))],
  ["a production start", () => startProductionAction(form({ campaign_id: id, waiver_id: "nope" }))],
  ["a restart", () => restartCampaignAction(form({ campaign_id: "nope", reason: "Paid" }))],
  [
    "a cancellation",
    () =>
      cancelCampaignAction(form({ campaign_id: id, reason: "Withdrew", client_request_id: "x" })),
  ],
  [
    "a change decision",
    () =>
      decideChangeAction(form({ request_id: other, campaign_id: id, intent: "hold", reason: "x" })),
  ],
])("treats %s from a stale form as a stale page, not the validator's words", async (_name, act) => {
  expect(await act()).toEqual({ error: STALE });
  expect(mocks.post).not.toHaveBeenCalled();
  expect(mocks.cancel).not.toHaveBeenCalled();
});

it("needs a reason to cancel or decide a change", async () => {
  expect(
    await cancelCampaignAction(form({ campaign_id: id, reason: " ", client_request_id: other })),
  ).toEqual({ error: "Enter a reason." });
  expect(
    await decideChangeAction(
      form({ request_id: other, campaign_id: id, intent: "approve", reason: "" }),
    ),
  ).toEqual({ error: "Enter a reason." });
});

it("says plainly when the server can't be reached", async () => {
  mocks.post.mockRejectedValue(new TypeError("fetch failed"));
  expect(await startProductionAction(form({ campaign_id: id }))).toEqual({
    error: "We couldn't confirm this was saved. Refresh the page to check before trying again.",
  });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it("explains a refused change decision and refreshes nothing", async () => {
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "INVALID_CAMPAIGN_WINDOW", message: "internal" }),
  );
  expect(
    await decideChangeAction(
      form({ request_id: other, campaign_id: id, intent: "approve", reason: "Fine" }),
    ),
  ).toEqual({ error: "The new dates don't fit this campaign." });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it("says a change is approved outright when it needs no more funding, and refreshes Finance", async () => {
  mocks.post.mockResolvedValueOnce({ data: { status: "approved" } });
  expect(
    await decideChangeAction(
      form({ request_id: other, campaign_id: id, intent: "approve", reason: "Fine" }),
    ),
  ).toEqual({ done: "Change approved" });
  expect(mocks.revalidatePath.mock.calls).toEqual([
    ["/admin/campaigns", "layout"],
    ["/admin/operations"],
    [`/advertiser/campaigns/${id}`],
    ["/admin/finance"],
  ]);
});
