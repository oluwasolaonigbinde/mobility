import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ post: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
import { deductAction, processTripAction } from "./actions";
beforeEach(() => {
  vi.resetAllMocks();
});
it.each([
  ["paid", "Paid"],
  ["unknown_wire_status", "Unknown status"],
  [undefined, "Not recorded"],
])("uses staff pay status for %s without exposing raw codes", async (status, label) => {
  mocks.post
    .mockResolvedValueOnce({
      data: {
        valid_ping_count: 2,
        ping_count: 3,
        distance_m: 1000,
        quality_score: 90,
        fraud_flags: ["raw_review_code"],
      },
    })
    .mockResolvedValueOnce({ data: { estimated_impressions: "120.00", confidence_score: 80 } })
    .mockResolvedValueOnce({
      data: {
        final_payout: "123.45",
        currency: "NGN",
        eligible_seconds: 3900,
        ledger_entry: status ? { status } : null,
      },
    });
  const form = new FormData();
  form.set("trip_id", "11111111-1111-4111-8111-111111111111");
  const result = await processTripAction(form);
  expect(result.error).toBeUndefined();
  const steps = result.done!.split(" · ");
  expect(steps[0]).toBe("Trip recalculated");
  expect(steps[2]).toBe("Trip pay: ₦123.45 for 1 h 5 min in the campaign area");
  expect(result.done).toContain("Status: " + label);
  expect(result.done).not.toMatch(/fraud|ledger|raw_review_code|unknown_wire_status/);
  expect(mocks.post).toHaveBeenNthCalledWith(3, "/api/v1/admin/trips/{trip_id}/calculate-payout", {
    params: { path: { trip_id: "11111111-1111-4111-8111-111111111111" } },
    body: {},
  });
});

import { ApiError } from "@/lib/api/errors";
it.each([0, 1, 2])("reports only completed work when payout step %s fails", async (failedStep) => {
  const completed = ["Trip recalculated", "Estimated views: 120"];
  const replies = [{ data: { distance_m: 1609.344 } }, { data: { estimated_impressions: "120" } }];
  for (const reply of replies.slice(0, failedStep)) mocks.post.mockResolvedValueOnce(reply);
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "PAY_NOT_ALLOWED", message: "private ledger detail" }),
  );
  const form = new FormData();
  form.set("trip_id", "11111111-1111-4111-8111-111111111111");
  const result = await processTripAction(form);
  expect(result.error).toBe(
    "That didn't work. Try again." +
      (failedStep ? ` (completed: ${completed.slice(0, failedStep).join(" · ")})` : ""),
  );
  expect(mocks.post).toHaveBeenCalledTimes(failedStep + 1);
  expect(mocks.revalidate).not.toHaveBeenCalled();
});

it("says which trip to recalculate first when an earlier one holds the week", async () => {
  mocks.post.mockRejectedValue(
    new ApiError(409, { code: "PAYOUT_WEEK_PREDECESSOR_UNPRICED", message: "internal" }),
  );
  const form = new FormData();
  form.set("trip_id", "11111111-1111-4111-8111-111111111111");
  expect((await processTripAction(form)).error).toBe(
    "An earlier trip of this driver that week has no pay worked out yet. Cardvert keeps trying. Try again later.",
  );
});
it("reports a connection failure without claiming pay was calculated", async () => {
  mocks.post.mockRejectedValue(new Error("private network data"));
  const form = new FormData();
  form.set("trip_id", "11111111-1111-4111-8111-111111111111");
  expect(await processTripAction(form)).toEqual({
    error: "Couldn't reach the server. Try again.",
  });
  expect(mocks.revalidate).not.toHaveBeenCalled();
});
it.each([undefined, "not-a-trip"])("refuses invalid trip %s before recalculating", async (id) => {
  const form = new FormData();
  if (id) form.set("trip_id", id);
  expect((await processTripAction(form)).error).toBe("Enter a trip's ID from its page.");
  expect(mocks.post).not.toHaveBeenCalled();
});

describe("deductAction", () => {
  const entry = "22222222-2222-4222-8222-222222222222";
  const request = "33333333-3333-4333-8333-333333333333";
  const deduct = (values: Record<string, string> = {}) => {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      entry_id: entry,
      request_id: request,
      currency: "NGN",
      amount: " 1500 ",
      reason: " Left the zone early ",
      lagos_day: "",
      ...values,
    }))
      form.set(key, value);
    return deductAction(form);
  };

  it("deducts once with the dialog's request id", async () => {
    mocks.post.mockResolvedValue({ data: {} });
    expect(await deduct()).toEqual({ done: "₦1,500.00 deducted" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/earnings-ledger/{entry_id}/negative-adjustments",
      {
        params: { path: { entry_id: entry } },
        body: {
          request_id: request,
          currency: "NGN",
          amount: "1500",
          reason: "Left the zone early",
          lagos_day: null,
        },
      },
    );
    await deduct({ lagos_day: "2026-11-28" });
    expect(mocks.post.mock.calls[1]![1].body.lagos_day).toBe("2026-11-28");
  });

  it.each([
    [{ amount: "0" }, "Enter an amount above zero, to the kobo."],
    [{ amount: "12.345" }, "Enter an amount above zero, to the kobo."],
    [{ reason: "no" }, "Give a reason of 3 to 500 characters."],
    [{ lagos_day: "28/11" }, "Choose a day the trip ran on."],
    [{ entry_id: "x" }, "This changed since you opened it. Reload the page."],
  ])("refuses %o in plain words without sending", async (values, error) => {
    expect(await deduct(values)).toEqual({ error });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("words the server's refusals plainly", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(422, { code: "PAYOUT_ADJUSTMENT_DAY_REQUIRED", message: "internal" }),
    );
    expect(await deduct()).toEqual({
      error: "This trip ran past midnight. Choose the day to deduct from.",
    });
    mocks.post.mockRejectedValueOnce(new ApiError(500, { code: "BOOM", message: "internal" }));
    expect(await deduct()).toEqual({
      error: "We couldn't confirm the deduction. Refresh the page to check before trying again.",
    });
    mocks.post.mockRejectedValueOnce(new Error("offline"));
    expect(await deduct()).toEqual({
      error: "We couldn't confirm the deduction. Refresh the page to check before trying again.",
    });
  });
});
