import type { components } from "@/lib/api/schema";
import { RENEWALS, type DriverAction } from "./campaign-journey";
import { ADD_BANK_DETAILS } from "./profile-views";
import { formatMoney, formatMoneyExact } from "@/lib/format";

type Day = components["schemas"]["DriverEarningsDayRead"];
type DayPart = components["schemas"]["DriverEarningsPartRead"];
export type DriverPayment = components["schemas"]["DriverPaymentRead"];
type Owed = components["schemas"]["DriverOwedRead"];
type OwnPayWaits = components["schemas"]["DriverEarningsDaysRead"]["own_pay_waits"];
export type EarningsTotals = components["schemas"]["DriverEarningsTotalsRead"];
/** One line under a day's or a trip's amount. */
export type EarningsLine = {
  text: string;
  tone: "paid" | "held" | "returned" | "plain";
  /** This state's share, when the money is in several. */
  amount?: string;
  /** The driver can do something about it. */
  help?: boolean;
};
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
  ready: "Not paid yet",
  being_checked: "Being checked",
  returned: "Returned by the bank – check your bank details or contact support",
  fleet_returned: "Returned by the bank – your fleet is checking its bank details",
  on_hold: "On hold – contact support",
};

const PART_LOOKS: Partial<Record<DayPart["status"], Pick<EarningsLine, "tone" | "help">>> = {
  paid: { tone: "paid" },
  returned: { tone: "returned", help: true },
  // The fleet's own bank details: only the fleet can fix them.
  fleet_returned: { tone: "returned" },
  on_hold: { tone: "held", help: true },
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

/** Pay to the driver themselves that waits until they send their bank account. */
const BANK_NEEDED: { text: string; link: DriverAction } = {
  text: "We need your bank details before we can pay you. If you can't add them, contact Terrax Media.",
  link: { label: ADD_BANK_DETAILS, href: RENEWALS },
};
export const bankNeeded = (waits: OwnPayWaits) =>
  waits === "bank_details_needed" ? BANK_NEEDED : null;

/** Who is paid, and pay that waits only for our check of the driver's bank account. */
export const payNotes = (payees: (string | null)[], waits: OwnPayWaits): string[] =>
  [
    payeeNote(payees),
    waits === "bank_details_checking"
      ? "We're checking your bank details. We can't pay you until that's done."
      : null,
  ].filter((note) => note !== null);

/** Where a day's or a trip's money stands: one state in words, several each with its amount.
 * With only a deduction still to come, that line is the answer. */
export function moneyLines({
  parts,
  to_deduct,
  currency,
}: {
  parts: DayPart[];
  to_deduct?: string | null;
  currency: string;
}): EarningsLine[] {
  if (!parts.length)
    return Number(to_deduct) > 0 ? [] : [{ text: "Nothing to pay", tone: "plain" }];
  return parts.map((part) => ({
    text: onDay(PART_WORDS[part.status], part.paid_at),
    tone: "plain",
    ...PART_LOOKS[part.status],
    ...(parts.length > 1 ? { amount: formatMoneyExact(part.amount, currency) } : {}),
  }));
}

/** The exact sum of money strings, to the kobo. */
export const addMoney = (values: string[]) =>
  values.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0) / 100;

export function presentEarningsDay(day: Day): EarningsDay {
  const lines = moneyLines(day);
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
    lines,
    tripIds: day.trip_ids,
    toCome: addMoney(
      day.parts
        .filter((part) => part.status === "ready" || part.status === "being_checked")
        .map((part) => part.amount),
    ),
  };
}

/** One row per currency for the pay still to come from these days; none where that is nothing. */
function toComeRows(days: EarningsDay[]): HomeEarningsRow[] {
  const totals = new Map<string, number>();
  for (const day of days)
    totals.set(day.currency, addMoney([String(totals.get(day.currency) ?? 0), String(day.toCome)]));
  return [...totals]
    .filter(([, total]) => total > 0)
    .map(([currency, total]) => ({
      label: "Unpaid from earlier weeks",
      amount: formatMoneyExact(total, currency),
    }));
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

/** What an amount on Home is, and the amount: "Today" and "₦1,500", with where it stands. */
export interface HomeEarningsRow {
  label: string;
  amount: string;
  lines?: EarningsLine[];
}

/** The Home "Earnings" card, as it shows them. */
export interface HomeEarnings {
  /** Today, pay still to come, the latest transfer, this week. The first one leads. */
  rows: HomeEarningsRow[];
  /** Under them: money owed, then who is paid and what their pay waits for. */
  notes: string[];
  /** The driver can't be paid until they send this. */
  bankNeeded: typeof BANK_NEEDED | null;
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
  const monday = mondayOf(today);
  return {
    rows: [
      ...days
        .filter((day) => day.day === today && Number(day.amount) !== 0)
        .map((day) => ({
          label: "Today",
          amount: formatMoney(day.amount, day.currency),
          lines: day.lines.map((line) =>
            line.amount ? { ...line, text: `${line.text}: ${line.amount}` } : line,
          ),
        })),
      ...toComeRows(days.filter((day) => day.day < monday)),
      // The server lists the newest first.
      ...payments.slice(0, 1).map((last) => ({
        label:
          last.paid_at && watDay(new Date(last.paid_at)) === yesterday
            ? `${paymentStatus({ ...last, paid_at: null })} yesterday`
            : paymentStatus(last),
        amount: formatMoney(last.amount, last.currency),
      })),
      ...totals
        .filter((total) => Number(total.this_week) !== 0)
        .map((total) => ({
          label: "This week",
          amount: formatMoney(total.this_week, total.currency),
        })),
    ],
    notes: [...owedLines(owed), ...payNotes(payees, own_pay_waits)],
    bankNeeded: bankNeeded(own_pay_waits),
  };
}
