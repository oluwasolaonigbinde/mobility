import { z } from "zod";

/**
 * A saved correction's projection. The API types it as an opaque JSON object of
 * {currencies, trips[], week_totals}, so a missing or malformed part reads as absent.
 */
const money = z.string().regex(/^-?\d+(\.\d+)?$/);
const seconds = z.number().int().nonnegative();
const tripSchema = z.object({
  trip_session_id: z.string().uuid(),
  campaign_name: z.string(),
  started_at: z.string(),
  previous_eligible_seconds: seconds,
  eligible_seconds: seconds,
  previous_posted_amount: money,
  delta_amount: money,
  currency: z.string(),
});
const projectionSchema = z.object({
  currencies: z.array(z.string()).optional(),
  trips: z.array(z.unknown()).optional(),
  week_totals: z.object({
    delta_amount: money,
    projected_adjustment_count: z.number().optional(),
  }),
});

export type CorrectionTrip = z.infer<typeof tripSchema>;

/** The week's change and its trips in trip order; undefined without a usable projection. */
export function readCorrection(projection: unknown) {
  const { data } = projectionSchema.safeParse(projection);
  if (!data) return undefined;
  const trips = (data.trips ?? []).flatMap((trip) => tripSchema.safeParse(trip).data ?? []);
  return {
    delta: data.week_totals.delta_amount,
    currency: data.currencies?.[0] ?? "NGN",
    /** Extra pay on any trip: the server needs the time it may be paid from. */
    addsPay: (data.week_totals.projected_adjustment_count ?? 0) > 0,
    trips,
  };
}
