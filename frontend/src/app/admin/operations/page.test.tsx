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
    designs_to_print: 0,
    jobs_to_fit: 0,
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
              job_counts: { accepted: 5, running: 0 },
            },
          ],
          total: 1,
        },
      };
    return { data: { items: [], total: 0 } };
  });
});

it("names the page Dashboard and its figures Now, linking each count with an exact list", async () => {
  render(await TodayPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  // The figures are named for a screen reader, with no heading of their own on the page.
  expect(screen.queryByRole("heading", { name: "Now" })).toBeNull();
  const band = within(screen.getByRole("region", { name: "Now" }));
  const active = band.getByRole("link", { name: "4" });
  expect(active).toHaveAttribute("href", "/admin/campaigns?status=active");
  // A linked figure keeps the figure's own type, underlined with the arrow, on the whole tile.
  expect(active).not.toHaveClass("staff-link");
  expect(active.closest("dd")).toHaveClass("staff-figure-value");
  expect(active.closest(".staff-figure")).toHaveAttribute("data-link");
  expect(band.getByText("of 9 cars on running jobs")).toBeVisible();
  // Offers waiting opens Jobs > Offer sent, which reads the same rule; zero still opens its list.
  expect(band.getByRole("link", { name: "2" })).toHaveAttribute(
    "href",
    "/admin/jobs?status=offer_sent",
  );
  expect(band.getByRole("link", { name: "0" })).toHaveAttribute(
    "href",
    "/admin/drivers?status=available",
  );
  // Cars that drove today has no list of its own: plain.
  expect(band.getAllByRole("link")).toHaveLength(3);
  expect(band.getByText("7").closest(".staff-figure")).not.toHaveAttribute("data-link");
});

it("lists what needs Operations with a filter per list, and job problems apart from the count", async () => {
  render(await TodayPage({ searchParams: Promise.resolve({}) }));
  const chips = within(screen.getByRole("navigation", { name: "To do" }));
  expect(chips.getByRole("link", { name: /All/ })).toHaveTextContent("3");
  expect(chips.queryByRole("link", { name: /Change requests/ })).toBeNull();
  expect(chips.getByRole("link", { name: /Jobs ready to start/ })).toHaveAttribute(
    "href",
    "/admin/operations?source=jobs_to_start",
  );
  expect(chips.getAllByRole("link")).toHaveLength(3);
  const cars = within(screen.getByRole("region", { name: "Jobs to check" }));
  const inactive = cars.getByRole("link", { name: /Not driving 7\+ days/ });
  expect(inactive).toHaveAttribute("href", "/admin/jobs?status=not_driving");
  expect(inactive).toHaveTextContent("3 cars");
  expect(cars.queryByRole("link", { name: /Car approval expired/ })).toBeNull();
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
  // A campaign about to start shows the cars accepted for it.
  expect(week.getByText("5 cars accepted")).toBeVisible();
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
  // The chosen chip says what every row is, so no Type column repeats it; the line says who asked.
  expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "Campaign or driver",
    "Date",
  ]);
  expect(screen.getByText("From Lagoon Fitness")).toHaveClass("staff-sub");
  expect(screen.queryByText(/Cancellation asked/)).toBeNull();
});
