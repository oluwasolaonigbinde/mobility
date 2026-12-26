import type { components } from "@/lib/api/schema";
import { TRIP_STOPS, TRIPS_STOPPED } from "@/lib/assignments/start-message";
import { Chip } from "./chips";

/** On a running campaign's record: its cars can't start new trips, and why. */
export function TripsStoppedNote({
  stop,
}: {
  stop: components["schemas"]["AdminCampaignCommercialRead"]["trips_stopped_by"] | undefined;
}) {
  return stop ? (
    <section className="staff-surface staff-note flex-wrap" aria-label={TRIPS_STOPPED}>
      <Chip tone="red">{TRIPS_STOPPED}</Chip>
      <span>Cars can&apos;t start new trips. {TRIP_STOPS[stop]}.</span>
    </section>
  ) : null;
}
