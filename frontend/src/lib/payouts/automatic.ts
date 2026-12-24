import type { components } from "@/lib/api/schema";
import { formatDateTime, formatMoneyExact } from "@/lib/format";

export type AutomaticAlert = components["schemas"]["AutomaticPayoutAlertRead"];

const WAT = "Africa/Lagos";

const watDateTime = new Intl.DateTimeFormat("en-NG", {
  timeZone: WAT,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** An instant shown in Nigeria time; callers label it "(WAT)". */
export function formatWat(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : watDateTime.format(d);
}

/** Today's calendar day in Nigeria (WAT), as YYYY-MM-DD. */
export function todayInWat(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: WAT }).format(now);
}

/** A valid YYYY-MM-DD from the query string, else today in WAT. */
export function reconciliationDay(raw: string | undefined, now: Date = new Date()): string {
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) {
    return raw;
  }
  return todayInWat(now);
}

const ALERT_LABELS: Record<string, string> = {
  business_health: "System check needs attention",
  failed_payment: "A payment failed",
  duplicate_payment: "A possible duplicate payment",
  weekly_limit: "Above one week's pay — kept for a person to check",
  unpriced_trip: "Trip pay not worked out after 24 hours",
  run_failed: "Automatic payouts could not run",
  submission_blocked: "A payment could not be sent",
};

export function alertLabel(kind: string): string {
  return ALERT_LABELS[kind] ?? "Payment problem to review";
}

const OUTCOME_LABELS: Record<string, string> = {
  reserved: "Waiting to send",
  unknown: "Payment result not known",
  queued: "Waiting to send",
  provider_unknown: "Sent — result not known yet",
  submitted: "Sent — waiting for the bank",
  succeeded: "Paid",
  failed: "Failed",
  void: "Moved to manual review",
};

export function outcomeText(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? "Payment result not known";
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
    const started = typeof detail.trip_started_at === "string" ? detail.trip_started_at : null;
    return `${started ? `Trip of ${formatDateTime(started)}. ` : ""}Cardvert keeps trying, and the driver's later pay that week waits for it. If this stays, report it to technical support.`;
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
