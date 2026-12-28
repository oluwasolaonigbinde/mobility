import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { PAY_ROW_LIMIT } from "@/lib/staff/payouts";

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ GET: mocks.get, POST: mocks.post }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));

import {
  applyCorrectionAction,
  bankVersionAction,
  checkNowAction,
  moveUnsentAction,
  newCorrectionAction,
  payAction,
  switchAutomaticAction,
} from "./actions";

const STALE = "This changed since you opened it. Reload the page.";
const UNCONFIRMED = "We couldn't confirm the payment. Check Paid before trying again.";
const ID = "4b8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a10";
const D1 = "0f8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a11";
const D2 = "1f8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a12";
const payRow = (over: Record<string, string> = {}) => ({
  driver_profile_id: D1,
  payee_id: D1,
  bank_account_version_id: ID,
  amount: "15000.00",
  ...over,
});
/** One driver under two payees: two rows, two transfers. */
const ROWS = [payRow(), payRow({ payee_id: D2 })];

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}
const refused = (code: string, status = 409) =>
  new ApiError(status, { code, message: "backend words never shown" });

const pay = (over: Record<string, string> = {}) =>
  form({
    request_id: ID,
    rows: JSON.stringify(ROWS),
    currency: "NGN",
    ...over,
  });

beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset();
  mocks.revalidate.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("payAction", () => {
  it("sends exactly what the person confirmed and says Paying, never Paid", async () => {
    mocks.post.mockResolvedValue({
      data: {
        transfer_count: 2,
        total_amount: "30000.00",
        currency: "NGN",
        queued: true,
      },
    });
    const result = await payAction(pay());
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/payout-batches/pay", {
      body: {
        request_id: ID,
        rows: ROWS,
        currency: "NGN",
      },
    });
    expect(result.done).toBe("Sending 2 payments, ₦30,000.00");
    expect(result.done).not.toMatch(/paid/i);
    expect(result.link).toEqual({
      href: "/admin/finance/payouts?tab=paid&status=sending",
      label: "See in Paid",
    });
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/finance/payouts");
  });

  it.each([
    [1, "Sending 1 payment, ₦30,000.00"],
    [2, "Sending 1 of 2 payments, ₦30,000.00. The rest went against money owed back."],
  ])("counts the payments sent for %i chosen", async (chosen, words) => {
    mocks.post.mockResolvedValue({
      data: { transfer_count: 1, total_amount: "30000.00", currency: "NGN", queued: true },
    });
    const rows = JSON.stringify(ROWS.slice(0, chosen));
    expect((await payAction(pay({ rows }))).done).toBe(words);
  });

  it("says nothing needed sending when money owed back covered it", async () => {
    mocks.post.mockResolvedValue({
      data: {
        transfer_count: 0,
        total_amount: "0.00",
        currency: "NGN",
        queued: false,
      },
    });
    expect((await payAction(pay())).done).toMatch(/^Nothing needed sending/);
  });

  it.each([
    [{ request_id: "nope" }],
    [{ rows: "not json" }],
    [{ rows: "[]" }],
    [{ rows: JSON.stringify([payRow(), payRow()]) }],
    [{ rows: JSON.stringify([payRow({ amount: "abc" })]) }],
    [{ rows: JSON.stringify([payRow({ payee_id: "someone" })]) }],
    [{ currency: "USD" }],
  ])("calls a tampered dialog a stale page (%o)", async (over) => {
    expect(await payAction(pay(over))).toEqual({ error: STALE });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("refuses more than the server takes at once", async () => {
    const rows = Array.from({ length: PAY_ROW_LIMIT + 1 }, () =>
      payRow({ driver_profile_id: crypto.randomUUID() }),
    );
    expect(await payAction(pay({ rows: JSON.stringify(rows) }))).toEqual({
      error: "Pay 200 rows or fewer at a time.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each([
    [
      "PAYOUT_AMOUNT_CHANGED",
      "This pay changed since you opened it. The list is up to date again.",
      true,
    ],
    ["PAYOUT_ROWS_INVALID", STALE, false],
    ["PAYOUT_REQUEST_REUSED", STALE, false],
    ["ADMIN_CAPABILITY_REQUIRED", "Your login can't pay drivers.", false],
  ])("puts %s in plain words", async (code, error, refresh) => {
    mocks.post.mockRejectedValue(refused(code));
    expect(await payAction(pay())).toEqual({ error, refresh });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("names the department that owns paying", async () => {
    mocks.post.mockRejectedValue(
      new ApiError(403, {
        code: "FORBIDDEN_DEPARTMENT",
        message: "x",
        details: { departments: ["finance"] },
      }),
    );
    expect((await payAction(pay())).error).toBe("This belongs to Finance.");
  });

  it.each([
    ["a server failure", refused("INTERNAL", 500), UNCONFIRMED],
    ["an unknown refusal", refused("SOMETHING_NEW"), UNCONFIRMED],
    ["a network failure", new Error("offline"), UNCONFIRMED],
  ])("handles %s truthfully", async (_name, error, message) => {
    mocks.post.mockRejectedValue(error);
    expect((await payAction(pay())).error).toBe(message);
  });

  it("leaves only Close when payments aren't connected, whatever the status", async () => {
    for (const status of [409, 503]) {
      mocks.post.mockRejectedValueOnce(refused("DISBURSEMENT_PROVIDER_UNAVAILABLE", status));
      expect(await payAction(pay())).toEqual({
        error: "Payments aren't connected, so nothing was sent.",
        final: true,
      });
    }
  });

  it("treats an empty answer as unconfirmed", async () => {
    mocks.post.mockResolvedValue({ data: undefined });
    expect(await payAction(pay())).toEqual({ error: UNCONFIRMED });
  });
});

describe("checkNowAction", () => {
  it.each([
    ["paid", "Paid"],
    ["sending", "Still sending"],
    ["failed", "The bank returned it"],
  ])("says what the bank answered (%s)", async (status, done) => {
    mocks.post.mockResolvedValue({ data: { status } });
    expect((await checkNowAction(form({ line_id: ID }))).done).toBe(done);
  });

  it.each([
    ["PAYOUT_PROVIDER_LINE_NOT_FOUND", "This payment hasn't been sent yet."],
    ["DISBURSEMENT_POLL_FAILED", "The bank didn't answer. Try again later."],
  ])("puts %s in plain words", async (code, error) => {
    mocks.post.mockRejectedValue(refused(code, 502));
    expect(await checkNowAction(form({ line_id: ID }))).toEqual({ error });
  });

  it("is stale on a bad id and says Checked for an empty answer", async () => {
    expect(await checkNowAction(form({ line_id: "x" }))).toEqual({ error: STALE });
    mocks.post.mockResolvedValue({ data: undefined });
    expect((await checkNowAction(form({ line_id: ID }))).done).toBe("Checked");
  });
});

describe("unsent payments and the automatic switch", () => {
  it("moves unsent payments to To pay and counts them", async () => {
    mocks.post.mockResolvedValueOnce({ data: { released_count: 3 } });
    expect(await moveUnsentAction(form({ reason: "Provider down" }))).toEqual({
      done: "3 payments moved to To pay",
    });
    mocks.post.mockResolvedValueOnce({ data: { released_count: 1 } });
    expect((await moveUnsentAction(form({ reason: "Provider down" }))).done).toBe(
      "1 payment moved to To pay",
    );
    mocks.post.mockResolvedValueOnce({ data: { released_count: 0 } });
    expect((await moveUnsentAction(form({ reason: "Provider down" }))).done).toBe(
      "Nothing was waiting to move",
    );
    mocks.post.mockResolvedValueOnce({ data: {} });
    expect(await moveUnsentAction(form({ reason: "Provider down" }))).toEqual({ error: STALE });
    expect(await moveUnsentAction(form({ reason: "" }))).toEqual({
      error: "Give a reason of at least 3 characters.",
    });
    // Restarted between the page and the click: the server moved nothing and says why.
    mocks.post.mockRejectedValueOnce(refused("PAYOUT_AUTOMATIC_RELEASE_REQUIRES_PAUSE"));
    expect(await moveUnsentAction(form({ reason: "Provider down" }))).toEqual({
      error: "Automatic payouts were resumed, so nothing was moved. Pause them first.",
    });
  });

  it.each([
    ["pause", "/api/v1/admin/payouts/automatic/pause", "Automatic payouts paused"],
    ["resume", "/api/v1/admin/payouts/automatic/resume", "Automatic payouts resumed"],
  ])("switches automatic payouts (%s)", async (intent, path, done) => {
    mocks.post.mockResolvedValue({ data: {} });
    expect(await switchAutomaticAction(form({ intent, reason: "Month end" }))).toEqual({ done });
    expect(mocks.post).toHaveBeenCalledWith(path, { body: { reason: "Month end" } });
  });

  it("keeps the switch's refusals plain", async () => {
    expect(await switchAutomaticAction(form({ intent: "stop", reason: "Month end" }))).toEqual({
      error: STALE,
    });
    mocks.post.mockRejectedValue(refused("PAYOUT_AUTOMATIC_ALREADY_PAUSED"));
    expect(await switchAutomaticAction(form({ intent: "pause", reason: "Month end" }))).toEqual({
      error: STALE,
    });
    mocks.post.mockRejectedValue(new Error("offline"));
    expect(await switchAutomaticAction(form({ intent: "pause", reason: "Month end" }))).toEqual({
      error: "We couldn't confirm this was saved. Refresh the page to check before trying again.",
    });
  });
});

describe("corrections", () => {
  const values = {
    driver_profile_id: ID,
    lagos_week_start: "2026-11-29",
    reason: "Weekly amount was wrong",
  };

  it.each([
    ["2026-11-23", "2026-11-23"],
    ["2026-11-29", "2026-11-23"],
    ["2026-11-30", "2026-11-30"],
    ["2027-01-01", "2026-12-28"],
  ])("works out the Monday to Sunday week that %s is in", async (day, monday) => {
    mocks.post.mockResolvedValue({ data: {} });
    expect(await newCorrectionAction(form({ ...values, lagos_week_start: day }))).toEqual({
      done: "Correction ready to apply",
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/payouts/correction-orders", {
      body: { ...values, lagos_week_start: monday },
    });
  });

  it.each([
    [{ driver_profile_id: "" }, "Choose a driver."],
    [{ lagos_week_start: "" }, "Choose a day in the week to correct."],
    [{ lagos_week_start: "2026-02-30" }, "Choose a day in the week to correct."],
    [{ reason: "x" }, "Give a reason of at least 3 characters."],
  ])("asks for each typed field (%o)", async (over, error) => {
    expect(await newCorrectionAction(form({ ...values, ...over }))).toEqual({ error });
  });

  it.each([
    [
      "CORRECTION_WEEK_IN_FUTURE",
      "That week hasn't started yet. Choose this week or an earlier one.",
    ],
    [
      "CORRECTION_WEEK_HAS_NO_TRIPS",
      "This driver has no trip pay in that week, so there is nothing to correct.",
    ],
    ["PAYOUT_WEEK_CHANGED", "A trip in that week ended just now. Try again."],
    [
      "PAYOUT_WEEK_ENTRY_MISSING",
      "A trip's pay in that week is still being recorded. Try again in a few minutes.",
    ],
    [
      "PAYOUT_WEEK_AMOUNTS_DIFFER",
      "The driver's jobs pay different weekly amounts that week, so the pay can't be worked out.",
    ],
  ])("says why a week cannot be corrected (%s)", async (code, error) => {
    mocks.post.mockRejectedValue(refused(code));
    expect(await newCorrectionAction(form(values))).toEqual({ error });
  });

  it("applies a correction, sending the pay-from time only when given", async () => {
    mocks.post.mockResolvedValue({ data: {} });
    expect(await applyCorrectionAction(form({ order_id: ID, reason: "Checked" }))).toEqual({
      done: "Correction applied",
    });
    expect(mocks.post.mock.calls[0]![1].body).toEqual({ reason: "Checked", release_at: null });
    await applyCorrectionAction(
      form({ order_id: ID, reason: "Checked", release_at: "2026-12-04T09:00" }),
    );
    expect(mocks.post.mock.calls[1]![1].body.release_at).toMatch(/^2026-12-04T08:00/);
  });

  it("refuses a bad pay-from time and puts refusals in plain words", async () => {
    expect(
      await applyCorrectionAction(form({ order_id: ID, reason: "Checked", release_at: "soon" })),
    ).toEqual({ error: "Choose when the extra pay can be paid." });
    mocks.post.mockRejectedValue(refused("CORRECTION_ORDER_STALE"));
    expect(await applyCorrectionAction(form({ order_id: ID, reason: "Checked" }))).toEqual({
      error: "Pay for that week changed since this was worked out. Create it again.",
    });
    expect(await applyCorrectionAction(form({ order_id: "x", reason: "Checked" }))).toEqual({
      error: STALE,
    });
  });
});

describe("bankVersionAction", () => {
  it("finds the unchecked bank account version for the dialog", async () => {
    mocks.get.mockResolvedValue({
      data: { person_payee: { bank_account_version_id: D1, bank_account_verified: false } },
    });
    expect(await bankVersionAction(ID)).toEqual({ versionId: D1 });
  });

  it("takes a driver's own unchecked account before the one sent with their papers", async () => {
    mocks.get.mockResolvedValue({
      data: { own_account: { bank_account_version_id: D1, checked: false } },
    });
    expect(await bankVersionAction(ID)).toEqual({ versionId: D1 });
    expect(mocks.get).toHaveBeenCalledOnce();
  });

  it("is stale when there is nothing left to check or the id is bad", async () => {
    mocks.get.mockResolvedValue({
      data: { person_payee: { bank_account_version_id: D1, bank_account_verified: true } },
    });
    expect(await bankVersionAction(ID)).toEqual({ error: STALE });
    expect(await bankVersionAction("x")).toEqual({ error: STALE });
    mocks.get.mockRejectedValue(new Error("offline"));
    expect(await bankVersionAction(ID)).toEqual({ error: "Couldn't reach the server. Try again." });
  });
});
