import type { components } from "@/lib/api/schema";
import { formatMoneyExact } from "@/lib/format";

export type AutomaticAlert = components["schemas"]["AutomaticPayoutAlertRead"];

const ALERT_LABELS: Record<string, string> = {
  business_health: "System check needs attention",
  failed_payment: "A payment failed",
  duplicate_payment: "A possible duplicate payment",
  weekly_limit: "Weekly pay kept for a person to check",
  unpriced_trip: "A trip's pay is still waiting after 24 hours",
  run_failed: "Automatic payouts could not run",
  submission_blocked: "A payment could not be sent",
};

const TELL = "Tell the developer.";

export function alertLabel(kind: string): string {
  return ALERT_LABELS[kind] ?? "Payment problem to review";
}

function weeklyLimitDetail(detail: Record<string, unknown>): string | null {
  if (detail.reason === "weekly_amounts_differ")
    return "The driver's jobs pay different weekly amounts that week.";
  if (detail.reason === "no_weekly_amount") return "No weekly amount is recorded for that week.";
  if (detail.reason === "cash_position_unavailable")
    return "What the driver was already paid could not be checked.";
  const { earned, ceiling, already_paid_or_sending: sent } = detail;
  if (typeof earned !== "string" || typeof ceiling !== "string") return null;
  const weekly = `The weekly amount is ${formatMoneyExact(ceiling)}.`;
  // Within the week's pay, but this payment would send more than the weekly amount.
  return Number(earned) <= Number(ceiling) && typeof sent === "string"
    ? `${formatMoneyExact(sent)} is already paid or being sent for that week. ${weekly}`
    : `Earned ${formatMoneyExact(earned)} that week. ${weekly}`;
}

/** The system checks: what each one found, and what the person who sees it does. */
const HEALTH_CHECKS: Record<string, [problem: string, advice: string]> = {
  stuck_payouts: ["Payments have stopped making progress", "Check the pending payments."],
  unprocessed_webhooks: ["Payment updates are waiting", TELL],
  stopped_payment_events: [
    "An online payment could not be applied",
    "The money has arrived but is not on the invoice yet. Tell the developer. Do not ask the company to pay again.",
  ],
  paused_payouts: [
    "Automatic payouts have been paused for over a day",
    "Review the pause before resuming payouts.",
  ],
  gps_rejections: [
    "Many location updates were rejected",
    "Check the affected trips and location updates.",
  ],
  gps_telemetry_unavailable: ["Location check isn't working", TELL],
  stale_trips: ["Some trips need checking", "Review the affected trips."],
  partition_coverage: ["Location storage needs extending", TELL],
  email_failures: ["Emails failed or are waiting too long", TELL],
  email_unavailable: ["Emails aren't connected yet", TELL],
};

/** Either working or not: a "(1)" after these would say nothing. */
const UNCOUNTED = new Set([
  "paused_payouts",
  "gps_telemetry_unavailable",
  "partition_coverage",
  "email_unavailable",
]);

/** An alert's problem, then what to do: two lines on System, one sentence after the other elsewhere. */
export function systemAlertWords(alert: AutomaticAlert): { problem: string; advice?: string } {
  if (alert.kind !== "business_health")
    return { problem: alertLabel(alert.kind), advice: alertDetail(alert) ?? undefined };
  const { check, count } = alert.detail as Record<string, unknown>;
  const known = typeof check === "string" ? HEALTH_CHECKS[check] : undefined;
  if (!known) return { problem: alertLabel(alert.kind), advice: TELL };
  const [problem, advice] = known;
  if (UNCOUNTED.has(check as string) || !Number.isSafeInteger(count) || Number(count) <= 0)
    return { problem, advice };
  return { problem: `${problem} (${Number(count) >= 1000 ? "1,000+" : count})`, advice };
}

export function alertDetail(alert: AutomaticAlert): string | null {
  const detail = alert.detail as Record<string, unknown>;
  if (alert.kind === "business_health") {
    const { problem, advice } = systemAlertWords(alert);
    // An unknown check: the alert's own name already stands beside this.
    if (problem === alertLabel(alert.kind)) return advice ?? null;
    return advice ? `${problem}. ${advice}` : problem;
  }
  if (alert.kind === "weekly_limit") return weeklyLimitDetail(detail);
  if (alert.kind === "unpriced_trip") {
    const waiting =
      detail.waiting_for === "release" ? "The pay is worked out but not released yet. " : "";
    return `${waiting}Cardvert keeps trying. If this stays, tell the developer.`;
  }
  if (alert.kind === "submission_blocked" && detail.error_code === "provider_refused") {
    // The bank's own words when it gave them; the pay goes back to To pay.
    const said = typeof detail.message === "string" ? detail.message.replace(/[.\s]+$/, "") : "";
    return said ? `${said}. The pay is back in To pay.` : "The pay is back in To pay.";
  }
  if (alert.kind === "run_failed") {
    // The page header already says when payouts aren't connected.
    return detail.reason === "provider_unavailable"
      ? null
      : "Restore the payout account settings to continue.";
  }
  return null;
}
