import type { components } from "@/lib/api/schema";
/**
 * Driver payouts in staff words: the rows the round 3 API returns (round3/api.md §2)
 * and the plain words each code becomes. Plain data and pure functions, safe anywhere.
 */
import { formatMoney } from "@/lib/format";
import { shortDay } from "./format";

export const TO_PAY_REASONS = [
  "automatic_paused",
  "new_bank_account",
  "released_earlier",
  "flagged",
  "open_dispute",
  "adjusted",
  "not_weekly_pay",
  "not_naira",
  "weekly_amounts_differ",
  "no_weekly_amount",
  "over_weekly_limit",
] as const;
export type ToPayReason = (typeof TO_PAY_REASONS)[number];

/** One driver's pay that Pay would accept now (`GET /payout-batches/eligible`). */
export type PayRow = components["schemas"]["PayableDriverRead"];
/** One payment to a driver (`GET /payout-lines`). */
export type PayoutLine = components["schemas"]["PayoutLineRowRead"];
/** What Pay and Retry answer. `queued` means accepted for sending, never paid. */
export type PayResult = components["schemas"]["PayoutPaidRead"];

const REASON_WORDS: Record<ToPayReason, string> = {
  automatic_paused: "Automatic payouts paused",
  new_bank_account: "New bank account",
  released_earlier: "Moved from automatic",
  flagged: "Trip was flagged",
  open_dispute: "Open trip dispute",
  adjusted: "Pay was corrected",
  not_weekly_pay: "Not on weekly pay",
  not_naira: "Not in naira",
  weekly_amounts_differ: "Weekly amounts differ",
  no_weekly_amount: "No weekly amount",
  over_weekly_limit: "Over the weekly limit",
};

/** Why a person pays this, in a few words; automatic pay says so. */
export function payReason(row: { kind: PayRow["kind"]; reason: string | null }): string {
  if (row.kind === "automatic") return "Automatic";
  return (row.reason && REASON_WORDS[row.reason as ToPayReason]) || "Needs a person";
}

/** Exact sum of decimal strings ("10000.00"); undefined if any is not a number. */
export function sumMoney(values: readonly string[]): string | undefined {
  if (values.some((value) => !/^-?\d+(\.\d+)?$/.test(value))) return undefined;
  const places = Math.max(2, ...values.map((value) => value.split(".")[1]?.length ?? 0));
  const scaled = values.reduce((total, value) => {
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = value.replace("-", "").split(".");
    const units = BigInt(`${whole}${fraction.padEnd(places, "0")}`);
    return total + (negative ? -units : units);
  }, BigInt(0));
  const negative = scaled < BigInt(0);
  const digits = (negative ? -scaled : scaled).toString().padStart(places + 1, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -places)}.${digits.slice(-places)}`;
}

const drivers = (rows: readonly PayRow[]) => new Set(rows.map((row) => row.driver_profile_id));

/** The most pay entries one Pay may send (the server's own limit, api.md Changes). */
export const PAY_ENTRY_LIMIT = 200;
export const TOO_MANY_PAYMENTS = "That's too many payments at once. Pay fewer drivers at a time.";

/** The rows chosen for one Pay: total, driver count and everything the dialog says. */
export function payPlan(rows: readonly PayRow[]) {
  const total = sumMoney(rows.map((row) => row.amount)) ?? "0.00";
  const currency = rows[0]?.currency ?? "NGN";
  const money = (value: string) => formatMoney(value, currency);
  const byDriver = new Map<string, { name: string; amounts: string[]; fresh: boolean }>();
  for (const row of rows) {
    const found = byDriver.get(row.driver_profile_id) ?? {
      name: row.driver_name,
      amounts: [],
      fresh: false,
    };
    found.amounts.push(row.amount);
    // Its own field: while automatic payouts are paused the reason says that instead.
    found.fresh ||= row.new_bank_account;
    byDriver.set(row.driver_profile_id, found);
  }
  const people = [...byDriver.values()];
  const count = drivers(rows).size;
  const fresh = people.filter((person) => person.fresh).length;
  const lines = people
    .slice(0, 5)
    .map((person) => `${person.name} ${money(sumMoney(person.amounts) ?? "0")}`);
  if (people.length > 5) lines.push(`and ${people.length - 5} more`);
  // A driver's row is one payment per pay entry with cash left after money owed back.
  const paymentCount = rows.reduce((sum, row) => sum + row.payment_count, 0);
  return {
    total,
    currency,
    count,
    entryIds: rows.flatMap((row) => row.ledger_entry_ids),
    /** Refused before confirming: more entries than one Pay may send. */
    tooMany: rows.reduce((sum, row) => sum + row.ledger_entry_ids.length, 0) > PAY_ENTRY_LIMIT,
    title:
      count === 1
        ? `Pay ${people[0]!.name} ${money(total)}?`
        : `Pay ${money(total)} to ${count} drivers?`,
    lines: count === 1 ? [] : lines,
    // Said only when it isn't simply one payment for each driver.
    payments: rows.every((row) => row.payment_count === 1)
      ? undefined
      : paymentCount === 0
        ? "No payment will be sent: this pay goes against money owed back."
        : paymentCount === 1
          ? "Sent as 1 payment."
          : `Sent as ${paymentCount} separate payments.`,
    // The reason a person approves it (D40b): one short warning, only when it applies; the
    // row already says "New bank account", so this does not explain it again.
    newAccount: !fresh
      ? undefined
      : count === 1
        ? "First payment to a new bank account."
        : `First payment to a new bank account for ${fresh} of ${count} drivers.`,
    summary: `${count} ${count === 1 ? "driver" : "drivers"} · ${money(total)}`,
  };
}

const ALERT_WORDS: Record<string, string> = {
  duplicate_payment: "Paid twice",
  weekly_limit: "Over the weekly limit",
  unpriced_trip: "Trip pay not worked out",
  run_failed: "Automatic payouts didn't finish",
  submission_blocked: "Couldn't be sent",
  business_health: "Payments need checking",
};

/** A Finance payment alert in staff words (no provider words). */
export function financeAlertWords(kind: string): string {
  return ALERT_WORDS[kind] ?? "Payment problem";
}

/** The automatic switch as one sentence (no frequency, identity or provider words). */
export function switchSentence(status: {
  paused: boolean;
  runnable: boolean;
  pause_changed_at: string | null;
  last_run: { created_at: string; line_count: number; total_amount: string } | null;
}): string {
  if (status.paused) {
    const since = shortDay(status.pause_changed_at);
    return since ? `Automatic payouts are paused since ${since}.` : "Automatic payouts are paused.";
  }
  if (!status.runnable) return "Automatic payouts are on, but payments aren't connected.";
  const run = status.last_run;
  if (!run || !Number.isFinite(Date.parse(run.created_at))) return "Automatic payouts are on.";
  const at = new Date(run.created_at);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
  const count = `${run.line_count} ${run.line_count === 1 ? "payment" : "payments"}`;
  return `Automatic payouts are on. Last sent ${shortDay(run.created_at)}, ${time}: ${count}, ${formatMoney(run.total_amount)}.`;
}
