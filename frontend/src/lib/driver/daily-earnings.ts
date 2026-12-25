import type { components } from "@/lib/api/schema";
import { formatMoney, formatMoneyExact } from "@/lib/format";

type Day = components["schemas"]["DriverEarningsDayRead"];
type DayPart = components["schemas"]["DriverEarningsPartRead"];
export type DriverPayment = components["schemas"]["DriverPaymentRead"];
export type EarningsTotals = components["schemas"]["DriverEarningsTotalsRead"];
/** One line under a day's amount. */
export type EarningsLine = { text: string; tone: "paid" | "held" | "plain" };
export type EarningsDay = {
  day: string;
  currency: string;
  amount: string;
  lines: EarningsLine[];
  tripIds: string[];
};
export const watDay = (date: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);

/** The remaining recovery, computed by the server. */
export const overpaidNote = (money: string) => `${money} to be deducted`;

/** "₦10,000.00 paid · ₦100.00 to be deducted" for a trip paid before a deduction. */
export function paidBeforeDeduction(cash: string, toDeduct: string, currency: string) {
  return `${formatMoneyExact(cash, currency)} paid · ${overpaidNote(
    formatMoneyExact(toDeduct, currency),
  )}`;
}

const paidOn = (at: string | null) =>
  at
    ? `Paid ${new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short" }).format(new Date(at))}`
    : "Paid";

/** One word for each state of a driver's money, on every page. */
const PART_WORDS: Record<Exclude<DayPart["status"], "paid">, string> = {
  being_sent: "Being sent",
  ready: "Ready",
  being_checked: "Being checked",
  on_hold: "On hold – contact support",
};

export const paymentStatus = (payment: DriverPayment) =>
  payment.status === "paid" ? paidOn(payment.paid_at) : PART_WORDS.being_sent;

/** A day's money: one state in a word, several each with its own amount. */
export function presentEarningsDay(day: Day): EarningsDay {
  const several = day.parts.length > 1;
  const lines = day.parts.map((part): EarningsLine => {
    const words = part.status === "paid" ? paidOn(part.paid_at) : PART_WORDS[part.status];
    return {
      text: several ? `${formatMoneyExact(part.amount, day.currency)} · ${words}` : words,
      tone: part.status === "paid" ? "paid" : part.status === "on_hold" ? "held" : "plain",
    };
  });
  if (Number(day.to_deduct) > 0)
    lines.push({
      text: overpaidNote(formatMoneyExact(day.to_deduct, day.currency)),
      tone: "plain",
    });
  return {
    day: day.day,
    currency: day.currency,
    // The amount its one word is about, before any deduction still to come.
    amount: day.parts.length === 1 ? day.parts[0]!.amount : day.amount,
    lines: lines.length ? lines : [{ text: "Nothing to pay", tone: "plain" }],
    tripIds: day.trip_ids,
  };
}

/** The Home "Your earnings" card, as the lines it shows. */
export interface HomeEarnings {
  /** One entry per currency earned today, e.g. "Today ₦1,500" and "Being checked". */
  today: { currency: string; headline: string; lines: EarningsLine[] }[];
  /** The single line shown instead when nothing was earned today. */
  headline: string;
  /** The latest transfer, shown under today's figures. */
  lastPayment: string | null;
  /** One entry per currency with earnings this week, e.g. "This week ₦9,000". */
  weeks: { currency: string; line: string }[];
}

export function presentHomeEarnings(
  {
    days,
    totals,
    payments,
  }: { days: EarningsDay[]; totals: EarningsTotals[]; payments: DriverPayment[] },
  now: Date,
): HomeEarnings {
  const today = watDay(now);
  const yesterday = watDay(new Date(now.getTime() - 86400000));
  // The server lists the newest first.
  const [last] = payments;
  const lastPayment = last
    ? `${formatMoney(last.amount, last.currency)} · ${
        last.paid_at && watDay(new Date(last.paid_at)) === yesterday
          ? "Paid yesterday"
          : paymentStatus(last)
      }`
    : null;
  return {
    today: days
      .filter((day) => day.day === today && Number(day.amount) !== 0)
      .map((day) => ({
        currency: day.currency,
        headline: `Today ${formatMoney(day.amount, day.currency)}`,
        lines: day.lines,
      })),
    headline: lastPayment ?? (days.length ? "See your earnings" : "No earnings yet"),
    lastPayment,
    weeks: totals
      .filter((total) => Number(total.this_week) !== 0)
      .map((total) => ({
        currency: total.currency,
        line: `This week ${formatMoney(total.this_week, total.currency)}`,
      })),
  };
}
