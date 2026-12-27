import type { Metadata } from "next";
import { CurrentJobProblem } from "@/components/driver/current-job-problem";
import { requireRole } from "@/lib/auth/current-user";
import { loadDriverCampaignJourney } from "@/lib/driver/load-campaign-journey";
import { presentTrackStart } from "@/lib/driver/track";
import { TripTracker } from "./trip-tracker";

export const metadata: Metadata = { title: "Track" };
export default async function DriverTrackPage() {
  const me = await requireRole("driver");
  const work = await loadDriverCampaignJourney();
  const { assignment, wait } = presentTrackStart(work);
  return (
    <div className="animate-rise flex flex-col gap-4">
      <h1 className="font-display text-2xl font-semibold">Track</h1>
      {work.currentJobError ? <CurrentJobProblem message={work.currentJobError} /> : null}
      {!work.currentJobError || work.currentTrip ? (
        <TripTracker
          assignment={assignment}
          initialTrip={work.currentTrip}
          driverId={me.user.id}
          wait={wait}
        />
      ) : null}
    </div>
  );
}
