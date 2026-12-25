import type { components } from "@/lib/api/schema";
/**
 * Driver payouts in staff words: the rows the round 3 API returns (round3/api.md §2)
 * and the plain words each code becomes. Plain data and pure functions, safe anywhere.
 */
import { formatMoney } from "@/lib/format";
import { shortDay } from "./format";

export const TO_PAY_REASONS = [
  "automatic_paused",
  "bank_refused",
  "new_bank_account",
  "released_earlier",
  "flagged",
  "adjusted",
  "not_weekly_pay",
  "not_naira",
  "weekly_amounts_differ",
  "no_weekly_amount",
  "over_weekly_limit",
  "bank_details_checking",
  "bank_details_needed",
] as const;
export type ToPayReason = (typeof TO_PAY_REASONS)[number];

/** One transfer Pay would make now (`GET /payout-batches/eligible`). */
export type PayRow = components["schemas"]["PayableDriverRead"];
/** One payment for a driver's jobs (`GET /payout-lines`). */
export type PayoutLine = components["schemas"]["PayoutLineRowRead"];
/** What Pay answers. `queued` means accepted for sending, never paid. */
export type PayResult = components["schemas"]["PayoutPaidRead"];

const REASON_WORDS: Record<ToPayReason, string> = {
  automatic_paused: "Automatic payouts paused",
  new_bank_account: "New bank account",
  bank_refused: "The bank refused the last payment",
  released_earlier: "An earlier payment was cancelled",
  flagged: "Trip was flagged",
  adjusted: "Pay was corrected",
  not_weekly_pay: "Not on weekly pay",
  not_naira: "Not in naira",
  weekly_amounts_differ: "Weekly amounts differ",
  no_weekly_amount: "No weekly amount",
  over_weekly_limit: "Over the weekly limit",
  bank_details_checking: "New bank details waiting for a check",
  bank_details_needed: "Bank details needed",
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

/** The most payments one Pay may make (the server's own limit). */
export const PAY_ROW_LIMIT = 200;
export const TOO_MANY_PAYMENTS = `Pay ${PAY_ROW_LIMIT} rows or fewer at a time.`;

export const paymentWords = (count: number) => (count === 1 ? "1 payment" : `${count} payments`);

/** Who a payment is to: the driver, or their fleet for the driver's jobs. */
export const paidTo = (row: { driver_name: string; fleet_name: string | null }) =>
  row.fleet_name ? `${row.fleet_name} for ${row.driver_name}` : row.driver_name;

/** Who has to look at the account a payment came back from. */
export const askForBankDetails = (row: { fleet_name: string | null }) =>
  row.fleet_name
    ? "Ask the fleet to check its bank details"
    : "Ask the driver to check their bank details";

/** What to do about money the bank sent back and that is still owed. */
export function returnedNext(line: Pick<PayoutLine, "fleet_name" | "newer_account">): string {
  if (line.newer_account === "checking")
    return "New bank details are waiting for a check. Check them in Bank checks, then pay it from To pay.";
  if (line.newer_account === "checked") return "New bank details are checked. Pay it from To pay.";
  return `${askForBankDetails(line)}, then pay it from To pay.`;
}

/** What each payee of a driver's jobs was overpaid, and how it is settled. */
export const overpaidLines = (
  overpaid: components["schemas"]["OverpaidRead"][],
  driverName: string,
  currency: string,
) =>
  overpaid.map(
    ({ paid_to, amount }) =>
      `${paid_to ?? driverName} was paid ${formatMoney(amount, currency)} too much for this driver's jobs. It comes off their later pay for these jobs.`,
  );

/** The rows chosen for one Pay, one transfer each: the total and everything the dialog says. */
export function payPlan(rows: readonly PayRow[]) {
  const total = sumMoney(rows.map((row) => row.amount)) ?? "0.00";
  const currency = rows[0]?.currency ?? "NGN";
  const money = (value: string) => formatMoney(value, currency);
  const count = rows.length;
  // Its own field: while automatic payouts are paused the reason says that instead.
  // An account the bank already refused gets that warning instead.
  const fresh = rows.filter((row) => row.new_bank_account && !row.refused_account).length;
  const refused = rows.filter((row) => row.refused_account).length;
  const nothing = rows.filter((row) => Number(row.amount) === 0).length;
  const lines = rows.slice(0, 5).map((row) => `${paidTo(row)} ${money(row.amount)}`);
  if (count > 5) lines.push(`and ${count - 5} more`);
  return {
    currency,
    // Exactly what the person read: the server refuses any row that has changed since.
    rows: rows.map(({ driver_profile_id, payee_id, bank_account_version_id, amount }) => ({
      driver_profile_id,
      payee_id,
      bank_account_version_id,
      amount,
    })),
    title:
      count === 1
        ? `Pay ${money(total)} to ${paidTo(rows[0]!)}?`
        : `Pay ${money(total)} in ${count} payments?`,
    lines: count === 1 ? [] : lines,
    owedBack: !nothing
      ? undefined
      : nothing === count
        ? "No payment will be sent: this pay goes against money owed back."
        : `${nothing} of ${count} payments won't be sent: that pay goes against money owed back.`,
    // The reason a person approves it (D40b): one short warning, only when it applies; the
    // row already says "New bank account", so this does not explain it again.
    newAccount: !fresh
      ? undefined
      : count === 1
        ? "First payment to a new bank account."
        : `First payment to a new bank account for ${fresh} of ${count} payments.`,
    refusedAccount: !refused
      ? undefined
      : count === 1
        ? `The bank refused the last payment to this account. ${askForBankDetails(rows[0]!)} first.`
        : `For ${refused} of ${count} payments, the bank refused the last payment to the same account. Ask the driver or fleet to check the bank details first.`,
    summary: `${paymentWords(count)} · ${money(total)}`,
  };
}

const ALERT_WORDS: Record<string, string> = {
  duplicate_payment: "Paid twice",
  weekly_limit: "Weekly pay to check",
  unpriced_trip: "Trip pay not worked out",
  run_failed: "Automatic payouts didn't finish",
  submission_blocked: "Couldn't be sent",
  business_health: "Payments need checking",
};

/** A Finance payment alert in staff words (no provider words). */
export function financeAlertWords(alert: {
  kind: string;
  detail: Record<string, unknown>;
}): string {
  if (alert.kind === "unpriced_trip" && alert.detail.waiting_for === "release")
    return "Trip pay not released";
  return ALERT_WORDS[alert.kind] ?? "Payment problem";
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
  return `Automatic payouts are on. Last sent ${shortDay(run.created_at)}, ${time}: ${paymentWords(run.line_count)}, ${formatMoney(run.total_amount)}.`;
}
