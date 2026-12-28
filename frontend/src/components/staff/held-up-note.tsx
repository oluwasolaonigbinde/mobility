import type { components } from "@/lib/api/schema";
import { HOLD_UPS } from "@/lib/assignments/start-message";
import { JOB_STATES } from "@/lib/staff/job-states";
import { Chip } from "./chips";

/** What money holds up on a campaign's record: its cars' trips, or else its accepted jobs. */
export function HeldUpNote({
  commercial,
  canRaise = false,
}: {
  commercial:
    | Pick<
        components["schemas"]["AdminCampaignCommercialRead"],
        "held_up_by" | "production_start" | "trips_stopped"
      >
    | undefined;
  /** The reader can raise the driver pay limit on this page. */
  canRaise?: boolean;
}) {
  const stop = commercial?.held_up_by;
  // Until production starts, the Production line says which payment or approval it waits for.
  if (!stop || (!commercial.production_start && stop !== "driver_pay")) return null;
  const chip = commercial.trips_stopped ? JOB_STATES.stopped.label : "Jobs held up";
  const what = commercial.trips_stopped
    ? "Cars can't start new trips"
    : `${stop === "driver_pay" ? "Some jobs" : "Jobs"} can't start`;
  const why =
    stop === "driver_pay" && canRaise
      ? "Driver pay limit too low. Raise it with Change driver pay limit"
      : HOLD_UPS[stop];
  return (
    <section className="staff-surface staff-note flex-wrap" aria-label={chip}>
      <Chip tone="red">{chip}</Chip>
      <span>
        {what}. {why}.
      </span>
    </section>
  );
}
