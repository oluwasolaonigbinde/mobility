import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  start: vi.fn(),
  get: vi.fn(),
  campaign: vi.fn(),
  commercial: vi.fn(),
  notFound: vi.fn(),
  readiness: { ready: true } as Record<string, unknown>,
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({
    me: { user: { id: "staff" } },
    departments: ["super_admin"],
    can: (cap: string) => mocks.caps.includes(cap),
  }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../../entity-reads", () => ({
  readCampaign: mocks.campaign,
  readCampaignCommercial: mocks.commercial,
}));
vi.mock("../pay-terms-read", () => ({ readPayoutRules: vi.fn() }));
vi.mock("../actions", () => ({
  cancelCampaignAction: vi.fn(),
  decideCampaignAction: vi.fn(),
  closeDesignChangeAction: vi.fn(),
  decideChangeAction: vi.fn(),
  finishDesignChangeAction: vi.fn(),
  restartCampaignAction: vi.fn(),
  startPrintingAction: vi.fn(),
  startProductionAction: mocks.start,
}));
vi.mock("../../assignments/actions", () => ({
  cancelJobAction: vi.fn(),
  offerJobAction: vi.fn(),
  startJobAction: vi.fn(),
}));
vi.mock("../../assignments/offer-fields", () => ({ OfferFields: () => <p>Offer fields</p> }));
vi.mock("../../approvals/campaign-change-summary", () => ({
  CampaignChangeSummary: ({ count }: { count?: { days: number } }) => (
    <p>New end date{count ? `, ${count.days} days guaranteed` : ""}</p>
  ),
}));
vi.mock("../../reports/report-actions", () => ({
  RerunReportForm: ({ first }: { first?: boolean }) => (
    <p>{first ? "Prepare report" : "Prepare again"}</p>
  ),
  ReportDownloads: () => <p>Download</p>,
}));
vi.mock("../../compliance/auto-evidence", () => ({ ArtworkImage: () => <p>Artwork image</p> }));
vi.mock("./money/money-tab", () => ({
  // The tab's own behaviour is tested in money/money-tab.test.tsx.
  MoneyTab: async ({ commercial }: { commercial?: unknown }) => (
    <p>{commercial ? "Campaign money" : "Campaign money unavailable"}</p>
  ),
}));

import { ApiError } from "@/lib/api/errors";
import { resolveServerTree } from "@/test/server-tree";
import CampaignPage, { generateMetadata } from "./page";

const id = "00000000-0000-4000-8000-000000000001";
const base = {
  id,
  name: "Wuse Blitz",
  description: "",
  organization: { id: "company", name: "PalmPay" },
  status: "active",
  start_at: "2026-11-01T00:00:00Z",
  end_at: "2099-01-01T00:00:00Z",
  budget_amount: "500000.00",
  currency: "NGN",
  pause: null,
  offerable: true,
};
const routes: Record<string, unknown> = {};

function setup(
  caps: string[] = [],
  campaign: Record<string, unknown> = {},
  commercial: unknown = {
    invoices: [],
    funding_approved: true,
    production_can_start: false,
    production_start: null,
  },
) {
  mocks.caps = caps;
  mocks.campaign.mockResolvedValue({ data: { ...base, ...campaign } });
  if (commercial instanceof Error) mocks.commercial.mockRejectedValue(commercial);
  else mocks.commercial.mockResolvedValue({ data: commercial });
  for (const key of Object.keys(routes)) delete routes[key];
  mocks.get.mockImplementation(async (path: string) => {
    const value = routes[path];
    if (value instanceof Error) throw value;
    return { data: value ?? { items: [], total: 0 } };
  });
}

const page = async (query: Record<string, string> = {}, campaignId = id) =>
  render(
    (await resolveServerTree(
      await CampaignPage({
        params: Promise.resolve({ campaignId }),
        searchParams: Promise.resolve(query),
      }),
    )) as React.ReactElement,
  );

const detail = (label: string) =>
  within(screen.getByRole("region", { name: "Details" })).getByText(label, { selector: "dt" })
    .nextElementSibling as HTMLElement | null;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.notFound.mockImplementation(() => {
    throw new Error("not found");
  });
});

it("names the tab after the campaign, and says only Campaign when it cannot", async () => {
  setup();
  expect(await generateMetadata({ params: Promise.resolve({ campaignId: id }) })).toEqual({
    title: "Wuse Blitz",
  });
  expect(await generateMetadata({ params: Promise.resolve({ campaignId: "x" }) })).toEqual({
    title: "Campaign",
  });
  mocks.campaign.mockRejectedValue(new Error("offline"));
  expect(await generateMetadata({ params: Promise.resolve({ campaignId: id }) })).toEqual({
    title: "Campaign",
  });
});

it("is not found for a campaign the server does not know", async () => {
  setup();
  mocks.campaign.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND", message: "x" }));
  await expect(page()).rejects.toThrow("not found");
});

it("names the company under every title, and says what couldn't be read or isn't set", async () => {
  setup(
    [],
    { name: "PalmPay Wuse", start_at: null, budget_amount: null, description: "Around Wuse" },
    { invoices: [], funding_approved: false },
  );
  routes["/api/v1/admin/campaign-assignments"] = new Error("offline");
  await page();
  expect(screen.getByRole("link", { name: "PalmPay" })).toHaveAttribute(
    "href",
    "/admin/companies/company",
  );
  expect(detail("Budget")).toHaveTextContent("Not given");
  expect(detail("Cars on jobs")).toHaveTextContent("Unavailable");
  expect(detail("Production")).toHaveTextContent("Waiting for funding");
  expect(detail("Description")).toHaveTextContent("Around Wuse");
});

it.each([
  ["pending_review", false, false],
  ["approved", false, true],
  ["active", true, true],
  ["paused", false, true],
  ["cancelled", false, false],
])(
  "counts cars and names production only when they mean something (%s)",
  async (status, cars, production) => {
    setup([], { status });
    await page();
    const labels = within(screen.getByRole("region", { name: "Details" }))
      .getAllByRole("term")
      .map((term) => term.textContent);
    expect(labels.includes("Cars on jobs")).toBe(cars);
    expect(labels.includes("Production")).toBe(production);
    // Nothing written: no empty line for it.
    expect(labels).not.toContain("Description");
  },
);

it("says production waits for the advertiser's payment while any of the price is owed", async () => {
  const invoice = { status: "issued", effective_obligation_amount: "100.00" };
  const production = async (funded_amount: string, funding_approved = true) => {
    setup([], {}, { invoices: [{ ...invoice, funded_amount }], funding_approved });
    await page();
    const said = detail("Production")!.textContent;
    cleanup();
    return said;
  };
  expect(await production("99.99")).toBe("Waiting for the advertiser's payment");
  expect(await production("100.00")).toBe("Not started");
  expect(await production("100.00", false)).toBe("Waiting for funding approval");
});

it("says production is unavailable when the money read fails, and links waiting changes", async () => {
  setup([], {}, new Error("offline"));
  routes["/api/v1/admin/campaign-change-requests/pending"] = { items: [], total: 2 };
  await page();
  expect(detail("Production")).toHaveTextContent("Unavailable");
  // Each status is read on its own: changes to decide, and changes waiting for funding.
  for (const name of [
    "2 changes wait for a decision",
    /^2 changes wait for funding, needed before the campaign ends, /,
  ])
    expect(screen.getByRole("link", { name })).toHaveAttribute(
      "href",
      `/admin/campaigns/${id}?tab=changes`,
    );
});

it("says a pause that is not for budget with the reason recorded", async () => {
  setup([], { status: "paused", pause: { kind: "manual", reason: "Advertiser asked" } });
  await page();
  expect(screen.getByRole("region", { name: "Paused" })).toHaveTextContent(
    "Paused: Advertiser asked",
  );
  expect(screen.getByRole("list", { name: "Campaign progress" })).toHaveTextContent("Paused");
});

it("shows a state it does not know with a plain chip and no progress line", async () => {
  setup([], { status: "mystery" });
  await page();
  expect(screen.getByText("Unknown")).toBeVisible();
  expect(screen.queryByRole("list", { name: "Campaign progress" })).toBeNull();
});

it("leads with Find cars for staff who offer jobs on a running campaign", async () => {
  setup(["assignments.manage"]);
  await page();
  expect(screen.getByRole("link", { name: "Find cars" })).toHaveAttribute(
    "href",
    `/admin/campaigns/${id}?tab=cars&find=1`,
  );
});

const job = (over: Record<string, unknown> = {}) => ({
  id: "j1",
  campaign_id: id,
  driver_profile_id: "d1",
  status: "active",
  driver_profile: { full_name: "Ada Okafor" },
  vehicle: { plate_number: "ABC-1" },
  activity_flags: [],
  ...over,
});

it("counts several trips under review without a link, and marks a car not driving 7+ days", async () => {
  setup(["trip_checks.decide"]);
  routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      job({ activity_flags: [{ flag_type: "inactivity", status: "open" }] }),
      job({ id: "j2", driver_profile: null, vehicle: null }),
    ],
    total: 2,
  };
  routes["/api/v1/admin/fraud-flags"] = {
    items: [
      { id: "f1", assignment_id: "j1" },
      { id: "f2", assignment_id: "j1" },
    ],
  };
  await page({ tab: "cars" });
  const rows = within(screen.getByRole("table", { name: "Cars on this campaign" }))
    .getAllByRole("row")
    .slice(1);
  expect(within(rows[0]!).getByText("Not driving 7+ days")).toBeVisible();
  expect(within(rows[0]!).getByText("2")).toBeVisible();
  expect(within(rows[0]!).queryByRole("link", { name: "2" })).toBeNull();
  expect(within(rows[1]!).getByRole("link", { name: "Driver" })).toBeVisible();
  expect(rows[1]).toHaveTextContent("—");
  // Without job or photo rights there is no Actions column.
  expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
});

it("shows a running job on a paused campaign as Campaign paused, not Running or a red not-driving chip", async () => {
  setup([], { status: "paused" });
  routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      job({
        activity_flags: [
          {
            flag_type: "inactivity",
            status: "open",
            last_verified_activity_at: "2026-10-01T09:00:00Z",
          },
        ],
      }),
    ],
    total: 1,
  };
  await page({ tab: "cars" });
  const [row] = within(screen.getByRole("table", { name: "Cars on this campaign" }))
    .getAllByRole("row")
    .slice(1);
  expect(within(row!).getByText("Campaign paused", { selector: ".staff-chip" })).toBeVisible();
  expect(within(row!).getByText(/^Last drove \d+ days ago$/)).toHaveClass("staff-sub");
  expect(within(row!).queryByText("Not driving 7+ days")).toBeNull();
  expect(within(row!).queryByText("Running")).toBeNull();
});

it("says once that trip reviews couldn't be read, not on every row", async () => {
  setup();
  routes["/api/v1/admin/campaign-assignments"] = { items: [job()], total: 1 };
  routes["/api/v1/admin/fraud-flags"] = new Error("offline");
  await page({ tab: "cars" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load trip reviews.");
  expect(screen.queryByRole("columnheader", { name: "Trips under review" })).toBeNull();
});

it("asks for the job's readiness, and says when it could not be checked", async () => {
  setup(["assignments.manage", "installation.review"]);
  routes["/api/v1/admin/campaign-assignments"] = {
    items: [job({ status: "accepted", readiness: null }), job({ id: "j2", status: "declined" })],
    total: 2,
  };
  routes["/api/v1/admin/campaign-assignments/{assignment_id}/readiness"] = new Error("offline");
  routes["/api/v1/admin/installation-evidence/pending"] = new Error("offline");
  await page({ tab: "cars" });
  expect(screen.getByText("Couldn't check if it can start")).toBeVisible();
  expect(screen.getByText("Couldn't load photos to review.")).toBeVisible();
  const rows = within(screen.getByRole("table", { name: "Cars on this campaign" }))
    .getAllByRole("row")
    .slice(1);
  expect(within(rows[1]!).queryByRole("button")).toBeNull();
});

it("says when a car must be fitted, and that it is late, before asking if the job can start", async () => {
  setup(["assignments.manage"]);
  routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      job({
        status: "accepted",
        fitting: { fit_by: "2026-12-28T13:05:00Z", late: true, block: "not_started" },
      }),
    ],
    total: 1,
  };
  await page({ tab: "cars" });
  // The overdue row stands out: "Late" is its one chip, in red, and each fact has its own line.
  expect(screen.getByText("Late")).toHaveAttribute("data-tone", "red");
  expect(screen.queryByText("Accepted")).toBeNull();
  expect(screen.getByText("Fit by Mon 28 Dec, 14:05")).toHaveClass("staff-sub");
  expect(screen.getByText("Production not started")).toHaveClass("staff-sub");
  expect(screen.queryByText("Couldn't check if it can start")).toBeNull();
});

it("says that money holds a car up before its fitting time and the campaign's start", async () => {
  setup(["assignments.manage"]);
  const held = { status: "accepted", held_up_by: "payment" };
  routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      job({ ...held, fitting: { fit_by: "2026-12-28T13:05:00Z", late: false, block: null } }),
      job({ ...held, id: "j2", held_up_by: "approval" }),
    ],
    total: 2,
  };
  routes["/api/v1/admin/campaign-assignments/{assignment_id}/readiness"] = {
    ready: false,
    blocker_code: "CAMPAIGN_NOT_STARTED",
  };
  await page({ tab: "cars" });
  expect(screen.getByText("Waiting for the advertiser's payment")).toBeVisible();
  expect(screen.getByText("Fit by Mon 28 Dec, 14:05")).toBeVisible();
  expect(screen.getByText("Waiting for funding approval")).toBeVisible();
  expect(screen.queryByText("Campaign not started")).toBeNull();
  // Neither has trips to stop yet.
  expect(screen.queryByText("New trips stopped")).toBeNull();
});

it("marks a car getting a new design beside its own state, never instead of it", async () => {
  setup(["assignments.manage"]);
  const fitting = { fit_by: null, new_design: true, late: false, block: null };
  routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      job({
        activity_flags: [{ flag_type: "inactivity", status: "open" }],
        fitting,
        campaign: { id, end_at: "2027-02-28T17:00:00Z" },
        ends_at: "2027-01-31T17:00:00Z",
        early_end: "stopped",
      }),
      job({
        id: "j2",
        status: "accepted",
        readiness: null,
        fitting: { ...fitting, block: "photos_rejected" },
      }),
    ],
    total: 2,
  };
  routes["/api/v1/admin/campaign-assignments/{assignment_id}/readiness"] = { ready: true };
  await page({ tab: "cars" });
  const [running, accepted] = within(screen.getByRole("table", { name: "Cars on this campaign" }))
    .getAllByRole("row")
    .slice(1);
  expect(within(running!).getByText("Needs the new design")).toBeVisible();
  expect(within(running!).getByText("Not driving 7+ days")).toBeVisible();
  expect(within(running!).getByText(/Stopped by driver/)).toBeVisible();
  expect(within(accepted!).getByText("Needs the new design")).toBeVisible();
  expect(within(accepted!).getByText("Photos not approved, waiting for new ones")).toBeVisible();
  expect(within(accepted!).getByRole("button", { name: "Start job" })).toBeVisible();
  expect(screen.queryByText(/To fit/)).toBeNull();
});

it("shows the newest new design and its steps above the artwork", async () => {
  setup(["campaigns.operate"]);
  routes["/api/v1/admin/campaigns/{campaign_id}/creatives"] = {
    items: [
      { id: "a2", name: "Rainy season", status: "approved", updated_at: "2026-12-20T09:00:00Z" },
      { id: "a1", name: "Launch", status: "approved", updated_at: "2026-11-20T09:00:00Z" },
    ],
    total: 2,
  };
  routes["/api/v1/admin/campaigns/{campaign_id}/design-changes"] = {
    items: [
      {
        id: "change",
        campaign_id: id,
        step: "paid",
        creative_id: "a2",
        replaces_creative_id: "a1",
        created_at: "2026-12-19T09:00:00Z",
        jobs_left: 3,
      },
    ],
  };
  await page({ tab: "artwork" });
  const panel = within(screen.getByRole("region", { name: "New design" }));
  expect(panel.getByText("Rainy season")).toBeVisible();
  expect(panel.getByText("Launch")).toBeVisible();
  expect(panel.getByRole("button", { name: "Start printing" })).toBeVisible();
  expect(screen.getByText("QR scans count under the design it replaces.")).toBeVisible();
  cleanup();
  routes["/api/v1/admin/campaigns/{campaign_id}/design-changes"] = new Error("offline");
  await page({ tab: "artwork" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the artwork.");
});

it("counts changes to decide and changes waiting for funding apart (REQ-359 K8)", async () => {
  setup();
  const plain = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(
    async (path: string, init?: { params?: { query?: { status?: string } } }) => {
      if (path === "/api/v1/admin/campaign-change-requests/pending") {
        const status = init?.params?.query?.status;
        return {
          data: {
            items: [],
            total: status === "pending_admin" ? 1 : status === "pending_funding" ? 3 : 0,
          },
        };
      }
      return plain(path, init);
    },
  );
  await page();
  expect(screen.getByRole("link", { name: "1 change waits for a decision" })).toBeVisible();
  expect(
    screen.getByRole("link", { name: /^3 changes wait for funding, needed before / }),
  ).toBeVisible();
});

it("lists the current cars by default and every car under All (REQ-359 T)", async () => {
  setup();
  await page({ tab: "cars" });
  const scopes = () =>
    mocks.get.mock.calls
      .filter(([path]) => path === "/api/v1/admin/campaign-assignments")
      .map(([, init]) => (init as { params: { query: { scope?: string } } }).params.query.scope);
  expect(scopes()).toContain("current");
  const chips = screen.getByRole("navigation", { name: "Which cars" });
  expect(within(chips).getByRole("link", { name: "Current" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(within(chips).getByRole("link", { name: "All" })).toHaveAttribute(
    "href",
    `/admin/campaigns/${id}?tab=cars&jobs=all`,
  );
  cleanup();
  mocks.get.mockClear();
  await page({ tab: "cars", jobs: "all" });
  expect(scopes().every((scope) => scope !== "current")).toBe(true);
});

it("says there are no cars yet, and that a failed jobs read is unavailable", async () => {
  setup();
  await page({ tab: "cars", jobs: "all" });
  expect(screen.getByText("No cars yet.")).toBeVisible();
  cleanup();
  await page({ tab: "cars" });
  expect(screen.getByText("No cars offered, accepted or running.")).toBeVisible();
  cleanup();
  routes["/api/v1/admin/campaign-assignments"] = new Error("offline");
  await page({ tab: "cars" });
  expect(within(screen.getByRole("region", { name: "Cars" })).getByRole("alert")).toHaveTextContent(
    "Couldn't load cars.",
  );
});

it("says the artwork is unavailable or empty, and shows its state", async () => {
  setup();
  routes["/api/v1/admin/campaigns/{campaign_id}/creatives"] = new Error("offline");
  await page({ tab: "artwork" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the artwork.");
  cleanup();
  routes["/api/v1/admin/campaigns/{campaign_id}/creatives"] = { items: [], total: 0 };
  await page({ tab: "artwork" });
  expect(screen.getByText("No artwork yet.")).toBeVisible();
  cleanup();
  routes["/api/v1/admin/campaigns/{campaign_id}/creatives"] = {
    items: [
      {
        id: "a1",
        name: "Door panel",
        status: "pending_review",
        scan_status: "pending",
        updated_at: "2026-11-20T09:00:00Z",
      },
      { id: "a2", name: "Bonnet", status: "mystery", updated_at: "2026-11-20T09:00:00Z" },
    ],
    total: 2,
  };
  await page({ tab: "artwork" });
  // Waiting for review, but this login cannot review: the state, not a link.
  expect(
    within(screen.getByRole("list", { name: "Artwork" })).getByText("In review"),
  ).toBeVisible();
  expect(screen.queryByRole("link", { name: "Review" })).toBeNull();
  expect(screen.queryByText("Artwork image")).toBeNull();
  expect(screen.getByText("Unknown")).toBeVisible();
});

it("says changes are unavailable or none, and retries a change waiting for funding", async () => {
  setup(["campaigns.operate"]);
  routes["/api/v1/admin/campaign-change-requests/pending"] = new Error("offline");
  await page({ tab: "changes" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load changes.");
  cleanup();
  routes["/api/v1/admin/campaign-change-requests/pending"] = { items: [], total: 0 };
  await page({ tab: "changes" });
  expect(screen.getByText("No change requests waiting.")).toBeVisible();
  cleanup();
  routes["/api/v1/admin/campaign-change-requests/pending"] = {
    items: [
      {
        id: "ch1",
        campaign_id: id,
        status: "pending_funding",
        review_reason: "Top-up paid",
        classifications: ["date_change", "expansion"],
        proposed_changes: { end_at: "2027-01-20T23:00:00Z" },
        driver_pay: { short_amount: "0.00" },
        campaign_end_at: "2027-01-10T23:00:00Z",
      },
      {
        id: "ch2",
        campaign_id: "another",
        status: "pending_admin",
        classifications: [],
        proposed_changes: {},
      },
    ],
    total: 2,
  };
  await page({ tab: "changes" });
  expect(screen.getAllByRole("region", { name: "New dates" })).toHaveLength(1);
  expect(screen.getByText("Waiting for funding")).toBeVisible();
  expect(
    screen.getByText(
      /covers this now\. Operations must apply it before the campaign ends, Mon 11 Jan, 00:00\. After/,
    ),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Apply now funding is in" }));
  expect(screen.getByText("The advertiser sees this.")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("Top-up paid");
  cleanup();
  // The server takes a rejection while the change waits for funding: offered, with its own reason.
  await page({ tab: "changes" });
  fireEvent.click(screen.getByRole("button", { name: "Reject change" }));
  expect(screen.getByRole("dialog", { name: "Reject change?" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
});

it("offers to apply a waiting change only once driver pay covers it, the advertiser's first", async () => {
  setup(["campaigns.operate"]);
  const list = "/api/v1/admin/campaign-change-requests/pending";
  const waiting = {
    campaign_id: id,
    status: "pending_funding",
    campaign_end_at: "2027-01-10T23:00:00Z",
    proposed_changes: { end_at: "2027-01-20T23:00:00Z" },
  };
  const own = (short_amount: string) => ({
    ...waiting,
    id: "own",
    classifications: ["date_change", "expansion"],
    driver_pay: { short_amount, limit_amount: "10.00", limit_needed_amount: "15.00" },
  });
  const free = { ...waiting, id: "free", classifications: ["free_extension"], driver_pay: null };
  const region = (name: string) => within(screen.getByRole("region", { name }));
  const apply = { name: "Apply now funding is in" };

  routes[list] = { items: [own("5.00"), free], total: 2 };
  await page({ tab: "changes" });
  expect(region("New dates").queryByRole("button", apply)).toBeNull();
  expect(
    region("New dates").getByText(/Finance must raise the driver pay limit before/),
  ).toBeVisible();
  expect(region("Free extra time").queryByRole("button", apply)).toBeNull();
  expect(
    region("Free extra time").getByText(
      /own change of dates goes first: Finance must raise the driver pay limit\. After that, this must be applied before the campaign ends, Mon 11 Jan, 00:00/,
    ),
  ).toBeVisible();
  expect(region("Free extra time").getByRole("button", { name: "Reject change" })).toBeVisible();
  cleanup();

  routes[list] = { items: [free], total: 1 };
  await page({ tab: "changes" });
  expect(region("Free extra time").getByRole("button", apply)).toBeVisible();
});

it("says a change its campaign ended before was not applied, with nothing to decide", async () => {
  setup(["campaigns.operate"]);
  routes["/api/v1/admin/campaign-change-requests/pending"] = {
    items: [
      {
        id: "ch1",
        campaign_id: id,
        status: "pending_funding",
        classifications: [],
        proposed_changes: {},
        campaign_ended_first: true,
      },
    ],
    total: 1,
  };
  await page({ tab: "changes" });
  const change = within(screen.getByRole("region", { name: "Change request" }));
  expect(change.getByText("Not applied")).toBeVisible();
  expect(change.getByText("The campaign ended before this change could be applied.")).toBeVisible();
  expect(change.queryByText("Waiting for funding")).toBeNull();
  expect(change.queryByRole("button")).toBeNull();
});

it("says a change the campaign overtook can no longer be applied, and only rejects it", async () => {
  setup(["campaigns.operate"]);
  routes["/api/v1/admin/campaign-change-requests/pending"] = {
    items: [
      {
        id: "ch1",
        campaign_id: id,
        status: "pending_funding",
        classifications: [],
        proposed_changes: {},
        out_of_date: true,
      },
    ],
    total: 1,
  };
  await page({ tab: "changes" });
  const change = within(screen.getByRole("region", { name: "Change request" }));
  expect(change.getByText("Out of date")).toBeVisible();
  expect(
    change.getByText(
      "The campaign has changed, so this can no longer be applied. Reject it so the advertiser can send a new one.",
    ),
  ).toBeVisible();
  expect(change.queryByText(/Finance must/)).toBeNull();
  expect(change.getByRole("button", { name: "Reject change" })).toBeVisible();
  expect(change.queryByRole("button", { name: "Apply now funding is in" })).toBeNull();
  cleanup();

  // Someone with no Reject button reads who has one.
  mocks.caps = [];
  await page({ tab: "changes" });
  expect(screen.getByText(/can no longer be applied\. Operations must reject it\.$/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reject change" })).toBeNull();
});

it("tells Operations the company sees nothing of free extra time that waits or can't be applied", async () => {
  setup(["campaigns.operate"]);
  const free = {
    id: "ch1",
    campaign_id: id,
    status: "pending_funding",
    classifications: ["free_extension"],
    proposed_changes: { end_at: "2027-01-20T22:59:00Z" },
    driver_pay: { short_amount: "5.00", limit_amount: "10.00", limit_needed_amount: "15.00" },
    campaign_end_at: "2027-01-10T23:00:00Z",
  };
  const list = "/api/v1/admin/campaign-change-requests/pending";
  routes[list] = { items: [free], total: 1 };
  await page({ tab: "changes" });
  const change = () => within(screen.getByRole("region", { name: "Free extra time" }));
  expect(
    change().getByText(
      /must raise the driver pay limit before the campaign ends, Mon 11 Jan, 00:00/,
    ),
  ).toBeVisible();
  fireEvent.click(change().getByRole("button", { name: "Reject change" }));
  expect(screen.getByText("The company doesn't see this.")).toBeVisible();
  expect(screen.queryByText("The advertiser sees this.")).toBeNull();
  cleanup();

  routes[list] = { items: [{ ...free, out_of_date: true }], total: 1 };
  await page({ tab: "changes" });
  expect(
    change().getByText(/Reject it, then give extra time again on the Overview tab/),
  ).toBeVisible();
  expect(change().queryByText(/the advertiser can send a new one/)).toBeNull();
  cleanup();
  await page();
  expect(
    screen.getByRole("link", { name: /1 change can no longer be applied and must be rejected$/ }),
  ).toBeVisible();
});

it("shows changes without decisions to staff who cannot operate campaigns", async () => {
  setup();
  routes["/api/v1/admin/campaign-change-requests/pending"] = {
    items: [
      {
        id: "ch1",
        campaign_id: id,
        status: "pending_admin",
        classifications: [],
        proposed_changes: {},
      },
    ],
    total: 1,
  };
  await page({ tab: "changes" });
  expect(screen.getByRole("region", { name: "Change request" })).toBeVisible();
  expect(screen.queryByText("For decision")).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve change" })).toBeNull();
});

it("says reports are unavailable, and offers no new one or download without the rights", async () => {
  setup();
  routes["/api/v1/admin/reports"] = new Error("offline");
  await page({ tab: "reports" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load reports.");
  expect(screen.queryByText(/^Prepare/)).toBeNull();
  cleanup();
  routes["/api/v1/admin/reports"] = {
    items: [
      { id: "r1", version: 1, status: "failed", start_date: "2026-11-01", end_date: "2026-11-07" },
      { id: "r2", version: 1, status: "ready", start_date: "2026-11-08", end_date: "2026-11-14" },
    ],
    total: 2,
  };
  await page({ tab: "reports" });
  expect(screen.getByText("Failed")).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Download" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Version" })).toBeNull();
});

it("offers to prepare a report again, or a first one that is due, and nothing before", async () => {
  const day = 86_400_000;
  const started = (days: number) => ({ start_at: new Date(Date.now() - days * day).toISOString() });
  setup(["campaigns.operate"], started(3));
  await page({ tab: "reports" });
  expect(screen.getByText("No reports yet.")).toBeVisible();
  expect(screen.queryByText(/^Prepare/)).toBeNull();
  cleanup();

  setup(["campaigns.operate"], started(8));
  await page({ tab: "reports" });
  expect(screen.getByText("Prepare report")).toBeVisible();
  cleanup();

  routes["/api/v1/admin/reports"] = {
    items: [
      { id: "r1", version: 1, status: "ready", start_date: "2026-11-01", end_date: "2026-11-07" },
    ],
    total: 1,
  };
  await page({ tab: "reports" });
  expect(screen.getByText("Prepare again")).toBeVisible();
});

it("keeps the report button when the list can't be read, and on a campaign cancelled early", async () => {
  const started = (days: number) => ({
    start_at: new Date(Date.now() - days * 86_400_000).toISOString(),
  });
  setup(["campaigns.operate"], started(8));
  routes["/api/v1/admin/reports"] = new Error("offline");
  await page({ tab: "reports" });
  expect(screen.getByText("Couldn't load reports.")).toBeVisible();
  expect(screen.getByText("Prepare again")).toBeVisible();
  cleanup();

  // Its last day was the day it was cancelled, so the final report can be due within a week.
  setup(["campaigns.operate"], { ...started(3), status: "cancelled" });
  await page({ tab: "reports" });
  expect(screen.getByText("Prepare report")).toBeVisible();
});

it("keeps the state beside the name on the tabs whose progress line a phone leaves out", async () => {
  setup([], { status: "paused", pause: { kind: "budget" } });
  const { container } = await page({ tab: "cars" });
  expect(container.querySelector(".staff-record-route")).toHaveClass("max-sm:hidden");
  expect(screen.getByText("Paused: out of budget", { selector: ".staff-chip" })).toBeVisible();
  cleanup();
  const overview = await page();
  expect(overview.container.querySelector(".staff-record-route")).not.toHaveClass("max-sm:hidden");
  // Said once, on the line.
  expect(screen.getAllByText("Paused: out of budget")).toHaveLength(1);
});

it("hands the Money tab no money when it can't be read", async () => {
  setup([], {}, new Error("offline"));
  await page({ tab: "money" });
  expect(screen.getByText("Campaign money unavailable")).toBeVisible();
});

it("lists the campaign's activity on its own tab", async () => {
  setup();
  await page({ tab: "activity" });
  expect(screen.getByRole("region", { name: "Activity" })).toBeVisible();
});

it("counts the guarantee only for a campaign that has one, and says when its free time waits", async () => {
  const path = "/api/v1/admin/campaigns/{campaign_id}/guarantee";
  setup(["campaigns.operate"], { status: "active" });
  await page();
  expect(screen.queryByRole("region", { name: "Guarantee" })).toBeNull();
  expect(mocks.get).not.toHaveBeenCalledWith(path, expect.anything());
  cleanup();

  setup(
    ["campaigns.operate"],
    { status: "active" },
    { invoices: [], terms: { production_scope: { guarantee: { cars: 3, days: 4 } } } },
  );
  routes[path] = {
    cars: 3,
    days: 4,
    promised_car_days: 12,
    delivered_car_days: 9,
    counted_to: "2026-12-20",
    days_being_checked: 0,
    company_sees_less: false,
  };
  routes["/api/v1/admin/campaign-change-requests/pending"] = {
    items: [{ id: "x", classifications: ["free_extension"], driver_pay: { short_amount: "5.00" } }],
    total: 1,
  };
  await page();
  const panel = () => screen.getByRole("region", { name: "Guarantee" });
  expect(panel()).toHaveTextContent("Short by3 car-days");
  expect(panel()).toHaveTextContent("once Finance raises the driver pay limit");
  expect(within(panel()).queryByRole("button")).toBeNull();
  cleanup();

  const own = {
    id: "y",
    status: "pending_admin",
    classifications: ["date_change"],
    proposed_changes: { end_at: "2027" },
  };
  routes["/api/v1/admin/campaign-change-requests/pending"] = { items: [own], total: 1 };
  await page();
  expect(panel()).toHaveTextContent(
    /asked to change the dates, and that goes first: Operations must approve or reject it/,
  );
  expect(within(panel()).queryByRole("button")).toBeNull();
});

it("sets the guarantee beside a change that leaves fewer days for it, or says it can't", async () => {
  const path = "/api/v1/admin/campaigns/{campaign_id}/guarantee";
  const change = (end_at: string) => ({
    id: "ch1",
    campaign_id: id,
    status: "pending_admin",
    classifications: ["date_change"],
    proposed_changes: { end_at },
    impact_preview: {
      before: { start_at: "2026-11-01T00:00:00Z", end_at: "2099-01-01T00:00:00Z" },
      after: { start_at: "2026-11-01T00:00:00Z", end_at },
    },
  });
  const list = "/api/v1/admin/campaign-change-requests/pending";
  setup(
    ["campaigns.operate"],
    { status: "active" },
    { invoices: [], terms: { production_scope: { guarantee: { cars: 3, days: 4 } } } },
  );
  routes[path] = { cars: 3, days: 4 };
  routes[list] = { items: [change("2100-01-01T00:00:00Z")], total: 1 };
  await page({ tab: "changes" });
  expect(screen.getByText("New end date")).toBeVisible();
  expect(mocks.get).not.toHaveBeenCalledWith(path, expect.anything());
  cleanup();

  routes[list] = { items: [change("2098-01-01T00:00:00Z")], total: 1 };
  await page({ tab: "changes" });
  expect(screen.getByText("New end date, 4 days guaranteed")).toBeVisible();
  cleanup();

  routes[path] = new Error("offline");
  await page({ tab: "changes" });
  expect(screen.getByText("Couldn't load the guarantee.")).toBeVisible();
});
