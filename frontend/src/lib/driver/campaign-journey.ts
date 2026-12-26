import { DRIVER_WORK_BLOCK_WORDS, type DriverWorkBlock } from "./profile-views";

/** All a driver is told while no new trip can start: never why. */
export const TRIPS_PAUSED =
  "New trips are paused for now. This page will show when you can drive again.";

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

export interface DriverJourneyStep {
  id: "application" | "person_payee" | "vehicle" | "offer" | "activation" | "tracking";
  label: string;
  state: JourneyStepState;
  title: string;
  detail: string;
  href: string;
}

export interface DriverCampaignJourney {
  standing: "READY" | "TRACKING" | "PENDING" | "BLOCKED" | "DEGRADED";
  summary: string;
  canStart: boolean;
  hasCurrentTrip: boolean;
  steps: DriverJourneyStep[];
}

function profileStep(source: DriverJourneyFacts["profile"]): DriverJourneyStep {
  const base = {
    id: "application" as const,
    label: "Application & account",
    href: "/driver/profile",
  };
  if (source.state === "unavailable")
    return {
      ...base,
      state: "degraded",
      title: "Account status unavailable",
      detail: "Cardvert couldn't check your driver account right now.",
    };
  if (source.state === "absent")
    return {
      ...base,
      state: "pending",
      title: "Application received",
      detail: "We'll email you when it has been checked.",
    };
  if (source.value === "active")
    return {
      ...base,
      state: "complete",
      title: "Account active",
      detail: "Your driver account is set up.",
    };
  if (source.value === "pending")
    return {
      ...base,
      state: "current",
      title: "Application under review",
      detail: "Terrax Media hasn't approved your driver profile yet.",
    };
  return {
    ...base,
    state: "blocked",
    title: source.value === "rejected" ? "Application rejected" : "Account suspended",
    detail: "You can't take campaign work or record trips right now.",
  };
}

const PERSON_BLOCK_NEXT: Partial<Record<PersonBlock, string>> = {
  fleet_not_active: "You can't take jobs or start trips. Ask them about it.",
  bank_details_missing: "You can't take jobs until we've checked them. Send them in Profile.",
};

function personPayeeStep(source: DriverJourneyFacts["personPayee"]): DriverJourneyStep {
  const base = {
    id: "person_payee" as const,
    label: "Your details",
    href: "/driver/profile",
  };
  if (source.state === "unavailable")
    return {
      ...base,
      state: "degraded",
      title: "Review status unavailable",
      detail: "Cardvert couldn't check your details right now.",
    };
  if (source.state === "absent")
    return {
      ...base,
      state: "pending",
      title: "Details not sent yet",
      detail: "Use the link in your application email to send them.",
    };
  if (source.value === null)
    return {
      ...base,
      state: "complete",
      title: "Your details are approved",
      detail: "Nothing more to do here.",
    };
  const title = DRIVER_WORK_BLOCK_WORDS[source.value];
  if (source.value === "documents_in_review" || source.value === "documents_not_approved")
    return {
      ...base,
      state: source.value === "documents_in_review" ? "current" : "pending",
      title,
      detail: "You can't take campaign work until they're approved.",
    };
  return {
    ...base,
    state: "blocked",
    title,
    detail: PERSON_BLOCK_NEXT[source.value] ?? "Renew in Profile.",
  };
}

function vehicleStep(source: DriverJourneyFacts["vehicle"]): DriverJourneyStep {
  const base = { id: "vehicle" as const, label: "Car approval", href: "/driver/profile" };
  if (source.state === "unavailable")
    return {
      ...base,
      state: "degraded",
      title: "Car status unavailable",
      detail: "Cardvert couldn't check your car's approval right now.",
    };
  if (source.state === "absent")
    return {
      ...base,
      state: "pending",
      title: "Car not approved yet",
      detail: "You need an approved car with current documents.",
    };

  const { plateNumber, block } = source.value;
  if (block === null)
    return {
      ...base,
      state: "complete",
      title: plateNumber ? `${plateNumber} approved` : "Car approved",
      detail: plateNumber
        ? "The car for this campaign is approved."
        : "You have a car ready for campaign work.",
    };
  if (block === "car_in_review")
    return {
      ...base,
      state: "current",
      title: plateNumber ? `${plateNumber} is being checked` : DRIVER_WORK_BLOCK_WORDS[block],
      detail: "You can't take campaign work until it's approved.",
    };
  if (plateNumber && block === "no_approved_car")
    return {
      ...base,
      state: "blocked",
      title: `${plateNumber} is not approved`,
      detail: "This car can't be used for campaign work until it's approved again.",
    };
  return {
    ...base,
    state: "blocked",
    title: plateNumber
      ? block === "car_approval_expired"
        ? `${plateNumber} approval expired`
        : `${plateNumber} documents not accepted`
      : DRIVER_WORK_BLOCK_WORDS[block],
    detail: "Renew in Profile.",
  };
}

function offerDetail(offers: OfferAuthority): string {
  const parts = [
    offers.offered ? `${offers.offered} new offer${offers.offered === 1 ? "" : "s"} to review` : "",
    offers.accepted ? `${offers.accepted} accepted, waiting to start` : "",
    offers.expired ? `${offers.expired} expired` : "",
    offers.declined ? `${offers.declined} declined` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No offers right now.";
}

function offerStep(source: DriverJourneyFacts["offers"]): DriverJourneyStep {
  const base = { id: "offer" as const, label: "Campaign offer", href: "/driver/assignments" };
  if (source.state === "unavailable")
    return {
      ...base,
      state: "degraded",
      title: "Offer status unavailable",
      detail: "Cardvert couldn't check your offers right now.",
    };
  if (source.state === "absent")
    return {
      ...base,
      state: "pending",
      title: "No campaign offers",
      detail: "You don't have any offers yet.",
    };
  if (source.value.active > 1)
    return {
      ...base,
      state: "degraded",
      title: "Job needs attention",
      detail: "There's a problem with your job. Please contact support.",
    };
  if (source.value.active === 1)
    return {
      ...base,
      state: "complete",
      title: "Offer accepted",
      detail: source.value.offered
        ? `Your accepted job is running · ${offerDetail(source.value)}`
        : "Your accepted job is running.",
    };
  if (source.value.accepted > 0)
    return {
      ...base,
      state: "complete",
      title: "Offer accepted",
      detail: offerDetail(source.value),
    };
  if (source.value.offered > 0)
    return {
      ...base,
      state: "current",
      title: "Offer waiting for your decision",
      detail: offerDetail(source.value),
    };
  return {
    ...base,
    state: "pending",
    title:
      source.value.expired > 0 ? "No current offer — previous offer expired" : "No current offer",
    detail: offerDetail(source.value),
  };
}

function activationStep({
  activation,
  offers,
  tripsPaused,
}: DriverJourneyFacts): DriverJourneyStep {
  const base = {
    id: "activation" as const,
    label: "Campaign start",
    href: "/driver/assignments",
  };
  if (activation.state === "unavailable")
    return {
      ...base,
      state: "degraded",
      title: "Campaign start status unavailable",
      detail: "A new trip can't start until this is checked.",
    };
  if (activation.state === "absent" || activation.value === null) {
    const accepted = offers.state === "available" ? offers.value.accepted : 0;
    if (offers.state === "available" && offers.value.active > 0)
      return {
        ...base,
        state: "degraded",
        title: "Job needs attention",
        detail: "There's a problem with your job. Please contact support.",
      };
    return {
      ...base,
      state: accepted > 0 ? "current" : "pending",
      title: accepted > 0 ? "Waiting for your job to start" : "Not started",
      detail: "Your job starts once your installation photos are approved.",
    };
  }
  if (offers.state !== "available" || offers.value.active !== 1)
    return {
      ...base,
      state: "degraded",
      title: "Job needs attention",
      detail: "There's a problem with your job. Please contact support.",
    };
  const running = `${activation.value.campaignName} is running on ${activation.value.plateNumber}.`;
  if (tripsPaused) return { ...base, state: "pending", title: TRIPS_PAUSED, detail: running };
  return {
    ...base,
    state: "complete",
    title: "Job started",
    detail: running,
  };
}

export function projectDriverCampaignJourney(facts: DriverJourneyFacts): DriverCampaignJourney {
  const steps = [
    profileStep(facts.profile),
    personPayeeStep(facts.personPayee),
    vehicleStep(facts.vehicle),
    offerStep(facts.offers),
    activationStep(facts),
  ];
  const hasCurrentTrip = facts.trip.state === "available" && facts.trip.value !== null;
  const prerequisitesComplete = steps.every((step) => step.state === "complete");
  const canStart =
    facts.trip.state === "available" && facts.trip.value === null && prerequisitesComplete;
  const tracking: DriverJourneyStep =
    facts.trip.state === "unavailable"
      ? {
          id: "tracking",
          label: "Ready to drive",
          state: "degraded",
          title: "Trip status unavailable",
          detail: "Cardvert can't tell whether a trip is already running, so Start is paused.",
          href: "/driver/track",
        }
      : hasCurrentTrip
        ? {
            id: "tracking",
            label: "Ready to drive",
            state: "current",
            title: "Trip in progress",
            detail: "Open Track to keep recording or to end the trip.",
            href: "/driver/track",
          }
        : canStart
          ? {
              id: "tracking",
              label: "Ready to drive",
              state: "current",
              title: "Set up to drive",
              detail: "Your car is ready. Press Start trip when you are ready to drive.",
              href: "/driver/track",
            }
          : {
              id: "tracking",
              label: "Ready to drive",
              state: "pending",
              title: "Not ready yet",
              detail: "Finish the steps above before you can start a trip.",
              href: "/driver/track",
            };
  const allSteps = [...steps, tracking];

  if (hasCurrentTrip)
    return {
      standing: "TRACKING",
      summary: "A trip is in progress. Keep Cardvert open on screen while you drive.",
      canStart: false,
      hasCurrentTrip: true,
      steps: allSteps,
    };
  if (allSteps.some((step) => step.state === "degraded"))
    return {
      standing: "DEGRADED",
      summary: "We couldn't check your details, so trips are paused. Refresh to try again.",
      canStart: false,
      hasCurrentTrip: false,
      steps: allSteps,
    };
  if (allSteps.some((step) => step.state === "blocked"))
    return {
      standing: "BLOCKED",
      summary: "Something below needs attention before you can take campaign work.",
      canStart: false,
      hasCurrentTrip: false,
      steps: allSteps,
    };
  if (canStart)
    return {
      standing: "READY",
      summary: "Your setup is done. Press Start trip when you are ready to drive.",
      canStart: true,
      hasCurrentTrip: false,
      steps: allSteps,
    };
  return {
    standing: "PENDING",
    summary: "A few steps are still in progress before you can start trips.",
    canStart: false,
    hasCurrentTrip: false,
    steps: allSteps,
  };
}
