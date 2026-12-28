/**
 * The driver money pages' rules, shared by the website (`driver/(portal)/earnings`,
 * its trip page and dispute action) and the driver app's Earnings and Trip earnings
 * screens: every amount, date, status label and line of copy those pages derive from
 * the API, and the dispute form's validation and error wording. No framework imports,
 * so both apps render the same text from the same API answer.
 */
import { z } from "zod";
import type { components } from "@/lib/api/schema";
import { ApiError } from "@/lib/api/errors";
import { formatDate, formatDuration, formatMoneyExact } from "@/lib/format";
import { presentTransferWeeks, tripCount } from "@/lib/payouts/transfer-weeks";
import { RENEWALS, type DriverAction } from "./campaign-journey";
import {
  addMoney,
  bankNeeded,
  moneyLines,
  overpaidNote,
  owedLines,
  payNotes,
  paymentStatus,
  type EarningsDay,
  type EarningsLine,
  type EarningsTotals,
} from "./daily-earnings";

export type ChipTone = "green" | "amber" | "coral" | "default";
export type TripEarningsBreakdown = components["schemas"]["DriverTripEarningsBreakdown"];
export type DriverFraudHold = components["schemas"]["DriverFraudHoldRead"];
type DriverFraudPublicStatus = DriverFraudHold["public_status"];
type NotificationType = components["schemas"]["NotificationType"];
type EarningsDays = components["schemas"]["DriverEarningsDaysRead"];

// --- Earnings page -------------------------------------------------------------

/** Payments and work days listed before the driver asks for all of them. */
export const PAYMENTS_SHOWN = 4;
export const DAYS_SHOWN = 7;

/** The newest rows, and every older one the driver must act on: held or returned money. */
export const recentDays = <T extends { lines: EarningsLine[] }>(days: T[]) =>
  days.filter(
    (day, index) =>
      index < DAYS_SHOWN || day.lines.some(({ tone }) => tone === "held" || tone === "returned"),
  );

/** The newest payments, and every older one that came back while its money is still unpaid. */
export const recentPayments = <T extends { cameBack: boolean }>(payments: T[]) =>
  payments.filter((payment, index) => index < PAYMENTS_SHOWN || payment.cameBack);

/**
 * Where a held day is explained: its one trip's page, or Help without a trip. A day of several
 * trips says to open them (`tripsHint`), and returned money is put right on its payment.
 */
function heldLink(lines: EarningsLine[], trips: { id: string }[]) {
  if (trips.length > 1 || !lines.some((line) => line.tone === "held")) return null;
  const [trip] = trips;
  return trip ? { label: "See why", tripId: trip.id } : { label: "Help", tripId: null };
}

/**
 * The Earnings page: the week's hours with one set of totals per currency, the bank
 * transfers with their trips, then each work day with its hours and trips. A day that
 * earned nothing still shows, and says why.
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
  const bank = bankNeeded(data.own_pay_waits);
  const returnedLines = data.days.flatMap(({ lines }) =>
    lines.filter((line) => line.tone === "returned"),
  );
  // Money sent back stays on its days until it is paid again; the newest returned payment is
  // where the driver puts it right, unless Earnings already asks for the bank details.
  const returned =
    !bank && returnedLines.some((line) => line.help)
      ? data.payments.find((payment) => payment.status === "returned" && !payment.paid_to)
      : undefined;
  const days = [...data.days, ...unpaidDays].sort((a, b) => b.day.localeCompare(a.day));
  return {
    weekHours:
      data.week_area_seconds > data.full_week_seconds
        ? `All ${fullWeek} hours done this week. You drove ${formatDuration(data.week_area_seconds)}.`
        : `${formatDuration(data.week_area_seconds)} of ${fullWeek} hours this week`,
    totals: data.totals.map((total) => ({
      currency: total.currency,
      rows: [
        { label: "This week", amount: formatMoneyExact(total.this_week, total.currency) },
        { label: "Total", amount: formatMoneyExact(total.total, total.currency) },
        ...(Number(total.on_hold)
          ? [{ label: "On hold", amount: formatMoneyExact(total.on_hold, total.currency) }]
          : []),
      ],
    })),
    owed: owedLines(data.owed),
    payNotes: payNotes(data.payees, data.own_pay_waits),
    bankNeeded: bank,
    payments: data.payments.map((payment) => ({
      id: payment.id,
      amount: formatMoneyExact(payment.amount, payment.currency),
      status: paymentStatus(payment),
      paid: payment.status === "paid",
      cameBack: payment.status === "returned" && returnedLines.length > 0,
      link:
        payment === returned
          ? ({ label: "Check your bank details", href: RENEWALS } satisfies DriverAction)
          : null,
      trips: tripCount(payment.weeks),
      weeks: presentTransferWeeks(
        payment.weeks,
        payment.currency,
        payment.paid_to ? "fleet" : "driver",
      ),
    })),
    days: days.map((day) => {
      const trips = [...new Set([...day.tripIds, ...(area.get(day.day)?.trip_ids ?? [])])].map(
        (id, index) => ({ id, label: `Trip ${index + 1}` }),
      );
      return {
        key: `${day.day}:${day.currency}`,
        date: formatDate(day.day),
        /** Time in the campaign area; none on a day with only a deduction. */
        hours: area.get(day.day)?.seconds ? formatDuration(area.get(day.day)?.seconds) : null,
        amount: formatMoneyExact(day.amount, day.currency),
        lines: day.lines,
        /** One short state sits beside the hours; a long or second one gets its own line. */
        oneLine: day.lines.length === 1 && day.lines[0]!.tone !== "returned",
        trips,
        link: heldLink(day.lines, trips),
        /** On the row itself, which opens the list of trips. */
        tripsHint:
          trips.length > 1 && day.lines.some((line) => line.tone === "held")
            ? "Open the trips to see why"
            : null,
      };
    }),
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
  payout_released: "Pay for this trip was approved.",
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
  const days = (data.days ?? []).map((day) => ({
    key: day.lagos_day,
    date: formatDate(day.lagos_day),
    time: formatDuration(day.seconds),
    miles: `${formatMiles(day.distance_m)} miles`,
    amount: formatMoneyExact(day.amount, data.currency),
  }));
  const entries = data.entries.map((e) => {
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
      // The trip's own state is on top: an entry says only what is different about it.
      chip:
        e.status === "voided"
          ? { label: "Cancelled", tone: "coral" as ChipTone }
          : e.status === "reversed" && !deduction
            ? { label: "Deduction", tone: "default" as ChipTone }
            : null,
    };
  });
  const [day, ...laterDays] = days;
  return {
    /** The day it was driven, or the first and last of several. */
    date: day
      ? laterDays.length
        ? `${day.date} to ${laterDays.at(-1)!.date}`
        : day.date
      : (entries[0]?.date ?? null),
    amount: formatMoneyExact(data.amount, data.currency),
    lines: moneyLines(data),
    deductionNote: deductionNote(data),
    recomputed: data.superseded_by_recompute,
    days,
    /** Time counted, and the miles when one day holds them all; null when nothing counted. */
    time: day?.time ?? (data.eligible_seconds ? formatDuration(data.eligible_seconds) : null),
    miles: day && !laterDays.length ? day.miles : null,
    excluded: excludedTime(data.excluded_seconds_by_reason ?? {}),
    // One plain "Trip pay" row would only repeat the amount on top.
    entries:
      entries.length > 1 ||
      data.superseded_by_recompute ||
      data.entries.some((e) => e.entry_type !== "trip_payout" || e.status === "voided")
        ? entries
        : [],
  };
}

/** One trip check: only its public reason, status, newest update and dispute. */
export function presentFraudHold(hold: DriverFraudHold) {
  const dispute = hold.dispute;
  const replied = dispute?.status === "replied";
  // The reply itself shows with the dispute, so its notice would say it twice.
  const [update] = (hold.notices ?? [])
    .filter(
      ({ type_key }) =>
        own(noticeCopy, type_key) && !(replied && type_key === "fraud_dispute_replied"),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  return {
    id: hold.id,
    body: hold.reason.body,
    status: holdStatus[hold.public_status],
    update: update
      ? { text: own(noticeCopy, update.type_key)!, date: formatDate(update.created_at) }
      : null,
    dispute: dispute
      ? {
          message: dispute.message,
          status: {
            label: replied ? "Replied" : "Waiting for a reply",
            tone: (replied ? "green" : "amber") as ChipTone,
          },
          reply: dispute.reply,
          repliedOn: dispute.replied_at ? formatDate(dispute.replied_at) : null,
        }
      : null,
    /** No dispute yet: any check but a cleared one offers the dispute form. */
    canDispute: !dispute && hold.public_status !== "review_cleared",
  };
}

// --- Dispute form --------------------------------------------------------------

export const DISPUTE_MAX_LENGTH = 2000;

export const disputeSchema = z.object({
  flag_id: z.string().uuid(),
  trip_id: z.string().uuid(),
  message: z.string().trim().min(1, "Say what happened on this trip.").max(DISPUTE_MAX_LENGTH),
});

export const DISPUTE_SUBMITTED = "Dispute sent to Terrax Media.";
export const DISPUTE_FALLBACK_ERROR = "Something went wrong. Refresh and try again.";

/**
 * A failed dispute submit, in the page's words. `publicMessage` is each app's
 * approved-copy mapping for any other API error (`publicActionError` on the website).
 * After a lost reply the dispute may still have been saved, and a reload shows it.
 */
export function disputeErrorMessage(error: unknown, publicMessage: (error: unknown) => string) {
  if (error instanceof ApiError) {
    if (error.status === 401) return "You've been signed out. Sign in again.";
    if (error.status === 403) return "You can't dispute this trip.";
    if (error.code === "FRAUD_FLAG_NOT_DISPUTABLE")
      return "This check is closed, so it can't be disputed. Refresh to see the result.";
    if (error.status === 409) return "A dispute already exists for this trip. Refresh to see it.";
    return publicMessage(error);
  }
  return "We couldn't confirm your dispute was sent. Refresh to check before trying again.";
}
