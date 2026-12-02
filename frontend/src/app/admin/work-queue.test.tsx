import { beforeEach, describe, expect, it, vi } from "vitest";
const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
import { readOldestAcross, sources } from "./work-queue";
import type { ApiClient } from "@/lib/api/client";
import { WORK_SOURCES } from "@/lib/staff/workspaces";

const date = "2026-09-01T00:00:00Z";
const api = { GET: get } as unknown as ApiClient;
const read = (id: string, limit = 25, offset = 0) =>
  sources.find((source) => source.id === id)!.read(api, limit, offset);
const queryFor = (suffix: string) =>
  get.mock.calls.find(([path]) => path.endsWith(suffix))?.[1].params.query;
const listing = (suffix: string, items: unknown[], total = items.length) =>
  get.mockImplementation(async (path: string) =>
    path.endsWith(suffix) ? { data: { items, total } } : { data: { items: [], total: 0 } },
  );

describe("work sources", () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ data: { items: [], total: 0 } });
  });

  it("has one reader for every listed work source and none for the others", () => {
    const listed = Object.values(WORK_SOURCES)
      .filter((source) => source.listed)
      .map((source) => source.id)
      .sort();
    expect(sources.map((source) => source.id).sort()).toEqual(listed);
  });

  it("reads one page with the full filtered total", async () => {
    listing(
      "/driver-applications",
      [{ id: "app", driver_profile_id: "driver", full_name: "Ada", created_at: date }],
      120,
    );
    const result = await read("applications", 1, 25);
    expect(result!.total).toBe(120);
    expect(queryFor("/driver-applications")).toMatchObject({
      limit: 1,
      offset: 25,
      oldest_first: true,
    });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("lists new enquiries using the list total", async () => {
    listing(
      "/campaign-enquiries",
      [{ id: "enquiry-1", company: "Acme", contact_name: "Ada", created_at: date }],
      12,
    );
    const result = await read("enquiries", 1);
    expect(result!.total).toBe(12);
    expect(await result!.items[0]!.describe()).toMatchObject({
      name: "Acme",
      href: "/admin/enquiries/enquiry-1",
    });
    expect(queryFor("/campaign-enquiries")).toMatchObject({ status: "new", limit: 1, offset: 0 });
  });

  it("sends payment runs to their Money tab", async () => {
    listing("/payout-batches/summaries", [
      {
        id: "run-1",
        created_at: date,
        status: "reserved",
        approval_mode: "manual",
        approved_at: null,
        outcomes: { failed: 1 },
      },
    ]);
    const row = await (await read("batches"))!.items[0]!.describe();
    expect(row).toMatchObject({
      reason: "Waiting for approval · Has failed payments",
      href: "/admin/money?tab=runs&batch=run-1",
    });
    expect(queryFor("/payout-batches/summaries")).toMatchObject({ needs_attention: true });
  });

  it("splits payment and tracking alerts by owner", async () => {
    listing("/automatic/alerts", [
      {
        id: "alert-1",
        created_at: date,
        kind: "payout_failed",
        driver_name: "Ada",
        batch_id: null,
        detail: {},
      },
      {
        id: "alert-2",
        created_at: date,
        kind: "payout_failed",
        driver_name: "Bo",
        batch_id: "r2",
        detail: {},
      },
    ]);
    const payments = await read("payment_alerts");
    expect(queryFor("/automatic/alerts")).toMatchObject({
      alert_status: "open",
      oldest_first: true,
      department: "finance",
    });
    expect(
      await Promise.all(payments!.items.map(async (row) => (await row.describe()).href)),
    ).toEqual(["/admin/money?tab=automatic#problems", "/admin/money?tab=automatic&batch=r2"]);

    expect(payments!.items.map((row) => row.alertId)).toEqual([undefined, undefined]);

    get.mockClear();
    const tracking = await read("tracking_alerts");
    expect(queryFor("/automatic/alerts")).toMatchObject({ department: "operations" });
    // Operations resolves tracking alerts on its own home.
    expect(tracking!.items.map((row) => row.alertId)).toEqual(["alert-1", "alert-2"]);
    expect((await tracking!.items[0]!.describe()).href).toBe(
      "/admin/operations?source=tracking_alerts",
    );
  });

  it("names each tracking check in staff words, with no link to a list", async () => {
    const alert = (id: string, detail: Record<string, unknown>) => ({
      id,
      created_at: date,
      kind: "business_health",
      driver_name: null,
      batch_id: null,
      detail,
    });
    listing("/automatic/alerts", [
      alert("a1", { check: "stale_trips", count: 2 }),
      alert("a2", { check: "stale_trips", count: 1 }),
      alert("a3", { check: "gps_telemetry_unavailable", count: 1 }),
      alert("a4", { check: "gps_rejections", count: 40 }),
    ]);
    const rows = await Promise.all(
      (await read("tracking_alerts"))!.items.map((row) => row.describe()),
    );
    expect(rows.map((row) => row.name)).toEqual([
      "2 trips have not ended properly",
      "1 trip has not ended properly",
      "GPS check is not working",
      "40 location updates refused",
    ]);
    expect(rows.map((row) => row.reason).join(" ")).not.toMatch(/System check|_/);
  });

  it("lists bank checks and paused campaigns from their own filtered reads", async () => {
    listing("/driver-applications", [
      { id: "app-1", driver_profile_id: "d1", full_name: "Ada", created_at: date },
    ]);
    const bank = await read("bank_checks");
    expect(queryFor("/driver-applications")).toMatchObject({
      bank_check_waiting: true,
      oldest_first: true,
    });
    expect(await bank!.items[0]!.describe()).toEqual({
      name: "Ada",
      reason: "Bank details to check",
      href: "/admin/drivers/d1?application=app-1#documents",
    });

    const campaign = {
      id: "c1",
      name: "Wuse lunch",
      updated_at: date,
      organization: { name: "Marula Kitchens" },
    };
    for (const [id, pause, reason] of [
      ["paused", "other", "Paused · Marula Kitchens"],
      ["budget_paused", "budget", "Paused for budget · Marula Kitchens"],
    ] as const) {
      get.mockReset();
      listing("/admin/campaigns", [campaign]);
      const result = await read(id);
      expect(queryFor("/admin/campaigns")).toMatchObject({ status: "paused", pause });
      expect(await result!.items[0]!.describe()).toEqual({
        name: "Wuse lunch",
        reason,
        href: "/admin/campaigns/c1#overview",
      });
    }
  });

  it("asks the server for actionable contact and change rows", async () => {
    await read("contacts");
    await read("changes");
    expect(queryFor("/manual-driver-contact-tasks")).toMatchObject({
      open_only: true,
      history: false,
    });
    expect(queryFor("/campaign-change-requests/pending").status).toBe("pending_admin");
  });

  it("shows one grouped trip with its actual held money once", async () => {
    listing("/fraud-flags", [
      {
        id: "flag",
        trip_session_id: "trip",
        driver_name: "Ada",
        trip_started_at: date,
        detected_at: date,
        problem_count: 2,
        money_effect: { held_pending_net: "3263.51", held_currency: "NGN" },
      },
    ]);
    const result = await read("trips");
    expect((await result!.items[0]!.describe()).reason).toMatch(/2 problems.*3,263.51 held/);
    expect(result!.total).toBe(1);
    expect(queryFor("/fraud-flags")).toMatchObject({ group_by_trip: true, unresolved_only: true });
  });

  it("links open quote requests to the campaign's billing", async () => {
    listing("/quote-requests/open", [
      {
        id: "quote-1",
        campaign_id: "campaign-1",
        campaign_name: "Marula Kitchens — Gwarinpa Weekend Lunch",
        organization_name: "Marula Kitchens",
        requested_at: date,
      },
    ]);
    const result = await read("quotes", 5);
    expect(await result!.items[0]!.describe()).toEqual({
      name: "Marula Kitchens — Gwarinpa Weekend Lunch",
      reason: "Quote requested by Marula Kitchens",
      href: "/admin/campaigns/campaign-1#money",
    });
    expect(queryFor("/quote-requests/open")).toMatchObject({
      limit: 5,
      offset: 0,
      oldest_first: true,
    });
  });

  it("keeps a failed or malformed read as unavailable, never an empty list", async () => {
    get.mockRejectedValueOnce(new Error("offline"));
    expect(await read("cars")).toBeUndefined();
    get.mockResolvedValueOnce({ data: { items: [], total: null } });
    expect(await read("cars")).toBeUndefined();
    get.mockResolvedValueOnce({
      data: { items: [{ id: "a" }, { id: "a" }], total: 2 },
    });
    expect(await read("cars")).toBeUndefined();
  });

  it("reads the oldest rows of several sources and keeps each failure separate", async () => {
    get.mockImplementation(async (path: string) => {
      if (path.endsWith("/vehicles")) throw new Error("offline");
      return { data: { items: [], total: 0 } };
    });
    const reads = await readOldestAcross(["cars", "enquiries"], 25);
    expect(reads.map((r) => r.id)).toEqual(["cars", "enquiries"]);
    expect(reads[0]!.read).toBeUndefined();
    expect(reads[1]!.read).toEqual({ items: [], total: 0 });
  });
});
