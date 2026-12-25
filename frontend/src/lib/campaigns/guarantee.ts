import type { components } from "@/lib/api/schema";
import { nigeriaDay } from "@/lib/campaigns/day-progress";

export type Guarantee = components["schemas"]["QuotationGuarantee"];

/** What a quotation guarantees; the server writes it beside the quotation's dates. */
export function quotedGuarantee(
  quotation: { production_scope: Record<string, unknown> } | null | undefined,
): Guarantee | undefined {
  return quotation?.production_scope.guarantee as Guarantee | undefined;
}

/** The server refuses fewer: a day with one or two cars is never shown to the advertiser. */
export const MIN_GUARANTEED_CARS = 3;

/** The whole Nigeria days a campaign can still run after today. */
export function wholeDaysLeft(
  { start_at, end_at }: { start_at?: string | null; end_at?: string | null },
  now = new Date(),
): number {
  if (!start_at || !end_at) return 0;
  const day = 86_400_000;
  // An end at midnight leaves the day before as the last one.
  const last = nigeriaDay(new Date(Date.parse(end_at) - 1).toISOString())!;
  const from = Math.max(nigeriaDay(now.toISOString())!, nigeriaDay(start_at)! - day);
  return Math.max(0, (last - from) / day);
}

/** "10 cars for 20 days" */
export function guaranteeWords({ cars, days }: Guarantee): string {
  return `${cars} cars for ${days} ${days === 1 ? "day" : "days"}`;
}

/** "200 car-days": one for each car that drove, on each day it drove. */
export function carDays(count: number): string {
  return `${count} ${count === 1 ? "car-day" : "car-days"}`;
}
