import { render, screen } from "@testing-library/react";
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
  application_id: "app-1",
  account_setup: { state: "expired", sent_at: "2026-11-01T09:00:00Z" },
};
const page = (searchParams: Record<string, string>) =>
  DriversPage({ searchParams: Promise.resolve(searchParams) });

beforeEach(() => {
  mocks.get.mockReset().mockResolvedValue({ data: { items: [driver], total: 60 } });
  mocks.can.mockReturnValue(true);
});

it("opens on Applied and keeps the search in paging", async () => {
  render(await page({ q: " Ada ", offset: "25" }));
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/drivers", {
    params: { query: { stage: "applied", q: "Ada", limit: 25, offset: 25 } },
  });
  expect(screen.getByRole("link", { name: "Applied" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1",
  );
  expect(screen.getByRole("columnheader", { name: "Applied" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/drivers?q=Ada&offset=50",
  );
});

it("keeps Finance's bank checks to that set through search and paging", async () => {
  render(await page({ review: "bank_check", q: "Tobi", offset: "25" }));
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/drivers", {
    params: { query: { review: "bank_check", q: "Tobi", limit: 25, offset: 25 } },
  });
  expect(screen.getByRole("link", { name: "Bank checks" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Bank checks" })).toHaveAttribute(
    "href",
    "/admin/drivers?review=bank_check",
  );
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/drivers?review=bank_check&q=Tobi&offset=50",
  );
  expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute(
    "href",
    "/admin/drivers?review=bank_check&q=Tobi",
  );
  expect(document.querySelector('input[name="review"]')).toHaveValue("bank_check");
  expect(screen.getByRole("columnheader", { name: "Waiting since" })).toBeVisible();
});

it("shows the bank checks tab only to a login that checks bank details", async () => {
  mocks.can.mockImplementation(((cap: string) => cap !== "bank.manage") as () => boolean);
  render(await page({}));
  expect(screen.queryByRole("link", { name: "Bank checks" })).toBeNull();
});

it.each([
  ["approved", { stage: "approved" }],
  ["available", { stage: "available" }],
  ["on_a_job", { stage: "on_a_job" }],
  ["suspended", { onboarding_status: "suspended" }],
  ["not_approved", { onboarding_status: "rejected" }],
])("reads the %s tab with its own filter", async (tab, filter) => {
  render(await page({ tab }));
  expect(mocks.get.mock.calls[0]?.[1].params.query).toMatchObject(filter);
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
        { ...driver, current_job: job },
        { ...driver, id: "d2", current_job: { ...job, started_at: null } },
      ],
      total: 2,
    },
  });
  render(await page({ tab: "on_a_job" }));
  const [first, second] = screen.getAllByRole("row").slice(1);
  expect(first).toHaveTextContent("Ada ObiWuse BlitzKJA-123Fri 20 Nov");
  expect(second).toHaveTextContent("Not started");
  expect(screen.getAllByRole("link", { name: "Wuse Blitz" })[0]).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  expect(screen.queryByRole("columnheader", { name: "Phone" })).toBeNull();
});

it("offers a new setup link on Approved only to staff who manage drivers", async () => {
  render(await page({ tab: "approved" }));
  expect(screen.getByText("Link expired")).toBeVisible();
  expect(screen.getByRole("button", { name: "Resend link" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Add driver" })).toBeVisible();

  mocks.can.mockReturnValue(false);
  render(await page({ tab: "approved" }));
  expect(screen.getAllByRole("button", { name: "Resend link" })).toHaveLength(1);
});

it("offers a first setup link, not a resend, when none was ever issued", async () => {
  mocks.get.mockResolvedValue({
    data: { items: [{ ...driver, account_setup: { state: "none", sent_at: null } }], total: 1 },
  });
  render(await page({ tab: "approved" }));
  expect(screen.getByText("Not set up")).toBeVisible();
  expect(screen.getByRole("button", { name: "Send link" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Resend link" })).toBeNull();
});

it("says a failed read is unavailable, never an empty list", async () => {
  mocks.get.mockRejectedValue(new Error("offline"));
  render(await page({ tab: "available" }));
  expect(screen.queryByText("No drivers here.")).toBeNull();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/drivers?tab=available",
  );
});
