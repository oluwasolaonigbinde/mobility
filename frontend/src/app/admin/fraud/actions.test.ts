import { ApiError } from "@/lib/api/errors";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn(), revalidatePath: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));

import { replyFraudDisputeAction } from "./actions";

const DISPUTE_ID = "00000000-0000-4000-8000-00000000000b";

function form(reply: string) {
  const data = new FormData();
  data.set("dispute_id", DISPUTE_ID);
  data.set("reply", reply);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockResolvedValue({ data: {} });
});

it("trims the driver-facing reply and uses the dedicated endpoint", async () => {
  await expect(
    replyFraudDisputeAction(form("  We reviewed the route and cleared the hold.  ")),
  ).resolves.toEqual({ done: "Reply sent" });
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/fraud-disputes/{dispute_id}/reply", {
    params: { path: { dispute_id: DISPUTE_ID } },
    body: { reply: "We reviewed the route and cleared the hold." },
  });
  expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/compliance", "layout");
});

it("rejects a blank reply without touching the backend", async () => {
  await expect(replyFraudDisputeAction(form("   "))).resolves.toEqual({
    error: "Write the reply.",
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("shows the shared busy words when the server is busy", async () => {
  mocks.post.mockRejectedValueOnce(
    new ApiError(503, { code: "TRY_AGAIN_SOON", message: "private" }),
  );
  expect(await replyFraudDisputeAction(form("We checked your trip."))).toEqual({
    error: "This page is busy. Try again in a moment.",
  });
});
