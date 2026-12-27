import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  routes: {} as Record<string, unknown>,
  get: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({ can: (cap: string) => mocks.caps.includes(cap) }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/tracking",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../alert-actions", () => ({ followUpAlertAction: vi.fn() }));

import { resolveServerTree } from "@/test/server-tree";
import TrackingPage from "./page";

const ALERTS = "/api/v1/admin/payouts/automatic/alerts";
const TRIPS = "/api/v1/admin/trips";
const quietTrip = {
  id: "t1",
  driver_profile_id: "d1",
  driver_name: "Ada Obi",
  vehicle_plate: "KJA-123",
  campaign_id: "c1",
  campaign_name: "Wuse Blitz",
  started_at: "2026-11-30T00:00:00Z",
  last_location_at: null,
};

function setup(caps: string[] = []) {
  mocks.caps = caps;
  mocks.routes = {};
  mocks.get.mockReset().mockImplementation(async (path: string) => {
    const value = mocks.routes[path];
    if (value instanceof Error) throw value;
    return { data: value ?? { items: [], total: 0 } };
  });
}

const page = async (query: Record<string, string> = {}) =>
  render(
    (await resolveServerTree(
      await TrackingPage({ searchParams: Promise.resolve(query) }),
    )) as React.ReactElement,
  );

beforeEach(() => setup());

it("is its own page: names a tracking alert by its live count and lists the trips behind it", async () => {
  setup(["campaigns.operate"]);
  mocks.routes[ALERTS] = {
    items: [
      {
        id: "alert-1",
        kind: "business_health",
        created_at: "2026-11-30T00:00:00Z",
        detail: { check: "stale_trips", count: 9 },
        list: "trips_not_reporting",
        live_count: 1,
      },
    ],
    total: 1,
  };
  mocks.routes[TRIPS] = { items: [quietTrip], total: 60 };
  await page();
  expect(screen.getByRole("heading", { level: 1, name: "Tracking" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Trips not reporting" })).toBeVisible();
  expect(screen.getByText(/^Alert raised \d+ days ago$/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Mark followed up" })).toBeVisible();
  const trips = within(screen.getByRole("table", { name: "Trips not reporting" }));
  expect(trips.getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1?tab=trips",
  );
  expect(trips.getByText("No location yet")).toBeVisible();
  // The only alert is the one about these trips: no second panel.
  expect(screen.queryByRole("region", { name: "Alerts" })).toBeNull();
  expect(screen.queryByText(/Showing the oldest/)).toBeNull();
});

it("reads up to 100 open alerts and says when there are more than it shows", async () => {
  mocks.routes[ALERTS] = {
    items: [
      {
        id: "a1",
        kind: "tracking",
        detail: { check: "gps_rejections" },
        live_count: 12,
        created_at: "2026-12-01T09:00:00Z",
      },
    ],
    total: 140,
  };
  await page();
  expect(mocks.get).toHaveBeenCalledWith(ALERTS, {
    params: {
      query: { alert_status: "open", department: "operations", oldest_first: true, limit: 100 },
    },
  });
  expect(
    within(screen.getByRole("region", { name: "Alerts" })).getByText(
      "Showing the oldest 1 of 140 alerts.",
    ),
  ).toBeVisible();
});

it("keeps listing the trips not reporting after their alert is resolved", async () => {
  setup(["campaigns.operate"]);
  mocks.routes[TRIPS] = { items: [quietTrip], total: 1 };
  await page();
  const trips = within(screen.getByRole("table", { name: "Trips not reporting" }));
  expect(trips.getByRole("link", { name: "Ada Obi" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Mark followed up" })).toBeNull();
});

it("pages the trips not reporting on its own address", async () => {
  mocks.routes[TRIPS] = { items: [quietTrip], total: 60 };
  await page({ offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith(TRIPS, {
    params: { query: { attention: "not_reporting", limit: 25, offset: 25 } },
  });
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/tracking?offset=50",
  );
  expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute("href", "/admin/tracking");
});

it("lists other tracking alerts with their reason, resolvable by Operations", async () => {
  setup(["campaigns.operate"]);
  mocks.routes[ALERTS] = {
    items: [
      {
        id: "a1",
        kind: "tracking",
        detail: { check: "gps_rejections" },
        live_count: 12,
        created_at: "2026-12-01T09:00:00Z",
      },
    ],
  };
  mocks.routes[TRIPS] = {
    items: [
      {
        ...quietTrip,
        driver_name: null,
        campaign_name: null,
        vehicle_plate: null,
        started_at: null,
      },
    ],
    total: 1,
  };
  await page();
  const alert = within(
    within(screen.getByRole("region", { name: "Alerts" })).getByRole("listitem"),
  );
  expect(alert.getByText("12 location updates refused")).toBeVisible();
  expect(alert.getByText(/^Raised \d+ days ago$/)).toBeVisible();
  expect(alert.getByText("A quarter or more of updates in 15 minutes")).toBeVisible();
  expect(alert.getByRole("button", { name: "Mark followed up" })).toBeVisible();
  const row = within(screen.getByRole("table", { name: "Trips not reporting" })).getAllByRole(
    "row",
  )[1]!;
  expect(within(row).getByRole("link", { name: "Driver" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1?tab=trips",
  );
  expect(within(row).getByRole("link", { name: "Campaign" })).toBeVisible();
  expect(row).toHaveTextContent("No location yet");
});

it("offers no Mark followed up to staff who cannot operate campaigns, and says all trips report", async () => {
  mocks.routes[ALERTS] = {
    items: [
      {
        id: "a1",
        kind: "tracking",
        detail: { check: "gps_telemetry_unavailable" },
        created_at: "2026-12-01T09:00:00Z",
      },
    ],
  };
  await page();
  expect(
    within(screen.getByRole("region", { name: "Alerts" })).getByText("GPS check is not working"),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Mark followed up" })).toBeNull();
  expect(screen.getByText("Every trip is reporting its location.")).toBeVisible();
});

it("says why the alert is still open once every trip reports again", async () => {
  mocks.routes[ALERTS] = {
    items: [
      {
        id: "a1",
        kind: "business_health",
        detail: { check: "stale_trips", count: 9 },
        list: "trips_not_reporting",
        created_at: "2026-12-01T09:00:00Z",
      },
    ],
    total: 1,
  };
  await page();
  expect(screen.getByText("Every trip is reporting its location.")).toBeVisible();
  expect(
    screen.getByText(
      /^Alert raised \d+ days ago\. It stays open until it is marked followed up\.$/,
    ),
  ).toBeVisible();
});

it("names a tracking alert it has no words for by its kind, without a reason", async () => {
  mocks.routes[ALERTS] = {
    items: [
      { id: "a1", kind: "run_failed", detail: {}, created_at: "2026-12-01T09:00:00Z" },
      {
        id: "a2",
        kind: "business_health",
        detail: {},
        list: "trips_not_reporting",
        created_at: "2026-12-01T09:00:00Z",
      },
    ],
  };
  mocks.routes[TRIPS] = {
    items: [
      { ...quietTrip, last_location_at: new Date(Date.now() - 3 * 86_400_000).toISOString() },
    ],
    total: 1,
  };
  await page();
  const other = within(screen.getByRole("region", { name: "Alerts" })).getByRole("listitem");
  expect(other).toHaveTextContent(/^Automatic payouts could not runRaised \d+ days ago$/);
  expect(screen.getByText(/^Alert raised \d+ days ago$/)).toBeVisible();
  const row = within(screen.getByRole("table", { name: "Trips not reporting" })).getAllByRole(
    "row",
  )[1]!;
  expect(row).toHaveTextContent(/3 days ago/);
});

it("says which tracking read failed, and the whole page when both fail", async () => {
  mocks.routes[ALERTS] = new Error("offline");
  await page();
  expect(screen.getByText("Couldn't load alerts.")).toBeVisible();
  expect(screen.getByText("Every trip is reporting its location.")).toBeVisible();

  document.body.innerHTML = "";
  mocks.routes[ALERTS] = { items: [] };
  mocks.routes[TRIPS] = new Error("offline");
  await page();
  expect(
    within(screen.getByRole("region", { name: "Trips not reporting" })).getByRole("alert"),
  ).toHaveTextContent("Couldn't load trips.");

  document.body.innerHTML = "";
  mocks.routes[ALERTS] = new Error("offline");
  await page();
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/tracking",
  );
  expect(screen.queryByRole("region", { name: "Trips not reporting" })).toBeNull();
});
