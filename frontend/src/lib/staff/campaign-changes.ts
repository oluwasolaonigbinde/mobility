/** What staff read about a campaign change that still needs driver pay. */
import type { components } from "@/lib/api/schema";
import { formatDayTime, formatMoney } from "@/lib/format";

type Change = components["schemas"]["CampaignChangeRead"];

const minus = (a: string, b: string | number) => Math.round((Number(a) - Number(b)) * 100) / 100;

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
  const unfunded = minus(need.short_amount, rise);
  return [
    rise > 0 &&
      `${money(rise)} more driver pay limit: it is ${limit}, the new total is ${money(need.limit_needed_amount)}`,
    unfunded > 0 && `${money(unfunded)} more funding behind the ${limit} driver pay limit`,
  ]
    .filter(Boolean)
    .join("; and ");
}

/** "before Mon 11 Jan, 00:00": a change still waiting then can never apply. */
export function changeDeadline(change: Pick<Change, "campaign_end_at">): string {
  return change.campaign_end_at
    ? `before ${formatDayTime(change.campaign_end_at)}`
    : "before the campaign ends";
}
