import {
  CONTACT_SUPPORT,
  nextStep,
  offerWaiting,
  TRIPS_PAUSED,
  VIEW_LIVE_TRIP,
  type DriverAction,
  type DriverTrackerAssignment,
} from "./campaign-journey";
import type { LoadedDriverCampaignJourney } from "./campaign-journey-loader";

/** Home's first card, on the website and in the app: the job, and the one thing to do now. */
export interface HomeWork {
  job: DriverTrackerAssignment | null;
  heading: string;
  text: string[];
  /** Two live jobs, or another refusal the server explained. */
  alert?: string;
  /** Start trip itself is the action. */
  start: boolean;
  action?: DriverAction;
  /** Under the card: an offer that would otherwise run out unseen beside a job. */
  offer?: ReturnType<typeof offerWaiting>;
  /** Setting up the phone is no use to someone who can't make trips. */
  phoneSetup: boolean;
}

const PAY_STARTS = "Pay starts only once a campaign is running on your car.";

export function presentHomeWork(work: LoadedDriverCampaignJourney): HomeWork {
  const { activationAssignment: job, photoStatus } = work;
  const card = (
    title: string,
    text: string[] = [],
    rest: Partial<Pick<HomeWork, "alert" | "start" | "action">> = {},
  ): HomeWork => ({
    job,
    heading: job?.campaignName ?? title,
    // Under a job's own name, the title is the first thing said.
    text: job && title ? [title, ...text] : text,
    start: false,
    ...(work.otherOffers ? { offer: offerWaiting(work.otherOffers) } : {}),
    phoneSetup: !work.journey.steps.some(
      ({ id, state }) => id === "application" && state === "blocked",
    ),
    ...rest,
  });

  const next = nextStep(work.journey);
  if (work.currentTrip)
    // Something that stops the next trip is said now, not after this one ends.
    return card(
      "You're on a trip now.",
      next?.state === "blocked" ? [`${next.title}.`, next.detail] : [],
      { action: VIEW_LIVE_TRIP },
    );
  if (work.currentJobError)
    return card(job ? "" : "Your job", [], {
      alert: work.currentJobError,
      action: CONTACT_SUPPORT,
    });

  const photos: DriverAction | undefined =
    photoStatus === "installation_required"
      ? {
          label: "Send installation photos",
          href: `/driver/assignments${job ? `#photos-${job.id}` : ""}`,
        }
      : undefined;
  if (work.journey.canStart) {
    if (photoStatus === "ready") return card("", [], { start: true });
    if (photos) return card("", [], { action: photos });
    return card("We couldn't check your installation photos.", ["You can't start a trip yet."], {
      action: { label: "Check photos", href: "/driver/assignments" },
    });
  }
  if (!next) return card(job ? "" : "Your job");
  if (next.id === "activation" && work.tripsPaused)
    return card(TRIPS_PAUSED, [], { action: photos });
  if (next.id === "offer" && next.state === "pending")
    return work.needsUsualAreas
      ? card(
          next.title,
          ["Add where you usually drive so we can find a job for you.", PAY_STARTS],
          {
            action: { label: "Add where you drive", href: "/driver/profile#details" },
          },
        )
      : card(next.title, [next.detail, PAY_STARTS]);
  // Putting this right doesn't restart paused trips.
  const paused = work.tripsPaused && next.id !== "activation" ? [TRIPS_PAUSED] : [];
  return card(next.title, [next.detail, ...paused], {
    action: next.id === "activation" && photos ? photos : next.action,
  });
}
