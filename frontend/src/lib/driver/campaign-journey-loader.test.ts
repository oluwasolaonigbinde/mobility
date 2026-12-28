import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { ApiClient } from "@/lib/api/client-type";
import { nextStep } from "./campaign-journey";
import { loadCampaignJourney } from "./campaign-journey-loader";

// The loader takes whichever typed client its caller built: the website's
// per-request client or the driver app's. These tests call it the app's way.

const ASSIGNMENT_ID = "22222222-2222-4222-8222-222222222222";
const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const COUNTS = {
  offered: 0,
  accepted: 0,
  active: 0,
  declined: 0,
  expired: 0,
  cancelled: 0,
  finished: 0,
};
type Reply = unknown | (() => unknown);

function client(replies: Record<string, Reply>) {
  const get = vi.fn(
    async (path: string, options?: { params?: { path?: { vehicle_id?: string } } }) => {
      const vehicleId = options?.params?.path?.vehicle_id;
      const key = vehicleId ? path.replace("{vehicle_id}", vehicleId) : path;
      if (!(key in replies)) throw new Error(`Unexpected path ${key}`);
      const reply = replies[key];
      return { data: typeof reply === "function" ? (reply as () => unknown)() : reply };
    },
  );
  return { api: { GET: get } as unknown as ApiClient, get };
}

const notFound = () => {
  throw new ApiError(404, { code: "NOT_FOUND", message: "none" });
};
const unavailable = () => {
  throw new ApiError(503, { code: "UNAVAILABLE", message: "down" });
};
const noJob = { assignment: null, counts: COUNTS, photo_status: "unavailable" };
const base = {
  "/api/v1/driver/profile": {
    onboarding_status: "active",
    usual_areas: ["wuse_ii"],
    work_blocks: [] as string[],
  },
  "/api/v1/driver/current-job": noJob,
  "/api/v1/driver/trips/current": { trip: null },
};
const vehicleStep = (result: Awaited<ReturnType<typeof loadCampaignJourney>>) =>
  result.journey.steps.find((step) => step.id === "vehicle")?.state;

describe("loadCampaignJourney with no current job", () => {
  it("says when it is the driver's fleet that keeps them from work", async () => {
    const profile = { ...base["/api/v1/driver/profile"], work_blocks: ["fleet_not_active"] };
    const { api } = client({ ...base, "/api/v1/driver/profile": profile });
    expect(nextStep((await loadCampaignJourney(api)).journey)).toMatchObject({
      title: "Your fleet isn't active right now",
      detail: "You can't take jobs or start trips. Ask them about it.",
    });
  });

  it("takes readiness from the driver's work blocks alone", async () => {
    const { api, get } = client(base);

    const result = await loadCampaignJourney(api);

    expect(vehicleStep(result)).toBe("complete");
    expect(result).toMatchObject({
      activationAssignment: null,
      trackerAssignment: null,
      visualAssignment: null,
      currentTrip: null,
      photoStatus: "unavailable",
      needsUsualAreas: false,
    });
    expect(get.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/v1/driver/current-job",
      "/api/v1/driver/profile",
      "/api/v1/driver/trips/current",
    ]);
  });

  it.each([
    [["car_approval_expired"], "blocked", "Your car's approval has expired"],
    [["car_in_review"], "current", "Your car is being checked"],
    [["licence_expired", "no_approved_car"], "blocked", "You have no approved car"],
  ])("names the car reason for %j", async (blocks, state, title) => {
    const { api } = client({
      ...base,
      "/api/v1/driver/profile": { ...base["/api/v1/driver/profile"], work_blocks: blocks },
    });

    const result = await loadCampaignJourney(api);
    const step = result.journey.steps.find((step) => step.id === "vehicle");

    expect(step).toMatchObject({ state, title });
    expect(result.journey.canStart).toBe(false);
  });

  it("never invents readiness from an unreadable profile", async () => {
    const { api } = client({ ...base, "/api/v1/driver/profile": unavailable });

    const result = await loadCampaignJourney(api);

    expect(vehicleStep(result)).toBe("degraded");
    expect(result.journey.canStart).toBe(false);
  });
});

describe("loadCampaignJourney with a current job", () => {
  const job = (assignment: Record<string, unknown>) => ({
    ...base,
    "/api/v1/driver/current-job": {
      counts: { ...COUNTS, active: 1 },
      photo_status: "installation_required",
      assignment: { id: ASSIGNMENT_ID, vehicle_id: "car", offer_terms: null, ...assignment },
    },
  });

  it("names a job whose campaign and car details are missing", async () => {
    const { api } = client({
      ...job({}),
      "/api/v1/driver/profile": {
        onboarding_status: "active",
        usual_areas: [],
        work_blocks: [],
      },
      "/api/v1/driver/vehicles/car": {
        status: "inactive",
        plate_number: "ABC-123",
        work_ready: false,
        work_block: "car_in_review",
      },
      "/api/v1/driver/trips/current": { trip: { id: TRIP_ID, started_at: "2026-11-27T09:00:00Z" } },
    });

    const result = await loadCampaignJourney(api);

    expect(result.activationAssignment).toEqual({
      id: ASSIGNMENT_ID,
      campaignName: "Campaign",
      plateNumber: "Assigned vehicle",
      vehicleId: "car",
    });
    expect(result.currentTrip).toEqual({ id: TRIP_ID, startedAt: "2026-11-27T09:00:00Z" });
    expect(result.photoStatus).toBe("installation_required");
    expect(result.needsUsualAreas).toBe(true);
    expect(result.visualAssignment?.id).toBe(ASSIGNMENT_ID);
    expect(result.extension).toBeNull();
    // A car the server does not call ready cannot start a trip.
    expect(result.trackerAssignment).toBeNull();
    expect(vehicleStep(result)).not.toBe("complete");
  });

  it("carries only the words and the stop of a job that was carried on", async () => {
    const { api } = client(
      job({
        status: "active",
        campaign: { name: "Abuja Pilot", end_at: "2027-02-28T17:00:00Z" },
        ends_at: "2027-02-28T17:00:00Z",
        stopped: false,
        stop_option: { stops_at: "2027-01-31T17:00:00Z", until: "2027-01-15T08:00:00Z" },
      }),
    );
    const { extension } = await loadCampaignJourney(api);
    expect(Object.keys(extension!)).toEqual(["jobId", "message", "stop"]);
    expect(extension).toMatchObject({
      jobId: ASSIGNMENT_ID,
      stop: { label: "Stop on 31 January, 18:00" },
    });
  });

  it.each(["car_rejected", "car_approval_expired", "no_approved_car"])(
    "holds the job's car back for %s even while another car is current",
    async (block) => {
      const { api } = client({
        ...job({ campaign: { name: "Abuja Pilot" }, vehicle: { plate_number: "ABC-123" } }),
        "/api/v1/driver/vehicles/car": {
          status: "active",
          plate_number: "ABC-123",
          work_ready: false,
          work_block: block,
        },
      });

      const result = await loadCampaignJourney(api);

      expect(vehicleStep(result)).not.toBe("complete");
      expect(result.journey.canStart).toBe(false);
    },
  );

  it("treats a missing job car as not ready and an unreadable trip as unknown", async () => {
    const { api } = client({
      ...job({ campaign: { name: "Abuja Pilot" }, vehicle: { plate_number: "ABC-123" } }),
      "/api/v1/driver/profile": unavailable,
      "/api/v1/driver/vehicles/car": notFound,
      "/api/v1/driver/trips/current": unavailable,
    });

    const result = await loadCampaignJourney(api);

    expect(result.currentTrip).toBeNull();
    expect(result.needsUsualAreas).toBeNull();
    expect(nextStep(result.journey)?.state).toBe("degraded");
    expect(result.trackerAssignment).toBeNull();
  });

  it("lets a sign-in failure reach the caller instead of showing a degraded page", async () => {
    const { api } = client({
      ...job({}),
      "/api/v1/driver/vehicles/car": () => {
        throw new ApiError(401, { code: "SESSION_REVOKED", message: "revoked" });
      },
    });

    await expect(loadCampaignJourney(api)).rejects.toMatchObject({ status: 401 });
  });
});
