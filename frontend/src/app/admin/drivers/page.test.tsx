import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn(), can: vi.fn(() => true) }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({ requireStaff: async () => ({ can: mocks.can }) }));
vi.mock("./actions", () => ({ resendSetupLinkAction: vi.fn() }));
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
  service_city: "Lagos",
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
  mocks.can.mockReturnValue(true);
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
    "City",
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
    ["suspended", "Suspended"],
    ["not_approved", "Not approved"],
  ]);
});

it("ignores the old tab parameter", async () => {
  render(await page({ tab: "suspended" }));
  expect(mocks.get.mock.calls[0]?.[1].params.query).toEqual({ limit: 25, offset: 0 });
});

it.each([
  ["applied", { stage: "applied" }],
  ["approved", { stage: "approved" }],
  ["available", { stage: "available" }],
  ["on_a_job", { stage: "on_a_job" }],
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
  // The date keeps its word on a phone row, where column names are hidden.
  expect(within(applied!).getByText("Applied", { selector: ".staff-chip" })).toBeVisible();
  expect(within(applied!).getByText("Since Fri 20 Nov")).toHaveClass("staff-sub");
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
  expect(within(first!).getByText("KJA-123 · Since Fri 20 Nov")).toHaveClass("staff-sub");
  expect(within(second!).getByText("KJA-123 · Not started")).toBeVisible();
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

it("tells an empty filter apart from no drivers at all", async () => {
  mocks.get.mockResolvedValue({ data: { items: [], total: 0 } });
  render(await page({ status: "suspended" }));
  expect(screen.getByText("No drivers match.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/drivers");
});

it("says a failed read is unavailable, never an empty list", async () => {
  mocks.get.mockRejectedValue(new Error("offline"));
  render(await page({ status: "available" }));
  expect(screen.queryByText("No drivers match.")).toBeNull();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/drivers?status=available",
  );
});
