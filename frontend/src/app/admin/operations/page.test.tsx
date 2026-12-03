import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  departments: ["operations"] as string[],
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({
    user: { id: "staff" },
    staff: { departments: mocks.departments, capabilities: [] },
  }),
}));
vi.mock("@/lib/staff/counts", async (original) => ({
  ...(await original<typeof import("@/lib/staff/counts")>()),
  readSourceCounts: async () => ({
    campaigns: 1,
    changes: 0,
    jobs_to_start: 2,
    tracking_alerts: 0,
    cancellation_requests: 0,
  }),
}));

import TodayPage from "./page";

const now = Date.now();
const inDays = (days: number) => new Date(now + days * 86_400_000).toISOString();

beforeEach(() => {
  mocks.departments = ["operations"];
  mocks.get.mockReset().mockImplementation(async (path: string, options) => {
    const query = options?.params?.query ?? {};
    if (path.endsWith("/operations-summary"))
      return {
        data: {
          figures: {
            active_campaigns: 4,
            cars_drove_today: 7,
            cars_on_jobs: 9,
            drivers_available: 0,
            offers_waiting: 2,
          },
        },
      };
    if (path.endsWith("/campaigns/pending-review"))
      return {
        data: {
          items: [
            {
              id: "c1",
              name: "Wuse Blitz",
              organization: { name: "PalmPay" },
              created_at: inDays(-2),
            },
          ],
          total: 1,
        },
      };
    if (path.endsWith("/campaign-assignments") && query.attention === "inactive_car")
      return { data: { items: [], total: 3 } };
    if (path.endsWith("/campaign-assignments") && query.attention === "car_approval_expired")
      return { data: { items: [], total: 0 } };
    if (path.endsWith("/admin/campaigns") && query.starts_or_ends_within_days)
      return {
        data: {
          items: [
            {
              id: "c2",
              name: "Ikeja Push",
              start_at: inDays(2),
              end_at: inDays(40),
              job_counts: { active: 5 },
            },
          ],
          total: 1,
        },
      };
    return { data: { items: [], total: 0 } };
  });
});

it("shows the fleet figures, linking only counts with an exact list", async () => {
  render(await TodayPage({ searchParams: Promise.resolve({}) }));
  const band = within(screen.getByRole("region", { name: "Fleet today" }));
  const active = band.getByRole("link", { name: "4" });
  expect(active).toHaveAttribute("href", "/admin/campaigns?tab=active");
  // A linked figure keeps the figure's own type; only the arrow marks the link.
  expect(active).not.toHaveClass("staff-link");
  expect(active.closest("dd")).toHaveClass("staff-figure-value");
  expect(band.getByText("of 9 on jobs")).toBeVisible();
  // Zero and plain counts are not links.
  expect(band.getAllByRole("link")).toHaveLength(1);
});

it("lists what needs Operations with a filter per list, and car problems apart from the count", async () => {
  render(await TodayPage({ searchParams: Promise.resolve({}) }));
  const chips = within(screen.getByRole("navigation", { name: "Needs you" }));
  expect(chips.getByRole("link", { name: /All/ })).toHaveTextContent("3");
  expect(chips.queryByRole("link", { name: /Change requests/ })).toBeNull();
  expect(chips.getByRole("link", { name: /Jobs to start/ })).toHaveAttribute(
    "href",
    "/admin/operations?source=jobs_to_start",
  );
  expect(chips.getAllByRole("link")).toHaveLength(3);
  const cars = within(screen.getByRole("region", { name: "Cars to check" }));
  const inactive = cars.getByRole("link", { name: /Inactive 7 days/ });
  expect(inactive).toHaveAttribute("href", "/admin/cars?tab=inactive");
  expect(inactive).toHaveTextContent("3 cars");
  expect(cars.queryByRole("link", { name: /Approval expired/ })).toBeNull();
  expect(screen.getByRole("link", { name: /Wuse Blitz/ })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1",
  );
});

it("groups the next 7 days by day", async () => {
  render(await TodayPage({ searchParams: Promise.resolve({}) }));
  const week = within(screen.getByRole("region", { name: "Next 7 days" }));
  expect(week.getByText("Starts")).toBeVisible();
  expect(week.getByRole("link", { name: "Ikeja Push" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c2",
  );
  expect(week.getByText("5 cars")).toBeVisible();
  expect(week.queryByText("Ends")).toBeNull();
});

it("tells staff from another department whose page this is", async () => {
  mocks.departments = ["finance"];
  render(await TodayPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("heading", { name: "This belongs to Operations" })).toBeVisible();
  expect(mocks.get).not.toHaveBeenCalled();
});

it("lists an advertiser's cancellation request as Operations' to decide, opening its campaign", async () => {
  const base = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string, options) =>
    path.endsWith("/admin/complaints") && options?.params?.query?.queue === "with_operations"
      ? {
          data: {
            items: [
              {
                id: "m1",
                campaign_id: "c3",
                party_name: "Lagoon Fitness",
                reference_label: "Lekki launch",
                created_at: inDays(-1),
              },
            ],
            total: 1,
          },
        }
      : base(path, options),
  );
  render(await TodayPage({ searchParams: Promise.resolve({ source: "cancellation_requests" }) }));
  expect(screen.getByRole("link", { name: /Lekki launch/ })).toHaveAttribute(
    "href",
    "/admin/campaigns/c3?request=m1",
  );
  expect(screen.getByText(/Cancellation asked · Lagoon Fitness/)).toBeVisible();
});
