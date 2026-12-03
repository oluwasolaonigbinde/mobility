import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));

import { followUpAlertAction, resolveTrackingAlertAction } from "./alert-actions";

const STALE = "This changed since you opened it. Reload the page.";
const ID = "4b8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a10";
function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

beforeEach(() => {
  mocks.post.mockReset();
  mocks.post.mockResolvedValue({ data: {} });
  mocks.revalidate.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("alert follow-up", () => {
  it("marks an alert followed up with what was done, everywhere it shows", async () => {
    expect(await followUpAlertAction(form({ alert_id: ID, note: "Called the bank" }))).toEqual({
      done: "Marked followed up",
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/payouts/automatic/alerts/{alert_id}/resolve",
      { params: { path: { alert_id: ID } }, body: { note: "Called the bank" } },
    );
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/cars");
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/administration/system");
  });

  it("resolves a tracking alert in Operations' words", async () => {
    expect(await resolveTrackingAlertAction(form({ alert_id: ID, note: "Driver called" }))).toEqual(
      {
        done: "Resolved",
      },
    );
  });

  it("asks for what was done in plain words and hides a bad id", async () => {
    expect(await followUpAlertAction(form({ alert_id: ID, note: "x" }))).toEqual({
      error: "Say what was done, in at least 3 characters.",
    });
    expect(await followUpAlertAction(form({ alert_id: ID }))).toEqual({
      error: "Say what was done, in at least 3 characters.",
    });
    expect(await followUpAlertAction(form({ alert_id: "x", note: "Called" }))).toEqual({
      error: STALE,
    });
  });

  it("puts refusals in plain words", async () => {
    mocks.post.mockRejectedValue(
      new ApiError(409, { code: "PAYOUT_AUTOMATIC_ALERT_RESOLVED", message: "no" }),
    );
    expect(await resolveTrackingAlertAction(form({ alert_id: ID, note: "Called" }))).toEqual({
      error: "Someone already followed this up.",
    });
    mocks.post.mockRejectedValue(new Error("offline"));
    expect(await followUpAlertAction(form({ alert_id: ID, note: "Called" }))).toEqual({
      error: "Couldn't reach the server. Try again.",
    });
  });
});
