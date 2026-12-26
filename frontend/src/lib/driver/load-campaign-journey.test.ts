import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "session-token") }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));

import { loadDriverCampaignJourney } from "./load-campaign-journey";

const ASSIGNMENT_ID = "22222222-2222-4222-8222-222222222222";
const VEHICLE_ID = "33333333-3333-4333-8333-333333333333";
const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const COUNTS = {
  offered: 0,
  accepted: 0,
  active: 1,
  declined: 0,
  expired: 0,
  cancelled: 0,
  finished: 0,
};

function installReadyResponses() {
  mocks.get.mockImplementation(async (path: string) => {
    if (path === "/api/v1/driver/profile") {
      return { data: { onboarding_status: "active", usual_areas: ["wuse_ii"], work_blocks: [] } };
    }
    if (path === "/api/v1/driver/current-job") {
      return {
        data: {
          counts: { ...COUNTS },
          photo_status: "ready",
          assignment: {
            id: ASSIGNMENT_ID,
            vehicle_id: VEHICLE_ID,
            campaign: { name: "Abuja Pilot" },
            vehicle: { plate_number: "ABC-123" },
            offer_terms: { sensitive: "must-not-cross" },
          },
        },
      };
    }
    if (path === "/api/v1/driver/trips/current") return { data: { trip: null } };
    if (path === "/api/v1/driver/vehicles/{vehicle_id}") {
      return {
        data: {
          id: VEHICLE_ID,
          status: "active",
          plate_number: "ABC-123",
          work_ready: true,
          work_block: null,
          metadata: { note: "must-not-cross" },
        },
      };
    }
    throw new Error(`Unexpected path ${path}`);
  });
}

describe("loadDriverCampaignJourney", () => {
  beforeEach(() => {
    mocks.get.mockReset();
    installReadyResponses();
  });

  it.each([null, { id: TRIP_ID }])(
    "explains two live jobs and preserves trip recovery: %j",
    async (trip) => {
      const ready = mocks.get.getMockImplementation();
      mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
        if (path === "/api/v1/driver/current-job")
          throw new ApiError(409, {
            code: "MULTIPLE_ACTIVE_ASSIGNMENTS",
            message: "Internal detail",
          });
        if (path === "/api/v1/driver/trips/current") return { data: { trip } };
        return ready?.(path, options);
      });
      const result = await loadDriverCampaignJourney();
      expect(result.currentJobError).toBe(
        "Two jobs are live on your account. Please contact support so we can fix it.",
      );
      expect(result.journey.canStart).toBe(false);
      expect(result.activationAssignment).toBeNull();
      expect(result.trackerAssignment).toBeNull();
      expect(result.currentTrip?.id ?? null).toBe(trip?.id ?? null);
    },
  );

  it("projects canonical responses to a narrow status-only ready journey", async () => {
    const result = await loadDriverCampaignJourney();

    expect(result.journey.standing).toBe("READY");
    expect(result.trackerAssignment).toEqual({
      id: ASSIGNMENT_ID,
      campaignName: "Abuja Pilot",
      plateNumber: "ABC-123",
      vehicleId: VEHICLE_ID,
    });
    expect(JSON.stringify(result)).not.toMatch(/offer_terms|must-not-cross/);
    // D221: readiness comes from the server's rule, never from stored review statuses.
    expect(
      mocks.get.mock.calls.filter(([path]) =>
        /kyc\/current|evidence-current|^\/api\/v1\/driver\/vehicles$/.test(String(path)),
      ),
    ).toEqual([]);
    expect(
      mocks.get.mock.calls.filter(([path]) => path === "/api/v1/driver/current-job"),
    ).toHaveLength(1);
    expect(
      mocks.get.mock.calls.some(([path]) =>
        String(path).startsWith("/api/v1/driver/campaign-assignments"),
      ),
    ).toBe(false);
  });

  it("offers no trip while the server says new trips are paused", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      const read = await ready?.(path, options);
      return path === "/api/v1/driver/current-job"
        ? { data: { ...read.data, trips_paused: true } }
        : read;
    });

    const result = await loadDriverCampaignJourney();
    expect(result.tripsPaused).toBe(true);
    expect(result.journey.canStart).toBe(false);
    expect(result.trackerAssignment).toBeNull();
    expect(result.activationAssignment?.campaignName).toBe("Abuja Pilot");
  });

  it.each([401, 403])(
    "does not downgrade an auth failure (%s) into a degraded journey",
    async (status) => {
      mocks.get.mockImplementation(async (path: string) => {
        if (path === "/api/v1/driver/profile")
          throw new ApiError(status, { code: "AUTH", message: "session rejected" });
        return { data: undefined };
      });

      await expect(loadDriverCampaignJourney()).rejects.toMatchObject({ status });
    },
  );

  it("accepts the ended-only current-job read shape without an offer error", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/current-job") {
        return {
          data: {
            assignment: null,
            photo_status: "unavailable",
            trips_paused: false,
            counts: {
              offered: 0,
              accepted: 0,
              active: 0,
              declined: 1,
              expired: 1,
              cancelled: 1,
              finished: 3,
            },
          } satisfies components["schemas"]["DriverCurrentJob"],
        };
      }
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();
    expect(result.journey.standing).toBe("PENDING");
    expect(result.journey.canStart).toBe(false);
    expect(result.trackerAssignment).toBeNull();
    expect(result.journey.steps.find((step) => step.id === "offer")?.state).toBe("pending");
    expect(result.journey.steps.find((step) => step.id === "activation")?.state).toBe("pending");
  });

  it.each([
    "/api/v1/driver/current-job",
    "/api/v1/driver/trips/current",
    "/api/v1/driver/vehicles/{vehicle_id}",
  ])("preserves auth handling when %s rejects the session", async (failedPath) => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === failedPath)
        throw new ApiError(403, { code: "FORBIDDEN", message: "session rejected" });
      return ready?.(path, options);
    });

    await expect(loadDriverCampaignJourney()).rejects.toMatchObject({ status: 403 });
  });

  it("uses accepted counts with no current activation without inventing an active job", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/current-job") {
        return {
          data: {
            assignment: null,
            counts: { ...COUNTS, active: 0, accepted: 1 },
            photo_status: "unavailable",
          },
        };
      }
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.standing).toBe("PENDING");
    expect(result.journey.steps.find((step) => step.id === "application")?.state).toBe("complete");
    expect(result.journey.steps.find((step) => step.id === "activation")?.title).toMatch(
      /waiting for your job to start/i,
    );
  });

  it("treats a missing job car as not ready", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/vehicles/{vehicle_id}")
        throw new ApiError(404, { code: "VEHICLE_NOT_FOUND", message: "none" });
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.canStart).toBe(false);
    expect(result.journey.steps.find((step) => step.id === "vehicle")?.state).toBe("pending");
  });

  it("holds back a job car whose approval ended before the expiry check ran", async () => {
    // Its status still reads active and its review still approved; the car read says why.
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/vehicles/{vehicle_id}") {
        return {
          data: {
            id: VEHICLE_ID,
            status: "active",
            plate_number: "ABC-123",
            work_ready: false,
            work_block: "car_approval_expired",
          },
        };
      }
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.standing).toBe("BLOCKED");
    expect(result.journey.canStart).toBe(false);
    expect(result.journey.steps.find((step) => step.id === "vehicle")?.title).toBe(
      "ABC-123 approval expired",
    );
  });

  it("starts a demo car the server calls ready, with no review record to read", async () => {
    // A demo car has no evidence record (evidence-current answers 404); it is never read.
    const result = await loadDriverCampaignJourney();

    expect(result.journey.canStart).toBe(true);
    expect(mocks.get.mock.calls.some(([path]) => String(path).endsWith("/evidence-current"))).toBe(
      false,
    );
  });

  it("can't start once the licence date passes overnight, and says so", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/profile")
        return {
          data: {
            onboarding_status: "active",
            usual_areas: ["wuse_ii"],
            work_blocks: ["licence_expired"],
          },
        };
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.canStart).toBe(false);
    expect(result.trackerAssignment).toBeNull();
    expect(result.journey.steps.find((step) => step.id === "application")?.state).toBe("complete");
    expect(result.journey.steps.find((step) => step.id === "person_payee")?.title).toBe(
      "Your licence has expired",
    );
  });

  it("degrades instead of inventing absence when the current job returns 404", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/profile")
        throw new ApiError(404, { code: "PROFILE_NOT_FOUND", message: "none" });
      if (path === "/api/v1/driver/current-job")
        throw new ApiError(404, { code: "ROUTE_NOT_FOUND", message: "unavailable" });
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.standing).toBe("DEGRADED");
    expect(result.journey.steps.find((step) => step.id === "offer")?.state).toBe("degraded");
    expect(result.trackerAssignment).toBeNull();
  });

  it("degrades and withholds Start when the job car can't be read", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/vehicles/{vehicle_id}") {
        throw new ApiError(503, { code: "STORAGE_UNAVAILABLE", message: "unavailable" });
      }
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.standing).toBe("DEGRADED");
    expect(result.trackerAssignment).toBeNull();
  });

  it("keeps the startable assignment while a trip is in progress (REQ-319)", async () => {
    // Ending the trip on Track must offer Start straight away, not "can't start yet"
    // until a later page refresh replaces this read.
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/trips/current") return { data: { trip: { id: TRIP_ID } } };
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.standing).toBe("TRACKING");
    expect(result.journey.canStart).toBe(false);
    expect(result.trackerAssignment).toEqual({
      id: ASSIGNMENT_ID,
      campaignName: "Abuja Pilot",
      plateNumber: "ABC-123",
      vehicleId: VEHICLE_ID,
    });
  });

  it("withholds the next Start during a trip when a prerequisite is no longer met", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/trips/current") return { data: { trip: { id: TRIP_ID } } };
      if (path === "/api/v1/driver/vehicles/{vehicle_id}") {
        const car = await ready?.(path, options);
        return { data: { ...car.data, work_ready: false, work_block: "car_approval_expired" } };
      }
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.standing).toBe("TRACKING");
    expect(result.trackerAssignment).toBeNull();
  });

  it("keeps the current trip identity manageable when activation is unavailable", async () => {
    const ready = mocks.get.getMockImplementation();
    mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
      if (path === "/api/v1/driver/current-job") {
        throw new ApiError(503, { code: "PROVIDER_UNAVAILABLE", message: "unavailable" });
      }
      if (path === "/api/v1/driver/trips/current") return { data: { trip: { id: TRIP_ID } } };
      return ready?.(path, options);
    });

    const result = await loadDriverCampaignJourney();

    expect(result.journey.standing).toBe("TRACKING");
    expect(result.currentTrip).toEqual({ id: TRIP_ID });
    expect(result.trackerAssignment).toBeNull();
  });

  it.each(["offered", "accepted", "active", "declined", "expired", "cancelled", "finished"])(
    "does not treat a missing %s count as zero",
    async (status) => {
      const ready = mocks.get.getMockImplementation();
      mocks.get.mockImplementation(async (path: string, options?: Record<string, unknown>) => {
        const result = await ready?.(path, options);
        if (path === "/api/v1/driver/current-job") delete result.data.counts[status];
        return result;
      });
      const result = await loadDriverCampaignJourney();
      expect(result.journey.canStart).toBe(false);
      expect(result.journey.steps.find((step) => step.id === "offer")?.state).toBe("degraded");
    },
  );
});
