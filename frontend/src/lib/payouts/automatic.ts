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

export function alertDetail(alert: AutomaticAlert): string | null {
  const detail = alert.detail as Record<string, unknown>;
  if (alert.kind === "business_health") {
    if (detail.check === "email_unavailable") return "Emails aren't connected yet.";
    const checks: Record<string, string> = {
      stuck_payouts: "Payments have stopped making progress",
      unprocessed_webhooks: "Payment updates are waiting",
      stopped_payment_events: "An online payment could not be applied",
      paused_payouts: "Automatic payouts have been paused for over a day",
      gps_rejections: "Many location updates were rejected",
      gps_telemetry_unavailable: "Location check isn't working",
      stale_trips: "Some trips need checking",
      partition_coverage: "Location storage needs extending",
      email_failures: "Emails failed or are waiting too long",
    };
    const advice: Record<string, string> = {
      stuck_payouts: "Check the pending payments.",
      unprocessed_webhooks: "Check incoming payment updates.",
      stopped_payment_events:
        "The money has arrived but is not on the invoice yet. Tell the developer. Do not ask the company to pay again.",
      paused_payouts: "Review the pause before resuming payouts.",
      gps_rejections: "Check the affected trips and location updates.",
      gps_telemetry_unavailable: "Restore location monitoring.",
      stale_trips: "Review the affected trips.",
      partition_coverage: "Extend location storage.",
      email_failures: "Check email delivery settings and failed emails.",
    };
    const nextStep = typeof detail.check === "string" ? advice[detail.check] : undefined;
    const label = typeof detail.check === "string" ? checks[detail.check] : undefined;
    return label &&
      typeof detail.count === "number" &&
      Number.isSafeInteger(detail.count) &&
      detail.count > 0
      ? `${label} (${detail.count >= 1000 ? "1,000+" : detail.count}). ${nextStep ?? "Please look into this."}`
      : (nextStep ?? "Please look into this.");
  }
  if (alert.kind === "weekly_limit") return weeklyLimitDetail(detail);
  if (alert.kind === "unpriced_trip") {
    const waiting =
      detail.waiting_for === "release" ? "The pay is worked out but not released yet. " : "";
    return `${waiting}Cardvert keeps trying. If this stays, report it to technical support.`;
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
