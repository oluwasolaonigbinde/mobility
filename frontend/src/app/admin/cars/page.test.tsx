import { cleanup, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn(), caps: [] as string[] }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({ can: (cap: string) => mocks.caps.includes(cap) }),
}));
vi.mock("@/lib/staff/counts", async (original) => ({
  ...(await original<typeof import("@/lib/staff/counts")>()),
  readSourceCounts: async () => ({ tracking_alerts: 1 }),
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

const job = {
  id: "job-1",
  driver_profile_id: "d1",
  campaign_id: "c1",
  status: "active",
  driver_profile: { full_name: "Ada Obi" },
  vehicle: { plate_number: "KJA-123" },
  campaign: { id: "c1", name: "Wuse Blitz" },
  activity_flags: [{ status: "open", last_verified_activity_at: null }],
};

beforeEach(() => {
  mocks.caps = ["assignments.manage", "campaigns.operate"];
  mocks.get.mockReset().mockImplementation(async (path: string, options) => {
    const query = options?.params?.query ?? {};
    if (path.endsWith("/campaign-assignments") && query.scope === "open_offers")
      return {
        data: {
          items: [
            {
              ...job,
              id: "offer-1",
              status: "offered",
              offered_at: "2026-12-05T09:00:00Z",
              expires_at: "2026-12-08T09:00:00Z",
            },
          ],
          total: 26,
        },
      };
    if (path.endsWith("/campaign-assignments"))
      return query.attention === "inactive_car"
        ? { data: { items: [job], total: 3 } }
        : query.attention === "car_approval_expired"
          ? {
              data: {
                items: [
                  {
                    ...job,
                    activated_at: "2026-11-10T08:00:00Z",
                    car_approval_valid_until: "2026-11-30T12:00:00Z",
                  },
                ],
                total: 1,
              },
            }
          : query.attention === "jobs_to_start"
            ? {
                data: {
                  items: [
                    {
                      ...job,
                      id: "job-2",
                      status: "accepted",
                      photos_approved_at: "2026-12-02T10:00:00Z",
                      readiness: { ready: false, blocker_code: "DRIVER_LOGIN_NOT_ACTIVE" },
                    },
                    {
                      ...job,
                      id: "job-3",
                      status: "accepted",
                      driver_profile: { full_name: "Bola Ade" },
                      readiness: { ready: true, blocker_code: null },
                    },
                  ],
                  total: 2,
                },
              }
            : { data: { items: [], total: 0 } };
    if (path.endsWith("/vehicles"))
      return {
        data: {
          items: [
            {
              id: "v1",
              driver_profile_id: "d1",
              plate_number: "KJA-123",
              make: "Toyota",
              model: "Corolla",
              color: "Blue",
              status: "active",
              approval_valid_until: "2027-01-01T00:00:00Z",
              driver_profile: { full_name: "Ada Obi" },
              current_job: {
                campaign_id: "c1",
                campaign_name: "Wuse Blitz",
                started_at: "2026-11-20T09:00:00Z",
              },
            },
          ],
          total: 1,
        },
      };
    if (path.endsWith("/automatic/alerts"))
      return {
        data: {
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
        },
      };
    if (path.endsWith("/trips"))
      return {
        data: {
          items: [
            {
              id: "t1",
              driver_profile_id: "d1",
              driver_name: "Ada Obi",
              vehicle_plate: "KJA-123",
              campaign_id: "c1",
              campaign_name: "Wuse Blitz",
              started_at: "2026-11-30T00:00:00Z",
              last_location_at: null,
            },
          ],
          total: 60,
        },
      };
    return { data: { items: [], total: 0 } };
  });
});

const page = async (query: Record<string, string> = {}) =>
  render(
    (await resolveServerTree(
      await CarsPage({ searchParams: Promise.resolve(query) }),
    )) as React.ReactElement,
  );

it("counts the tabs that list work, and offers no tab for a car status", async () => {
  await page();
  const tabs = within(screen.getByRole("navigation", { name: "Cars" }));
  expect(tabs.getAllByRole("link").map((link) => link.textContent?.replace(/\d+$/, ""))).toEqual([
    "Cars",
    "Tracking",
    "Jobs to start",
    "Offers",
  ]);
  expect(tabs.getByRole("link", { name: /^Cars/ })).toHaveAttribute("href", "/admin/cars");
  expect(tabs.getByRole("link", { name: /Tracking/ })).toHaveTextContent("1");
  expect(tabs.getByRole("link", { name: /Jobs to start/ })).toHaveTextContent("2");
});

it("lists the eight Status choices, with the job counts unfiltered by the search", async () => {
  await page({ q: "KJA", status: "expired" });
  const select = screen.getByRole("combobox", { name: "Status" });
  expect(
    within(select)
      .getAllByRole("option")
      .map((option) => [option.getAttribute("value"), option.textContent]),
  ).toEqual([
    ["", "All"],
    ["active", "Active"],
    ["pending", "Waiting for approval"],
    ["suspended", "Suspended"],
    ["inactive", "Retired"],
    ["expiring", "Approval ends in 14 days"],
    ["expired", "Approval expired (1)"],
    ["inactive_7_days", "Inactive 7 days (3)"],
  ]);
  expect(select).toHaveValue("expired");
  // The counts are read without the search; the list with it.
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments", {
    params: { query: { attention: "car_approval_expired", limit: 1, offset: 0 } },
  });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments", {
    params: { query: { attention: "car_approval_expired", q: "KJA", limit: 25, offset: 0 } },
  });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments", {
    params: { query: { attention: "inactive_car", limit: 1, offset: 0 } },
  });
  expect(mocks.get).not.toHaveBeenCalledWith("/api/v1/admin/vehicles", expect.anything());
  expect(screen.getByRole("searchbox", { name: "Plate, driver or campaign" })).toHaveValue("KJA");
});

it("lists cars whose approval ends in 14 days in the same columns", async () => {
  await page({ status: "expiring", q: "KJA" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
    params: { query: { q: "KJA", approval_ends_within_days: 14, limit: 25, offset: 0 } },
  });
  const table = within(screen.getByRole("table", { name: "Cars" }));
  expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "Car",
    "Driver",
    "Campaign",
    "Status",
    "Approved until",
  ]);
  const row = table.getAllByRole("row")[1]!;
  expect(row).toHaveTextContent("Active");
  expect(row).toHaveTextContent("Approved until 1 Jan 2027");
  expect(screen.getByRole("searchbox", { name: "Plate, make or model" })).toHaveValue("KJA");
});

it("keeps a workspace-named link on the chosen list", async () => {
  await page({ status: "expired", in: "compliance" });
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("expired");
  expect(screen.getByRole("region", { name: "Approval expired" })).toBeVisible();
});

it("treats the removed tab ids as the car list", async () => {
  for (const tab of ["inactive", "expired", "all"]) {
    cleanup();
    mocks.get.mockClear();
    await page({ tab });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
      params: { query: { q: undefined, status: undefined, limit: 25, offset: 0 } },
    });
    expect(screen.getByRole("region", { name: "All cars" })).toBeVisible();
    expect(
      within(screen.getByRole("navigation", { name: "Cars" })).getByRole("link", {
        name: /^Cars/,
      }),
    ).toHaveAttribute("aria-current", "page");
  }
});

it("searches all cars and opens each car on its driver's Cars tab", async () => {
  await page({ q: " KJA ", status: "active" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
    params: { query: { q: "KJA", status: "active", limit: 25, offset: 0 } },
  });
  expect(screen.getByRole("link", { name: "KJA-123" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1?tab=cars",
  );
  expect(screen.getByText("Toyota · Corolla · Blue")).toBeVisible();
  // The campaign it is on, and since when.
  expect(screen.getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  expect(screen.getByText("Since Fri 20 Nov")).toBeVisible();
});

it("lists inactive cars in the shared columns with a Cancel job action last", async () => {
  await page({ status: "inactive_7_days" });
  const table = within(screen.getByRole("table", { name: "Cars" }));
  expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "Car",
    "Driver",
    "Campaign",
    "Status",
    "Approved until",
    "Action",
  ]);
  const cells = within(table.getAllByRole("row")[1]!).getAllByRole("cell");
  expect(cells[0]).toHaveTextContent("KJA-123");
  expect(within(cells[1]!).getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1",
  );
  expect(within(cells[2]!).getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  expect(cells[3]).toHaveTextContent("Inactive 7 daysNot driven since the job started");
  expect(cells[4]).toHaveTextContent("—");
  expect(within(cells[5]!).getByRole("button", { name: "Cancel job" })).toBeVisible();
});

it("says when each car's approval expired, not when its job started", async () => {
  await page({ status: "expired" });
  const row = within(screen.getByRole("table", { name: "Cars" })).getAllByRole("row")[1]!;
  expect(row).toHaveTextContent("Approval expired");
  expect(row).toHaveTextContent("Approved until 30 Nov 2026");
  expect(within(row).getByRole("button", { name: "Cancel job" })).toBeVisible();
});

it("hides Cancel job and the Action column from staff who cannot manage jobs", async () => {
  mocks.caps = [];
  await page({ status: "inactive_7_days" });
  expect(screen.queryByRole("button", { name: "Cancel job" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
});

it("names a tracking alert by the live count and lists the trips behind it", async () => {
  await page({ tab: "tracking" });
  expect(screen.getByRole("heading", { name: "Trips not reporting" })).toBeVisible();
  expect(screen.getByText(/1 trip has not ended properly · raised/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Mark followed up" })).toBeVisible();
  const trips = within(screen.getByRole("table", { name: "Trips not reporting" }));
  expect(trips.getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1?tab=trips",
  );
  expect(trips.getByText("None")).toBeVisible();
});

it("keeps listing the trips not reporting after their alert is resolved", async () => {
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path.endsWith("/automatic/alerts") ? { data: { items: [], total: 0 } } : normal(path, options),
  );
  await page({ tab: "tracking" });
  const trips = within(screen.getByRole("table", { name: "Trips not reporting" }));
  expect(trips.getByRole("link", { name: "Ada Obi" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Mark followed up" })).toBeNull();
  expect(screen.queryByText(/No tracking problems/)).toBeNull();
});

it("pages the trips not reporting", async () => {
  await page({ tab: "tracking", offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/trips", {
    params: { query: { attention: "not_reporting", limit: 25, offset: 25 } },
  });
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/cars?tab=tracking&offset=50",
  );
});

it("shows why each job has not started and opens its campaign's Cars tab", async () => {
  await page({ tab: "start" });
  const [, blocked, ready] = screen.getAllByRole("row");
  expect(within(blocked!).getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  expect(blocked).toHaveTextContent("Ada Obi");
  expect(blocked).toHaveTextContent("KJA-123");
  expect(blocked).toHaveTextContent("Driver's login not active");
  expect(screen.getByRole("columnheader", { name: "Photos approved" })).toBeVisible();
  expect(blocked).toHaveTextContent("Wed 2 Dec");
  expect(within(blocked!).queryByRole("button", { name: "Start job" })).toBeNull();
  expect(ready).toHaveTextContent("Ready to start");
  expect(within(ready!).getByRole("button", { name: "Start job" })).toBeVisible();
});

it("says a failed jobs read is unavailable, never an empty list", async () => {
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string, options) =>
    options?.params?.query?.attention === "jobs_to_start"
      ? Promise.reject(new Error("offline"))
      : normal(path, options),
  );
  await page({ tab: "start" });
  expect(screen.queryByText("No jobs waiting to start.")).toBeNull();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/cars?tab=start",
  );
});

it("counts open offers on their own tab, read by the same rule as Offers waiting (REQ-359 K4)", async () => {
  await page();
  const tabs = within(screen.getByRole("navigation", { name: "Cars" }));
  expect(tabs.getByRole("link", { name: /Offers/ })).toHaveTextContent("26");
  expect(tabs.getByRole("link", { name: /Offers/ })).toHaveAttribute(
    "href",
    "/admin/cars?tab=offers",
  );
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments", {
    params: { query: { scope: "open_offers", limit: 1, offset: 0 } },
  });
});

it("lists open offers with when each was sent and expires, pages them, and lets managers withdraw", async () => {
  await page({ tab: "offers", offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments", {
    params: { query: { scope: "open_offers", limit: 25, offset: 25 } },
  });
  const table = screen.getByRole("table", { name: "Offers waiting for an answer" });
  const row = within(table).getAllByRole("row")[1]!;
  expect(within(row).getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1?tab=jobs",
  );
  expect(within(row).getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  expect(row).toHaveTextContent("KJA-123");
  expect(row).toHaveTextContent("Sat 5 Dec");
  expect(row).toHaveTextContent("Tue 8 Dec");
  expect(within(row).getByRole("button", { name: "Withdraw offer" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute(
    "href",
    "/admin/cars?tab=offers",
  );
});

it("hides Withdraw offer from staff who cannot manage jobs, and says when no offer waits", async () => {
  mocks.caps = [];
  await page({ tab: "offers" });
  expect(screen.queryByRole("button", { name: "Withdraw offer" })).toBeNull();
  cleanup();
  mocks.get.mockImplementation(async () => ({ data: { items: [], total: 0 } }));
  await page({ tab: "offers" });
  expect(screen.getByText("No offers waiting for an answer.")).toBeVisible();
  expect(
    within(screen.getByRole("navigation", { name: "Cars" })).getByRole("link", { name: /Offers/ }),
  ).not.toHaveTextContent(/\d/);
});

it("says the offers count and list are unavailable when their read fails", async () => {
  const plain = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(
    async (path: string, options: { params?: { query?: { scope?: string } } }) => {
      if (options?.params?.query?.scope === "open_offers") throw new Error("offline");
      return plain(path, options);
    },
  );
  await page({ tab: "offers" });
  expect(screen.getByRole("alert")).toHaveTextContent("Unavailable");
  expect(screen.queryByText("No offers waiting for an answer.")).toBeNull();
});

it("says which measure the Tracking tab counts and which the table lists", async () => {
  await page({ tab: "tracking" });
  expect(
    screen.getByText(
      "The number on this tab counts open tracking alerts. The table lists every trip not reporting its location now, whether or not an alert names it.",
    ),
  ).toBeVisible();
});
