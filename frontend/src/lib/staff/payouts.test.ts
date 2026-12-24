import { describe, expect, it } from "vitest";
import {
  PAY_ENTRY_LIMIT,
  TO_PAY_REASONS,
  financeAlertWords,
  payPlan,
  payReason,
  sumMoney,
  switchSentence,
  type PayRow,
} from "./payouts";

const row = (over: Partial<PayRow> = {}): PayRow => ({
  driver_profile_id: "d1",
  driver_name: "Emeka Nwankwo",
  ledger_entry_ids: ["e1"],
  amount: "10000.00",
  payment_count: 1,
  currency: "NGN",
  day_count: 1,
  oldest_at: "2026-11-23T08:00:00Z",
  reason: "automatic_paused",
  kind: "to_pay",
  new_bank_account: false,
  ...over,
});

describe("To pay reasons", () => {
  it("gives every server code its own plain words", () => {
    const words = TO_PAY_REASONS.map((reason) => payReason({ kind: "to_pay", reason }));
    expect(new Set(words).size).toBe(TO_PAY_REASONS.length);
    expect(words).not.toContain("Needs a person");
    expect(payReason({ kind: "to_pay", reason: "new_bank_account" })).toBe("New bank account");
    expect(
      ["over_weekly_limit", "weekly_amounts_differ", "no_weekly_amount"].map((reason) =>
        payReason({ kind: "to_pay", reason }),
      ),
    ).toEqual(["Over the weekly limit", "Weekly amounts differ", "No weekly amount"]);
  });

  it("labels automatic rows Automatic and an unknown code plainly", () => {
    expect(payReason({ kind: "automatic", reason: null })).toBe("Automatic");
    expect(payReason({ kind: "to_pay", reason: "something_new" })).toBe("Needs a person");
    expect(payReason({ kind: "to_pay", reason: null })).toBe("Needs a person");
  });
});

describe("sumMoney", () => {
  it("adds decimal strings exactly", () => {
    expect(sumMoney(["0.10", "0.20"])).toBe("0.30");
    expect(sumMoney(["10000", "2500.5", "0.005"])).toBe("12500.505");
    expect(sumMoney([])).toBe("0.00");
    expect(sumMoney(["-5.00", "2.00"])).toBe("-3.00");
    expect(sumMoney(["1", "x"])).toBeUndefined();
  });
});

describe("payPlan", () => {
  it("names one driver and their total, with no list", () => {
    // Only To pay rows are ever paid; automatic rows are read-only.
    const plan = payPlan([row({ ledger_entry_ids: ["e1", "e2"], amount: "10500.00" })]);
    expect(plan.count).toBe(1);
    expect(plan.total).toBe("10500.00");
    expect(plan.title).toBe("Pay Emeka Nwankwo ₦10,500.00?");
    expect(plan.lines).toEqual([]);
    expect(plan.entryIds).toEqual(["e1", "e2"]);
    expect(plan.newAccount).toBeUndefined();
    expect(plan.summary).toBe("1 driver · ₦10,500.00");
    expect(plan.tooMany).toBe(false);
  });

  it("states the payments only when it isn't one for each driver", () => {
    const two = (over: Partial<PayRow>[]) =>
      payPlan(over.map((item, index) => row({ driver_profile_id: `d${index}`, ...item }))).payments;
    expect(two([{}, {}])).toBeUndefined();
    expect(two([{ payment_count: 43 }, { payment_count: 43 }])).toBe(
      "Sent as 86 separate payments.",
    );
    // Money owed back took one driver's pay: fewer payments than drivers.
    expect(two([{ payment_count: 1 }, { payment_count: 0, amount: "0.00" }])).toBe(
      "Sent as 1 payment.",
    );
    // Two payments for two drivers, but not one each.
    expect(two([{ payment_count: 2 }, { payment_count: 0, amount: "0.00" }])).toBe(
      "Sent as 2 separate payments.",
    );
    expect(two([{ payment_count: 0, amount: "0.00" }])).toBe(
      "No payment will be sent: this pay goes against money owed back.",
    );
  });

  it("counts entries, not drivers, against the limit of one Pay", () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `e${index}`);
    expect(payPlan([row({ ledger_entry_ids: ids(PAY_ENTRY_LIMIT) })]).tooMany).toBe(false);
    expect(
      payPlan([
        row({ ledger_entry_ids: ids(PAY_ENTRY_LIMIT) }),
        row({ driver_profile_id: "d2", ledger_entry_ids: ["x"] }),
      ]).tooMany,
    ).toBe(true);
  });

  it("lists up to five drivers, then how many more", () => {
    const rows = Array.from({ length: 7 }, (_, index) =>
      row({ driver_profile_id: `d${index}`, driver_name: `Driver ${index}`, amount: "1000.00" }),
    );
    const plan = payPlan(rows);
    expect(plan.title).toBe("Pay ₦7,000.00 to 7 drivers?");
    expect(plan.lines).toHaveLength(6);
    expect(plan.lines[0]).toBe("Driver 0 ₦1,000.00");
    expect(plan.lines.at(-1)).toBe("and 2 more");
  });

  it("says how many go to a new bank account, only when any do", () => {
    const fresh = (id: string) =>
      row({
        driver_profile_id: id,
        driver_name: id,
        reason: "new_bank_account",
        new_bank_account: true,
      });
    expect(payPlan([fresh("a")]).newAccount).toBe("First payment to a new bank account.");
    expect(payPlan([fresh("a"), row({ driver_profile_id: "b" })]).newAccount).toBe(
      "First payment to a new bank account for 1 of 2 drivers.",
    );
    expect(payPlan([fresh("a"), fresh("b")]).newAccount).toBe(
      "First payment to a new bank account for 2 of 2 drivers.",
    );
  });

  it("counts first payments to a new account while paused, when the reason says paused", () => {
    const paused = (id: string, first: boolean) =>
      row({
        driver_profile_id: id,
        driver_name: id,
        reason: "automatic_paused",
        new_bank_account: first,
      });
    expect(payPlan([paused("a", true), paused("b", true), paused("c", false)]).newAccount).toBe(
      "First payment to a new bank account for 2 of 3 drivers.",
    );
    // The reason alone never makes a payment count as going to a new account.
    expect(
      payPlan([row({ reason: "new_bank_account", new_bank_account: false })]).newAccount,
    ).toBeUndefined();
  });
});

describe("financeAlertWords", () => {
  it("never shows provider words", () => {
    for (const kind of [
      "duplicate_payment",
      "weekly_limit",
      "unpriced_trip",
      "run_failed",
      "submission_blocked",
      "business_health",
      "other",
    ]) {
      expect(financeAlertWords(kind)).not.toMatch(/paystack|batch|intent|\brun\b/i);
    }
    expect(financeAlertWords("duplicate_payment")).toBe("Paid twice");
    expect(financeAlertWords("unpriced_trip")).toBe("Trip pay not worked out");
    expect(financeAlertWords("other")).toBe("Payment problem");
  });
});

describe("switchSentence", () => {
  const base = { paused: false, runnable: true, pause_changed_at: null, last_run: null };
  it("says paused since when", () => {
    expect(
      switchSentence({ ...base, paused: true, pause_changed_at: "2026-11-28T09:00:00Z" }),
    ).toBe("Automatic payouts are paused since Sat 28 Nov.");
    expect(switchSentence({ ...base, paused: true })).toBe("Automatic payouts are paused.");
  });

  it("says when payments aren't connected", () => {
    expect(switchSentence({ ...base, runnable: false })).toBe(
      "Automatic payouts are on, but payments aren't connected.",
    );
  });

  it("gives the last send in Nigeria time, or nothing when there was none", () => {
    expect(switchSentence(base)).toBe("Automatic payouts are on.");
    expect(
      switchSentence({
        ...base,
        last_run: { created_at: "2026-12-02T01:00:00Z", line_count: 12, total_amount: "120000" },
      }),
    ).toBe("Automatic payouts are on. Last sent Wed 2 Dec, 02:00: 12 payments, ₦120,000.00.");
    expect(
      switchSentence({
        ...base,
        last_run: { created_at: "2026-12-02T01:00:00Z", line_count: 1, total_amount: "5" },
      }),
    ).toMatch(/1 payment,/);
    expect(
      switchSentence({
        ...base,
        last_run: { created_at: "bad", line_count: 1, total_amount: "5" },
      }),
    ).toBe("Automatic payouts are on.");
  });
});
