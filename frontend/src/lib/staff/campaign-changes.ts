/** What staff read about a campaign change that still needs driver pay. */
import type { components } from "@/lib/api/schema";
import { formatDayTime, formatMoney } from "@/lib/format";

type Change = components["schemas"]["CampaignChangeRead"];

/** The server's own figures: what the limit lacks after what is spare, and the total to enter. */
export function driverPayNeeded(
  need: NonNullable<Change["driver_pay"]>,
  currency?: string,
): string {
  const [short, limit, needed] = [
    need.short_amount,
    need.limit_amount,
    need.limit_needed_amount,
  ].map((amount) => formatMoney(amount, currency));
  if (Number(need.short_amount) === 0) return "None: the driver pay limit covers it";
  // The limit is high enough, but the money approved behind it no longer is.
  if (limit === needed) return `${short} more funding behind the ${limit} driver pay limit`;
  return `${short} more driver pay limit: it is ${limit}, the new total is ${needed}`;
}

/** "before Mon 11 Jan, 00:00": a change still waiting then can never apply. */
export function changeDeadline(change: Pick<Change, "campaign_end_at">): string {
  return change.campaign_end_at
    ? `before ${formatDayTime(change.campaign_end_at)}`
    : "before the campaign ends";
}
