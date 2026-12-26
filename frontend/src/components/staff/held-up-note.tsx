import type { components } from "@/lib/api/schema";
import { HOLD_UPS, TRIPS_STOPPED } from "@/lib/assignments/start-message";
import { Chip } from "./chips";

/** What money holds up on a campaign's record: its cars' trips or, before it runs, its jobs. */
export function HeldUpNote({
  commercial,
  campaignStatus,
}: {
  commercial:
    | Pick<components["schemas"]["AdminCampaignCommercialRead"], "held_up_by" | "production_start">
    | undefined;
  campaignStatus: string;
}) {
  const stop = commercial?.held_up_by;
  // Until production starts, the Production line says which payment or approval it waits for.
  if (!stop || (!commercial.production_start && stop !== "driver_pay")) return null;
  const running = campaignStatus === "active";
  const chip = running ? TRIPS_STOPPED : "Jobs held up";
  const what = running
    ? "Cars can't start new trips"
    : `${stop === "driver_pay" ? "Some jobs" : "Jobs"} can't start`;
  return (
    <section className="staff-surface staff-note flex-wrap" aria-label={chip}>
      <Chip tone="red">{chip}</Chip>
      <span>
        {what}. {HOLD_UPS[stop]}.
      </span>
    </section>
  );
}
