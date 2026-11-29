import { describe, expect, it } from "vitest";
import type { components } from "@/lib/api/schema";
import {
  paidBeforeDeduction,
  presentEarningsDay,
  presentHomeEarnings,
  watDay,
  type EarningsDay,
} from "./daily-earnings";

type Day = components["schemas"]["DriverEarningsDayRead"];
const day = (changes: Partial<Day> = {}): Day => ({
  day: "2026-10-09",
  currency: "NGN",
  amount: "10.01",
  status: "being_checked",
  paid_at: null,
  trip_ids: ["t"],
  ...changes,
});

describe("daily earnings words", () => {
  it("keeps actual cash unchanged through partial recovery", () => {
    const input = day({ amount: "9900.00", status: "paid", paid_at: "2026-10-25T20:00:00Z" });
    Object.assign(input, { cash_paid: "10000.00", to_deduct: "60.00" });
    expect(presentEarningsDay(input)).toMatchObject({
      amount: "10000.00",
      status: "Paid 25 Oct · ₦60.00 to be deducted",
    });
  });
  it.each([
    [day({ status: "on_hold" }), "On hold – contact support"],
    [day({ status: "paid", paid_at: "2026-10-10T23:30:00Z" }), "Paid 11 Oct"],
    [day({ status: "paying_tonight" }), "Paying tonight"],
    [day(), "Being checked"],
    [day({ status: "payment_pending" }), "Payment pending"],
  ])("labels %o as %s", (input, label) => {
    expect(presentEarningsDay(input).status).toBe(label);
  });
  it("keeps the server's exact amount, payment date and trips", () => {
    expect(
      presentEarningsDay(day({ status: "paid", paid_at: "2026-10-10T23:30:00Z" })),
    ).toMatchObject({ amount: "10.01", paidAt: "2026-10-10T23:30:00Z", tripIds: ["t"] });
  });
  it("shows the cash paid and the deduction still to come (REQ-256)", () => {
    expect(
      presentEarningsDay(
        day({
          amount: "9900.00",
          to_deduct: "100.00",
          cash_paid: "10000.00",
          status: "paid",
          paid_at: "2026-10-25T20:00:00Z",
        }),
      ),
    ).toMatchObject({ amount: "10000.00", status: "Paid 25 Oct · ₦100.00 to be deducted" });
  });
  it("shows the plain net once the deduction is taken", () => {
    expect(
      presentEarningsDay(
        day({
          amount: "9900.00",
          to_deduct: "0.00",
          status: "paid",
          paid_at: "2026-10-25T20:00:00Z",
        }),
      ),
    ).toMatchObject({ amount: "9900.00", status: "Paid 25 Oct" });
  });
  it("shows a deduction alone on a day with no pay of its own", () => {
    expect(
      presentEarningsDay(
        day({
          amount: "-100.00",
          to_deduct: "100.00",
          status: "paid",
          paid_at: "2026-10-25T20:00:00Z",
        }),
      ),
    ).toMatchObject({ amount: "-100.00", status: "₦100.00 to be deducted" });
  });
  it("keeps other states and the server's exact cash", () => {
    expect(
      presentEarningsDay(
        day({ amount: "10400.10", cash_paid: "10400.30", to_deduct: "0.20", status: "on_hold" }),
      ),
    ).toMatchObject({
      amount: "10400.30",
      status: "On hold – contact support · ₦0.20 to be deducted",
    });
  });
  it("words a trip paid before its deduction in one line", () =>
    expect(paidBeforeDeduction("10000.00", "100.00", "NGN")).toBe(
      "₦10,000.00 paid · ₦100.00 to be deducted",
    ));
  it("uses Nigeria's date across midnight", () =>
    expect(watDay(new Date("2026-10-09T23:30:00Z"))).toBe("2026-10-10"));
});

describe("Home earnings card", () => {
  // 27 Nov 2026 10:00 in Lagos; "yesterday" there is 26 Nov.
  const now = new Date("2026-11-27T09:00:00Z");
  const shown = (changes: Partial<EarningsDay> = {}): EarningsDay => ({
    day: "2026-11-27",
    currency: "NGN",
    amount: "7143.00",
    status: "Being checked",
    paidAt: null,
    tripIds: ["t"],
    ...changes,
  });
  const week = (this_week: string, currency = "NGN") => ({
    currency,
    today: "0.00",
    this_week,
    total: "0.00",
    on_hold: "0.00",
  });

  it("says so when there is nothing yet, or nothing today", () => {
    expect(presentHomeEarnings([], [], now)).toEqual({
      today: [],
      headline: "No earnings yet",
      lastPaid: null,
      weeks: [],
    });
    expect(
      presentHomeEarnings([shown({ day: "2026-11-20" }), shown({ amount: "0.00" })], [], now),
    ).toMatchObject({ today: [], headline: "See your earnings", lastPaid: null });
  });

  it("shows today's figure per currency with its status and this week's totals", () => {
    const result = presentHomeEarnings(
      [shown(), shown({ currency: "USD", amount: "12.50", status: "Paying tonight" })],
      [week("21429.00"), week("0.00", "USD"), week("-5.00", "GHS")],
      now,
    );

    expect(result.today).toEqual([
      { currency: "NGN", headline: "Today ₦7,143.00", status: "Being checked" },
      { currency: "USD", headline: "Today US$12.50", status: "Paying tonight" },
    ]);
    expect(result.lastPaid).toBeNull();
    expect(result.weeks.map((item) => item.currency)).toEqual(["NGN", "GHS"]);
    expect(result.weeks[0]!.line).toBe("This week ₦21,429.00");
  });

  it("leads with the newest payment and calls yesterday's payment by name", () => {
    const paid = (paidAt: string, amount: string, status: string) =>
      shown({ day: paidAt.slice(0, 10), amount, status, paidAt });
    const days = [
      paid("2026-11-20T20:00:00Z", "5000.00", "Paid 20 Nov"),
      // 23:30 UTC on the 25th is already the 26th in Lagos: yesterday.
      paid("2026-11-25T23:30:00Z", "10000.00", "Paid 26 Nov"),
      paid("2026-11-26T22:00:00Z", "0.00", "Paid 26 Nov"),
    ];

    expect(presentHomeEarnings(days, [], now)).toMatchObject({
      today: [],
      headline: "₦10,000.00 · Paid yesterday",
      lastPaid: "₦10,000.00 · Paid yesterday",
    });
    expect(presentHomeEarnings([...days, shown()], [], now)).toMatchObject({
      today: [{ headline: "Today ₦7,143.00" }],
      lastPaid: "₦10,000.00 · Paid yesterday",
    });
    expect(presentHomeEarnings(days.slice(0, 1), [], now).headline).toBe("₦5,000.00 · Paid 20 Nov");
  });
});
