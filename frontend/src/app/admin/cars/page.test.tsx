import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  routes: {} as Record<string, unknown>,
  get: vi.fn(),
  caps: [] as string[],
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({ can: (cap: string) => mocks.caps.includes(cap) }),
}));
vi.mock("../fleet-actions", () => ({ carStatusAction: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/cars",
  useSearchParams: () => new URLSearchParams(),
}));

import { resolveServerTree } from "@/test/server-tree";
import CarsPage from "./page";

const VEHICLES = "/api/v1/admin/vehicles";
const DAY = 86_400_000;
const car = {
  id: "v1",
  driver_profile_id: "d1",
  plate_number: "KJA-123",
  make: "Toyota",
  model: "Corolla",
  color: "Blue",
  status: "active",
  approval_valid_until: "2099-01-01T00:00:00Z",
  driver_profile: { full_name: "Ada Obi" },
  current_job: {
    campaign_id: "c1",
    campaign_name: "Wuse Blitz",
    started_at: "2026-11-20T09:00:00Z",
  },
};

beforeEach(() => {
  mocks.caps = [];
  mocks.routes = { [VEHICLES]: { items: [car], total: 1 } };
  mocks.get.mockReset().mockImplementation(async (path: string) => {
    const value = mocks.routes[path];
    if (value instanceof Error) throw value;
    return { data: value ?? { items: [], total: 0 } };
  });
});

const page = async (query: Record<string, string> = {}) =>
  render(
    (await resolveServerTree(
      await CarsPage({ searchParams: Promise.resolve(query) }),
    )) as React.ReactElement,
  );

it("lists only cars: no tabs, no job lists and no action", async () => {
  await page();
  expect(screen.queryByRole("navigation", { name: "Cars" })).toBeNull();
  expect(mocks.get).toHaveBeenCalledTimes(1);
  expect(mocks.get).toHaveBeenCalledWith(VEHICLES, {
    params: { query: { q: undefined, status: undefined, limit: 25, offset: 0 } },
  });
  const table = within(screen.getByRole("table", { name: "Cars" }));
  expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "Car",
    "Driver",
    "Campaign",
    "Status",
    "Approved until",
  ]);
  expect(table.queryByRole("button")).toBeNull();
  expect(screen.getByRole("region", { name: "All cars" })).toBeVisible();
});

it("offers the seven Status choices", async () => {
  await page({ status: "expired" });
  const select = screen.getByRole("combobox", { name: "Status" });
  expect(
    within(select)
      .getAllByRole("option")
      .map((option) => [option.getAttribute("value"), option.textContent]),
  ).toEqual([
    ["", "All"],
    ["active", "Active"],
    ["pending", "In review"],
    ["expiring", "Approval ends in 14 days"],
    ["expired", "Approval expired"],
    ["suspended", "Suspended"],
    ["inactive", "Retired"],
  ]);
  expect(select).toHaveValue("expired");
});

it("reads the expired approvals as cars, from the car list", async () => {
  mocks.routes[VEHICLES] = {
    items: [{ ...car, approval_valid_until: "2026-11-30T12:00:00Z" }],
    total: 1,
  };
  await page({ status: "expired", q: "KJA", in: "compliance" });
  expect(mocks.get).toHaveBeenCalledWith(VEHICLES, {
    params: { query: { q: "KJA", approval_expired: true, limit: 25, offset: 0 } },
  });
  const region = within(screen.getByRole("region", { name: "Approval expired" }));
  const row = region.getAllByRole("row")[1]!;
  expect(within(row).getByText("Approval expired")).toBeVisible();
  expect(row).toHaveTextContent("Approved until 30 Nov 2026");
  expect(within(row).queryByRole("button")).toBeNull();
});

it("says when no active car's approval has expired", async () => {
  mocks.routes[VEHICLES] = { items: [], total: 0 };
  await page({ status: "expired" });
  expect(screen.getByText("No car's approval has expired.")).toBeVisible();
});

it("lists cars whose approval ends in 14 days in the same columns", async () => {
  await page({ status: "expiring", q: "KJA" });
  expect(mocks.get).toHaveBeenCalledWith(VEHICLES, {
    params: { query: { q: "KJA", approval_ends_within_days: 14, limit: 25, offset: 0 } },
  });
  const row = within(screen.getByRole("table", { name: "Cars" })).getAllByRole("row")[1]!;
  expect(row).toHaveTextContent("Active");
  expect(row).toHaveTextContent("Approved until 1 Jan 2099");
  expect(screen.getByRole("searchbox", { name: "Plate, make or model" })).toHaveValue("KJA");
});

it("marks any active car whose approval has passed red, whatever the filter", async () => {
  mocks.routes[VEHICLES] = {
    items: [
      { ...car, approval_valid_until: new Date(Date.now() - DAY).toISOString() },
      { ...car, id: "v2", approval_valid_until: new Date(Date.now() + DAY).toISOString() },
      { ...car, id: "v3", status: "suspended", approval_valid_until: "2020-01-01T00:00:00Z" },
    ],
    total: 3,
  };
  await page({ status: "active" });
  const rows = within(screen.getByRole("table", { name: "Cars" }))
    .getAllByRole("row")
    .slice(1);
  const chip = (row: HTMLElement) => row.querySelector(".staff-chip");
  expect(chip(rows[0]!)).toHaveTextContent("Approval expired");
  expect(chip(rows[0]!)).toHaveAttribute("data-tone", "red");
  expect(chip(rows[1]!)).toHaveTextContent("Active");
  expect(chip(rows[1]!)).toHaveAttribute("data-tone", "quiet");
  // Only an active car's ended approval is news; a suspended car says Suspended.
  expect(chip(rows[2]!)).toHaveTextContent("Suspended");
});

it("searches all cars and opens each car on its driver's Cars tab", async () => {
  await page({ q: " KJA ", status: "active" });
  expect(mocks.get).toHaveBeenCalledWith(VEHICLES, {
    params: { query: { q: "KJA", status: "active", limit: 25, offset: 0 } },
  });
  expect(screen.getByRole("link", { name: "KJA-123" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1?tab=cars",
  );
  expect(screen.getByText("Toyota Corolla, blue")).toBeVisible();
  expect(screen.getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  expect(screen.getByText("Since Fri 20 Nov")).toBeVisible();
});

it("shows each car's job: since when, not started yet, or a dash", async () => {
  mocks.routes[VEHICLES] = {
    items: [
      { ...car, approval_valid_until: null },
      {
        ...car,
        id: "v2",
        status: "pending",
        driver_profile: { full_name: null },
        current_job: { campaign_id: "c2", campaign_name: "Garki Lunch", started_at: null },
      },
      { ...car, id: "v3", status: "scrapped", current_job: null },
    ],
    total: 3,
  };
  await page();
  const rows = within(screen.getByRole("table", { name: "Cars" }))
    .getAllByRole("row")
    .slice(1);
  expect(rows[0]).toHaveTextContent(/Since \w{3} 20 Nov/);
  expect(rows[1]).toHaveTextContent("Not started");
  expect(rows[1]).toHaveTextContent("In review");
  expect(within(rows[2]!).getByText("Unknown")).toBeVisible();
  expect(within(rows[2]!).queryByRole("link", { name: /Wuse|Garki/ })).toBeNull();
});

it("says Approval expired for a car the expiry check moved back to pending, unless its new documents are in review", async () => {
  const past = "2020-01-01T00:00:00Z";
  const lapsed = { ...car, id: "v1", status: "pending", approval_valid_until: past };
  const resent = {
    ...car,
    id: "v2",
    plate_number: "ABJ-714",
    status: "pending",
    approval_valid_until: past,
  };
  mocks.get.mockImplementation(
    async (_path: string, options: { params: { query: Record<string, unknown> } }) =>
      options.params.query.status === "pending"
        ? { data: { items: [resent], total: 1 } }
        : { data: { items: [lapsed, resent], total: 2 } },
  );
  await page({ status: "expired" });
  const [first, second] = within(screen.getByRole("table", { name: "Cars" }))
    .getAllByRole("row")
    .slice(1);
  expect(within(first!).getByText("Approval expired")).toHaveClass("staff-chip");
  expect(within(second!).getByText("In review")).toHaveClass("staff-chip");
});

it("never says Approval expired for a car the Approval expired filter wouldn't list", async () => {
  // Its papers were out of date when first sent, so no approval ever ended.
  mocks.get.mockImplementation(
    async (_path: string, options: { params: { query: Record<string, unknown> } }) =>
      options.params.query.status === "pending"
        ? { data: { items: [], total: 0 } }
        : {
            data: {
              items: [
                {
                  ...car,
                  status: "pending",
                  approval_valid_until: null,
                  work_block: "car_approval_expired",
                },
              ],
              total: 1,
            },
          },
  );
  await page();
  const [row] = within(screen.getByRole("table", { name: "Cars" }))
    .getAllByRole("row")
    .slice(1);
  expect(within(row!).getByText("Waiting for documents")).toHaveClass("staff-chip");
  expect(within(row!).queryByText("Approval expired")).toBeNull();
});

it("says In review only for a car the In review filter lists; another pending car waits for documents", async () => {
  const ready = { ...car, id: "v1", status: "pending", current_job: null };
  const notReady = {
    ...car,
    id: "v2",
    plate_number: "ABJ-714",
    status: "pending",
    current_job: null,
  };
  mocks.get.mockImplementation(
    async (_path: string, options: { params: { query: Record<string, unknown> } }) =>
      options.params.query.status === "pending"
        ? { data: { items: [ready], total: 1 } }
        : { data: { items: [ready, notReady], total: 2 } },
  );
  await page({ q: "A" });
  expect(mocks.get).toHaveBeenCalledWith(VEHICLES, {
    params: { query: { q: "A", status: "pending", limit: 100, offset: 0 } },
  });
  const [first, second] = within(screen.getByRole("table", { name: "Cars" }))
    .getAllByRole("row")
    .slice(1);
  expect(within(first!).getByText("In review")).toHaveClass("staff-chip");
  expect(within(second!).getByText("Waiting for documents")).toHaveClass("staff-chip");
  expect(second!.querySelector(".staff-chip")).not.toHaveAttribute("data-tone");

  // Not knowing (the ready list failed), the chip keeps the car's status.
  document.body.innerHTML = "";
  mocks.get.mockImplementation(
    async (_path: string, options: { params: { query: Record<string, unknown> } }) => {
      if (options.params.query.status === "pending") throw new Error("offline");
      return { data: { items: [notReady], total: 1 } };
    },
  );
  await page();
  expect(screen.getByText("In review", { selector: ".staff-chip" })).toBeVisible();
});

it("filters by status and search, and says when none match", async () => {
  mocks.routes[VEHICLES] = { items: [], total: 0 };
  await page({ q: "  KJA ", status: "suspended", offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith(VEHICLES, {
    params: { query: { q: "KJA", status: "suspended", limit: 25, offset: 25 } },
  });
  expect(screen.getByText('No match for "KJA".')).toBeVisible();
  expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/cars");
  document.body.innerHTML = "";
  await page({ status: "suspended" });
  expect(screen.getByText("No cars with this status.")).toBeVisible();
});

it("treats an unknown status, the old job lists and the old tabs as all cars", async () => {
  mocks.routes[VEHICLES] = { items: [], total: 0 };
  const queries: Record<string, string>[] = [
    { status: "flying" },
    { status: "inactive_7_days" },
    { tab: "offers" },
  ];
  for (const query of queries) {
    document.body.innerHTML = "";
    mocks.get.mockClear();
    await page(query);
    expect(mocks.get).toHaveBeenCalledWith(VEHICLES, {
      params: { query: { q: undefined, status: undefined, limit: 25, offset: 0 } },
    });
    expect(screen.getByText("No cars yet.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull();
  }
});

it("keeps the search and status filter when paging", async () => {
  mocks.routes[VEHICLES] = { items: [car], total: 60 };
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

it("says the car list is unavailable when it cannot be read", async () => {
  mocks.routes[VEHICLES] = new Error("offline");
  await page();
  expect(
    within(screen.getByRole("region", { name: "All cars" })).getByRole("alert"),
  ).toHaveTextContent("Couldn't load cars.");
});

it("offers Restore on suspended and retired cars to staff who manage drivers (D219)", async () => {
  mocks.caps = ["drivers.manage"];
  mocks.routes = {
    [VEHICLES]: {
      items: [
        car,
        { ...car, id: "v2", plate_number: "KJA-2", status: "suspended", current_job: null },
        { ...car, id: "v3", plate_number: "KJA-3", status: "inactive", current_job: null },
        { ...car, id: "v4", plate_number: "KJA-4", status: "pending", current_job: null },
      ],
      total: 4,
    },
  };
  await page();
  const table = within(screen.getByRole("table", { name: "Cars" }));
  expect(table.getByRole("columnheader", { name: "Action" })).toBeVisible();
  expect(table.getByRole("button", { name: "Restore KJA-2" })).toBeVisible();
  expect(table.getByRole("button", { name: "Restore KJA-3" })).toBeVisible();
  expect(table.queryByRole("button", { name: /KJA-123|KJA-4/ })).toBeNull();
  fireEvent.click(table.getByRole("button", { name: "Restore KJA-2" }));
  expect(screen.getByRole("dialog", { name: "Restore KJA-2?" })).toBeInTheDocument();
});

it("shows no Restore to staff who do not manage drivers", async () => {
  mocks.routes = {
    [VEHICLES]: { items: [{ ...car, status: "suspended", current_job: null }], total: 1 },
  };
  await page();
  const table = within(screen.getByRole("table", { name: "Cars" }));
  expect(table.queryByRole("columnheader", { name: "Action" })).toBeNull();
  expect(table.queryByRole("button")).toBeNull();
});
