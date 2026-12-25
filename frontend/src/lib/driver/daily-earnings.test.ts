import { describe, expect, it } from "vitest";
import type { components } from "@/lib/api/schema";
import {
  owedLines,
  payeeNote,
  payNotes,
  paymentStatus,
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
    [part("went_to_debt", "10.01"), "Went to money you owed", "plain"],
    [
      part("returned", "10.01"),
      "Returned by the bank – check your bank details or contact support",
      "held",
    ],
    [part("fleet_went_to_debt", "10.01"), "Went to money your fleet owed", "plain"],
    [
      part("fleet_returned", "10.01"),
      "Returned by the bank – your fleet is checking its bank details",
      "held",
    ],
  ])("says one word for a day in one state: %o", (only, text, tone) => {
    expect(presentEarningsDay(day([only]))).toEqual({
      day: "2026-10-09",
      currency: "NGN",
      amount: "10.01",
      lines: [{ text, tone }],
      tripIds: ["t"],
      toCome: ["ready", "being_checked"].includes(only.status) ? 10.01 : 0,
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
  it("calls only cash paid when part of the pay went to a debt", () => {
    const input = day([part("paid", "100.00"), part("went_to_debt", "300.00")]);
    expect(shownLines(input)).toEqual(["₦100.00 · Paid", "₦300.00 · Went to money you owed"]);
  });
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
    toCome: 0,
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
    paid_to: null,
    status: "paid",
    amount: "50000.00",
    currency: "NGN",
    paid_at: null,
    returned_at: null,
    weeks: [],
    ...changes,
  });
  const home = (
    days: EarningsDay[],
    changes: Partial<Parameters<typeof presentHomeEarnings>[0]> = {},
    at = now,
  ) =>
    presentHomeEarnings(
      { days, totals: [], payments: [], owed: [], payees: [null], own_pay_waits: null, ...changes },
      at,
    );

  it("says so when there is nothing yet, or nothing today", () => {
    expect(home([])).toEqual({
      today: [],
      headlines: ["No earnings yet"],
      notes: [],
    });
    expect(home([shown({ day: "2026-11-20" }), shown({ amount: "0.00" })])).toMatchObject({
      today: [],
      headlines: ["See your earnings"],
      notes: [],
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
    expect(result.headlines).toEqual([]);
    expect(result.notes).toEqual(["This week ₦21,429.00", expect.stringContaining("-")]);
  });

  it("leads with the newest transfer, whole, and calls yesterday's by name", () => {
    // 23:30 UTC on the 25th is already the 26th in Lagos: yesterday.
    const yesterday = payment({ paid_at: "2026-11-25T23:30:00Z" });
    const older = payment({ amount: "5000.00", paid_at: "2026-11-20T20:00:00Z" });

    expect(home([], { payments: [yesterday, older] })).toMatchObject({
      today: [],
      headlines: ["₦50,000.00 · Paid yesterday"],
      notes: [],
    });
    expect(home([shown()], { payments: [yesterday] })).toMatchObject({
      today: [{ headline: "Today ₦7,143.00" }],
      headlines: [],
      notes: ["₦50,000.00 · Paid yesterday"],
    });
    const newest = (...payments: Payment[]) => home([], { payments }).headlines;
    expect(newest(older)).toEqual(["₦5,000.00 · Paid 20 Nov"]);
    expect(newest(payment({ status: "being_sent" }), older)).toEqual(["₦50,000.00 · Being sent"]);
    const returned = payment({ status: "returned", returned_at: "2026-11-25T23:30:00Z" });
    expect(newest(returned, older)).toEqual(["₦50,000.00 · Returned by the bank 26 Nov"]);
  });

  it("says what is still to come from weeks before this Monday, per currency", () => {
    // 27 November 2026 is a Friday: its week began on Monday the 23rd.
    const days = [
      shown({ toCome: 7143 }),
      shown({ day: "2026-11-23", toCome: 100 }),
      shown({ day: "2026-11-22", toCome: 38000.1 }),
      shown({ day: "2026-11-02", toCome: 99.9 }),
      shown({ day: "2026-11-02", currency: "USD", toCome: 5 }),
    ];
    const payments = [payment({ paid_at: "2026-11-20T20:00:00Z" })];
    const naira = "₦38,100.00 from earlier weeks, not paid yet";
    const dollars = "US$5.00 from earlier weeks, not paid yet";
    expect(home(days, { payments, totals: [week("7243.00")] })).toMatchObject({
      today: [{ headline: "Today ₦7,143.00" }],
      headlines: [],
      notes: [naira, dollars, "₦50,000.00 · Paid 20 Nov", "This week ₦7,243.00"],
    });
    // Nothing earned today: it leads, with the last payment under it.
    expect(home(days.slice(1), { payments })).toEqual({
      today: [],
      headlines: [naira, dollars],
      notes: ["₦50,000.00 · Paid 20 Nov"],
    });
    expect(home(days.slice(0, 2)).notes).toEqual([]);
  });

  it("counts the week from Monday on a Sunday and on a Monday", () => {
    const sunday = shown({ day: "2026-11-22", toCome: 100 });
    const on = (at: string) => home([sunday], {}, new Date(at));
    // 22:59 UTC on Sunday is still Sunday in Lagos; a minute later it is Monday.
    expect(on("2026-11-22T22:59:00Z").notes).toEqual([]);
    expect(on("2026-11-22T23:00:00Z").headlines).toEqual([
      "₦100.00 from earlier weeks, not paid yet",
    ]);
  });

  it("says who owes what: the driver, and each fleet for their jobs", () => {
    const owed = [
      { paid_to: null, amount: "12200.00", currency: "NGN" },
      { paid_to: "Sunrise Cabs", amount: "300.00", currency: "NGN" },
    ];
    expect(owedLines(owed)).toEqual([
      "You still owe ₦12,200.00 from corrected pay. It comes off the next pay sent to you.",
      "Sunrise Cabs was paid ₦300.00 too much for your jobs. It comes off their next pay for your jobs.",
    ]);
    expect(home([], { owed }).notes).toEqual(owedLines(owed));
    expect(owedLines([])).toEqual([]);
  });

  it("names the fleet a payment went to, on Home as on Earnings", () => {
    const fleet = { paid_to: "Sunrise Cabs" };
    const at = "2026-11-25T23:30:00Z";
    expect(paymentStatus(payment({ ...fleet, paid_at: at }))).toBe("Paid to Sunrise Cabs 26 Nov");
    expect(paymentStatus(payment({ ...fleet, status: "being_sent" }))).toBe(
      "Being sent to Sunrise Cabs",
    );
    expect(paymentStatus(payment({ ...fleet, status: "returned", returned_at: at }))).toBe(
      "Payment to Sunrise Cabs returned by the bank 26 Nov",
    );
    const paid = home([], {
      payments: [payment({ ...fleet, paid_at: at })],
      payees: ["Sunrise Cabs"],
      own_pay_waits: null,
    });
    expect(paid.headlines).toEqual(["₦50,000.00 · Paid to Sunrise Cabs yesterday"]);
    expect(paid.notes).toEqual(["Your pay goes to Sunrise Cabs. Ask them for your share."]);
  });

  it("says who the pay goes to only when a fleet is paid", () => {
    expect([payeeNote([]), payeeNote([null])]).toEqual([null, null]);
    expect(payeeNote(["Eko Cabs", "Sunrise Cabs"])).toBe(
      "Your pay goes to Eko Cabs and Sunrise Cabs. Ask them for your share.",
    );
    // A mix says which pay goes where.
    expect(payeeNote(["Eko Cabs", null])).toBe(
      "Pay for jobs you accept while in Eko Cabs goes to them. Ask them for your share. Pay for your other jobs comes to you.",
    );
    expect(payeeNote(["Abuja Rides", "Eko Cabs", "Sunrise Cabs", null])).toBe(
      "Pay for jobs you accept while in Abuja Rides, Eko Cabs or Sunrise Cabs goes to that fleet. Ask them for your share. Pay for your other jobs comes to you.",
    );
  });

  it("says why the driver's own pay can't be sent yet, after who is paid", () => {
    expect(payNotes([null], null)).toEqual([]);
    expect(payNotes([null], "bank_details_checking")).toEqual([
      "We're checking your bank details. We can't pay you until that's done.",
    ]);
    const needed =
      "We need your bank details before we can pay you. Open Profile, or contact Terrax Media.";
    expect(payNotes(["Eko Cabs", null], "bank_details_needed")).toEqual([
      expect.stringMatching(/^Pay for jobs you accept while in Eko Cabs/),
      needed,
    ]);
    expect(home([], { own_pay_waits: "bank_details_needed" }).notes).toEqual([needed]);
  });
});
