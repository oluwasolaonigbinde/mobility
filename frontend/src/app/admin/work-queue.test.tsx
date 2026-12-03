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
    listing("/admin/drivers", [{ id: "driver", full_name: "Ada", waiting_since: date }], 120);
    const result = await read("bank_checks", 1, 25);
    expect(result!.total).toBe(120);
    expect(queryFor("/admin/drivers")).toMatchObject({
      review: "bank_check",
      limit: 1,
      offset: 25,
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

    get.mockClear();
    const tracking = await read("tracking_alerts");
    expect(queryFor("/automatic/alerts")).toMatchObject({ department: "operations" });
    expect((await tracking!.items[0]!.describe()).href).toBe("/admin/cars?tab=tracking");
  });

  it("names each tracking check in staff words, with no link to a list", async () => {
    const alert = (id: string, detail: Record<string, unknown>, live_count?: number) => ({
      live_count,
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
      // The current number wins over the one stored when the alert was raised.
      alert("a5", { check: "stale_trips", count: 9 }, 3),
    ]);
    const rows = await Promise.all(
      (await read("tracking_alerts"))!.items.map((row) => row.describe()),
    );
    expect(rows.map((row) => row.name)).toEqual([
      "2 trips have not ended properly",
      "1 trip has not ended properly",
      "GPS check is not working",
      "40 location updates refused",
      "3 trips have not ended properly",
    ]);
    expect(rows.map((row) => row.reason).join(" ")).not.toMatch(/System check|_/);
  });

  it("dates a job to start from when its photos were approved, and says so", async () => {
    listing("/campaign-assignments", [
      {
        id: "j1",
        campaign_id: "c1",
        accepted_at: "2026-09-01T00:00:00Z",
        photos_approved_at: "2026-09-03T00:00:00Z",
        readiness: { ready: true },
        driver_profile: { full_name: "Ada" },
        campaign: { name: "Wuse" },
      },
      {
        id: "j2",
        campaign_id: "c1",
        accepted_at: date,
        readiness: { ready: true },
        driver_profile: { full_name: "Bola" },
        campaign: { name: "Wuse" },
      },
    ]);
    const jobs = await read("jobs_to_start");
    expect(jobs!.items.map(({ at, event }) => ({ at, event }))).toEqual([
      { at: "2026-09-03T00:00:00Z", event: "Photos approved" },
      { at: date, event: "Accepted" },
    ]);
  });

  it("lists bank checks and budget pauses from their own filtered reads", async () => {
    listing("/admin/drivers", [{ id: "d1", full_name: "Ada", waiting_since: date }]);
    const bank = await read("bank_checks");
    expect(await bank!.items[0]!.describe()).toEqual({
      name: "Ada",
      reason: "Bank details to check",
      href: "/admin/drivers/d1",
    });

    get.mockReset();
    listing("/admin/campaigns", [
      { id: "c1", name: "Wuse lunch", updated_at: date, organization: { name: "Marula Kitchens" } },
    ]);
    const paused = await read("budget_paused");
    expect(queryFor("/admin/campaigns")).toMatchObject({ status: "paused", pause: "budget" });
    expect(await paused!.items[0]!.describe()).toEqual({
      name: "Wuse lunch",
      reason: "Paused for budget · Marula Kitchens",
      href: "/admin/campaigns/c1?tab=money",
    });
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

  it("sends a trip dispute to its trip review", async () => {
    listing("/fraud-disputes", [
      { id: "dispute", fraud_flag_id: "flag", driver_name: "Ada", created_at: date },
    ]);
    expect(await (await read("disputes"))!.items[0]!.describe()).toEqual({
      name: "Ada",
      reason: "Disputes a trip review",
      href: "/admin/compliance/trips/flag",
    });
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
      href: "/admin/campaigns/campaign-1?tab=money",
    });
    expect(queryFor("/quote-requests/open")).toMatchObject({
      limit: 5,
      offset: 0,
      oldest_first: true,
    });
  });

  it("keeps a failed or malformed read as unavailable, never an empty list", async () => {
    get.mockRejectedValueOnce(new Error("offline"));
    expect(await read("enquiries")).toBeUndefined();
    get.mockResolvedValueOnce({ data: { items: [], total: null } });
    expect(await read("enquiries")).toBeUndefined();
    get.mockResolvedValueOnce({
      data: { items: [{ id: "a" }, { id: "a" }], total: 2 },
    });
    expect(await read("enquiries")).toBeUndefined();
  });

  it("reads the oldest rows of several sources and keeps each failure separate", async () => {
    get.mockImplementation(async (path: string) => {
      if (path.endsWith("/admin/drivers")) throw new Error("offline");
      return { data: { items: [], total: 0 } };
    });
    const reads = await readOldestAcross(["bank_checks", "enquiries"], 25);
    expect(reads.map((r) => r.id)).toEqual(["bank_checks", "enquiries"]);
    expect(reads[0]!.read).toBeUndefined();
    expect(reads[1]!.read).toEqual({ items: [], total: 0 });
  });
});
