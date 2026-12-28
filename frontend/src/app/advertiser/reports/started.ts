import type { components } from "@/lib/api/schema";
import { watCalendarDate } from "@/lib/billing/invoice-document";

type Campaign = components["schemas"]["AdvertiserCampaignRead"];

/** Campaigns that have started, so there can be something to report on, as the form needs them. */
export function startedCampaigns(campaigns: Campaign[], now: Date) {
  return campaigns
    .filter(
      ({ status, start_at }) =>
        ["active", "paused", "finished", "cancelled"].includes(status) &&
        start_at != null &&
        Date.parse(start_at) <= now.getTime(),
    )
    .map(({ id, name, start_at, end_at }) => ({
      id,
      name,
      start: watCalendarDate(start_at),
      end: watCalendarDate(end_at),
    }));
}
