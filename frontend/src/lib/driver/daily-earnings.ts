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
  /** Pay on its way through the checks or to the next transfer. */
  toCome: number;
  toDeduct: number;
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

/** "Paid 28 Dec", or the word alone without a date. */
const onDay = (words: string, at: string | null) =>
  at
    ? `${words} ${new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short" }).format(new Date(at))}`
    : words;

/** The words for each state of a driver's money, on every page. */
export const PART_WORDS: Record<DayPart["status"], string> = {
  paid: "Paid",
  went_to_debt: "Went to money you owed",
  being_sent: "Being sent",
  ready: "Ready",
  being_checked: "Being checked",
  returned: "Returned by the bank – check your bank details",
  on_hold: "On hold – contact support",
};
export const NOTHING_TO_PAY = "Nothing to pay";

const PART_TONES: Partial<Record<DayPart["status"], EarningsLine["tone"]>> = {
  paid: "paid",
  returned: "held",
  on_hold: "held",
};

export const paymentStatus = (payment: DriverPayment) =>
  payment.status === "paid"
    ? onDay(PART_WORDS.paid, payment.paid_at)
    : payment.status === "returned"
      ? onDay("Returned by the bank", payment.returned_at)
      : PART_WORDS.being_sent;

/** Where a day's or a trip's money stands: one state in words, several each with its amount. */
export function moneyLines(parts: DayPart[], currency: string): EarningsLine[] {
  return parts.map((part) => {
    const words = onDay(PART_WORDS[part.status], part.paid_at);
    return {
      text: parts.length > 1 ? `${formatMoneyExact(part.amount, currency)} · ${words}` : words,
      tone: PART_TONES[part.status] ?? "plain",
    };
  });
}

/** The exact sum of money strings, to the kobo. */
export const addMoney = (values: string[]) =>
  values.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0) / 100;

export function presentEarningsDay(day: Day): EarningsDay {
  const lines = moneyLines(day.parts, day.currency);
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
    lines: lines.length ? lines : [{ text: NOTHING_TO_PAY, tone: "plain" }],
    tripIds: day.trip_ids,
    toCome: addMoney(
      day.parts
        .filter((part) => part.status === "ready" || part.status === "being_checked")
        .map((part) => part.amount),
    ),
    toDeduct: Number(day.to_deduct),
  };
}

/** One line per currency for what the days add up to; none where that is nothing. */
function sumLines(
  days: EarningsDay[],
  figure: (day: EarningsDay) => number,
  words: (money: string) => string,
) {
  const totals = new Map<string, number>();
  for (const day of days)
    totals.set(
      day.currency,
      addMoney([String(totals.get(day.currency) ?? 0), String(figure(day))]),
    );
  return [...totals]
    .filter(([, total]) => total > 0)
    .map(([currency, total]) => words(formatMoneyExact(total, currency)));
}

/** What the driver still owes back, on Home and Earnings. */
export const owedLines = (days: EarningsDay[]) =>
  sumLines(
    days,
    (day) => day.toDeduct,
    (money) => `You still owe ${money} from corrected pay. It comes off your next pay.`,
  );

/** The Monday of a day's pay week ("2026-12-28"). */
function mondayOf(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/** The Home "Your earnings" card, as the lines it shows. */
export interface HomeEarnings {
  /** One entry per currency earned today, e.g. "Today ₦1,500" and "Being checked". */
  today: { currency: string; headline: string; lines: EarningsLine[] }[];
  /** Shown instead when nothing was earned today: pay still to come, or the latest transfer. */
  headlines: string[];
  /** Under them: pay still to come, the latest transfer, money owed, then this week. */
  notes: string[];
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
  const earnedToday = days.filter((day) => day.day === today && Number(day.amount) !== 0);
  const monday = mondayOf(today);
  const toCome = sumLines(
    days.filter((day) => day.day < monday),
    (day) => day.toCome,
    (money) => `${money} from earlier weeks, not paid yet`,
  );
  const latest = [...toCome, ...(lastPayment ? [lastPayment] : [])];
  // With nothing earned today the first of these is the headline.
  const leading = earnedToday.length ? 0 : toCome.length || 1;
  return {
    today: earnedToday.map((day) => ({
      currency: day.currency,
      headline: `Today ${formatMoney(day.amount, day.currency)}`,
      lines: day.lines,
    })),
    headlines:
      leading && !latest.length
        ? [days.length ? "See your earnings" : "No earnings yet"]
        : latest.slice(0, leading),
    notes: [
      ...latest.slice(leading),
      ...owedLines(days),
      ...totals
        .filter((total) => Number(total.this_week) !== 0)
        .map((total) => `This week ${formatMoney(total.this_week, total.currency)}`),
    ],
  };
}
