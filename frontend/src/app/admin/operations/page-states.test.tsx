import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { shortDay } from "@/lib/staff/format";

type Route = { data: unknown } | Error;
type Options = {
  params?: { query?: { attention?: string }; path?: { campaign_id?: string } };
};
const mocks = vi.hoisted(() => ({
  routes: {} as Record<string, unknown>,
  counts: undefined as Record<string, number> | undefined,
}));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({
    GET: async (path: string, options?: Options) => {
      const only = options?.params?.query?.attention ?? options?.params?.path?.campaign_id;
      const key = only ? `${path}?${only}` : path;
      const value = mocks.routes[key] as Route | undefined;
      if (value instanceof Error) throw value;
      return value ?? { data: { items: [], total: 0 } };
    },
  }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({
    user: { id: "staff" },
    staff: { departments: ["operations"], capabilities: [] },
  }),
}));
vi.mock("@/lib/staff/counts", async (original) => ({
  ...(await original<typeof import("@/lib/staff/counts")>()),
  readSourceCounts: async () => mocks.counts,
}));

import TodayPage from "./page";

const now = Date.now();
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const inDays = (days: number) => new Date(now + days * 86_400_000).toISOString();
const campaign = (id: string, name: string, hoursAgo: number) => ({
  id,
  name,
  organization: { name: "PalmPay" },
  created_at: ago(hoursAgo),
  submitted_at: null,
});
const offline = () => new ApiError(503, { code: "unavailable", message: "down" });

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.counts = {
    campaigns: 2,
    changes: 1,
    designs_to_print: 0,
    jobs_to_fit: 0,
    jobs_to_start: 0,
    tracking_alerts: 1,
  };
  mocks.routes = {
    "/api/v1/admin/operations-summary": {
      data: {
        figures: {
          active_campaigns: 0,
          cars_drove_today: 3,
          cars_on_jobs: null,
          drivers_available: 2,
          offers_waiting: 1,
        },
      },
    },
    "/api/v1/admin/campaigns/pending-review": {
      data: {
        items: [campaign("c1", "Wuse Blitz", 30), campaign("c2", "Ikeja Push", 5)],
        total: 2,
      },
    },
    "/api/v1/admin/campaign-change-requests/pending": {
      data: {
        items: [
          {
            id: "r1",
            campaign_id: "c9",
            campaign_name: "Lekki Lights",
            created_at: ago(30),
          },
        ],
        total: 1,
      },
    },
    "/api/v1/admin/campaign-assignments?inactive_car": { data: { items: [], total: 0 } },
    "/api/v1/admin/campaign-assignments?car_approval_expired": { data: { items: [], total: 1 } },
    "/api/v1/admin/campaigns": { data: { items: [], total: 0 } },
  };
});

async function renderPage(searchParams: { source?: string; offset?: string } = {}) {
  render(await TodayPage({ searchParams: Promise.resolve(searchParams) }));
}

it("merges the lists oldest first, breaking a tie by record, with each row's day and link", async () => {
  await renderPage();
  // One table: Type, the name (the campaign or driver, never the kind again), Date.
  const table = within(screen.getByRole("region", { name: "To do" })).getByRole("table", {
    name: "To do",
  });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["Type", "Campaign or driver", "Date"]);
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows.map((row) => within(row).getByRole("link").getAttribute("href"))).toEqual([
    "/admin/campaigns/c1",
    "/admin/campaigns/c9?tab=changes",
    "/admin/campaigns/c2",
  ]);
  expect(within(rows[1]!).getAllByRole("cell")[0]).toHaveTextContent(/^Change request$/);
  expect(rows[1]).toHaveTextContent("Lekki Lights");
  // The day the row's wait began, with its event: never a running duration.
  expect(within(rows[1]!).getAllByRole("cell")[1]).toHaveTextContent(/^Lekki Lights$/);
  expect(within(rows[0]!).getAllByRole("cell")[1]).toHaveTextContent(/^Wuse Blitz$/);
  expect(within(rows[1]!).getAllByRole("cell")[2]).toHaveTextContent(
    `Requested ${shortDay(ago(30))}`,
  );
  expect(within(rows[0]!).getAllByRole("cell")[0]).toHaveTextContent(/^Campaign to approve$/);
  expect(rows[2]).not.toHaveTextContent(/\d+ (hours?|days?)\b/);
  // Every kind was read and nothing is cut off: no "oldest of" line.
  expect(screen.queryByText(/oldest of/)).toBeNull();
  // No "running jobs" note without a count.
  const band = within(screen.getByRole("region", { name: "Now" }));
  expect(band.getByRole("link", { name: "2" })).toHaveAttribute(
    "href",
    "/admin/drivers?status=available",
  );
  expect(band.queryByText(/running jobs/)).toBeNull();
  // Car approval expired is shown alone when every car on a job is driving.
  const cars = within(screen.getByRole("region", { name: "Jobs to check" }));
  const expired = cars.getByRole("link", { name: /Car approval expired/ });
  expect(expired).toHaveTextContent("1 car");
  expect(expired).toHaveAttribute("href", "/admin/jobs?status=car_approval_expired");
  expect(cars.queryByRole("link", { name: /Not driving/ })).toBeNull();
});

it("names each list that failed to load above the rows that did", async () => {
  mocks.routes["/api/v1/admin/payouts/automatic/alerts"] = offline();
  await renderPage();
  const needs = within(screen.getByRole("region", { name: "To do" }));
  expect(needs.getByText("Couldn't load tracking alerts.")).toBeVisible();
  expect(needs.getByRole("link", { name: /Wuse Blitz/ })).toBeVisible();
});

it("shows the whole list as unavailable when a row's details are incomplete", async () => {
  mocks.routes["/api/v1/admin/campaigns/pending-review"] = {
    data: { items: [campaign("c1", " ", 3)], total: 1 },
  };
  await renderPage();
  const needs = within(screen.getByRole("region", { name: "To do" }));
  expect(needs.getByText("Couldn't load this list.")).toBeVisible();
  expect(needs.queryByRole("link", { name: /Wuse|Ikeja/ })).toBeNull();
});

it("says there is nothing to do, keeps a chosen empty filter and hides jobs to check at zero", async () => {
  mocks.counts = {
    campaigns: 0,
    changes: 0,
    designs_to_print: 0,
    jobs_to_fit: 0,
    jobs_to_start: 0,
    tracking_alerts: 0,
    cancellation_requests: 0,
  };
  mocks.routes["/api/v1/admin/campaigns/pending-review"] = { data: { items: [], total: 0 } };
  mocks.routes["/api/v1/admin/campaign-change-requests/pending"] = {
    data: { items: [], total: 0 },
  };
  mocks.routes["/api/v1/admin/campaign-assignments?car_approval_expired"] = {
    data: { items: [], total: 0 },
  };
  await renderPage({ source: "jobs_to_start" });
  const chips = within(screen.getByRole("navigation", { name: "To do" }));
  expect(chips.getAllByRole("link").map((link) => link.textContent)).toEqual([
    expect.stringContaining("All"),
    expect.stringContaining("Jobs ready to start"),
  ]);
  expect(chips.getByRole("link", { name: /Jobs ready to start/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByText("Nothing to do.")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Jobs to check" })).toBeNull();
});

it("says which rows All shows when more wait than one page, only when every kind was read", async () => {
  const many = Array.from({ length: 25 }, (_, index) =>
    campaign(`k${index}`, `Campaign ${index}`, 100 - index),
  );
  mocks.routes["/api/v1/admin/campaigns/pending-review"] = { data: { items: many, total: 59 } };
  await renderPage();
  // 59 campaigns plus 1 change request wait; the page shows the 25 oldest.
  expect(screen.getByText("The 25 oldest of 60. Choose a kind to see the rest.")).toBeVisible();
  document.body.innerHTML = "";
  mocks.routes["/api/v1/admin/payouts/automatic/alerts"] = offline();
  await renderPage();
  // A kind could not be read, so the total is unknown: the line is not shown.
  expect(screen.queryByText(/oldest of/)).toBeNull();
});

it("pages one chosen list from its own read", async () => {
  mocks.routes["/api/v1/admin/campaigns/pending-review"] = {
    data: { items: [campaign("c3", "Garki Run", 50)], total: 26 },
  };
  await renderPage({ source: "campaigns", offset: "25" });
  const needs = within(screen.getByRole("region", { name: "To do" }));
  expect(needs.getByRole("link", { name: /Garki Run/ })).toHaveAttribute(
    "href",
    "/admin/campaigns/c3",
  );
  expect(needs.queryByRole("link", { name: /Lekki Lights/ })).toBeNull();
  expect(needs.getByRole("link", { name: /Prev/ })).toHaveAttribute(
    "href",
    "/admin/operations?source=campaigns",
  );
});

it("offers a retry on the chosen page when its list fails, and ignores an unknown filter", async () => {
  mocks.routes["/api/v1/admin/campaigns/pending-review"] = offline();
  await renderPage({ source: "campaigns", offset: "50" });
  const needs = within(screen.getByRole("region", { name: "To do" }));
  expect(needs.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/operations?source=campaigns&offset=50",
  );
  expect(needs.queryByRole("navigation", { name: "Pagination" })).toBeNull();

  document.body.innerHTML = "";
  await renderPage({ source: "payments", offset: "-3" });
  expect(
    within(screen.getByRole("navigation", { name: "To do" })).getByRole("link", {
      name: /All/,
    }),
  ).toHaveAttribute("aria-current", "page");
});

it("shows failed figures, a failed week and failed car counts as unavailable", async () => {
  mocks.counts = undefined;
  mocks.routes["/api/v1/admin/operations-summary"] = offline();
  mocks.routes["/api/v1/admin/campaigns"] = offline();
  mocks.routes["/api/v1/admin/campaign-assignments?car_approval_expired"] = offline();
  await renderPage();
  // One line for the four figures, not the same word four times.
  expect(screen.queryByRole("region", { name: "Now" })).toBeNull();
  expect(screen.queryByText("Unavailable")).toBeNull();
  expect(screen.getByText("Couldn't load the figures.")).toBeVisible();
  const week = within(screen.getByRole("region", { name: "Next 7 days" }));
  expect(week.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/operations",
  );
  expect(screen.queryByRole("region", { name: "Jobs to check" })).toBeNull();
});

it("never says there is nothing to do while a list couldn't be read", async () => {
  mocks.routes["/api/v1/admin/campaigns/pending-review"] = offline();
  mocks.routes["/api/v1/admin/campaign-change-requests/pending"] = offline();
  await renderPage();
  expect(screen.getByText("Couldn't load campaigns to approve and change requests.")).toBeVisible();
  expect(screen.queryByText("Nothing to do.")).toBeNull();
});

it("says once that the to-do list couldn't load when every kind failed", async () => {
  for (const path of [
    "/api/v1/admin/campaigns/pending-review",
    "/api/v1/admin/campaign-change-requests/pending",
    "/api/v1/admin/complaints",
    "/api/v1/admin/campaigns",
    "/api/v1/admin/campaign-assignments?jobs_to_fit",
    "/api/v1/admin/campaign-assignments?jobs_to_start",
    "/api/v1/admin/payouts/automatic/alerts",
  ])
    mocks.routes[path] = offline();
  await renderPage();
  expect(screen.getByText("Couldn't load the to-do list.")).toBeVisible();
});

it("says one unreadable figure is Unavailable beside the others", async () => {
  mocks.routes["/api/v1/admin/operations-summary"] = {
    data: { figures: { active_campaigns: null, cars_drove_today: 3, drivers_available: 2 } },
  };
  await renderPage();
  const band = within(screen.getByRole("region", { name: "Now" }));
  expect(band.getByText("Active campaigns").parentElement).toHaveTextContent("Unavailable");
  expect(band.getByRole("link", { name: "2" })).toBeVisible();
});

it("puts jobs to check before the week's plans", async () => {
  await renderPage();
  const problems = screen.getByRole("heading", { name: "Jobs to check" });
  const plans = screen.getByRole("heading", { name: "Next 7 days" });
  expect(problems.compareDocumentPosition(plans)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it("groups starts and ends by day and leaves out dates outside the week", async () => {
  mocks.routes["/api/v1/admin/campaigns"] = {
    data: {
      items: [
        {
          id: "a",
          name: "Abuja Ends",
          start_at: null,
          end_at: inDays(3),
          job_counts: { accepted: 0, running: 1 },
        },
        {
          id: "b",
          name: "Bida Starts",
          start_at: inDays(3),
          end_at: "not a date",
          job_counts: { accepted: 0, running: 0 },
        },
        {
          id: "c",
          name: "Calabar Past",
          start_at: inDays(-2),
          end_at: inDays(9),
          job_counts: { accepted: 4, running: 0 },
        },
        {
          id: "d",
          name: "Delta Soon",
          start_at: inDays(1),
          end_at: null,
          job_counts: { accepted: 2, running: 0 },
        },
      ],
      total: 4,
    },
  };
  await renderPage();
  const week = screen.getByRole("region", { name: "Next 7 days" });
  const days = week.querySelectorAll(".staff-day");
  expect(days).toHaveLength(2);
  expect(within(days[0] as HTMLElement).getByRole("link", { name: "Delta Soon" })).toBeVisible();
  const later = within(days[1] as HTMLElement);
  expect(
    later
      .getAllByRole("link")
      .map((link) => link.textContent)
      .sort(),
  ).toEqual(["Abuja Ends", "Bida Starts"]);
  expect(later.getByText("Ends")).toBeVisible();
  expect(later.getByText("Starts")).toBeVisible();
  // Ending: cars on running jobs; starting: the cars accepted for it.
  expect(later.getByText("1 car running")).toBeVisible();
  expect(later.getByText("0 cars accepted")).toBeVisible();
  expect(within(week).queryByText("Calabar Past")).toBeNull();
});

it("says how short of its guarantee a campaign about to end is, and asks for no other", async () => {
  const running = (id: string, starts: number, ends: number) => ({
    id,
    name: id,
    start_at: inDays(starts),
    end_at: inDays(ends),
    job_counts: { accepted: 0, running: 5 },
  });
  const guarantee = (id: string) => `/api/v1/admin/campaigns/{campaign_id}/guarantee?${id}`;
  mocks.routes["/api/v1/admin/campaigns"] = {
    data: {
      items: [
        running("Short", -9, 2),
        running("Met", -9, 3),
        running("Without", -9, 4),
        running("Unread", -9, 5),
        running("Begins", 1, 20),
      ],
      total: 5,
    },
  };
  const count = (delivered_car_days: number) => ({
    data: { promised_car_days: 60, delivered_car_days },
  });
  mocks.routes[guarantee("Short")] = count(3);
  mocks.routes[guarantee("Met")] = count(62);
  mocks.routes[guarantee("Without")] = new ApiError(404, { code: "NOT_FOUND", message: "x" });
  mocks.routes[guarantee("Unread")] = offline();
  mocks.routes[guarantee("Begins")] = count(0);
  await renderPage();
  const week = within(screen.getByRole("region", { name: "Next 7 days" }));
  const row = (name: string) => week.getByRole("link", { name }).closest("li")!;
  expect(row("Short")).toHaveTextContent("5 cars running57 car-days short");
  expect(row("Met")).toHaveTextContent(/5 cars running$/);
  expect(row("Without")).toHaveTextContent(/5 cars running$/);
  expect(row("Unread")).toHaveTextContent("5 cars runningGuarantee unavailable");
  expect(row("Begins")).toHaveTextContent(/0 cars accepted$/);
});

it("says when no campaign starts or ends this week", async () => {
  mocks.routes["/api/v1/admin/campaigns"] = {
    data: {
      items: [
        {
          id: "a",
          name: "Far Off",
          start_at: inDays(20),
          end_at: inDays(40),
          job_counts: { accepted: 1, running: 0 },
        },
      ],
      total: 1,
    },
  };
  await renderPage();
  expect(screen.getByText("No campaigns start or end this week.")).toBeVisible();
});
