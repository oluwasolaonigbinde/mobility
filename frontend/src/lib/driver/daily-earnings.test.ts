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
type Part = Day["parts"][number];
type Payment = components["schemas"]["DriverPaymentRead"];
const part = (status: Part["status"], amount: string, paid_at: string | null = null): Part => ({
  status,
  amount,
  paid_at,
});
const day = (parts: Part[], changes: Partial<Day> = {}): Day => ({
  day: "2026-10-09",
  currency: "NGN",
  amount: "10.01",
  parts,
  to_deduct: "0.00",
  trip_ids: ["t"],
  ...changes,
});
const shownLines = (input: Day) => presentEarningsDay(input).lines.map((line) => line.text);

describe("daily earnings words", () => {
  it.each([
    [part("on_hold", "10.01"), "On hold – contact support", "held"],
    [part("paid", "10.01", "2026-10-10T23:30:00Z"), "Paid 11 Oct", "paid"],
    [part("paid", "10.01"), "Paid", "paid"],
    [part("being_sent", "10.01"), "Being sent", "plain"],
    [part("being_checked", "10.01"), "Being checked", "plain"],
    [part("ready", "10.01"), "Ready", "plain"],
  ])("says one word for a day in one state: %o", (only, text, tone) => {
    expect(presentEarningsDay(day([only]))).toEqual({
      day: "2026-10-09",
      currency: "NGN",
      amount: "10.01",
      lines: [{ text, tone }],
      tripIds: ["t"],
    });
  });
  it("never calls a whole day paid or ready when part of it isn't", () => {
    const mixed = day(
      [
        part("paid", "6000.00", "2026-10-12T08:00:00Z"),
        part("ready", "3000.00"),
        part("on_hold", "1000.00"),
      ],
      { amount: "10000.00" },
    );
    expect(presentEarningsDay(mixed).amount).toBe("10000.00");
    expect(shownLines(mixed)).toEqual([
      "₦6,000.00 · Paid 12 Oct",
      "₦3,000.00 · Ready",
      "₦1,000.00 · On hold – contact support",
    ]);
  });
  it("shows the cash paid and the deduction still to come (REQ-256)", () => {
    const input = day([part("paid", "10000.00", "2026-10-25T20:00:00Z")], {
      amount: "9900.00",
      to_deduct: "60.00",
    });
    expect(presentEarningsDay(input).amount).toBe("10000.00");
    expect(shownLines(input)).toEqual(["Paid 25 Oct", "₦60.00 to be deducted"]);
  });
  it("shows a deduction alone on a day with no pay of its own", () => {
    const input = day([], { amount: "-100.00", to_deduct: "100.00" });
    expect(presentEarningsDay(input).amount).toBe("-100.00");
    expect(shownLines(input)).toEqual(["₦100.00 to be deducted"]);
  });
  it("promises nothing for a day whose pay was all taken off", () => {
    expect(shownLines(day([], { amount: "0.00" }))).toEqual(["Nothing to pay"]);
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
    lines: [{ text: "Being checked", tone: "plain" }],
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
  const payment = (changes: Partial<Payment>): Payment => ({
    id: "p",
    status: "paid",
    amount: "50000.00",
    currency: "NGN",
    paid_at: null,
    weeks: [],
    ...changes,
  });
  const home = (
    days: EarningsDay[],
    { totals = [], payments = [] }: Partial<Parameters<typeof presentHomeEarnings>[0]> = {},
  ) => presentHomeEarnings({ days, totals, payments }, now);

  it("says so when there is nothing yet, or nothing today", () => {
    expect(home([])).toEqual({
      today: [],
      headline: "No earnings yet",
      lastPayment: null,
      weeks: [],
    });
    expect(home([shown({ day: "2026-11-20" }), shown({ amount: "0.00" })])).toMatchObject({
      today: [],
      headline: "See your earnings",
      lastPayment: null,
    });
  });

  it("shows today's figure per currency with its state and this week's totals", () => {
    const result = home([shown(), shown({ currency: "USD", amount: "12.50" })], {
      totals: [week("21429.00"), week("0.00", "USD"), week("-5.00", "GHS")],
    });

    expect(result.today).toEqual([
      {
        currency: "NGN",
        headline: "Today ₦7,143.00",
        lines: [{ text: "Being checked", tone: "plain" }],
      },
      {
        currency: "USD",
        headline: "Today US$12.50",
        lines: [{ text: "Being checked", tone: "plain" }],
      },
    ]);
    expect(result.lastPayment).toBeNull();
    expect(result.weeks.map((item) => item.currency)).toEqual(["NGN", "GHS"]);
    expect(result.weeks[0]!.line).toBe("This week ₦21,429.00");
  });

  it("leads with the newest transfer, whole, and calls yesterday's by name", () => {
    // 23:30 UTC on the 25th is already the 26th in Lagos: yesterday.
    const yesterday = payment({ paid_at: "2026-11-25T23:30:00Z" });
    const older = payment({ amount: "5000.00", paid_at: "2026-11-20T20:00:00Z" });

    expect(home([], { payments: [yesterday, older] })).toMatchObject({
      today: [],
      headline: "₦50,000.00 · Paid yesterday",
    });
    expect(home([shown()], { payments: [yesterday] })).toMatchObject({
      today: [{ headline: "Today ₦7,143.00" }],
      lastPayment: "₦50,000.00 · Paid yesterday",
    });
    expect(home([], { payments: [older] }).headline).toBe("₦5,000.00 · Paid 20 Nov");
    expect(home([], { payments: [payment({ status: "being_sent" }), older] }).headline).toBe(
      "₦50,000.00 · Being sent",
    );
  });
});
