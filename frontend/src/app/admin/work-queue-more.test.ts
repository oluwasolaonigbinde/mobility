import { beforeEach, expect, it, vi } from "vitest";
const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
import type { ApiClient } from "@/lib/api/client";
import { sources, trackingAlert } from "./work-queue";

const date = "2026-09-01T00:00:00Z";
const api = { GET: get } as unknown as ApiClient;
const listing = (items: unknown[]) =>
  get.mockResolvedValue({ data: { items, total: items.length } });
const rows = async (id: string) => {
  const read = await sources.find((source) => source.id === id)!.read(api, 25, 0);
  return Promise.all(read!.items.map((row) => row.describe()));
};

beforeEach(() => {
  get.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

it("caps a tracking count at 1,000+ and falls back to plain words without a count", () => {
  expect(trackingAlert({ detail: { check: "gps_rejections", count: 4200 } })?.name).toBe(
    "1,000+ location updates refused",
  );
  expect(trackingAlert({ detail: { check: "stale_trips", count: -1 } })?.name).toBe(
    "trips have not ended properly",
  );
  expect(trackingAlert({ detail: { check: "stale_trips" }, live_count: null })?.name).toBe(
    "trips have not ended properly",
  );
  expect(trackingAlert({ detail: { check: "stuck_payouts", count: 2 } })).toBeUndefined();
});

it("names another operations check by its label and detail", async () => {
  listing([
    {
      id: "a1",
      created_at: date,
      kind: "business_health",
      driver_name: null,
      batch_id: null,
      detail: { check: "email_unavailable" },
    },
  ]);
  expect(await rows("tracking_alerts")).toEqual([
    expect.objectContaining({
      reason: "Emails aren't connected yet.",
      href: "/admin/cars?tab=tracking",
    }),
  ]);
});

it("names a payment alert without a driver by what happened", async () => {
  listing([
    {
      id: "a1",
      created_at: date,
      kind: "business_health",
      driver_name: null,
      batch_id: null,
      detail: { check: "stuck_payouts" },
    },
  ]);
  const [row] = await rows("payment_alerts");
  expect(row?.reason).toBe("Check the pending payments.");
  expect(row?.name).not.toBe("");
});

it("says a payment run waits for approval and has failed payments", async () => {
  listing([
    {
      id: "r1",
      created_at: date,
      status: "reserved",
      approval_mode: "manual",
      approved_at: null,
      outcomes: { failed: 2 },
    },
    { id: "r2", created_at: date, status: "paid", approval_mode: "auto", outcomes: {} },
  ]);
  expect((await rows("batches")).map((row) => row.reason)).toEqual([
    "Waiting for approval · Has failed payments",
    "",
  ]);
});

it("links pay corrections, complaints and contact tasks to their records", async () => {
  listing([{ id: "k1", created_at: date, campaign_name: "Wuse Blitz" }]);
  expect(await rows("corrections")).toEqual([
    {
      name: "Wuse Blitz",
      reason: "Pay correction to approve",
      href: "/admin/money?tab=corrections&correction=k1",
    },
  ]);
  listing([{ id: "m1", last_message_at: date, party_name: "Ada Obi", category: "payment" }]);
  expect(await rows("complaints")).toEqual([
    expect.objectContaining({
      name: "Ada Obi",
      href: "/admin/support?tab=complaints&complaint=m1",
    }),
  ]);
  listing([{ id: "t1", created_at: date, driver_name: "Bayo Ade", driver_profile_id: "d9" }]);
  expect(await rows("contacts")).toEqual([
    {
      name: "Bayo Ade",
      reason: "Driver contact task",
      href: "/admin/support?tab=contact&driver_profile_id=d9&task=t1",
    },
  ]);
});

it("dates a change waiting for funding from its approval, or its request without one", async () => {
  listing([
    {
      id: "c1",
      campaign_id: "x1",
      campaign_name: "Wuse",
      created_at: date,
      reviewed_at: "2026-09-03T00:00:00Z",
    },
    { id: "c2", campaign_id: "x2", campaign_name: "Ikeja", created_at: date, reviewed_at: null },
  ]);
  const read = await sources.find((source) => source.id === "changes_funding")!.read(api, 25, 0);
  expect(read!.items.map((row) => [row.at, row.event])).toEqual([
    ["2026-09-03T00:00:00Z", "Approved"],
    [date, "Approved"],
  ]);
  expect((await read!.items[0]!.describe()).href).toBe("/admin/campaigns/x1?tab=money");
});

it("dates a job from acceptance, or its last change, before its photos are approved", async () => {
  const job = (id: string, over: Record<string, unknown>) => ({
    id,
    campaign_id: "x",
    driver_profile: { full_name: "Ada" },
    campaign: { name: "Wuse" },
    readiness: { ready: true },
    photos_approved_at: null,
    accepted_at: null,
    updated_at: date,
    ...over,
  });
  listing([job("j1", { accepted_at: "2026-09-02T00:00:00Z" }), job("j2", {})]);
  const read = await sources.find((source) => source.id === "jobs_to_start")!.read(api, 25, 0);
  expect(read!.items.map((row) => [row.at, row.event])).toEqual([
    ["2026-09-02T00:00:00Z", "Accepted"],
    [date, "Accepted"],
  ]);
});

it("treats a row with no date or a blank name as an unreadable list, never a quiet gap", async () => {
  listing([{ id: "k1", created_at: "not a date", campaign_name: "Wuse" }]);
  expect(
    await sources.find((source) => source.id === "corrections")!.read(api, 25, 0),
  ).toBeUndefined();
  listing([{ id: "k1", created_at: date, campaign_name: "  " }]);
  expect(
    await sources.find((source) => source.id === "corrections")!.read(api, 25, 0),
  ).toBeUndefined();
  listing([{ id: "e1", created_at: date, company: " ", contact_name: "Ada" }]);
  const enquiries = await sources.find((source) => source.id === "enquiries")!.read(api, 25, 0);
  await expect(enquiries!.items[0]!.describe()).rejects.toThrow("Incomplete queue context");
});
