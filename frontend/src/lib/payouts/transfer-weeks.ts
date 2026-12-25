import type { components } from "@/lib/api/schema";
import { formatDate, formatDuration, formatMoneyExact } from "@/lib/format";

export type TransferWeek = components["schemas"]["TransferWeekRead"];

/** "1 trip" / "6 trips" */
export function tripCount(weeks: TransferWeek[]) {
  const trips = weeks.reduce((count, week) => count + week.trips.length, 0);
  return `${trips} ${trips === 1 ? "trip" : "trips"}`;
}

const DEBT_WORDS = {
  driver: "money you owed",
  fleet: "money your fleet owed",
  staff: "money owed back",
};

/** What one bank transfer pays for, by week: drivers and staff read the same lines.
 * `reader`: staff, or a driver whose pay it is, or a driver whose fleet's pay it is. */
export function presentTransferWeeks(
  weeks: TransferWeek[],
  currency: string,
  reader: keyof typeof DEBT_WORDS,
) {
  return weeks.map((week) => ({
    key: week.week_start,
    title: `Week of ${formatDate(week.week_start)}`,
    amount: formatMoneyExact(week.amount, currency),
    trips: week.trips.map((trip) => ({
      key: trip.trip_session_id,
      tripId: trip.trip_session_id,
      date: formatDate(trip.day),
      detail: `${trip.campaign_name} · ${formatDuration(trip.seconds)}`,
      amount: formatMoneyExact(trip.amount, currency),
      wentToDebt:
        Number(trip.went_to_debt) > 0
          ? `${formatMoneyExact(trip.went_to_debt, currency)} went to ${DEBT_WORDS[reader]}`
          : null,
    })),
  }));
}
