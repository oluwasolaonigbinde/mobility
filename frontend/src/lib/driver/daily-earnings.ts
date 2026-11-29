import type { components } from "@/lib/api/schema";
import { formatMoney, formatMoneyExact } from "@/lib/format";

type Day = components["schemas"]["DriverEarningsDayRead"];
export type EarningsTotals = components["schemas"]["DriverEarningsTotalsRead"];
export type EarningsDay = {
  day: string;
  currency: string;
  amount: string;
  status: string;
  paidAt: string | null;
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

/** Plain words for a day the server already totalled (REQ-208). */
export function presentEarningsDay(day: Day): EarningsDay {
  const status =
    day.status === "on_hold"
      ? "On hold – contact support"
      : day.status === "paid" && day.paid_at
        ? `Paid ${new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short" }).format(new Date(day.paid_at))}`
        : day.status === "paying_tonight"
          ? "Paying tonight"
          : day.status === "payment_pending"
            ? "Payment pending"
            : "Being checked";
  const toDeduct = day.to_deduct ?? "0.00";
  const base = {
    day: day.day,
    currency: day.currency,
    paidAt: day.paid_at,
    tripIds: day.trip_ids,
  };
  if (!(Number(toDeduct) > 0)) return { ...base, amount: day.amount, status };
  const note = overpaidNote(formatMoneyExact(toDeduct, day.currency));
  const beforeDeduction = day.cash_paid ?? "0.00";
  // A deduction on a day with no pay of its own: the deduction alone, no "₦0".
  if (!(Number(beforeDeduction) > 0)) return { ...base, amount: day.amount, status: note };
  // The day shows the cash that went out; the deduction is still to come.
  return { ...base, amount: beforeDeduction, status: `${status} · ${note}` };
}

/** The Home "Your earnings" card, as the lines it shows. */
export interface HomeEarnings {
  /** One entry per currency earned today, e.g. "Today ₦1,500" and "Paying tonight". */
  today: { currency: string; headline: string; status: string }[];
  /** The single line shown instead when nothing was earned today. */
  headline: string;
  /** The latest payment, shown under today's figures. */
  lastPaid: string | null;
  /** One entry per currency with earnings this week, e.g. "This week ₦9,000". */
  weeks: { currency: string; line: string }[];
}

export function presentHomeEarnings(
  days: EarningsDay[],
  totals: EarningsTotals[],
  now: Date,
): HomeEarnings {
  const today = watDay(now);
  const yesterday = watDay(new Date(now.getTime() - 86400000));
  const paid = days
    .filter((day) => day.paidAt && Number(day.amount) > 0)
    .sort((a, b) => Date.parse(b.paidAt!) - Date.parse(a.paidAt!))[0];
  const lastPaid = paid
    ? `${formatMoney(paid.amount, paid.currency)} · ${
        watDay(new Date(paid.paidAt!)) === yesterday ? "Paid yesterday" : paid.status
      }`
    : null;
  return {
    today: days
      .filter((day) => day.day === today && Number(day.amount) !== 0)
      .map((day) => ({
        currency: day.currency,
        headline: `Today ${formatMoney(day.amount, day.currency)}`,
        status: day.status,
      })),
    headline: lastPaid ?? (days.length ? "See your earnings" : "No earnings yet"),
    lastPaid,
    weeks: totals
      .filter((total) => Number(total.this_week) !== 0)
      .map((total) => ({
        currency: total.currency,
        line: `This week ${formatMoney(total.this_week, total.currency)}`,
      })),
  };
}
