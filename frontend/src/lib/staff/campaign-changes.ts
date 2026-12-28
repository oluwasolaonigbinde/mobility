/** What staff read about a campaign change that still needs driver pay. */
import type { components } from "@/lib/api/schema";
import { daysLeft } from "@/lib/campaigns/guarantee";
import { formatDayTime, formatMoney } from "@/lib/format";

type Change = components["schemas"]["CampaignChangeRead"];

const minus = (a: string, b: string | number) => Math.round((Number(a) - Number(b)) * 100) / 100;

type Owing = NonNullable<NonNullable<Change["driver_pay"]>["owing"]>;

/** What a campaign whose price is not paid in full waits for, and who acts. */
export const priceWait = (owing: Owing, currency?: string) =>
  Number(owing.price_amount)
    ? `${formatMoney(owing.paid_amount, currency)} of ${formatMoney(owing.price_amount, currency)} paid: the advertiser must pay the rest`
    : `The price is ${formatMoney("0", currency)}: Finance must add a debit note and the advertiser must pay it`;

/**
 * What the change lacks after what is spare: how far the limit in force must rise, with the
 * total to enter, or only that total when no approval is in force.
 */
export function driverPayNeeded(
  need: NonNullable<Change["driver_pay"]>,
  currency?: string,
): string {
  if (Number(need.short_amount) === 0) return "None";
  const money = (amount: string | number) => formatMoney(amount, currency);
  const rise = minus(need.limit_needed_amount, need.limit_amount);
  return [
    need.owing && `${priceWait(need.owing, currency)} first`,
    rise > 0 &&
      (Number(need.limit_amount)
        ? `${money(rise)} more driver pay limit: it is ${money(need.limit_amount)}, the new total is ${money(need.limit_needed_amount)}`
        : `a driver pay limit of ${money(need.limit_needed_amount)}`),
  ]
    .filter(Boolean)
    .join("; and ");
}

/** The same need for a list: totals that stand alone, never amounts to add up. */
export const driverPayTotal = (need: NonNullable<Change["driver_pay"]>, currency?: string) =>
  `needs a driver pay limit of ${formatMoney(need.limit_needed_amount, currency)} in total`;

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
  const finance = `Finance must ${raiseLimit(change.driver_pay!)}`;
  return change.driver_pay?.owing
    ? `${priceWait(change.driver_pay.owing)}, then ${finance}`
    : finance;
}

/** What Finance does: raise the limit in force when it is too low, else approve the funding. */
export const raiseLimit = (
  need: Pick<NonNullable<Change["driver_pay"]>, "limit_amount" | "limit_needed_amount">,
) =>
  Number(need.limit_amount) && minus(need.limit_needed_amount, need.limit_amount) > 0
    ? "raise the driver pay limit"
    : "approve the funding for it";

type Dates = { start_at?: string | null; end_at?: string | null };

/** The campaign's dates once the change applies, when that leaves fewer days to drive. */
export function shorterDates(change: Pick<Change, "impact_preview">): Dates | undefined {
  const { before, after } = change.impact_preview as { before?: Dates; after?: Dates };
  return before && after && daysLeft(after) < daysLeft(before) ? after : undefined;
}

/** "before the campaign ends, Mon 11 Jan, 00:00": a change still waiting then can never apply. */
export function changeDeadline(change: Pick<Change, "campaign_end_at">): string {
  const day = change.campaign_end_at ? `, ${formatDayTime(change.campaign_end_at)}` : "";
  return `before the campaign ends${day}`;
}

/** What a change asks for: "New dates", "New budget", "New dates and budget". */
export function changeTitle(change: Pick<Change, "classifications" | "proposed_changes">): string {
  if (isFreeExtension(change)) return "Free extra time";
  const asks = (keys: string[]) => keys.some((key) => key in change.proposed_changes);
  const parts = [
    asks(["start_at", "end_at"]) && "dates",
    asks(["budget_amount", "daily_budget_amount"]) && "budget",
  ].filter(Boolean);
  return parts.length ? `New ${parts.join(" and ")}` : "Change request";
}
