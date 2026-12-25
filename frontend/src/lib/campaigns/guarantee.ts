import type { components } from "@/lib/api/schema";

export type Guarantee = components["schemas"]["QuotationGuarantee"];

/** What a quotation guarantees; the server writes it beside the quotation's dates. */
export function quotedGuarantee(
  quotation: { production_scope: Record<string, unknown> } | null | undefined,
): Guarantee | undefined {
  return quotation?.production_scope.guarantee as Guarantee | undefined;
}

/** "10 cars for 20 days"; never fewer than 3 cars. */
export function guaranteeWords({ cars, days }: Guarantee): string {
  return `${cars} cars for ${days} ${days === 1 ? "day" : "days"}`;
}

/** "200 car-days": one for each car that drove, on each day it drove. */
export function carDays(count: number): string {
  return `${count} ${count === 1 ? "car-day" : "car-days"}`;
}
