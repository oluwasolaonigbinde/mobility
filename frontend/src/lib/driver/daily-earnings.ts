import type { components } from "@/lib/api/schema";
import { formatMoney, formatMoneyExact } from "@/lib/format";

type Day = components["schemas"]["DriverEarningsDayRead"];
type DayPart = components["schemas"]["DriverEarningsPartRead"];
export type DriverPayment = components["schemas"]["DriverPaymentRead"];
type Owed = components["schemas"]["DriverOwedRead"];
type OwnPayWaits = components["schemas"]["DriverEarningsDaysRead"]["own_pay_waits"];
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

/** The words for each state of a driver's money, on every page. The `fleet_` states are
 * pay for the driver's jobs that goes to their fleet. */
export const PART_WORDS: Record<DayPart["status"], string> = {
  paid: "Paid",
  went_to_debt: "Went to money you owed",
  fleet_went_to_debt: "Went to money your fleet owed",
  being_sent: "Being sent",
  ready: "Ready",
  being_checked: "Being checked",
  returned: "Returned by the bank – check your bank details or contact support",
  fleet_returned: "Returned by the bank – your fleet is checking its bank details",
  on_hold: "On hold – contact support",
};
export const NOTHING_TO_PAY = "Nothing to pay";

const PART_TONES: Partial<Record<DayPart["status"], EarningsLine["tone"]>> = {
  paid: "paid",
  returned: "held",
  fleet_returned: "held",
  on_hold: "held",
};

/** "Paid 28 Dec" to the driver, "Paid to Sunrise Cabs 28 Dec" to their fleet. */
export function paymentStatus({ status, paid_to, paid_at, returned_at }: DriverPayment) {
  if (status === "returned")
    return onDay(
      paid_to ? `Payment to ${paid_to} returned by the bank` : "Returned by the bank",
      returned_at,
    );
  const words = status === "paid" ? PART_WORDS.paid : PART_WORDS.being_sent;
  return onDay(paid_to ? `${words} to ${paid_to}` : words, paid_at);
}

/** Who the driver's pay goes to; nothing when that is only the driver. `payees`: fleets
 * by name, then null for the driver. */
export function payeeNote(payees: (string | null)[]): string | null {
  const fleets = payees.filter((payee) => payee !== null);
  if (!fleets.length) return null;
  // By hand: the driver app's engine has no Intl.ListFormat.
  const names = (last: string) =>
    [fleets.slice(0, -1).join(", "), ...fleets.slice(-1)].filter(Boolean).join(` ${last} `);
  return payees.includes(null)
    ? `Pay for jobs you accept while in ${names("or")} goes to ${fleets.length > 1 ? "that fleet" : "them"}. Ask them for your share. Pay for your other jobs comes to you.`
    : `Your pay goes to ${names("and")}. Ask them for your share.`;
}

/** Why pay to the driver themselves can't be sent yet, when it is their bank account. */
const OWN_PAY_WAITS: Record<NonNullable<OwnPayWaits>, string> = {
  bank_details_checking: "We're checking your bank details. We can't pay you until that's done.",
  bank_details_needed:
    "We need your bank details before we can pay you. Open Profile, or contact Terrax Media.",
};

/** What a driver must know about who and what their pay waits for, on Home and Earnings. */
export const payNotes = (payees: (string | null)[], waits: OwnPayWaits): string[] =>
  [payeeNote(payees), waits && OWN_PAY_WAITS[waits]].filter((note) => note !== null);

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
  };
}

/** One line per currency for the pay still to come from these days; none where that is nothing. */
function toComeLines(days: EarningsDay[]) {
  const totals = new Map<string, number>();
  for (const day of days)
    totals.set(day.currency, addMoney([String(totals.get(day.currency) ?? 0), String(day.toCome)]));
  return [...totals]
    .filter(([, total]) => total > 0)
    .map(
      ([currency, total]) =>
        `${formatMoneyExact(total, currency)} from earlier weeks, not paid yet`,
    );
}

/** What was paid too much, on Home and Earnings. Only later pay to the same payee settles it. */
export const owedLines = (owed: Owed[]) =>
  owed.map(({ paid_to, amount, currency }) => {
    const money = formatMoneyExact(amount, currency);
    return paid_to
      ? `${paid_to} was paid ${money} too much for your jobs. It comes off their next pay for your jobs.`
      : `You still owe ${money} from corrected pay. It comes off the next pay sent to you.`;
  });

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
  /** Under them: pay still to come, the latest transfer, money owed, this week, then who is paid. */
  notes: string[];
}

export function presentHomeEarnings(
  {
    days,
    totals,
    payments,
    owed,
    payees,
    own_pay_waits,
  }: {
    days: EarningsDay[];
    totals: EarningsTotals[];
    payments: DriverPayment[];
    owed: Owed[];
    payees: (string | null)[];
    own_pay_waits: OwnPayWaits;
  },
  now: Date,
): HomeEarnings {
  const today = watDay(now);
  const yesterday = watDay(new Date(now.getTime() - 86400000));
  // The server lists the newest first.
  const [last] = payments;
  const lastPayment = last
    ? `${formatMoney(last.amount, last.currency)} · ${
        last.paid_at && watDay(new Date(last.paid_at)) === yesterday
          ? `${paymentStatus({ ...last, paid_at: null })} yesterday`
          : paymentStatus(last)
      }`
    : null;
  const earnedToday = days.filter((day) => day.day === today && Number(day.amount) !== 0);
  const monday = mondayOf(today);
  const toCome = toComeLines(days.filter((day) => day.day < monday));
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
      ...owedLines(owed),
      ...totals
        .filter((total) => Number(total.this_week) !== 0)
        .map((total) => `This week ${formatMoney(total.this_week, total.currency)}`),
      ...payNotes(payees, own_pay_waits),
    ],
  };
}
