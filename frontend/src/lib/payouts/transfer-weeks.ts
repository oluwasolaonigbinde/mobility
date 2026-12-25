import type { components } from "@/lib/api/schema";
import { formatDate, formatDuration, formatMoneyExact } from "@/lib/format";

export type TransferWeek = components["schemas"]["TransferWeekRead"];

/** "1 trip" / "6 trips": a trip over midnight on a Sunday is in two weeks, and one trip. */
export function tripCount(weeks: TransferWeek[]) {
  const trips = new Set(weeks.flatMap((week) => week.trips.map((trip) => trip.trip_session_id)));
  return `${trips.size} ${trips.size === 1 ? "trip" : "trips"}`;
}

/** What one bank transfer pays for, by week: drivers and staff read the same lines. */
export function presentTransferWeeks(weeks: TransferWeek[], currency: string) {
  return weeks.map((week) => ({
    key: week.week_start,
    title: `Week of ${formatDate(week.week_start)}`,
    amount: formatMoneyExact(week.amount, currency),
    trips: week.trips.map((trip) => ({
      key: `${trip.trip_session_id}:${trip.day}`,
      tripId: trip.trip_session_id,
      date: formatDate(trip.day),
      detail: `${trip.campaign_name} · ${formatDuration(trip.seconds)}`,
      amount: formatMoneyExact(trip.amount, currency),
    })),
  }));
}
