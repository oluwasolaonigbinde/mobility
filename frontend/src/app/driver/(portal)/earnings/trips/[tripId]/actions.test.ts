import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));

import { submitFraudDisputeAction } from "./actions";

const FLAG_ID = "00000000-0000-4000-8000-00000000000a";
const TRIP_ID = "00000000-0000-4000-8000-00000000000b";

function disputeForm(message: string): FormData {
  const form = new FormData();
  form.set("flag_id", FLAG_ID);
  form.set("trip_id", TRIP_ID);
  form.set("message", message);
  return form;
}

describe("submitFraudDisputeAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.post.mockResolvedValue({ data: {} });
  });

  it("normalizes the message and submits through the owner-scoped endpoint", async () => {
    await expect(
      submitFraudDisputeAction({}, disputeForm("  GPS paused near the bridge.  ")),
    ).resolves.toEqual({
      done: "Dispute sent to Terrax Media.",
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/driver/fraud-holds/{flag_id}/disputes", {
      params: { path: { flag_id: FLAG_ID } },
      body: { message: "GPS paused near the bridge." },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/driver/earnings/trips/${TRIP_ID}`);
  });

  it("rejects a blank message without a backend call", async () => {
    await expect(submitFraudDisputeAction({}, disputeForm("   "))).resolves.toEqual({
      error: "Say what happened on this trip.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("turns the one-dispute conflict into safe refresh guidance", async () => {
    mocks.post.mockRejectedValue(
      new ApiError(409, { code: "CONFLICT", message: "internal conflict detail" }),
    );

    await expect(submitFraudDisputeAction({}, disputeForm("Please review."))).resolves.toEqual({
      error: "A dispute already exists for this trip. Refresh to see it.",
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    [401, "SESSION_REJECTED", "You've been signed out. Sign in again."],
    [403, "FORBIDDEN", "You can't dispute this trip."],
    [
      409,
      "FRAUD_FLAG_NOT_DISPUTABLE",
      "This check is closed, so it can't be disputed. Refresh to see the result.",
    ],
  ])("says why a refused dispute can't be sent (%s %s)", async (status, code, error) => {
    mocks.post.mockRejectedValue(new ApiError(status, { code, message: "private detail" }));

    await expect(submitFraudDisputeAction({}, disputeForm("Please review."))).resolves.toEqual({
      error,
    });
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
