import type { components } from "@/lib/api/schema";
import type { ApiClient } from "@/lib/api/client-type";
import { ApiError } from "@/lib/api/errors";
import { readDriverCurrentJob } from "@/lib/api/navigation";
import { jobExtension, jobVisual, type JobExtensionView } from "./assignments";
import { fleetNote } from "./profile-views";
import { driverJobConflictMessage } from "./driver-read";
import {
  isCarBlock,
  isPersonBlock,
  projectDriverCampaignJourney,
  type CarReadiness,
  type DriverCampaignJourney,
  type DriverJourneyFacts,
  type DriverTrackerAssignment,
  type DriverTrackerTrip,
  type JourneyRead,
  type OfferAuthority,
} from "./campaign-journey";

type AssignmentStatus = components["schemas"]["DriverCampaignAssignmentRead"]["status"];
type CurrentJob = components["schemas"]["DriverCurrentJob"];

export interface LoadedDriverCampaignJourney {
  journey: DriverCampaignJourney;
  photoStatus: "ready" | "installation_required" | "unavailable";
  /** No new trip can start on the running job for now. */
  tripsPaused: boolean;
  activationAssignment: DriverTrackerAssignment | null;
  currentTrip: DriverTrackerTrip | null;
  trackerAssignment: DriverTrackerAssignment | null;
  /** Optional presentation context from the same authoritative current-job read. */
  visualAssignment: ReturnType<typeof jobVisual> | null;
  /** What the running job says once it was carried on to a later date. */
  extension: JobExtensionView | null;
  needsUsualAreas: boolean | null;
  /** Why no job or trip can start, when it is the driver's fleet (D235). */
  fleetNote: string | null;
  currentJobError?: string;
}

async function read<T>(
  operation: Promise<{ data?: T }>,
  options: { notFoundIsAbsent?: boolean } = {},
): Promise<JourneyRead<T> & { message?: string }> {
  try {
    const { data } = await operation;
    return data === undefined ? { state: "unavailable" } : { state: "available", value: data };
  } catch (error) {
    if (error instanceof ApiError && [401, 403].includes(error.status)) throw error;
    if (error instanceof ApiError && error.status === 404 && options.notFoundIsAbsent)
      return { state: "absent" };
    const message = driverJobConflictMessage(error);
    if (message) return { state: "unavailable", message };
    return { state: "unavailable" };
  }
}

function assignmentSummary(
  source: JourneyRead<CurrentJob>,
): JourneyRead<DriverTrackerAssignment | null> {
  if (source.state !== "available") return source;
  const assignment = source.value.assignment;
  if (!assignment) return { state: "available", value: null };
  return {
    state: "available",
    value: {
      id: assignment.id,
      campaignName: assignment.campaign?.name ?? "Campaign",
      plateNumber: assignment.vehicle?.plate_number ?? "Assigned vehicle",
      vehicleId: assignment.vehicle_id,
    },
  };
}

function tripSummary(
  source: JourneyRead<components["schemas"]["CurrentTripResponse"]>,
): JourneyRead<DriverTrackerTrip | null> {
  if (source.state === "unavailable") return source;
  if (source.state === "absent") return { state: "available", value: null };
  return {
    state: "available",
    value: source.value.trip
      ? { id: source.value.trip.id, startedAt: source.value.trip.started_at }
      : null,
  };
}

/** The job's car, from its own read: the server decides whether it can work (D221). */
async function jobCarReadiness(
  api: ApiClient,
  vehicleId: string,
): Promise<JourneyRead<CarReadiness>> {
  const vehicle = await read(
    api.GET("/api/v1/driver/vehicles/{vehicle_id}", {
      params: { path: { vehicle_id: vehicleId } },
    }),
    { notFoundIsAbsent: true },
  );
  if (vehicle.state !== "available") return vehicle;
  return {
    state: "available",
    value: {
      plateNumber: vehicle.value.plate_number,
      block: vehicle.value.work_ready ? null : (vehicle.value.work_block ?? "no_approved_car"),
    },
  };
}

/** What Home and Track show, from one set of reads. No framework imports. */
export async function loadCampaignJourney(api: ApiClient): Promise<LoadedDriverCampaignJourney> {
  const assignmentStatuses: AssignmentStatus[] = [
    "offered",
    "accepted",
    "active",
    "declined",
    "expired",
    "cancelled",
    "finished",
  ];
  const [profile, activeAssignment, currentTrip] = await Promise.all([
    read(api.GET("/api/v1/driver/profile"), { notFoundIsAbsent: true }),
    read(readDriverCurrentJob(api)),
    read(api.GET("/api/v1/driver/trips/current"), { notFoundIsAbsent: true }),
  ] as const);

  const activation = assignmentSummary(activeAssignment);
  const trip = tripSummary(currentTrip);
  const counts = activeAssignment.state === "available" ? activeAssignment.value.counts : null;
  const offers: JourneyRead<OfferAuthority> =
    !counts ||
    assignmentStatuses.some(
      (status) => !Number.isSafeInteger(counts[status]) || counts[status]! < 0,
    )
      ? { state: "unavailable" }
      : {
          state: "available",
          value: Object.fromEntries(
            assignmentStatuses.map((status) => [status, counts[status]]),
          ) as unknown as OfferAuthority,
        };
  // Readiness comes from the server's one rule (D221): the driver's work blocks, or the job
  // car's own read while a job runs. Stored review statuses never decide it.
  const blocks = profile.state === "available" ? profile.value.work_blocks : [];
  const vehicle: JourneyRead<CarReadiness> =
    activation.state === "available" && activation.value
      ? await jobCarReadiness(api, activation.value.vehicleId)
      : profile.state === "available"
        ? { state: "available", value: { block: blocks.find(isCarBlock) ?? null } }
        : profile;

  const tripsPaused = activeAssignment.state === "available" && activeAssignment.value.trips_paused;

  const facts: DriverJourneyFacts = {
    profile:
      profile.state === "available"
        ? { state: "available", value: profile.value.onboarding_status }
        : profile,
    personPayee:
      profile.state === "available"
        ? { state: "available", value: blocks.find(isPersonBlock) ?? null }
        : profile,
    vehicle,
    offers,
    activation,
    tripsPaused,
    trip,
  };
  const journey = projectDriverCampaignJourney(facts);
  const activationAssignment = activation.state === "available" ? activation.value : null;
  const currentTripSummary = trip.state === "available" ? trip.value : null;
  // During a trip canStart is false only because a trip is running. With every other step
  // still complete, keep the assignment so ending the trip offers Start straight away
  // instead of "can't start yet" until a later refresh. The server still checks Start.
  const startsNextTrip =
    journey.canStart ||
    (journey.hasCurrentTrip &&
      journey.steps.every((step) => step.id === "tracking" || step.state === "complete"));

  return {
    journey,
    currentJobError: activeAssignment.message,
    photoStatus:
      activeAssignment.state === "available" ? activeAssignment.value.photo_status : "unavailable",
    tripsPaused,
    activationAssignment,
    currentTrip: currentTripSummary,
    trackerAssignment: startsNextTrip ? activationAssignment : null,
    visualAssignment:
      activeAssignment.state === "available" && activeAssignment.value.assignment
        ? jobVisual(activeAssignment.value.assignment)
        : null,
    extension:
      activeAssignment.state === "available" && activeAssignment.value.assignment
        ? jobExtension(activeAssignment.value.assignment)
        : null,
    fleetNote: fleetNote(blocks),
    needsUsualAreas: profile.state === "available" ? !profile.value.usual_areas.length : null,
  };
}
