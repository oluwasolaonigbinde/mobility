import { DRIVER_WORK_BLOCK_WORDS, type DriverWorkBlock } from "./profile-views";

/** All a driver is told while no new trip can start: never why. */
export const TRIPS_PAUSED =
  "New trips are paused for now. This page will show when you can drive again.";

/** A driver who can work and has neither a job nor an offer. */
const NO_JOB = "No job yet";

export type JourneyRead<T> =
  { state: "available"; value: T } | { state: "absent" } | { state: "unavailable" };

export interface DriverTrackerAssignment {
  id: string;
  campaignName: string;
  plateNumber: string;
  vehicleId: string;
}

export interface DriverTrackerTrip {
  id: string;
  startedAt?: string;
}

/** The person (ID, bank and fleet) codes of a driver's work blocks (D221). */
export type PersonBlock = Extract<
  DriverWorkBlock,
  | "documents_in_review"
  | "documents_rejected"
  | "licence_expired"
  | "documents_expired"
  | "bank_details_missing"
  | "documents_not_approved"
  | "fleet_not_active"
>;
/** The car codes of a driver's or car's work blocks (D221). */
export type CarBlock = Exclude<DriverWorkBlock, PersonBlock>;

const CAR_BLOCKS: readonly DriverWorkBlock[] = [
  "car_in_review",
  "car_approval_expired",
  "car_rejected",
  "no_approved_car",
];

export function isCarBlock(block: DriverWorkBlock): block is CarBlock {
  return CAR_BLOCKS.includes(block);
}

export function isPersonBlock(block: DriverWorkBlock): block is PersonBlock {
  return !isCarBlock(block);
}

/** Whether a car can work, from the server's one rule (D221). */
export interface CarReadiness {
  /** The job car's plate, when the step is about that car. */
  plateNumber?: string;
  /** Why no car can work, or null when one can. */
  block: CarBlock | null;
}

export interface OfferAuthority {
  offered: number;
  accepted: number;
  active: number;
  declined: number;
  expired: number;
  cancelled: number;
  finished: number;
}

export interface DriverJourneyFacts {
  profile: JourneyRead<"pending" | "active" | "suspended" | "rejected">;
  /** The person code of the driver's work blocks, or null when ID and bank are current. */
  personPayee: JourneyRead<PersonBlock | null>;
  vehicle: JourneyRead<CarReadiness>;
  offers: JourneyRead<OfferAuthority>;
  activation: JourneyRead<DriverTrackerAssignment | null>;
  /** The server refuses new trips on the running job for now. */
  tripsPaused: boolean;
  trip: JourneyRead<DriverTrackerTrip | null>;
}

export type JourneyStepState = "complete" | "current" | "pending" | "blocked" | "degraded";

export interface DriverAction {
  label: string;
  href: string;
}

type StepId = "application" | "person_payee" | "vehicle" | "offer" | "activation" | "tracking";

/** A step that is done says nothing; any other says what is wrong, or what comes next. */
export type DriverJourneyStep = { id: StepId; state: "complete" } | DriverOpenStep;

export interface DriverOpenStep {
  id: StepId;
  state: Exclude<JourneyStepState, "complete">;
  title: string;
  detail: string;
  /** The one thing the driver can do about it; absent when they can only wait. */
  action?: DriverAction;
}

export const CONTACT_SUPPORT: DriverAction = {
  label: "Contact Terrax Media",
  href: "/driver/help",
};
/** The one step on a job that can run, on Home, Jobs and Track. */
export const START_TRIP: DriverAction = { label: "Start trip", href: "/driver/track" };
export const VIEW_LIVE_TRIP: DriverAction = { label: "View live trip", href: "/driver/track" };
const TRY_AGAIN: DriverAction = { label: "Try again", href: "/driver" };
/** Profile's documents and bank details. */
export const RENEWALS = "/driver/profile#documents";

/** Two sources that disagree: only a person can put it right. */
const JOB_PROBLEM = {
  state: "degraded",
  title: "There's a problem with your job",
  detail: "Contact Terrax Media so we can fix it.",
  action: CONTACT_SUPPORT,
} as const;

export interface DriverCampaignJourney {
  canStart: boolean;
  hasCurrentTrip: boolean;
  steps: DriverJourneyStep[];
}

function profileStep(source: DriverJourneyFacts["profile"]): DriverJourneyStep {
  const id = "application";
  if (source.state === "unavailable")
    return {
      id,
      state: "degraded",
      title: "We couldn't check your account",
      detail: "You can't start a trip until we can.",
      action: TRY_AGAIN,
    };
  if (source.state === "absent" || source.value === "pending")
    return {
      id,
      state: "current",
      title: "Your application is being checked",
      detail: "We'll email you when it's done.",
    };
  if (source.value === "active") return { id, state: "complete" };
  return {
    id,
    state: "blocked",
    title: source.value === "rejected" ? "Your application wasn't accepted" : "Account suspended",
    detail: "You can't take jobs or start trips.",
    action: CONTACT_SUPPORT,
  };
}

/** What to do about each reason that waits on the driver; the others wait on someone else. */
const PERSON_BLOCK_NEXT: Record<PersonBlock, { detail: string; action?: DriverAction }> = {
  fleet_not_active: { detail: "You can't take jobs or start trips. Ask them about it." },
  documents_in_review: { detail: "You can't take jobs until they're approved." },
  documents_not_approved: { detail: "You can't take jobs until they are." },
  bank_details_missing: {
    detail: "You can't take jobs until we've checked them.",
    action: { label: "Send bank details", href: RENEWALS },
  },
  licence_expired: {
    detail: "You can't take jobs or start trips until you renew it.",
    action: { label: "Send new licence", href: RENEWALS },
  },
  documents_expired: {
    detail: "You can't take jobs or start trips until you renew it.",
    action: { label: "Send new documents", href: RENEWALS },
  },
  documents_rejected: {
    detail: "You can't take jobs or start trips until you send new ones.",
    action: { label: "Send new documents", href: RENEWALS },
  },
};

function personPayeeStep(source: DriverJourneyFacts["personPayee"]): DriverJourneyStep {
  const id = "person_payee";
  if (source.state === "unavailable")
    return {
      id,
      state: "degraded",
      title: "We couldn't check your documents",
      detail: "You can't start a trip until we can.",
      action: TRY_AGAIN,
    };
  if (source.state === "absent")
    return {
      id,
      state: "pending",
      title: "We need your details",
      detail: "Send them with the link in your application email.",
    };
  if (source.value === null) return { id, state: "complete" };
  return {
    id,
    state:
      source.value === "documents_in_review"
        ? "current"
        : source.value === "documents_not_approved"
          ? "pending"
          : "blocked",
    title: DRIVER_WORK_BLOCK_WORDS[source.value],
    ...PERSON_BLOCK_NEXT[source.value],
  };
}

function vehicleStep(source: DriverJourneyFacts["vehicle"]): DriverJourneyStep {
  const id = "vehicle";
  if (source.state === "unavailable")
    return {
      id,
      state: "degraded",
      title: "We couldn't check your car",
      detail: "You can't start a trip until we can.",
      action: TRY_AGAIN,
    };
  const { plateNumber, block } =
    source.state === "absent" ? { block: "no_approved_car" as const } : source.value;
  if (block === null) return { id, state: "complete" };
  if (block === "car_in_review")
    return {
      id,
      state: "current",
      title: plateNumber ? `${plateNumber} is being checked` : DRIVER_WORK_BLOCK_WORDS[block],
      detail: "You can't take jobs until it's approved.",
    };
  if (block === "no_approved_car")
    return {
      id,
      state: "blocked",
      title: plateNumber ? `${plateNumber} is not approved` : DRIVER_WORK_BLOCK_WORDS[block],
      detail: "You can't take jobs or start trips without an approved car.",
      action: CONTACT_SUPPORT,
    };
  return {
    id,
    state: "blocked",
    title: !plateNumber
      ? DRIVER_WORK_BLOCK_WORDS[block]
      : block === "car_approval_expired"
        ? `The approval for ${plateNumber} has expired`
        : `The documents for ${plateNumber} were not accepted`,
    detail: "You can't take jobs or start trips until you send new documents.",
    action: { label: "Send car documents", href: RENEWALS },
  };
}

/** Offers waiting for an answer: Home's step without a job, and its last line beside one. */
export function offerWaiting(offered: number): { title: string; action: DriverAction } {
  return {
    title: offered === 1 ? "You have a job offer" : `You have ${offered} job offers`,
    action: { label: offered === 1 ? "See offer" : "See offers", href: "/driver/assignments" },
  };
}

function offerStep(source: DriverJourneyFacts["offers"]): DriverJourneyStep {
  const id = "offer";
  if (source.state === "unavailable")
    return {
      id,
      state: "degraded",
      title: "We couldn't check your jobs",
      detail: "You can't start a trip until we can.",
      action: TRY_AGAIN,
    };
  const { active, accepted, offered } =
    source.state === "absent" ? { active: 0, accepted: 0, offered: 0 } : source.value;
  if (active > 1) return { id, ...JOB_PROBLEM };
  if (active === 1 || accepted > 0) return { id, state: "complete" };
  if (offered > 0)
    return {
      id,
      state: "current",
      detail: "Answer before it expires.",
      ...offerWaiting(offered),
    };
  return {
    id,
    state: "pending",
    title: NO_JOB,
    detail: "You're all set. We'll message you when a job is ready.",
  };
}

function activationStep({
  activation,
  offers,
  tripsPaused,
}: DriverJourneyFacts): DriverJourneyStep {
  const id = "activation";
  if (activation.state === "unavailable")
    return {
      id,
      state: "degraded",
      title: "We couldn't check your job",
      detail: "You can't start a trip until we can.",
      action: TRY_AGAIN,
    };
  if (activation.state === "absent" || activation.value === null) {
    if (offers.state === "available" && offers.value.active > 0) return { id, ...JOB_PROBLEM };
    const accepted = offers.state === "available" && offers.value.accepted > 0;
    return {
      id,
      state: accepted ? "current" : "pending",
      title: accepted ? "Your job hasn't started yet" : "No job running",
      detail: "It starts once your installation photos are approved.",
      action: { label: "See job", href: "/driver/assignments" },
    };
  }
  if (offers.state !== "available" || offers.value.active !== 1) return { id, ...JOB_PROBLEM };
  if (tripsPaused) return { id, state: "pending", title: TRIPS_PAUSED, detail: "" };
  return { id, state: "complete" };
}

export function projectDriverCampaignJourney(facts: DriverJourneyFacts): DriverCampaignJourney {
  const unread = facts.trip.state === "unavailable";
  const hasCurrentTrip = facts.trip.state === "available" && facts.trip.value !== null;
  const steps: DriverJourneyStep[] = [
    profileStep(facts.profile),
    personPayeeStep(facts.personPayee),
    vehicleStep(facts.vehicle),
    offerStep(facts.offers),
    activationStep(facts),
    // A trip may be running that we can't see, so none can start.
    unread
      ? {
          id: "tracking",
          state: "degraded",
          title: "We couldn't check whether a trip is running",
          detail: "You can't start a trip until we can.",
          action: TRY_AGAIN,
        }
      : { id: "tracking", state: "complete" },
  ];
  return {
    canStart: !hasCurrentTrip && steps.every((step) => step.state === "complete"),
    hasCurrentTrip,
    steps,
  };
}

/** What stands between the driver and a trip: what couldn't be read first, then in order. */
export function nextStep({ steps }: DriverCampaignJourney): DriverOpenStep | undefined {
  const open = steps.filter((step) => step.state !== "complete");
  return open.find((step) => step.state === "degraded") ?? open[0];
}
