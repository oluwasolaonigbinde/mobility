import type { components } from "@/lib/api/schema";
import { formatDate } from "@/lib/format";
import { presentTransferWeeks, tripCount, type TransferWeek } from "@/lib/payouts/transfer-weeks";
import { NONE } from "@/lib/staff/none";

/** The trips one transfer pays for, opened from their number: by week, each week's own share. */
export function TransferTrips({
  weeks,
  currency,
  note,
}: {
  weeks: TransferWeek[];
  currency: string;
  /** Said after the number: "since Sun 18 Oct". */
  note?: string;
}) {
  if (!weeks.length) return NONE;
  return (
    <details>
      <summary className="cursor-pointer">
        {[tripCount(weeks), note].filter(Boolean).join(" ")}
      </summary>
      <div className="mt-2 grid gap-3">
        {presentTransferWeeks(weeks, currency, "staff").map((week) => (
          <div key={week.key}>
            <p className="flex justify-between gap-4 font-medium">
              <span>{week.title}</span>
              <span className="staff-num">{week.amount}</span>
            </p>
            <ul className="mt-1 grid gap-1">
              {week.trips.map((trip) => (
                <li key={trip.key} className="flex justify-between gap-4">
                  <span>
                    {trip.date}
                    <span className="staff-sub">{trip.detail}</span>
                    {trip.wentToDebt ? <span className="staff-sub">{trip.wentToDebt}</span> : null}
                  </span>
                  <span className="staff-num">{trip.amount}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

/** The trips a payment problem is about: one named, several opened from their number. */
export function AlertTrips({ trips }: { trips: components["schemas"]["AlertTripRead"][] }) {
  const lines = trips.map((trip) => (
    <span key={trip.trip_session_id} className="staff-sub">
      {trip.campaign_name}, {formatDate(trip.day)}
    </span>
  ));
  return lines.length > 1 ? (
    <details>
      <summary className="cursor-pointer">{lines.length} trips</summary>
      {lines}
    </details>
  ) : (
    lines
  );
}
