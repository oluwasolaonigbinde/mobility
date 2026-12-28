import type { DriverAction, DriverTrackerAssignment } from "./campaign-journey";
import type { LoadedDriverCampaignJourney } from "./campaign-journey-loader";
import { presentHomeWork } from "./home";

/** What Track shows while no trip runs and none can start: why, and the one thing to do. */
export interface TrackWait {
  heading: string;
  plateNumber?: string;
  text: string[];
  action?: DriverAction;
}

/** A driver whose trip state can't be read. The website's journey says the same. */
export const TRIP_UNREAD: TrackWait = {
  heading: "We couldn't check whether a trip is running",
  text: ["You can't start a trip until we can."],
};

/** The page itself, where "Try again" reads it once more. */
export const TRACK_HREF = "/driver/track";

/**
 * Home's own answer to "can I drive now?", for Track: the job a trip can start on, or why
 * not. A trip that is still running is left out, so the answer is right once it ends.
 */
export function presentTrackStart(work: LoadedDriverCampaignJourney): {
  assignment: DriverTrackerAssignment | null;
  wait: TrackWait | null;
} {
  const canStart = work.journey.steps.every((step) => step.state === "complete");
  const home = presentHomeWork({
    ...work,
    currentTrip: null,
    journey: { ...work.journey, hasCurrentTrip: false, canStart },
  });
  if (home.start) return { assignment: work.activationAssignment, wait: null };
  // Two live jobs: the page says so itself.
  if (home.alert) return { assignment: null, wait: null };
  const text = home.text.filter(Boolean);
  if (!text.length && work.photoStatus === "installation_required")
    text.push("You can't start a trip until Terrax Media approves your installation photos.");
  return {
    assignment: null,
    wait: {
      heading: home.heading,
      ...(home.job ? { plateNumber: home.job.plateNumber } : {}),
      text,
      ...(home.action
        ? {
            action:
              home.action.href === "/driver" ? { ...home.action, href: TRACK_HREF } : home.action,
          }
        : {}),
    },
  };
}
