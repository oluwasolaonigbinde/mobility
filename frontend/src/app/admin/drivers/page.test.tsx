import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  fleets: vi.fn(),
  can: vi.fn<(capability: string) => boolean>(() => true),
}));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({
    GET: (path: string, options: unknown) =>
      path === "/api/v1/admin/fleets" ? mocks.fleets(options) : mocks.get(path, options),
  }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({ requireStaff: async () => ({ can: mocks.can }) }));
vi.mock("./actions", () => ({ resendSetupLinkAction: vi.fn() }));
vi.mock("./fleet-owner-actions", () => ({ fleetStatusAction: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

import DriversPage from "./page";

const driver = {
  id: "d1",
  full_name: "Ada Obi",
  phone: "+2348030000000",
  email: "ada@example.com",
  usual_areas: ["jabi", "wuse_ii"],
  created_at: "2026-11-20T09:00:00Z",
  updated_at: "2026-11-21T09:00:00Z",
  login_status: "invited",
  onboarding_status: "active",
  stage: "approved",
  application_id: "app-1",
  account_setup: { state: "expired", sent_at: "2026-11-01T09:00:00Z" },
};
const page = (searchParams: Record<string, string>) =>
  DriversPage({ searchParams: Promise.resolve(searchParams) });

beforeEach(() => {
  mocks.get.mockReset().mockResolvedValue({ data: { items: [driver], total: 60 } });
  mocks.fleets.mockReset().mockResolvedValue({ data: { items: [], total: 0 } });
  mocks.can.mockReset().mockReturnValue(true);
});

const fleet = {
  id: "f1",
  name: "Eko Cabs",
  status: "suspended",
  contact_name: "Bola Ade",
  contact_email: "bola@eko.example",
  contact_phone: "+2348031111111",
};
const running = { ...fleet, id: "f2", name: "Sunrise Cabs", status: "active" };

const tabs = () => screen.queryByRole("navigation", { name: "Drivers and fleets" });

it("gives fleets a tab of their own, only once there is one", async () => {
  const { unmount } = render(await page({}));
  expect(mocks.fleets.mock.calls[0]![0].params.query).toEqual({ limit: 1, offset: 0 });
  expect(tabs()).toBeNull();
  unmount();
  mocks.fleets.mockResolvedValue({ data: { items: [fleet], total: 1 } });
  render(await page({}));
  expect(within(tabs()!).getByRole("link", { name: "Fleets" })).toHaveAttribute(
    "href",
    "/admin/drivers?tab=fleets",
  );
  // The fleets themselves are on that tab only.
  expect(screen.queryByRole("region", { name: "Fleets" })).toBeNull();
});

it("lists every fleet with its contact and status, to suspend or restore (D235)", async () => {
  const applied = { ...fleet, id: "f3", name: "Abuja Rides", status: "pending" };
  mocks.fleets.mockResolvedValue({ data: { items: [fleet, running, applied], total: 3 } });
  render(await page({ tab: "fleets" }));
  expect(mocks.fleets.mock.calls[0]![0].params.query).toEqual({ limit: 25, offset: 0 });
  // Search, Status and Add driver belong to the drivers.
  expect(mocks.get).not.toHaveBeenCalled();
  expect(screen.queryByRole("search")).toBeNull();
  expect(screen.queryByRole("link", { name: "Add driver" })).toBeNull();
  const [, eko, sunrise, abuja] = within(
    screen.getByRole("table", { name: "Fleets" }),
  ).getAllByRole("row");
  expect(eko).toHaveTextContent(/Eko Cabs.*Bola Ade.*bola@eko\.example.*\+2348031111111/);
  expect(within(eko!).getByText("Suspended")).toBeVisible();
  // The normal state is plain words, not a coloured chip.
  expect(within(sunrise!).getByText("Active")).toHaveAttribute("data-tone", "quiet");
  expect(within(abuja!).queryByRole("button")).toBeNull();
  const suspendFleet = within(sunrise!).getByRole("button", { name: "Suspend fleet" });
  expect(suspendFleet).toHaveClass("staff-link");
  fireEvent.click(suspendFleet);
  const suspend = within(screen.getByRole("dialog", { name: "Suspend Sunrise Cabs?" }));
  expect(suspend.getByText(/We email the owner\.$/)).toBeVisible();
  fireEvent.click(suspend.getByRole("button", { name: "Cancel" }));
  fireEvent.click(within(eko!).getByRole("button", { name: "Restore fleet" }));
  expect(screen.getByRole("dialog", { name: "Restore Eko Cabs?" })).toBeVisible();
});

it("pages the fleets on their own tab", async () => {
  mocks.fleets.mockResolvedValue({ data: { items: [fleet], total: 60 } });
  render(await page({ tab: "fleets", fleet_offset: "25" }));
  expect(mocks.fleets.mock.calls[0]![0].params.query).toEqual({ limit: 25, offset: 25 });
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/drivers?fleet_offset=50&tab=fleets",
  );
});

it("keeps each list's search and page while the other tab is open", async () => {
  mocks.fleets.mockResolvedValue({ data: { items: [fleet], total: 60 } });
  render(
    await page({
      tab: "fleets",
      fleet_offset: "25",
      status: "applied",
      q: "ada",
      offset: "50",
    }),
  );
  expect(within(tabs()!).getByRole("link", { name: "Drivers" })).toHaveAttribute(
    "href",
    "/admin/drivers?status=applied&q=ada&offset=50&fleet_offset=25",
  );
  expect(screen.getByRole("link", { name: /Previous/ })).toHaveAttribute(
    "href",
    "/admin/drivers?status=applied&q=ada&offset=50&tab=fleets",
  );
});

it("says when the fleets couldn't be read, never that there are none", async () => {
  mocks.fleets.mockRejectedValue(new Error("offline"));
  const { unmount } = render(await page({}));
  expect(screen.getByRole("link", { name: "Ada Obi" })).toBeVisible();
  expect(within(tabs()!).getByRole("link", { name: "Fleets" })).toBeVisible();
  unmount();
  render(await page({ tab: "fleets" }));
  const region = within(screen.getByRole("region", { name: "Fleets" }));
  expect(region.getByText("Couldn't load fleets.")).toBeVisible();
  expect(region.getByRole("link")).toHaveAttribute("href", "/admin/drivers?tab=fleets");
});

it("shows fleets without actions to staff who can't suspend or restore them", async () => {
  mocks.can.mockImplementation((capability) => capability !== "drivers.status");
  mocks.fleets.mockResolvedValue({ data: { items: [fleet, running], total: 2 } });
  render(await page({ tab: "fleets" }));
  const region = within(screen.getByRole("region", { name: "Fleets" }));
  expect(region.getByText("Sunrise Cabs")).toBeVisible();
  expect(region.queryByRole("button")).toBeNull();
});

it("opens on All drivers and keeps the search in paging", async () => {
  render(await page({ q: " Ada ", offset: "25" }));
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/drivers", {
    params: { query: { q: "Ada", limit: 25, offset: 25 } },
  });
  expect(screen.queryByRole("navigation", { name: "Driver stage" })).toBeNull();
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
  expect(screen.getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1",
  );
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/drivers?q=Ada&offset=50",
  );
});

it("shows one column set, with the action last", async () => {
  render(await page({}));
  expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
    "Driver",
    "Phone",
    "Usual areas",
    "Status",
    "Campaign",
    "Action",
  ]);
  expect(
    within(screen.getByRole("combobox", { name: "Status" }))
      .getAllByRole("option")
      .map((option) => [option.getAttribute("value"), option.textContent]),
  ).toEqual([
    ["", "All"],
    ["applied", "Applied"],
    ["approved", "Approved"],
    ["available", "Available"],
    ["on_a_job", "On a job"],
    ["needs_renewal", "Needs renewal"],
    ["suspended", "Suspended"],
    ["not_approved", "Not approved"],
  ]);
});

it("ignores a tab it doesn't have", async () => {
  render(await page({ tab: "suspended" }));
  expect(mocks.get.mock.calls[0]?.[1].params.query).toEqual({ limit: 25, offset: 0 });
});

it.each([
  ["applied", { stage: "applied" }],
  ["approved", { stage: "approved" }],
  ["available", { stage: "available" }],
  ["on_a_job", { stage: "on_a_job" }],
  ["needs_renewal", { stage: "needs_renewal" }],
  ["suspended", { onboarding_status: "suspended" }],
  ["not_approved", { onboarding_status: "rejected" }],
])("reads the %s status with its own filter and keeps it in paging", async (status, filter) => {
  render(await page({ status }));
  expect(mocks.get.mock.calls[0]?.[1].params.query).toEqual({ ...filter, limit: 25, offset: 0 });
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(status);
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    `/admin/drivers?status=${status}&offset=25`,
  );
});

it("gives every row its status chip and says what the chip alone does not", async () => {
  mocks.get.mockResolvedValue({
    data: {
      items: [
        { ...driver, id: "d1", stage: "applied", login_status: "pending", account_setup: null },
        {
          ...driver,
          id: "d2",
          full_name: "Bo Eze",
          stage: "applied",
          onboarding_status: "suspended",
        },
        { ...driver, id: "d3", full_name: "Chi Uba", stage: "suspended" },
        { ...driver, id: "d4", full_name: "Dayo Ade", stage: "approved" },
        {
          ...driver,
          id: "d5",
          full_name: "Ese Ike",
          stage: "available",
          login_status: "active",
        },
      ],
      total: 5,
    },
  });
  render(await page({}));
  const [applied, suspendedApplicant, suspended, approved, available] = screen
    .getAllByRole("row")
    .slice(1);
  // Every read answers with these rows here, so the applicant is on the review list.
  expect(within(applied!).getByText("Applied", { selector: ".staff-chip" })).toBeVisible();
  expect(within(applied!).getByText("Ready for review")).toHaveClass("staff-sub");
  // Suspended while the application is still open: the stronger state is the chip.
  expect(
    within(suspendedApplicant!).getByText("Suspended", { selector: ".staff-chip" }),
  ).toBeVisible();
  expect(within(suspendedApplicant!).getByText("Application still open")).toHaveClass("staff-sub");
  expect(within(suspendedApplicant!).queryByText("Applied")).toBeNull();
  expect(within(suspended!).getByText("Suspended")).toHaveClass("staff-chip");
  expect(within(suspended!).queryByText(/Applied/)).toBeNull();
  expect(within(approved!).getByText("Link expired")).toBeVisible();
  expect(within(available!).getByText("Available")).toHaveClass("staff-chip");
  expect(within(available!).queryByText("Active")).toBeNull();
  // A setup link is offered only to the approved driver still waiting for one.
  expect(screen.getAllByRole("button", { name: /link/ })).toHaveLength(1);
  expect(within(approved!).getByRole("button", { name: "Resend link" })).toBeVisible();
});

it("says what each applicant's application waits for, from the review lists", async () => {
  const applicant = { ...driver, stage: "applied", login_status: "invited", account_setup: null };
  mocks.get.mockImplementation(
    async (path: string, options: { params: { query: Record<string, unknown> } }) => {
      const { review } = options.params.query;
      if (path === "/api/v1/admin/vehicles")
        return { data: { items: [{ id: "v1", driver_profile_id: "d3" }], total: 1 } };
      if (review === "person") return { data: { items: [{ id: "d1" }], total: 1 } };
      if (review === "bank_check") return { data: { items: [{ id: "d2" }], total: 1 } };
      return {
        data: {
          items: [
            { ...applicant, id: "d1", full_name: "Ada Obi" },
            { ...applicant, id: "d2", full_name: "Bo Eze" },
            { ...applicant, id: "d3", full_name: "Chi Uba" },
            { ...applicant, id: "d4", full_name: "Dayo Ade" },
          ],
          total: 4,
        },
      };
    },
  );
  render(await page({ q: "a" }));
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/drivers", {
    params: { query: { stage: "applied", review: "person", q: "a", limit: 100, offset: 0 } },
  });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
    params: { query: { status: "pending", limit: 100, offset: 0 } },
  });
  const [ready, bank, car, driverDocs] = screen.getAllByRole("row").slice(1);
  expect(within(ready!).getByText("Ready for review")).toHaveClass("staff-sub");
  expect(within(bank!).getByText("Waiting for Finance's bank check")).toBeVisible();
  expect(within(car!).getByText("Car ready for review")).toBeVisible();
  expect(within(driverDocs!).getByText("Waiting for the driver's documents")).toBeVisible();
});

it("keeps the applied date when the review lists can't say where an application stands", async () => {
  const applicant = { ...driver, stage: "applied", login_status: "invited", account_setup: null };
  mocks.get.mockImplementation(
    async (path: string, options: { params: { query: Record<string, unknown> } }) => {
      if (path === "/api/v1/admin/vehicles") return { data: { items: [], total: 140 } };
      if (options.params.query.review) return { data: { items: [], total: 0 } };
      return { data: { items: [applicant], total: 1 } };
    },
  );
  render(await page({}));
  expect(screen.getByText("Since Fri 20 Nov")).toHaveClass("staff-sub");
  expect(screen.queryByText("Waiting for the driver's documents")).toBeNull();
});

it("says why an approved driver can't take jobs or needs renewal (D221)", async () => {
  mocks.get.mockResolvedValue({
    data: {
      items: [
        { ...driver, id: "d1", stage: "other", login_status: "suspended", work_blocks: [] },
        {
          ...driver,
          id: "d2",
          stage: "needs_renewal",
          login_status: "active",
          work_blocks: ["licence_expired", "car_approval_expired"],
        },
        {
          ...driver,
          id: "d3",
          stage: "other",
          login_status: "active",
          work_blocks: ["fleet_not_active"],
        },
      ],
      total: 3,
    },
  });
  render(await page({}));
  const [login, renewal, fleet] = screen.getAllByRole("row").slice(1);
  expect(within(login!).getByText("Can't take jobs")).toHaveClass("staff-chip");
  expect(login!.querySelector(".staff-chip")).not.toHaveAttribute("data-tone", "red");
  expect(within(login!).getByText("Login turned off")).toHaveClass("staff-sub");
  expect(within(renewal!).getByText("Needs renewal")).toHaveClass("staff-chip");
  expect(within(renewal!).getByText("Licence expired")).toHaveClass("staff-sub");
  expect(within(renewal!).getByText("Car approval expired")).toHaveClass("staff-sub");
  expect(within(fleet!).getByText("Can't take jobs")).toHaveClass("staff-chip");
  expect(within(fleet!).getByText("Fleet not active")).toHaveClass("staff-sub");
});

it("shows Not approved as the chip when the profile was refused but the stage says otherwise", async () => {
  mocks.get.mockResolvedValue({
    data: {
      items: [{ ...driver, stage: "applied", onboarding_status: "rejected" }],
      total: 1,
    },
  });
  render(await page({ status: "not_approved" }));
  expect(within(screen.getByRole("table")).getByText("Not approved")).toHaveClass("staff-chip");
  expect(within(screen.getByRole("table")).getByText("Application still open")).toHaveClass(
    "staff-sub",
  );
});

it("shows which campaign and car each driver is on, and since when", async () => {
  const job = {
    assignment_id: "a1",
    campaign_id: "c1",
    campaign_name: "Wuse Blitz",
    vehicle_id: "v1",
    plate: "KJA-123",
    started_at: "2026-11-20T09:00:00Z",
  };
  mocks.get.mockResolvedValue({
    data: {
      items: [
        { ...driver, stage: "on_a_job", login_status: "active", current_job: job },
        {
          ...driver,
          id: "d2",
          stage: "on_a_job",
          login_status: "active",
          current_job: { ...job, started_at: null },
        },
        { ...driver, id: "d3", stage: "available", login_status: "active" },
      ],
      total: 3,
    },
  });
  render(await page({ status: "on_a_job" }));
  const [first, second, third] = screen.getAllByRole("row").slice(1);
  expect(within(first!).getByText("KJA-123")).toHaveClass("staff-sub");
  expect(within(first!).getByText("Since Fri 20 Nov")).toHaveClass("staff-sub");
  expect(within(second!).getByText("Not started")).toBeVisible();
  expect(third).toHaveTextContent("—");
  expect(screen.getAllByRole("link", { name: "Wuse Blitz" })[0]).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  // No row needs a setup link, so there is no Action column.
  expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
});

it("offers a new setup link only to staff who manage drivers", async () => {
  render(await page({ status: "approved" }));
  expect(screen.getByText("Link expired")).toBeVisible();
  expect(screen.getByRole("button", { name: "Resend link" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Add driver" })).toBeVisible();

  mocks.can.mockReturnValue(false);
  render(await page({ status: "approved" }));
  expect(screen.getAllByRole("button", { name: "Resend link" })).toHaveLength(1);
});

it("offers a first setup link, not a resend, when none was ever issued", async () => {
  mocks.get.mockResolvedValue({
    data: { items: [{ ...driver, account_setup: { state: "none", sent_at: null } }], total: 1 },
  });
  render(await page({ status: "approved" }));
  expect(screen.getByText("Not set up")).toBeVisible();
  expect(screen.getByRole("button", { name: "Send link" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Resend link" })).toBeNull();
});

it("offers the setup link to a driver who needs renewal, so they can sign in to renew (D221)", async () => {
  mocks.get.mockResolvedValue({
    data: {
      items: [{ ...driver, stage: "needs_renewal", work_blocks: ["licence_expired"] }],
      total: 1,
    },
  });
  render(await page({ status: "needs_renewal" }));
  expect(screen.getByText("Licence expired")).toBeVisible();
  expect(screen.getByRole("button", { name: "Resend link" })).toBeVisible();
});

it("tells an empty filter apart from no drivers at all", async () => {
  mocks.get.mockResolvedValue({ data: { items: [], total: 0 } });
  render(await page({ status: "suspended" }));
  expect(screen.getByText("No drivers with this status.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/drivers");
  expect(screen.queryByRole("link", { name: /Search cars/ })).toBeNull();
});

it("carries a search that finds no driver over to Cars, where a plate is found", async () => {
  mocks.get.mockResolvedValue({ data: { items: [], total: 0 } });
  render(await page({ q: "ABJ-482" }));
  expect(screen.getByText('No match for "ABJ-482".')).toBeVisible();
  expect(screen.getByRole("link", { name: "Search cars for ‘ABJ-482’" })).toHaveAttribute(
    "href",
    "/admin/cars?q=ABJ-482",
  );
});

it("says a failed read is unavailable, never an empty list", async () => {
  mocks.get.mockRejectedValue(new Error("offline"));
  render(await page({ status: "available" }));
  expect(screen.queryByText(/^No /)).toBeNull();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/drivers?status=available",
  );
});
