/** What staff read about a campaign change that still needs driver pay. */
import type { components } from "@/lib/api/schema";
import { daysLeft } from "@/lib/campaigns/guarantee";
import { formatDayTime, formatMoney } from "@/lib/format";

type Change = components["schemas"]["CampaignChangeRead"];

const minus = (a: string, b: string | number) => Math.round((Number(a) - Number(b)) * 100) / 100;

type Owing = NonNullable<NonNullable<Change["driver_pay"]>["owing"]>;

/** "₦60,000 of ₦100,000 paid": a campaign whose price is not paid in full. */
export const paidOf = (owing: Owing, currency?: string) =>
  `${formatMoney(owing.paid_amount, currency)} of ${formatMoney(owing.price_amount, currency)} paid`;

/**
 * What the change lacks after what is spare: how far the limit must rise, with the total to
 * enter, and the part of today's limit that no longer has money behind it.
 */
export function driverPayNeeded(
  need: NonNullable<Change["driver_pay"]>,
  currency?: string,
): string {
  if (Number(need.short_amount) === 0) return "None: the driver pay limit covers it";
  const money = (amount: string | number) => formatMoney(amount, currency);
  const limit = money(need.limit_amount);
  const rise = minus(need.limit_needed_amount, need.limit_amount);
  // Nothing is spare until the price is paid, so what is short then says nothing more.
  const unfunded = need.owing ? 0 : minus(need.short_amount, rise);
  return [
    need.owing && `${paidOf(need.owing, currency)}: the advertiser must pay the rest first`,
    rise > 0 &&
      `${money(rise)} more driver pay limit: it is ${limit}, the new total is ${money(need.limit_needed_amount)}`,
    unfunded > 0 && `${money(unfunded)} more funding behind the ${limit} driver pay limit`,
  ]
    .filter(Boolean)
    .join("; and ");
}

/** The same need for a list: totals that stand alone, never amounts to add up. */
export function driverPayTotal(need: NonNullable<Change["driver_pay"]>, currency?: string): string {
  const total = formatMoney(need.limit_needed_amount, currency);
  return minus(need.limit_needed_amount, need.limit_amount) > 0
    ? `needs a driver pay limit of ${total} in total`
    : `needs more funding behind the ${total} driver pay limit`;
}

/** Whether approved driver pay covers a waiting change, so that Operations can apply it. */
export const isCovered = (change: Pick<Change, "driver_pay">) =>
  !Number(change.driver_pay?.short_amount);

export const isFreeExtension = (change: Pick<Change, "classifications">) =>
  change.classifications.includes("free_extension");

/** The advertiser's own change of dates that can still apply: free extra time stays behind it. */
export const isOwnDateChange = (
  change: Pick<Change, "classifications" | "out_of_date" | "proposed_changes">,
) =>
  !isFreeExtension(change) &&
  !change.out_of_date &&
  ("start_at" in change.proposed_changes || "end_at" in change.proposed_changes);

/** Who must act on a change that free extra time stays behind. */
export function whoActsNext(change: Pick<Change, "status" | "driver_pay">): string {
  if (change.status === "pending_admin") return "Operations must approve or reject it";
  if (isCovered(change)) return "Operations must apply it";
  return change.driver_pay?.owing
    ? `${paidOf(change.driver_pay.owing)}: the advertiser must pay the rest, then Finance must approve the funding for it`
    : "Finance must approve the funding for it";
}

type Dates = { start_at?: string | null; end_at?: string | null };

/** The campaign's dates once the change applies, when that leaves fewer days to drive. */
export function shorterDates(change: Pick<Change, "impact_preview">): Dates | undefined {
  const { before, after } = change.impact_preview as { before?: Dates; after?: Dates };
  return before && after && daysLeft(after) < daysLeft(before) ? after : undefined;
}

/** "before Mon 11 Jan, 00:00": a change still waiting then can never apply. */
export function changeDeadline(change: Pick<Change, "campaign_end_at">): string {
  return change.campaign_end_at
    ? `before ${formatDayTime(change.campaign_end_at)}`
    : "before the campaign ends";
}
