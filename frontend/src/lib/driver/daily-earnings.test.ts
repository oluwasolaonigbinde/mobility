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
    [part("ready", "10.01"), "Not paid yet", "plain"],
    [part("went_to_debt", "10.01"), "Went to money you owed", "plain"],
    [
      part("returned", "10.01"),
      "Returned by the bank – check your bank details or contact support",
      "returned",
    ],
    [part("fleet_went_to_debt", "10.01"), "Went to money your fleet owed", "plain"],
    [
      part("fleet_returned", "10.01"),
      "Returned by the bank – your fleet is checking its bank details",
      "returned",
    ],
  ])("says one word for a day in one state: %o", (only, text, tone) => {
    expect(presentEarningsDay(day([only]))).toEqual({
      day: "2026-10-09",
      currency: "NGN",
      amount: "10.01",
      // Help only where the driver can act: not for the fleet's own bank details.
      lines: [
        { text, tone, ...(["on_hold", "returned"].includes(only.status) ? { help: true } : {}) },
      ],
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
    expect(presentEarningsDay(mixed).lines).toEqual([
      { text: "Paid 12 Oct", tone: "paid", amount: "₦6,000.00" },
      { text: "Not paid yet", tone: "plain", amount: "₦3,000.00" },
      { text: "On hold – contact support", tone: "held", help: true, amount: "₦1,000.00" },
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
    expect(presentEarningsDay(input).lines.map(({ text, amount }) => [text, amount])).toEqual([
      ["Paid", "₦100.00"],
      ["Went to money you owed", "₦300.00"],
    ]);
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

  it("shows no rows when there is nothing yet, or nothing recent", () => {
    expect(home([])).toEqual({ rows: [], notes: [], bankNeeded: null });
    expect(home([shown({ day: "2026-11-20" }), shown({ amount: "0.00" })])).toEqual({
      rows: [],
      notes: [],
      bankNeeded: null,
    });
  });

  it("shows today's figure per currency with its state, then this week's totals", () => {
    const result = home([shown(), shown({ currency: "USD", amount: "12.50" })], {
      totals: [week("21429.00"), week("0.00", "USD"), week("-5.00", "GHS")],
    });
    const lines = [{ text: "Being checked", tone: "plain" }];

    expect(result).toEqual({
      rows: [
        { label: "Today", amount: "₦7,143.00", lines },
        { label: "Today", amount: "US$12.50", lines },
        { label: "This week", amount: "₦21,429.00" },
        { label: "This week", amount: expect.stringContaining("-") },
      ],
      notes: [],
      bankNeeded: null,
    });
  });

  it("gives each part of today's pay its amount in the same line", () => {
    const today = presentEarningsDay(
      day([part("being_checked", "3000.00"), part("on_hold", "500.00")], {
        day: "2026-11-27",
        amount: "3500.00",
      }),
    );
    expect(home([today]).rows[0]?.lines?.map((line) => line.text)).toEqual([
      "Being checked: ₦3,000.00",
      "On hold – contact support: ₦500.00",
    ]);
  });

  it("shows the newest transfer, whole, and calls yesterday's by name", () => {
    // 23:30 UTC on the 25th is already the 26th in Lagos: yesterday.
    const yesterday = payment({ paid_at: "2026-11-25T23:30:00Z" });
    const older = payment({ amount: "5000.00", paid_at: "2026-11-20T20:00:00Z" });
    const paidYesterday = { label: "Paid yesterday", amount: "₦50,000.00" };

    expect(home([], { payments: [yesterday, older] }).rows).toEqual([paidYesterday]);
    expect(home([shown()], { payments: [yesterday] }).rows).toEqual([
      expect.objectContaining({ label: "Today" }),
      paidYesterday,
    ]);
    const newest = (...payments: Payment[]) => home([], { payments }).rows;
    expect(newest(older)).toEqual([{ label: "Paid 20 Nov", amount: "₦5,000.00" }]);
    expect(newest(payment({ status: "being_sent" }), older)).toEqual([
      { label: "Being sent", amount: "₦50,000.00" },
    ]);
    const returned = payment({ status: "returned", returned_at: "2026-11-25T23:30:00Z" });
    expect(newest(returned, older)).toEqual([
      { label: "Returned by the bank 26 Nov", amount: "₦50,000.00" },
    ]);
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
    const label = "Unpaid from earlier weeks";
    const earlier = [
      { label, amount: "₦38,100.00" },
      { label, amount: "US$5.00" },
    ];
    const paid = { label: "Paid 20 Nov", amount: "₦50,000.00" };
    expect(home(days, { payments, totals: [week("7243.00")] }).rows).toEqual([
      expect.objectContaining({ label: "Today" }),
      ...earlier,
      paid,
      { label: "This week", amount: "₦7,243.00" },
    ]);
    // Nothing earned today: it leads, with the last payment under it.
    expect(home(days.slice(1), { payments }).rows).toEqual([...earlier, paid]);
    expect(home(days.slice(1, 2)).rows).toEqual([]);
  });

  it("counts the week from Monday on a Sunday and on a Monday", () => {
    const sunday = shown({ day: "2026-11-22", toCome: 100, amount: "0.00" });
    const on = (at: string) => home([sunday], {}, new Date(at)).rows;
    // 22:59 UTC on Sunday is still Sunday in Lagos; a minute later it is Monday.
    expect(on("2026-11-22T22:59:00Z")).toEqual([]);
    expect(on("2026-11-22T23:00:00Z")).toEqual([
      { label: "Unpaid from earlier weeks", amount: "₦100.00" },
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
    expect(paid.rows).toEqual([{ label: "Paid to Sunrise Cabs yesterday", amount: "₦50,000.00" }]);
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
    expect(payNotes(["Eko Cabs", null], "bank_details_checking")).toHaveLength(2);
    expect(home([], { own_pay_waits: "bank_details_needed" })).toMatchObject({
      notes: [],
      bankNeeded: {
        text: "We need your bank details before we can pay you. If you can't add them, contact Terrax Media.",
        link: { label: "Add bank details", href: "/driver/profile#documents" },
      },
    });
  });
});
