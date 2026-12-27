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
      lines: ["Emails aren't connected yet. Tell the developer."],
      href: "/admin/tracking",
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
  expect(row).toEqual({
    name: "Automatic payouts",
    lines: ["Payments need checking"],
    href: "/admin/finance/payouts?tab=problems#other-problems",
  });
});

it("links pay corrections, complaints and contact tasks to their records", async () => {
  listing([{ id: "k1", created_at: date, driver_name: "Bayo Ade" }]);
  expect(await rows("corrections")).toEqual([
    {
      name: "Bayo Ade",
      lines: ["Correction to apply"],
      href: "/admin/finance/payouts?tab=corrections",
    },
  ]);
  listing([{ id: "m1", created_at: date, party_name: "Ada Obi", category: "payment" }]);
  expect(await rows("complaints")).toEqual([
    expect.objectContaining({
      name: "Ada Obi",
      href: "/admin/customer-service?open=m1",
    }),
  ]);
  listing([{ id: "t1", created_at: date, driver_name: "Bayo Ade", driver_profile_id: "d9" }]);
  expect(await rows("contacts")).toEqual([
    {
      name: "Bayo Ade",
      lines: ["Driver contact task"],
      href: "/admin/customer-service?type=contact",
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
      campaign_end_at: "2027-01-10T23:00:00Z",
      requested_liability_amount: "288000.00",
      driver_pay: {
        short_amount: "176000.00",
        limit_amount: "400000.00",
        limit_needed_amount: "576000.00",
      },
    },
    {
      id: "c2",
      campaign_id: "x2",
      campaign_name: "Ikeja",
      created_at: date,
      reviewed_at: null,
      out_of_date: true,
    },
    {
      id: "c3",
      campaign_id: "x3",
      campaign_name: "Yaba",
      created_at: date,
      campaign_end_at: "2027-01-10T23:00:00Z",
      driver_pay: { short_amount: "0.00" },
    },
  ]);
  const read = await sources.find((source) => source.id === "changes_funding")!.read(api, 25, 0);
  expect(read!.items.map((row) => [row.at, row.event])).toEqual([
    ["2026-09-03T00:00:00Z", "Approved"],
    [date, "Approved"],
    [date, "Approved"],
  ]);
  const { href, lines } = await read!.items[0]!.describe();
  expect(href).toBe("/admin/campaigns/x1?tab=money");
  expect(lines).toEqual([
    "Change waiting for funding",
    "Needs a driver pay limit of ₦576,000.00 in total, raise the driver pay limit before the campaign ends, Mon 11 Jan, 00:00",
  ]);
  expect((await read!.items[1]!.describe()).lines[1]).toBe("Can no longer be applied");
  expect((await read!.items[2]!.describe()).lines[1]).toBe(
    "Covered now, Operations applies it before the campaign ends, Mon 11 Jan, 00:00",
  );
  // No amounts: they would read as if they add up.
  expect(read!.items.every((row) => row.amount === undefined)).toBe(true);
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
  listing([{ id: "k1", created_at: "not a date", driver_name: "Bayo Ade" }]);
  expect(
    await sources.find((source) => source.id === "corrections")!.read(api, 25, 0),
  ).toBeUndefined();
  listing([{ id: "k1", created_at: date, driver_name: "  " }]);
  expect(
    await sources.find((source) => source.id === "corrections")!.read(api, 25, 0),
  ).toBeUndefined();
  listing([{ id: "e1", created_at: date, company: " ", contact_name: "Ada" }]);
  const enquiries = await sources.find((source) => source.id === "enquiries")!.read(api, 25, 0);
  await expect(enquiries!.items[0]!.describe()).rejects.toThrow("Incomplete queue context");
});
