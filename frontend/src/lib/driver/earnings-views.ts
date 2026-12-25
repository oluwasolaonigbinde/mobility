/**
 * The driver money pages' rules, shared by the website (`driver/(portal)/earnings`,
 * its trip page and dispute action, and the Profile history tiles) and the driver
 * app's Earnings, Trip earnings and Profile screens: every amount, date, status label
 * and line of copy those pages derive from the API, and the dispute form's
 * validation and error wording. No framework imports, so both apps render the same
 * text from the same API answer.
 */
import { z } from "zod";
import type { components } from "@/lib/api/schema";
import { ApiError } from "@/lib/api/errors";
import { formatDate, formatDuration, formatMoney, formatMoneyExact } from "@/lib/format";
import { presentTransferWeeks, tripCount } from "@/lib/payouts/transfer-weeks";
import {
  addMoney,
  moneyLines,
  NOTHING_TO_PAY,
  overpaidNote,
  owedLines,
  PART_WORDS,
  payNotes,
  paymentStatus,
  type EarningsDay,
  type EarningsTotals,
} from "./daily-earnings";

export type ChipTone = "green" | "amber" | "coral" | "default";
export type TripEarningsBreakdown = components["schemas"]["DriverTripEarningsBreakdown"];
export type DriverFraudHold = components["schemas"]["DriverFraudHoldRead"];
type DriverFraudPublicStatus = DriverFraudHold["public_status"];
type NotificationType = components["schemas"]["NotificationType"];
type EarningsDays = components["schemas"]["DriverEarningsDaysRead"];
type CurrencySummary = components["schemas"]["DriverEarningsCurrencySummary"];

// --- Earnings page -------------------------------------------------------------

/**
 * The Earnings page: the week's hours, one totals row per currency, the bank transfers
 * with their trips, then each day with its hours and trips. A day that earned nothing
 * still shows, and says why.
 */
export function presentEarningsPage(
  data: Omit<EarningsDays, "days" | "totals"> & { days: EarningsDay[]; totals: EarningsTotals[] },
) {
  const area = new Map(data.area_days.map((day) => [day.day, day]));
  const fullWeek = data.full_week_seconds / 3600;
  const paidDays = new Set(data.days.map((day) => day.day));
  const unpaidDays: EarningsDay[] = data.area_days
    .filter((day) => !paidDays.has(day.day))
    .map((day) => ({
      day: day.day,
      currency: data.totals[0]?.currency ?? "NGN",
      amount: "0",
      lines: [
        {
          text: day.seconds > 0 ? `No extra pay after ${fullWeek} hours` : "No time counted",
          tone: "plain",
        },
      ],
      tripIds: [],
      toCome: 0,
    }));
  const days = [...data.days, ...unpaidDays].sort((a, b) => b.day.localeCompare(a.day));
  return {
    weekHours:
      data.week_area_seconds > data.full_week_seconds
        ? `All ${fullWeek} hours done this week. You drove ${formatDuration(data.week_area_seconds)}.`
        : `${formatDuration(data.week_area_seconds)} of ${fullWeek} hours this week`,
    totals: data.totals.map((total) => ({
      currency: total.currency,
      thisWeek: formatMoneyExact(total.this_week, total.currency),
      total: formatMoneyExact(total.total, total.currency),
      onHold: formatMoneyExact(total.on_hold, total.currency),
    })),
    owed: owedLines(data.owed),
    payNotes: payNotes(data.payees, data.own_pay_waits),
    payments: data.payments.map((payment) => ({
      id: payment.id,
      amount: formatMoneyExact(payment.amount, payment.currency),
      status: paymentStatus(payment),
      paid: payment.status === "paid",
      trips: tripCount(payment.weeks),
      weeks: presentTransferWeeks(
        payment.weeks,
        payment.currency,
        payment.paid_to ? "fleet" : "driver",
      ),
    })),
    days: days.map((day) => ({
      key: `${day.day}:${day.currency}`,
      date: formatDate(day.day),
      /** Time in the campaign area; none on a day with only a deduction. */
      hours: area.get(day.day)?.seconds ? formatDuration(area.get(day.day)?.seconds) : null,
      amount: formatMoneyExact(day.amount, day.currency),
      lines: day.lines,
      trips: [...new Set([...day.tripIds, ...(area.get(day.day)?.trip_ids ?? [])])].map(
        (id, index) => ({ id, label: `Trip ${index + 1}` }),
      ),
    })),
  };
}

// --- Trip earnings page --------------------------------------------------------

const holdStatus: Record<DriverFraudPublicStatus, { label: string; tone: ChipTone }> = {
  // Both keep the trip's pay in the Earnings "On hold" total, so they say so.
  assessment_pending: { label: "On hold – being checked", tone: "amber" },
  under_review: { label: "On hold – under review", tone: "amber" },
  issue_confirmed: { label: "Problem found", tone: "coral" },
  review_cleared: { label: "Cleared", tone: "green" },
};

const noticeCopy: Partial<Record<NotificationType, string>> = {
  assignment_offered: "You got a job offer.",
  assignment_accepted: "You accepted the job.",
  payout_released: "Pay for this trip is ready.",
  fraud_hold_raised: "This trip was put on hold for a check.",
  fraud_review_resolved: "Terrax Media finished checking this trip.",
  fraud_dispute_replied: "Terrax Media replied to you.",
};

const EXCLUSION_LABELS: Record<string, string> = {
  gps_gap: "Phone lost its location",
  low_accuracy: "Location too rough to use",
  teleport: "Location jumped too far",
  out_of_window: "Outside campaign window",
  out_of_area: "Outside campaign area",
  outside_main_area: "Outside campaign area",
  stationary: "Stops longer than 5 minutes",
};

const METRES_PER_MILE = 1609.344;

function formatMiles(metres: number): string {
  return (metres / METRES_PER_MILE).toFixed(1);
}

const own = <T>(map: Partial<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(map, key) ? map[key] : undefined;

/** Time that didn't count, one line per label: two reasons can share one. */
function excludedTime(secondsByReason: Record<string, number>) {
  const totals = new Map<string, number>();
  for (const [reason, seconds] of Object.entries(secondsByReason)) {
    const label = own(EXCLUSION_LABELS, reason) ?? "Other";
    totals.set(label, (totals.get(label) ?? 0) + seconds);
  }
  return [...totals].map(([label, seconds]) => ({ label, duration: formatDuration(seconds) }));
}

const PART_CHIPS: Record<keyof typeof PART_WORDS, ChipTone> = {
  paid: "green",
  went_to_debt: "default",
  fleet_went_to_debt: "default",
  being_sent: "amber",
  ready: "green",
  being_checked: "amber",
  returned: "amber",
  fleet_returned: "amber",
  on_hold: "amber",
};

/** "₦10,000.00 paid · ₦60.00 to be deducted · ₦40.00 already deducted" */
function deductionNote({ parts, amount, to_deduct, currency }: TripEarningsBreakdown) {
  if (!to_deduct || Number(to_deduct) === 0) return null;
  const money = (value: string | number) => formatMoneyExact(value, currency);
  const paid = parts.find((part) => part.status === "paid");
  const settled = parts.filter((part) => /^paid$|went_to_debt$/.test(part.status));
  const deducted = addMoney([...settled.map((part) => part.amount), `-${amount}`, `-${to_deduct}`]);
  return [
    ...(paid ? [`${money(paid.amount)} paid`] : []),
    overpaidNote(money(to_deduct)),
    ...(deducted > 0 ? [`${money(deducted)} already deducted`] : []),
  ].join(" · ");
}

/** The trip page's figures, in the order it shows them. Ledger descriptions never show. */
export function presentTripEarnings(data: TripEarningsBreakdown) {
  // In one state the entries say it; in several each says its amount, as on Earnings.
  const [part, ...more] = data.parts;
  const state: { label: string; tone: ChipTone } | null = more.length
    ? null
    : part
      ? { label: PART_WORDS[part.status], tone: PART_CHIPS[part.status] }
      : { label: NOTHING_TO_PAY, tone: "default" };
  return {
    amount: formatMoneyExact(data.amount, data.currency),
    lines: more.length ? moneyLines(data.parts, data.currency) : [],
    deductionNote: deductionNote(data),
    recomputed: data.superseded_by_recompute,
    days: (data.days ?? []).map((day) => ({
      key: day.lagos_day,
      date: formatDate(day.lagos_day),
      time: `${formatDuration(day.seconds)} in the campaign area · ${formatMiles(day.distance_m)} miles`,
      amount: formatMoneyExact(day.amount, data.currency),
    })),
    excluded: excludedTime(data.excluded_seconds_by_reason ?? {}),
    entries: data.entries.map((e) => {
      const deduction = e.entry_type === "reversal";
      return {
        id: e.id,
        label: deduction
          ? "Deduction"
          : e.entry_type === "trip_payout"
            ? "Trip pay"
            : "Pay correction",
        date: formatDate(e.work_days?.[0]?.day ?? e.occurred_at),
        amount: `${deduction ? "−" : ""}${formatMoneyExact(e.amount, e.currency)}`,
        // The rest is the trip's own state: an entry's ledger status only labels that.
        chip:
          e.status === "voided"
            ? { label: "Cancelled", tone: "coral" as ChipTone }
            : deduction || e.status === "reversed"
              ? { label: "Deduction", tone: (deduction ? "amber" : "default") as ChipTone }
              : state,
      };
    }),
  };
}

/** One trip check: only its public reason, status, notices and dispute. */
export function presentFraudHold(hold: DriverFraudHold) {
  const dispute = hold.dispute;
  const replied = dispute?.status === "replied";
  return {
    id: hold.id,
    title: hold.reason.title,
    body: hold.reason.body,
    status: holdStatus[hold.public_status],
    notices: (hold.notices ?? []).map((notice) => ({
      id: notice.id,
      text: own(noticeCopy, notice.type_key) ?? "A Cardvert account update was recorded.",
      date: formatDate(notice.created_at),
    })),
    dispute: dispute
      ? {
          message: dispute.message,
          status: {
            label: replied ? "Replied" : "Waiting for a reply",
            tone: (replied ? "green" : "amber") as ChipTone,
          },
          reply: dispute.reply,
        }
      : null,
    /** No dispute yet: a cleared check says so, any other offers the dispute form. */
    canDispute: !dispute && hold.public_status !== "review_cleared",
  };
}

// --- Dispute form --------------------------------------------------------------

export const DISPUTE_MAX_LENGTH = 2000;

export const disputeSchema = z.object({
  flag_id: z.string().uuid(),
  trip_id: z.string().uuid(),
  message: z.string().trim().min(1, "Tell us what you would like reviewed").max(DISPUTE_MAX_LENGTH),
});

export const DISPUTE_SUBMITTED = "Your dispute was submitted for staff review.";
export const DISPUTE_FALLBACK_ERROR = "Something went wrong. Refresh and try again.";

/**
 * A failed dispute submit, in the page's words. `publicMessage` is each app's
 * approved-copy mapping for any other API error (`publicActionError` on the website).
 * A lost reply is "Could not reach the server."; the dispute may still have been
 * saved, and a reload shows it.
 */
export function disputeErrorMessage(error: unknown, publicMessage: (error: unknown) => string) {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403)
      return "You've been signed out. Sign in again.";
    if (error.status === 409) return "A dispute already exists for this trip. Refresh to see it.";
    return publicMessage(error);
  }
  return "Could not reach the server.";
}

// --- Profile history -----------------------------------------------------------

/** One row of the ledger is enough: the tile shows the server's total, never a page length. */
export const PAID_TRIPS_QUERY = { entry_type: "trip_payout", limit: 1 } as const;

export function profileHistoryTiles(counts: {
  jobs: number | null;
  paidTrips: number | null;
  cars: number;
}) {
  return [
    { label: "Jobs", value: String(counts.jobs ?? "—") },
    { label: "Paid trips", value: String(counts.paidTrips ?? "—") },
    { label: "Cars", value: String(counts.cars) },
  ];
}

export function lifetimeEarnedLines(totals: CurrencySummary[]) {
  return totals.map((total) => ({
    currency: total.currency,
    text: `Earned in total: ${formatMoney(total.lifetime_earned_amount, total.currency)}`,
  }));
}
