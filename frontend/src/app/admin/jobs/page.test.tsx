import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn(), caps: [] as string[] }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({ can: (cap: string) => mocks.caps.includes(cap) }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/jobs",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../assignments/actions", () => ({ cancelJobAction: vi.fn(), startJobAction: vi.fn() }));

import { resolveServerTree } from "@/test/server-tree";
import JobsPage from "./page";

const LIST = "/api/v1/admin/campaign-assignments";
const READINESS = "/api/v1/admin/campaign-assignments/{assignment_id}/readiness";
const DAY = 86_400_000;

const base = {
  id: "job-1",
  driver_profile_id: "d1",
  campaign_id: "c1",
  status: "active",
  driver_profile: { full_name: "Ada Obi" },
  vehicle: { plate_number: "KJA-123" },
  campaign: { id: "c1", name: "Wuse Blitz" },
  activated_at: "2026-11-20T09:00:00Z",
  activity_flags: [],
};
const offer = {
  ...base,
  id: "offer-1",
  status: "offered",
  offered_at: "2026-12-05T09:00:00Z",
  expires_at: "2026-12-08T09:00:00Z",
};
const blocked = {
  ...base,
  id: "job-2",
  status: "accepted",
  photos_approved_at: "2026-12-02T10:00:00Z",
  readiness: { ready: false, blocker_code: "DRIVER_LOGIN_NOT_ACTIVE" },
};
const ready = {
  ...base,
  id: "job-3",
  status: "accepted",
  driver_profile: { full_name: "Bola Ade" },
  photos_approved_at: "2026-12-02T10:00:00Z",
  readiness: { ready: true, blocker_code: null },
};
const quiet = {
  ...base,
  id: "job-4",
  activity_flags: [
    {
      flag_type: "inactivity",
      status: "open",
      last_verified_activity_at: new Date(Date.now() - 9 * DAY).toISOString(),
    },
  ],
};
const expired = {
  ...base,
  id: "job-5",
  car_approval_valid_until: "2026-11-30T12:00:00Z",
};

type Query = { scope?: string; attention?: string; q?: string; limit?: number; offset?: number };
let lists: Record<string, { items: unknown[]; total: number } | Error>;

function read(query: Query) {
  const key = query.scope ?? query.attention ?? "";
  const value = lists[key] ?? { items: [], total: 0 };
  if (value instanceof Error) throw value;
  return { data: value };
}

beforeEach(() => {
  mocks.caps = ["assignments.manage"];
  lists = {
    current: { items: [offer, blocked, base], total: 3 },
    open_offers: { items: [offer], total: 26 },
    jobs_to_fit: { items: [], total: 4 },
    jobs_to_start: { items: [blocked, ready], total: 2 },
    running: { items: [base, quiet], total: 2 },
    inactive_car: { items: [quiet], total: 3 },
    car_approval_expired: { items: [expired], total: 1 },
  };
  mocks.get
    .mockReset()
    .mockImplementation(
      async (path: string, options: { params?: { query?: Query; path?: object } }) =>
        path === READINESS
          ? { data: { ready: false, blocker_code: "CAMPAIGN_PAUSED" } }
          : read(options?.params?.query ?? {}),
    );
});

const page = async (query: Record<string, string> = {}) =>
  render(
    (await resolveServerTree(
      await JobsPage({ searchParams: Promise.resolve(query) }),
    )) as React.ReactElement,
  );
const rows = () =>
  within(screen.getByRole("table", { name: "Jobs" }))
    .getAllByRole("row")
    .slice(1);
const cells = (row: HTMLElement) => within(row).getAllByRole("cell");

it("says what a job is and lists current jobs by default", async () => {
  await page();
  expect(screen.getByRole("heading", { level: 1, name: "Jobs" })).toBeVisible();
  expect(screen.getByText("A job is one car on one campaign.")).toBeVisible();
  expect(mocks.get).toHaveBeenCalledWith(LIST, {
    params: { query: { scope: "current", limit: 25, offset: 0 } },
  });
  const table = within(screen.getByRole("table", { name: "Jobs" }));
  expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "Driver",
    "Car",
    "Campaign",
    "Status",
    "Action",
  ]);
  expect(screen.getByRole("region", { name: "All current" })).toBeVisible();
  expect(screen.getByRole("searchbox", { name: "Driver, plate or campaign" })).toHaveValue("");
});

it("offers seven Status choices, counting the five that today's figures count", async () => {
  await page({ status: "not_driving", q: "KJA" });
  const select = screen.getByRole("combobox", { name: "Status" });
  expect(
    within(select)
      .getAllByRole("option")
      .map((option) => [option.getAttribute("value"), option.textContent]),
  ).toEqual([
    ["", "All current"],
    ["offer_sent", "Offer sent (26)"],
    ["to_fit", "To fit (4)"],
    ["to_start", "Ready to start (2)"],
    ["running", "Running"],
    ["not_driving", "Not driving 7+ days (3)"],
    ["car_approval_expired", "Car approval expired (1)"],
  ]);
  expect(select).toHaveValue("not_driving");
  // The counts are read with the search, so a count never opens an empty list; the chosen
  // list counts itself.
  expect(mocks.get).toHaveBeenCalledWith(LIST, {
    params: { query: { attention: "inactive_car", q: "KJA", limit: 25, offset: 0 } },
  });
  expect(mocks.get).not.toHaveBeenCalledWith(LIST, {
    params: { query: { attention: "inactive_car", q: "KJA", limit: 1, offset: 0 } },
  });
  expect(mocks.get).toHaveBeenCalledWith(LIST, {
    params: { query: { scope: "open_offers", q: "KJA", limit: 1, offset: 0 } },
  });
  expect(mocks.get).not.toHaveBeenCalledWith(LIST, {
    params: { query: { scope: "open_offers", limit: 1, offset: 0 } },
  });
});

it.each([
  ["offer_sent", { scope: "open_offers" }],
  ["to_fit", { attention: "jobs_to_fit" }],
  ["to_start", { attention: "jobs_to_start" }],
  ["running", { scope: "running" }],
  ["not_driving", { attention: "inactive_car" }],
  ["car_approval_expired", { attention: "car_approval_expired" }],
])("reads the %s filter from the jobs list", async (status, query) => {
  await page({ status, offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith(LIST, {
    params: { query: { ...query, limit: 25, offset: 25 } },
  });
});

it("says when each job must be fitted, what holds it up, and which are late", async () => {
  const waiting = {
    ...base,
    status: "accepted",
    fitting: { fit_by: "2026-12-28T13:05:00Z", late: false, block: null },
  };
  lists.jobs_to_fit = {
    items: [
      { ...waiting, id: "f1", held_up_by: "payment", fitting: { ...waiting.fitting, late: true } },
      { ...waiting, id: "f2", fitting: { ...waiting.fitting, block: "cancellation_window" } },
      { ...waiting, id: "f4", fitting: { ...waiting.fitting, block: "not_started" } },
      { ...waiting, id: "f6", fitting: { ...waiting.fitting, block: "photos_rejected" } },
      { ...waiting, id: "f7" },
      // Its photos arrived while the page was being read.
      { ...waiting, id: "f5", fitting: null },
    ],
    total: 6,
  };
  await page({ status: "to_fit" });
  expect(screen.getByRole("option", { name: "To fit (6)" })).toBeVisible();
  expect(rows().map((row) => cells(row)[3]!.textContent)).toEqual([
    "LateWaiting for the advertiser's paymentFit by Mon 28 Dec, 14:05",
    "To fitFit by Mon 28 Dec, 14:05Waiting for the 24-hour cancellation window",
    "To fitFit by Mon 28 Dec, 14:05Production not started",
    "To fitFit by Mon 28 Dec, 14:05Photos not approved, waiting for new ones",
    "To fitFit by Mon 28 Dec, 14:05",
    "AcceptedCampaign paused",
  ]);
  // Whether it can start is not asked while it still has to be fitted.
  expect(mocks.get.mock.calls.filter(([path]) => path === READINESS)).toHaveLength(1);
});

it("marks a car getting a new design beside its own state, never instead of it", async () => {
  const fitting = { fit_by: null, new_design: true, late: false, block: null };
  lists.current = {
    items: [
      { ...base, fitting },
      { ...quiet, fitting: { ...fitting, block: "photos_rejected" } },
      { ...blocked, fitting },
      {
        ...ready,
        fitting,
        campaign: { id: "c1", name: "Cedar Bay", end_at: "2027-02-28T17:00:00Z" },
        ends_at: "2027-01-31T17:00:00Z",
        early_end: "stopped",
      },
      {
        ...base,
        id: "p",
        campaign: { id: "c1", name: "Cedar Bay", status: "paused" },
        fitting,
      },
      { ...blocked, id: "f", fitting: { ...fitting, fit_by: "2026-12-28T13:05:00Z" } },
    ],
    total: 6,
  };
  await page();
  const states = rows().map((row) => cells(row)[3]!.textContent);
  expect(states).toEqual([
    "RunningNeeds the new designSince Fri 20 Nov",
    "Not driving 7+ daysNeeds the new designLast drove 9 days agoPhotos not approved, waiting for new ones",
    "AcceptedNeeds the new designDriver's login not active",
    "AcceptedNeeds the new designPhotos approved Wed 2 DecEnds Sun 31 JanStopped by driver",
    "Campaign pausedNeeds the new designSince Fri 20 Nov",
    // The first wrap: its own line names the design to fit.
    "To fitFit the new design by Mon 28 Dec, 14:05",
  ]);
  expect(within(rows()[3]!).getByRole("button", { name: "Start job" })).toBeVisible();
});

it("reuses the chosen list for its own count", async () => {
  await page({ status: "to_start" });
  expect(mocks.get).not.toHaveBeenCalledWith(LIST, {
    params: { query: { attention: "jobs_to_start", limit: 1, offset: 0 } },
  });
  expect(screen.getByRole("option", { name: "Ready to start (2)" })).toBeVisible();
});

it("shows a running job on a paused campaign as Campaign paused, keeping its second line", async () => {
  const pausedCampaign = { id: "c1", name: "Cedar Bay", status: "paused" };
  lists.running = {
    items: [
      { ...base, campaign: pausedCampaign, held_up_by: "paused" },
      { ...quiet, campaign: pausedCampaign, held_up_by: "paused" },
    ],
    total: 2,
  };
  await page({ status: "running" });
  const [running, notDriving] = rows();
  expect(cells(running!)[3]).toHaveTextContent("Campaign pausedSince Fri 20 Nov");
  expect(cells(notDriving!)[3]).toHaveTextContent("Campaign pausedLast drove 9 days ago");
  expect(screen.queryByText("Running", { selector: ".staff-chip" })).toBeNull();
  expect(screen.queryByText("Not driving 7+ days", { selector: ".staff-chip" })).toBeNull();
});

it("says when a job ends before its campaign, and that the driver chose it", async () => {
  const campaign = {
    id: "c1",
    name: "Cedar Bay",
    status: "active",
    end_at: "2027-02-28T17:00:00Z",
  };
  lists.running = {
    items: [
      { ...base, campaign, ends_at: "2027-01-31T17:00:00Z", early_end: "stopped" },
      { ...quiet, campaign, ends_at: campaign.end_at, early_end: null },
    ],
    total: 2,
  };
  await page({ status: "running" });
  const [stopped, whole] = rows();
  expect(cells(stopped!)[3]).toHaveTextContent("Ends Sun 31 JanStopped by driver");
  expect(cells(whole!)[3]).not.toHaveTextContent("Ends");
});

it("shows an offer as Offer sent, when it expires, and Withdraw offer as the next step", async () => {
  await page({ status: "offer_sent" });
  const [row] = rows();
  expect(within(row!).getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1?tab=jobs",
  );
  expect(within(row!).getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  expect(cells(row!)[1]).toHaveTextContent("KJA-123");
  expect(cells(row!)[3]).toHaveTextContent("Offer sentExpires Tue 8 Dec");
  expect(within(row!).getByRole("button", { name: "Withdraw offer" })).toBeVisible();
});

it("shows what an accepted job waits on, and Start job only when it can start", async () => {
  await page({ status: "to_start" });
  const [waiting, startable] = rows();
  expect(cells(waiting!)[3]).toHaveTextContent("AcceptedDriver's login not active");
  expect(within(waiting!).queryByRole("button")).toBeNull();
  expect(cells(startable!)[3]).toHaveTextContent("AcceptedPhotos approved Wed 2 Dec");
  expect(within(startable!).getByRole("button", { name: "Start job" })).toBeVisible();
  // The lists that already carry readiness are not checked again.
  expect(mocks.get).not.toHaveBeenCalledWith(READINESS, expect.anything());
  fireEvent.click(within(startable!).getByRole("button", { name: "Start job" }));
  expect(screen.getByRole("heading", { name: "Start Bola Ade's job?" })).toBeVisible();
});

it("checks readiness for an accepted job on other lists, and says when that check fails", async () => {
  lists.current = { items: [offer, { ...blocked, readiness: null }, base], total: 3 };
  await page();
  expect(mocks.get).toHaveBeenCalledWith(READINESS, {
    params: { path: { assignment_id: "job-2" } },
  });
  const [, accepted, running] = rows();
  expect(cells(accepted!)[3]).toHaveTextContent("AcceptedCampaign paused");
  expect(cells(running!)[3]).toHaveTextContent("RunningSince Fri 20 Nov");
  expect(within(running!).queryByRole("button")).toBeNull();

  document.body.innerHTML = "";
  lists.current = { items: [{ ...blocked, readiness: null }], total: 1 };
  mocks.get.mockImplementation(async (path: string, options: { params?: { query?: Query } }) =>
    path === READINESS ? Promise.reject(new Error("offline")) : read(options?.params?.query ?? {}),
  );
  await page();
  expect(cells(rows()[0]!)[3]).toHaveTextContent("AcceptedCouldn't check if it can start");
  expect(within(rows()[0]!).queryByRole("button")).toBeNull();
});

it("shows a car not driving, since when, and Remove from campaign", async () => {
  await page({ status: "not_driving" });
  const [row] = rows();
  expect(row!.querySelector(".staff-chip")).toHaveAttribute("data-tone", "red");
  expect(cells(row!)[3]).toHaveTextContent("Not driving 7+ daysLast drove 9 days ago");
  fireEvent.click(within(row!).getByRole("button", { name: "Remove from campaign" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("heading", { name: "Remove this car from the campaign?" })).toBeVisible();
  expect(dialog.getByText("Ada Obi, KJA-123, on Wuse Blitz.")).toBeVisible();
});

it("says a car on the not-driving list was never driven, and marks a running job not driving on other lists", async () => {
  lists.inactive_car = { items: [{ ...base, activity_flags: [] }], total: 1 };
  await page({ status: "not_driving" });
  expect(cells(rows()[0]!)[3]).toHaveTextContent(
    "Not driving 7+ daysNot driven since the job started",
  );

  document.body.innerHTML = "";
  await page({ status: "running" });
  const [driving, notDriving] = rows();
  expect(cells(driving!)[3]).toHaveTextContent("Running");
  expect(cells(notDriving!)[3]).toHaveTextContent("Not driving 7+ daysLast drove 9 days ago");
  expect(within(notDriving!).getByRole("button", { name: "Remove from campaign" })).toBeVisible();
});

it("shows a car whose approval expired, when it ended, and Remove from campaign", async () => {
  await page({ status: "car_approval_expired" });
  const [row] = rows();
  expect(row!.querySelector(".staff-chip")).toHaveAttribute("data-tone", "red");
  expect(cells(row!)[3]).toHaveTextContent("Car approval expiredEnded Mon 30 Nov");
  expect(within(row!).getByRole("button", { name: "Remove from campaign" })).toBeVisible();
});

it("hides every action and the Action column from staff who cannot manage jobs", async () => {
  mocks.caps = [];
  for (const status of ["", "to_start", "not_driving", "car_approval_expired"]) {
    document.body.innerHTML = "";
    await page(status ? { status } : {});
    expect(screen.queryByRole("button", { name: /Withdraw|Remove|Start/ })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
  }
  // Readers still see each job's state.
  expect(screen.getByText("Car approval expired", { selector: ".staff-chip" })).toBeVisible();
});

it("says each list's empty state, and the words of a search that found nothing", async () => {
  lists = {};
  const empties: [string, string][] = [
    ["", "No current jobs."],
    ["offer_sent", "No offers waiting for an answer."],
    ["to_start", "No jobs are ready to start."],
    ["running", "No jobs running."],
    ["not_driving", "No car on a running campaign has gone 7 days without driving."],
    ["car_approval_expired", "No running job has a car whose approval expired."],
  ];
  for (const [status, words] of empties) {
    document.body.innerHTML = "";
    await page(status ? { status } : {});
    expect(screen.getByText(words)).toBeVisible();
  }
  // A zero count shows no number.
  expect(screen.getByRole("option", { name: "Offer sent" })).toBeVisible();
  document.body.innerHTML = "";
  await page({ q: "nobody" });
  expect(screen.getByText('No match for "nobody".')).toBeVisible();
  expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/jobs");
});

it("treats an unknown status as all current jobs", async () => {
  await page({ status: "inactive_7_days" });
  expect(mocks.get).toHaveBeenCalledWith(LIST, {
    params: { query: { scope: "current", limit: 25, offset: 0 } },
  });
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
});

it("keeps the search and status when paging", async () => {
  lists.running = { items: [base], total: 60 };
  await page({ status: "running", q: "KJA", offset: "25" });
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/jobs?q=KJA&status=running&offset=50",
  );
  expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute(
    "href",
    "/admin/jobs?q=KJA&status=running",
  );
});

it("says a failed jobs read is unavailable, never an empty list, and drops a failed count", async () => {
  lists.jobs_to_start = new Error("offline");
  await page({ status: "to_start", offset: "25" });
  expect(screen.queryByText("No jobs are ready to start.")).toBeNull();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/admin/jobs?status=to_start&offset=25",
  );
  expect(screen.getByRole("option", { name: "Ready to start" })).toBeVisible();
});

it("names a job whose driver, car and campaign are missing with plain stand-ins", async () => {
  lists.current = {
    items: [
      {
        ...offer,
        driver_profile: null,
        vehicle: null,
        campaign: null,
        expires_at: null,
        status: "declined",
      },
    ],
    total: 1,
  };
  await page();
  const [row] = rows();
  expect(within(row!).getByRole("link", { name: "Driver" })).toBeVisible();
  expect(within(row!).getByRole("link", { name: "Campaign" })).toBeVisible();
  expect(cells(row!)[1]).toHaveTextContent("—");
  expect(cells(row!)[3]).toHaveTextContent("Declined");
});

it("says why a running job's car can't start new trips, before anything else about it", async () => {
  lists.current = {
    items: [
      { ...base, held_up_by: "payment" },
      { ...quiet, held_up_by: "approval" },
      { ...base, id: "job-6", held_up_by: "driver_pay" },
    ],
    total: 3,
  };
  await page();
  const said = rows().map((row) => cells(row)[3]!.textContent);
  expect(said).toEqual([
    "New trips stoppedWaiting for the advertiser's payment",
    "New trips stoppedWaiting for funding approvalLast drove 9 days ago",
    "New trips stoppedDriver pay limit too low. Finance raises it on the Money tab",
  ]);
});
