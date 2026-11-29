import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { ApiClient } from "@/lib/api/client-type";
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
  "/api/v1/driver/profile": { onboarding_status: "active", service_city: " Abuja " },
  "/api/v1/driver/kyc/current": { status: "approved" },
  "/api/v1/driver/current-job": noJob,
  "/api/v1/driver/trips/current": { trip: null },
};
const vehicleStep = (result: Awaited<ReturnType<typeof loadCampaignJourney>>) =>
  result.journey.steps.find((step) => step.id === "vehicle")?.state;

describe("loadCampaignJourney with no current job", () => {
  it("weighs every car's current evidence, counting a car with none as waiting", async () => {
    const { api, get } = client({
      ...base,
      "/api/v1/driver/vehicles": {
        total: 5,
        items: [
          { id: "car-approved", status: "active" },
          { id: "car-pending", status: "inactive" },
          { id: "car-rejected", status: "active" },
          { id: "car-expired", status: "active" },
          { id: "car-none", status: "active" },
        ],
      },
      "/api/v1/driver/vehicles/car-approved/evidence-current": {
        status: "approved",
        snapshot_trusted: true,
      },
      "/api/v1/driver/vehicles/car-pending/evidence-current": { status: "pending_review" },
      "/api/v1/driver/vehicles/car-rejected/evidence-current": { status: "rejected" },
      "/api/v1/driver/vehicles/car-expired/evidence-current": { status: "expired" },
      "/api/v1/driver/vehicles/car-none/evidence-current": notFound,
    });

    const result = await loadCampaignJourney(api);

    expect(vehicleStep(result)).toBe("complete");
    expect(result).toMatchObject({
      activationAssignment: null,
      trackerAssignment: null,
      visualAssignment: null,
      currentTrip: null,
      photoStatus: "unavailable",
      needsServiceCity: false,
    });
    expect(get).toHaveBeenCalledWith("/api/v1/driver/vehicles", {
      params: { query: { limit: 100 } },
    });
    expect(get.mock.calls.filter(([path]) => path.endsWith("/evidence-current"))).toHaveLength(5);
  });

  it("does not call an approved car ready while its details are untrusted", async () => {
    const { api } = client({
      ...base,
      "/api/v1/driver/vehicles": { total: 1, items: [{ id: "car", status: "active" }] },
      "/api/v1/driver/vehicles/car/evidence-current": {
        status: "approved",
        snapshot_trusted: false,
      },
    });

    expect(vehicleStep(await loadCampaignJourney(api))).not.toBe("complete");
  });

  it.each([
    ["no cars", { total: 0, items: [] }, {}, "pending"],
    ["a partial car list", { total: 3, items: [{ id: "car", status: "active" }] }, {}, "degraded"],
    [
      "an unreadable evidence record",
      { total: 1, items: [{ id: "car", status: "active" }] },
      { "/api/v1/driver/vehicles/car/evidence-current": unavailable },
      "degraded",
    ],
  ])("never invents readiness from %s", async (_name, vehicles, extra, state) => {
    const { api } = client({ ...base, "/api/v1/driver/vehicles": vehicles, ...extra });

    const result = await loadCampaignJourney(api);

    expect(vehicleStep(result)).toBe(state);
    expect(result.journey.canStart).toBe(false);
  });
});

describe("loadCampaignJourney with a current job", () => {
  const job = (assignment: Record<string, unknown>) => ({
    ...base,
    "/api/v1/driver/vehicles": { total: 0, items: [] },
    "/api/v1/driver/current-job": {
      counts: { ...COUNTS, active: 1 },
      photo_status: "installation_required",
      assignment: { id: ASSIGNMENT_ID, vehicle_id: "car", offer_terms: null, ...assignment },
    },
  });

  it("names a job whose campaign and car details are missing", async () => {
    const { api } = client({
      ...job({}),
      "/api/v1/driver/profile": { onboarding_status: "active", service_city: "  " },
      "/api/v1/driver/vehicles/car": { status: "inactive", plate_number: "ABC-123" },
      "/api/v1/driver/vehicles/car/evidence-current": { status: "pending_review" },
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
    expect(result.needsServiceCity).toBe(true);
    expect(result.visualAssignment?.id).toBe(ASSIGNMENT_ID);
    // A car that is not active with unreviewed documents cannot start a trip.
    expect(result.trackerAssignment).toBeNull();
    expect(vehicleStep(result)).not.toBe("complete");
  });

  it.each(["rejected", "expired"])(
    "holds the job's car back when its documents are %s",
    async (status) => {
      const { api } = client({
        ...job({ campaign: { name: "Abuja Pilot" }, vehicle: { plate_number: "ABC-123" } }),
        "/api/v1/driver/vehicles/car": { status: "active", plate_number: "ABC-123" },
        "/api/v1/driver/vehicles/car/evidence-current": { status, snapshot_trusted: true },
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
      "/api/v1/driver/vehicles/car/evidence-current": {
        status: "approved",
        snapshot_trusted: true,
      },
      "/api/v1/driver/trips/current": unavailable,
    });

    const result = await loadCampaignJourney(api);

    expect(result.currentTrip).toBeNull();
    expect(result.needsServiceCity).toBeNull();
    expect(result.journey.standing).toBe("DEGRADED");
    expect(result.trackerAssignment).toBeNull();
  });

  it("lets a sign-in failure reach the caller instead of showing a degraded page", async () => {
    const { api } = client({
      ...job({}),
      "/api/v1/driver/kyc/current": () => {
        throw new ApiError(401, { code: "SESSION_REVOKED", message: "revoked" });
      },
      "/api/v1/driver/vehicles/car": { status: "active", plate_number: "ABC-123" },
      "/api/v1/driver/vehicles/car/evidence-current": {
        status: "approved",
        snapshot_trusted: true,
      },
    });

    await expect(loadCampaignJourney(api)).rejects.toMatchObject({ status: 401 });
  });
});
