import { expect, it, vi } from "vitest";
import type { ApiClient } from "@/lib/api/client";
import { readTripContext } from "./reads";

const TRIP = "t1";
const analytics = {
  trip_session_id: TRIP,
  started_at: "2026-11-20T09:00:00Z",
  driver_profile_id: "d1",
  campaign_id: "c1",
  assignment_id: "j1",
};
const job = {
  id: "j1",
  driver_profile_id: "d1",
  campaign_id: "c1",
  driver_profile: { full_name: "Ada Obi" },
  campaign: { name: "Wuse Blitz" },
  vehicle: { plate_number: "KJA-1" },
};

function api(trip: unknown, assignment: unknown) {
  return {
    GET: vi.fn(async (path: string) =>
      path.endsWith("/analytics") ? { data: trip } : { data: assignment },
    ),
  } as unknown as ApiClient;
}

it("reads who drove the trip, for which campaign, in which car and when", async () => {
  const client = api(analytics, job);
  await expect(
    readTripContext(client, TRIP, { driver_profile_id: "d1", campaign_id: "c1" }),
  ).resolves.toMatchObject({
    name: "Ada Obi",
    campaign: "Wuse Blitz",
    plate: "KJA-1",
    date: "2026-11-20T09:00:00Z",
  });
  expect(client.GET).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments/{assignment_id}", {
    params: { path: { assignment_id: "j1" } },
  });
});

it.each([
  ["no trip", undefined],
  ["another trip", { ...analytics, trip_session_id: "t2" }],
  ["a trip that never started", { ...analytics, started_at: null }],
  ["another driver's trip", { ...analytics, driver_profile_id: "d2" }],
  ["another campaign's trip", { ...analytics, campaign_id: "c2" }],
  ["another job's trip", { ...analytics, assignment_id: "j2" }],
])("refuses %s rather than show the wrong record", async (_, trip) => {
  await expect(
    readTripContext(api(trip, job), TRIP, {
      driver_profile_id: "d1",
      campaign_id: "c1",
      assignment_id: "j1",
    }),
  ).rejects.toThrow("Invalid trip context");
});

it.each([
  ["no job", undefined],
  ["another job", { ...job, id: "j2" }],
  ["another driver's job", { ...job, driver_profile_id: "d2" }],
  ["another campaign's job", { ...job, campaign_id: "c2" }],
  ["a job without a driver name", { ...job, driver_profile: null }],
  ["a job without a campaign name", { ...job, campaign: null }],
  ["a job without a car", { ...job, vehicle: null }],
])("refuses %s as incomplete", async (_, assignment) => {
  await expect(readTripContext(api(analytics, assignment), TRIP)).rejects.toThrow(
    "Incomplete trip context",
  );
});
