import { describe, expect, it } from "vitest";
import {
  TO_PAY_REASONS,
  financeAlertWords,
  overpaidLines,
  payPlan,
  payReason,
  returnedNext,
  sumMoney,
  switchSentence,
  type PayRow,
} from "./payouts";

const row = (over: Partial<PayRow> = {}): PayRow => ({
  driver_profile_id: "d1",
  driver_name: "Emeka Nwankwo",
  payee_subject_id: "d1",
  payee_id: "p1",
  fleet_name: null,
  bank_account_version_id: "b1",
  amount: "10000.00",
  currency: "NGN",
  trip_count: 1,
  weeks: [],
  oldest_at: "2026-11-23T08:00:00Z",
  reason: "automatic_paused",
  kind: "to_pay",
  new_bank_account: false,
  refused_account: false,
  ...over,
});

describe("To pay reasons", () => {
  it("gives every server code its own plain words", () => {
    const words = TO_PAY_REASONS.map((reason) => payReason({ kind: "to_pay", reason }));
    expect(new Set(words).size).toBe(TO_PAY_REASONS.length);
    expect(words).not.toContain("Needs a person");
    expect(payReason({ kind: "to_pay", reason: "new_bank_account" })).toBe("New bank account");
    expect(payReason({ kind: "to_pay", reason: "bank_refused" })).toBe(
      "The bank refused the last payment",
    );
    expect(
      ["over_weekly_limit", "weekly_amounts_differ", "no_weekly_amount"].map((reason) =>
        payReason({ kind: "to_pay", reason }),
      ),
    ).toEqual(["Over the weekly limit", "Weekly amounts differ", "No weekly amount"]);
    expect(payReason({ kind: "blocked", reason: "bank_details_checking" })).toBe(
      "New bank details waiting for a check",
    );
    expect(payReason({ kind: "blocked", reason: "bank_details_needed" })).toBe(
      "Bank details needed",
    );
  });

  it("labels automatic rows Automatic and an unknown code plainly", () => {
    expect(payReason({ kind: "automatic", reason: null })).toBe("Automatic");
    expect(payReason({ kind: "to_pay", reason: "something_new" })).toBe("Needs a person");
    expect(payReason({ kind: "to_pay", reason: null })).toBe("Needs a person");
  });
});

describe("returnedNext", () => {
  it("sends Finance to where the money waits", () => {
    const next = (newer_account: "checking" | "checked" | null, fleet_name: string | null = null) =>
      returnedNext({ newer_account, fleet_name });
    expect(next("checking")).toBe(
      "New bank details are waiting for a check. Check them in Bank checks, then pay it from To pay.",
    );
    expect(next("checked")).toBe("New bank details are checked. Pay it from To pay.");
    expect(next(null)).toBe("Ask the driver to check their bank details, then pay it from To pay.");
    expect(next(null, "Eko Cabs")).toBe(
      "Ask the fleet to check its bank details, then pay it from To pay.",
    );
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
    const plan = payPlan([row({ amount: "10500.00" })]);
    expect(plan.title).toBe("Pay ₦10,500.00 to Emeka Nwankwo?");
    expect(plan.lines).toEqual([]);
    expect(plan.rows).toEqual([
      {
        driver_profile_id: "d1",
        payee_id: "p1",
        bank_account_version_id: "b1",
        amount: "10500.00",
      },
    ]);
    expect(plan.owedBack).toBeUndefined();
    expect(plan.newAccount).toBeUndefined();
    expect(plan.summary).toBe("1 payment, ₦10,500.00");
  });

  it("names the fleet where it is paid for the driver's jobs", () => {
    const fleet = row({ payee_id: "p2", fleet_name: "Sunrise Cabs", amount: "4000.00" });
    expect(payPlan([fleet]).title).toBe("Pay ₦4,000.00 to Sunrise Cabs for Emeka Nwankwo?");
    // One driver under two payees is two payments.
    const both = payPlan([row(), fleet]);
    expect(both.title).toBe("Pay ₦14,000.00 in 2 payments?");
    expect(both.lines).toEqual([
      "Emeka Nwankwo ₦10,000.00",
      "Sunrise Cabs for Emeka Nwankwo ₦4,000.00",
    ]);
    expect(both.rows.map((paid) => paid.payee_id)).toEqual(["p1", "p2"]);
  });

  it("says which payments are not sent because their pay goes against money owed back", () => {
    const none = { amount: "0.00" };
    const other = { driver_profile_id: "d2" };
    expect(payPlan([row(), row(other)]).owedBack).toBeUndefined();
    expect(payPlan([row(none)]).owedBack).toBe(
      "No payment will be sent: this pay goes against money owed back.",
    );
    expect(payPlan([row(), row({ ...other, ...none })]).owedBack).toBe(
      "1 of 2 payments won't be sent: that pay goes against money owed back.",
    );
  });

  it("lists up to five payments, then how many more", () => {
    const rows = Array.from({ length: 7 }, (_, index) =>
      row({ driver_profile_id: `d${index}`, driver_name: `Driver ${index}`, amount: "1000.00" }),
    );
    const plan = payPlan(rows);
    expect(plan.title).toBe("Pay ₦7,000.00 in 7 payments?");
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
      "First payment to a new bank account for 1 of 2 payments.",
    );
    expect(payPlan([fresh("a"), fresh("b")]).newAccount).toBe(
      "First payment to a new bank account for 2 of 2 payments.",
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
      "First payment to a new bank account for 2 of 3 payments.",
    );
    // The reason alone never makes a payment count as going to a new account.
    expect(
      payPlan([row({ reason: "new_bank_account", new_bank_account: false })]).newAccount,
    ).toBeUndefined();
  });
});

describe("payPlan for an account the bank refused", () => {
  it("asks for the bank details first, and says nothing once the account changed", () => {
    const refused = (id: string) => row({ driver_profile_id: id, refused_account: true });
    expect(payPlan([row()]).refusedAccount).toBeUndefined();
    // The pay was refused once, but it now goes to another account.
    expect(payPlan([row({ reason: "bank_refused" })]).refusedAccount).toBeUndefined();
    expect(payPlan([refused("a")]).refusedAccount).toBe(
      "The bank refused the last payment to this account. Ask the driver to check their bank details first.",
    );
    expect(
      payPlan([row({ fleet_name: "Sunrise Cabs", refused_account: true })]).refusedAccount,
    ).toBe(
      "The bank refused the last payment to this account. Ask the fleet to check its bank details first.",
    );
    // One warning: this account is not worth trying as a new one.
    expect(payPlan([row({ refused_account: true, new_bank_account: true })])).toMatchObject({
      newAccount: undefined,
      refusedAccount: expect.stringContaining("The bank refused"),
    });
    const others = ["c", "d", "e"].map((id) => row({ driver_profile_id: id }));
    expect(payPlan([refused("a"), refused("b"), ...others]).refusedAccount).toBe(
      "For 2 of 5 payments, the bank refused the last payment to the same account. Ask the driver or fleet to check the bank details first.",
    );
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
      expect(financeAlertWords({ kind, detail: {} })).not.toMatch(/paystack|batch|intent|\brun\b/i);
    }
    expect(financeAlertWords({ kind: "duplicate_payment", detail: {} })).toBe("Paid twice");
    const waiting = (waiting_for: string) =>
      financeAlertWords({ kind: "unpriced_trip", detail: { waiting_for } });
    expect(waiting("pay")).toBe("Trip pay not worked out");
    expect(waiting("release")).toBe("Trip pay not released");
    expect(financeAlertWords({ kind: "other", detail: {} })).toBe("Payment problem");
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

describe("money paid too much", () => {
  it("names the fleet that was paid, or the driver when no one else was", () => {
    const overpaid = [
      { paid_to: "Ade Motors", amount: "1500.00" },
      { paid_to: null, amount: "200.00" },
    ];
    expect(overpaidLines(overpaid, "Emeka Nwankwo", "NGN")).toEqual([
      "Ade Motors was paid ₦1,500.00 too much for this driver's jobs. It comes off their later pay for these jobs.",
      "Emeka Nwankwo was paid ₦200.00 too much for this driver's jobs. It comes off their later pay for these jobs.",
    ]);
  });
});
