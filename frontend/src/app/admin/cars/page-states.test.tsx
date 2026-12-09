import { fireEvent, render, screen, within } from "@testing-library/react";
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
vi.mock("@/lib/staff/counts", async (original) => ({
  ...(await original<typeof import("@/lib/staff/counts")>()),
  readSourceCounts: async () => ({}),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/cars",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../assignments/actions", () => ({ cancelJobAction: vi.fn(), startJobAction: vi.fn() }));
vi.mock("../alert-actions", () => ({ followUpAlertAction: vi.fn() }));

import { resolveServerTree } from "@/test/server-tree";
import CarsPage from "./page";

const ALERTS = "/api/v1/admin/payouts/automatic/alerts";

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
      await CarsPage({ searchParams: Promise.resolve(query) }),
    )) as React.ReactElement,
  );

beforeEach(() => setup());

it("filters all cars by status and search, and says when none match", async () => {
  await page({ q: "  KJA ", status: "suspended", offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
    params: { query: { q: "KJA", status: "suspended", limit: 25, offset: 25 } },
  });
  expect(screen.getByText("No cars match.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/cars");
});

it("ignores a status it does not know and says there are no cars yet", async () => {
  await page({ status: "flying" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
    params: { query: { q: undefined, status: undefined, limit: 25, offset: 0 } },
  });
  expect(screen.getByText("No cars yet.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Clear" })).toBeNull();
});

it("shows each car's job: since when, not started yet, or none", async () => {
  mocks.routes["/api/v1/admin/vehicles"] = {
    items: [
      {
        id: "v1",
        plate_number: "KJA-1",
        status: "active",
        driver_profile_id: "d1",
        driver_profile: { full_name: "Ada Obi" },
        current_job: {
          campaign_id: "c1",
          campaign_name: "Wuse Blitz",
          started_at: "2026-11-20T09:00:00Z",
        },
      },
      {
        id: "v2",
        plate_number: "KJA-2",
        status: "pending",
        driver_profile_id: "d2",
        driver_profile: { full_name: null },
        current_job: { campaign_id: "c2", campaign_name: "Garki Lunch", started_at: null },
      },
      {
        id: "v3",
        plate_number: "KJA-3",
        status: "scrapped",
        driver_profile_id: "d3",
        driver_profile: { full_name: "Bola Ade" },
        current_job: null,
      },
    ],
    total: 3,
  };
  await page();
  const rows = within(screen.getByRole("table", { name: "Cars" }))
    .getAllByRole("row")
    .slice(1);
  expect(rows[0]).toHaveTextContent(/Since \w{3} 20 Nov/);
  expect(within(rows[0]!).getByRole("link", { name: "KJA-1" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1?tab=cars",
  );
  expect(rows[1]).toHaveTextContent("Not started");
  expect(rows[1]).toHaveTextContent("Waiting for approval");
  expect(within(rows[2]!).getByText("Unknown")).toBeVisible();
});

it("says the car list is unavailable when it cannot be read", async () => {
  mocks.routes["/api/v1/admin/vehicles"] = new Error("offline");
  await page();
  expect(
    within(screen.getByRole("region", { name: "All cars" })).getByRole("alert"),
  ).toHaveTextContent("Unavailable");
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
  mocks.routes["/api/v1/admin/trips"] = {
    items: [
      {
        id: "t1",
        driver_profile_id: "d1",
        driver_name: null,
        campaign_id: "c1",
        campaign_name: null,
        vehicle_plate: null,
        started_at: null,
        last_location_at: null,
      },
    ],
    total: 1,
  };
  await page({ tab: "tracking" });
  const alert = within(screen.getByRole("region", { name: "12 location updates refused" }));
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
  expect(row).toHaveTextContent("None");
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
  await page({ tab: "tracking" });
  expect(screen.getByRole("region", { name: "GPS check is not working" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Mark followed up" })).toBeNull();
  expect(screen.getByText("Every trip is reporting its location.")).toBeVisible();
});

it("says which tracking read failed, and the whole tab when both fail", async () => {
  mocks.routes[ALERTS] = new Error("offline");
  await page({ tab: "tracking" });
  expect(screen.getByText("Couldn't load alerts")).toBeVisible();
  expect(screen.getByText("Every trip is reporting its location.")).toBeVisible();

  document.body.innerHTML = "";
  mocks.routes[ALERTS] = { items: [] };
  mocks.routes["/api/v1/admin/trips"] = new Error("offline");
  await page({ tab: "tracking" });
  expect(
    within(screen.getByRole("region", { name: "Trips not reporting" })).getByRole("alert"),
  ).toHaveTextContent("Unavailable");

  document.body.innerHTML = "";
  mocks.routes[ALERTS] = new Error("offline");
  await page({ tab: "tracking" });
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.queryByRole("region", { name: "Trips not reporting" })).toBeNull();
});

it("shows jobs ready to start without Start to staff who cannot manage jobs", async () => {
  mocks.routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      {
        id: "j1",
        campaign_id: "c1",
        driver_profile_id: "d1",
        status: "accepted",
        campaign: null,
        driver_profile: null,
        vehicle: null,
        readiness: { ready: true },
      },
    ],
    total: 1,
  };
  await page({ tab: "start" });
  const row = within(screen.getByRole("table", { name: "Jobs to start" })).getAllByRole("row")[1]!;
  expect(within(row).getByText("Ready to start")).toBeVisible();
  expect(within(row).getByRole("link", { name: "Campaign" })).toBeVisible();
  expect(row).toHaveTextContent("Driver");
  expect(within(row).queryByRole("button", { name: "Start job" })).toBeNull();
});

it("says when no jobs wait to start, and when every car on a job is driving", async () => {
  await page({ tab: "start" });
  expect(screen.getByText("No jobs waiting to start.")).toBeVisible();
  document.body.innerHTML = "";
  await page({ status: "inactive_7_days" });
  expect(screen.getByText("Every car on a job is driving.")).toBeVisible();
  document.body.innerHTML = "";
  await page({ status: "expired", offset: "25" });
  expect(screen.getByText("No expired approvals.")).toBeVisible();
  document.body.innerHTML = "";
  await page({ status: "expiring" });
  expect(screen.getByText("No approvals end in the next 14 days.")).toBeVisible();
  document.body.innerHTML = "";
  await page({ status: "expired", q: "KJA" });
  expect(screen.getByText("No cars match.")).toBeVisible();
});

it("says how long ago an inactive car last drove", async () => {
  mocks.routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      {
        id: "j1",
        campaign_id: "c1",
        driver_profile_id: "d1",
        status: "active",
        campaign: { name: "Wuse Blitz" },
        driver_profile: null,
        vehicle: null,
        activity_flags: [
          { status: "resolved", last_verified_activity_at: "2026-01-01T09:00:00Z" },
          {
            status: "open",
            last_verified_activity_at: new Date(Date.now() - 9 * 86_400_000).toISOString(),
          },
        ],
      },
    ],
    total: 1,
  };
  await page({ status: "inactive_7_days" });
  const row = within(screen.getByRole("table", { name: "Cars" })).getAllByRole("row")[1]!;
  expect(row).toHaveTextContent(/Last drove 9 days ago/);
  expect(within(row).getByRole("link", { name: "Driver" })).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
});

it("lists an offer whose driver, car and campaign are missing with plain stand-ins", async () => {
  setup(["assignments.manage"]);
  mocks.routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      {
        id: "o1",
        campaign_id: "c9",
        driver_profile_id: "d9",
        status: "offered",
        campaign: null,
        driver_profile: null,
        vehicle: null,
        offered_at: null,
        expires_at: null,
      },
    ],
    total: 1,
  };
  await page({ tab: "offers" });
  const table = within(screen.getByRole("table", { name: "Offers waiting for an answer" }));
  const row = table.getAllByRole("row")[1]!;
  expect(within(row).getByRole("link", { name: "Driver" })).toHaveAttribute(
    "href",
    "/admin/drivers/d9?tab=jobs",
  );
  expect(within(row).getByRole("link", { name: "Campaign" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c9?tab=cars",
  );
  // Car, Sent and Expires have nothing to show.
  expect(within(row).getAllByText("—")).toHaveLength(3);
  expect(within(row).getByRole("button", { name: "Withdraw offer" })).toBeVisible();
});

it("keeps the page it was on when a failed jobs list is retried", async () => {
  mocks.routes["/api/v1/admin/campaign-assignments"] = new Error("offline");
  await page({ tab: "start", offset: "25" });
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/cars?tab=start&offset=25",
  );
  document.body.innerHTML = "";
  await page({ status: "inactive_7_days", offset: "25" });
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/cars?status=inactive_7_days&offset=25",
  );
  document.body.innerHTML = "";
  await page({ status: "expired", q: "KJA" });
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/cars?q=KJA&status=expired",
  );
});

it("keeps the search and status filter when paging all cars", async () => {
  mocks.routes["/api/v1/admin/vehicles"] = {
    items: [
      {
        id: "v1",
        driver_profile_id: "d1",
        plate_number: "KJA-123",
        status: "active",
        driver_profile: { full_name: "Ada Obi" },
      },
    ],
    total: 60,
  };
  await page({ q: "KJA", status: "active", offset: "25" });
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/cars?q=KJA&status=active&offset=50",
  );
  expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute(
    "href",
    "/admin/cars?q=KJA&status=active",
  );
  document.body.innerHTML = "";
  await page({ offset: "25" });
  expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute("href", "/admin/cars");
});

it("names a tracking alert it has no words for by its kind, without a reason", async () => {
  mocks.routes[ALERTS] = {
    items: [
      {
        id: "a1",
        kind: "run_failed",
        detail: {},
        created_at: "2026-12-01T09:00:00Z",
      },
      {
        id: "a2",
        kind: "business_health",
        detail: {},
        list: "trips_not_reporting",
        created_at: "2026-12-01T09:00:00Z",
      },
    ],
  };
  mocks.routes["/api/v1/admin/trips"] = {
    items: [
      {
        id: "t1",
        driver_profile_id: "d1",
        driver_name: "Ada Obi",
        campaign_id: "c1",
        campaign_name: "Wuse Blitz",
        vehicle_plate: "KJA-123",
        started_at: "2026-12-01T08:00:00Z",
        last_location_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      },
    ],
    total: 1,
  };
  await page({ tab: "tracking" });
  const other = screen.getByRole("region", { name: "Automatic payouts could not run" });
  expect(within(other).getByRole("heading")).toHaveTextContent("Automatic payouts could not run");
  expect(other.querySelector(".staff-note")).toBeNull();
  expect(screen.getByText(/System check needs attention · raised/)).toBeVisible();
  const row = within(screen.getByRole("table", { name: "Trips not reporting" })).getAllByRole(
    "row",
  )[1]!;
  expect(row).toHaveTextContent(/3 days ago/);
});

it("lists an inactive car whose campaign is missing under a plain Campaign link", async () => {
  mocks.routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      {
        id: "j1",
        campaign_id: "c1",
        driver_profile_id: "d1",
        status: "active",
        campaign: null,
        driver_profile: { full_name: "Ada Obi" },
        vehicle: { plate_number: "KJA-123" },
        activity_flags: [],
      },
    ],
    total: 1,
  };
  await page({ status: "inactive_7_days" });
  const row = within(screen.getByRole("table", { name: "Cars" })).getAllByRole("row")[1]!;
  expect(within(row).getByRole("link", { name: "Campaign" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
});

it("pages jobs to start and inactive cars with the search kept, and asks to start a job with no driver name plainly", async () => {
  setup(["assignments.manage"]);
  mocks.routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      {
        id: "j1",
        campaign_id: "c1",
        driver_profile_id: "d1",
        status: "accepted",
        campaign: { name: "Wuse Blitz" },
        driver_profile: null,
        vehicle: { plate_number: "KJA-123" },
        photos_approved_at: null,
        readiness: { ready: true },
        activity_flags: [],
      },
    ],
    total: 60,
  };
  await page({ tab: "start", offset: "25" });
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/cars?tab=start&offset=50",
  );
  expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute(
    "href",
    "/admin/cars?tab=start",
  );
  fireEvent.click(screen.getByRole("button", { name: "Start job" }));
  expect(screen.getByRole("dialog", { name: "Start this's job?" })).toBeVisible();
  document.body.innerHTML = "";
  await page({ status: "inactive_7_days", q: "KJA", offset: "25" });
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/cars?q=KJA&status=inactive_7_days&offset=50",
  );
  expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute(
    "href",
    "/admin/cars?q=KJA&status=inactive_7_days",
  );
});
