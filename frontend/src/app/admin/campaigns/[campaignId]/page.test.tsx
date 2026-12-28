import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  start: vi.fn(),
  keep: vi.fn(),
  get: vi.fn(),
  campaign: vi.fn(),
  commercial: vi.fn(),
  rules: vi.fn(),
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
vi.mock("../pay-terms-read", () => ({ readPayoutRules: mocks.rules }));
vi.mock("../actions", () => ({
  cancelCampaignAction: vi.fn(),
  decideCampaignAction: vi.fn(),
  closeDesignChangeAction: vi.fn(),
  decideChangeAction: vi.fn(),
  finishDesignChangeAction: vi.fn(),
  keepRunningAction: mocks.keep,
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
  CampaignChangeSummary: () => <p>New end date</p>,
}));
vi.mock("../../reports/report-actions", () => ({
  RerunReportForm: () => <p>Re-run</p>,
  ReportDownloads: () => <p>Download</p>,
}));
vi.mock("../../compliance/auto-evidence", () => ({ ArtworkImage: () => <p>Artwork image</p> }));
vi.mock("./money/money-tab", () => ({
  // The tab's own behaviour is tested in money/money-tab.test.tsx.
  MoneyTab: async ({ commercial }: { commercial?: unknown }) => (
    <p>{commercial ? "Campaign money" : "Campaign money unavailable"}</p>
  ),
}));

import { resolveServerTree } from "@/test/server-tree";
import CampaignPage from "./page";
import { pinToday } from "@/test/pin-today";

pinToday();

const id = "00000000-0000-4000-8000-000000000001";
const campaign = {
  id,
  name: "PalmPay Wuse",
  description: "Exterior campaign",
  organization: { id: "company", name: "PalmPay" },
  status: "approved",
  start_at: "2026-11-01T00:00:00Z",
  end_at: "2099-01-01T00:00:00Z",
  budget_amount: "500000.00",
  currency: "NGN",
  pause: null,
  offerable: true,
};
const job = {
  id: "job-1",
  campaign_id: id,
  driver_profile_id: "driver",
  status: "accepted",
  driver_profile: { full_name: "Ada Okafor" },
  vehicle: { plate_number: "ABC-123-XY" },
  activity_flags: [],
};

function setup({
  status = "approved",
  commercial = {
    invoices: [] as unknown[],
    funding_approved: true,
    production_can_start: true,
    production_start: null,
    waiver: null,
    revisions: [] as unknown[],
    terms: null,
  },
  caps = [] as string[],
} = {}) {
  mocks.caps = caps;
  mocks.campaign.mockResolvedValue({ data: { ...campaign, status } });
  mocks.commercial.mockResolvedValue({ data: commercial });
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/campaign-assignments")) return { data: { items: [job], total: 1 } };
    if (path.endsWith("/readiness")) return { data: mocks.readiness };
    if (path.endsWith("/fraud-flags"))
      return { data: { items: [{ id: "flag-1", assignment_id: "job-1" }], total: 1 } };
    if (path.endsWith("/installation-evidence/pending"))
      return { data: { items: [{ id: "photo-1", assignment_id: "job-1" }], total: 1 } };
    if (path.endsWith("/recommendations"))
      return {
        data: {
          total: 60,
          items: [
            {
              fingerprint: "f".repeat(64),
              driver_profile_id: "d2",
              driver_name: "Bola Ade",
              vehicle_id: "v2",
              vehicle_plate_number: "KJA-1",
              vehicle_make: "Toyota",
              vehicle_model: "Corolla",
              usual_areas: ["jabi", "kubwa", "wuse_ii"],
              near_areas: ["jabi", "wuse_ii"],
              vehicle_type: "car",
              matching_version: "matching_v2",
              components: { driver_load: 0 },
            },
            {
              fingerprint: "e".repeat(64),
              driver_profile_id: "d3",
              driver_name: "Chika Eze",
              vehicle_id: "v3",
              vehicle_plate_number: "KJA-2",
              vehicle_make: "Toyota",
              vehicle_model: "Corolla",
              usual_areas: ["kubwa"],
              near_areas: [],
              vehicle_type: "car",
              matching_version: "matching_v2",
              components: { driver_load: 0 },
            },
          ],
        },
      };
    if (path.endsWith("/campaign-change-requests/pending"))
      return {
        data: {
          items: [
            {
              id: "change-1",
              campaign_id: id,
              status: "pending_admin",
              classifications: [],
              proposed_changes: {},
            },
          ],
          total: 1,
        },
      };
    return { data: { items: [], total: 0 } };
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readiness = { ready: true };
  mocks.rules.mockResolvedValue({ data: { items: [{ status: "active" }] } });
  mocks.notFound.mockImplementation(() => {
    throw new Error("not found");
  });
});

it("offers Compliance the approval with Ask for changes named beside it", async () => {
  setup({ status: "pending_review", caps: ["campaigns.review", "campaigns.cancel"] });
  await page();
  expect(screen.getByRole("heading", { name: "PalmPay Wuse" })).toBeVisible();
  // Said once, by the progress line; the breadcrumb names only the list.
  expect(screen.getAllByText("In review", { exact: true })).toHaveLength(1);
  expect(screen.getByRole("navigation", { name: "Back" })).toHaveTextContent(/^Campaigns$/);
  expect(screen.getByRole("list", { name: "Campaign progress" })).toHaveTextContent(
    "In reviewApprovedActiveEnded",
  );
  expect(screen.getByRole("link", { name: "PalmPay" })).toHaveAttribute(
    "href",
    "/admin/companies/company",
  );
  expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();
  // One other action: a named button, no More menu.
  expect(screen.getByRole("button", { name: "Ask for changes" })).toHaveClass(
    "staff-btn-secondary",
  );
  expect(screen.queryByRole("button", { name: /More/ })).toBeNull();
  // Only approved, active or paused campaigns can be cancelled.
  expect(screen.queryByRole("button", { name: "Cancel campaign" })).toBeNull();
});

it("says a budget pause in three words, and keeps the chip for states off the progress line", async () => {
  setup({ status: "paused" });
  mocks.campaign.mockResolvedValue({
    data: {
      ...campaign,
      status: "paused",
      pause: {
        kind: "budget",
        pause_id: "p1",
        reason: "Booked charges exceed the total budget and accepted price",
        resume_allowed: false,
        resume_explanation: "Finance can resume after the budget check permits it.",
      },
    },
  });
  await page();
  expect(screen.getByText("Paused: out of budget")).toBeVisible();
  expect(screen.queryByText(/Booked charges/)).toBeNull();
  cleanup();
  setup({ status: "cancelled" });
  const { container } = await page();
  expect(screen.getByText("Cancelled")).toHaveClass("staff-chip");
  // No progress line, and no empty box in its place.
  expect(container.querySelector(".staff-record-route")).toBeNull();
});

it("makes production start Operations' main action when the server says it can", async () => {
  setup({ caps: ["campaigns.operate", "assignments.manage"] });
  await page();
  expect(screen.getByRole("button", { name: "Start production" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /More/ })).toBeNull();
  expect(screen.getByRole("link", { name: "Find cars" })).toHaveAttribute(
    "href",
    `/admin/campaigns/${id}?tab=cars&find=1`,
  );
});

it("starts production with the advertiser's early-start agreement", async () => {
  mocks.start.mockResolvedValue({ done: "Production started" });
  setup({
    caps: ["campaigns.operate"],
    commercial: {
      invoices: [],
      funding_approved: true,
      production_can_start: true,
      production_start: null,
      waiver: { id: "waiver-1" },
    } as never,
  });
  await page();
  fireEvent.click(screen.getByRole("button", { name: "Start production" }));
  const dialog = within(screen.getByRole("dialog", { name: "Start production?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Start production" }));
  await waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());
  expect(mocks.start.mock.calls[0]![0].get("waiver_id")).toBe("waiver-1");
});

it("does not offer production start to Finance or before funding", async () => {
  setup({ caps: ["budget.resume"] });
  await page();
  expect(screen.queryByRole("button", { name: "Start production" })).toBeNull();

  setup({
    caps: ["campaigns.operate"],
    commercial: {
      invoices: [],
      funding_approved: false,
      production_can_start: false,
      production_start: null,
      waiver: null,
    } as never,
  });
  await page();
  expect(screen.queryByRole("button", { name: "Start production" })).toBeNull();
  expect(screen.getByText("Waiting for funding approval")).toBeVisible();
});

it("lists the campaign's cars with job actions, trip reviews and photo reviews", async () => {
  setup({
    caps: ["assignments.manage", "installation.review", "trip_checks.decide"],
  });
  await page({ tab: "cars" });
  const row = screen.getAllByRole("row")[1]!;
  expect(within(row).getByRole("link", { name: "Ada Okafor" })).toHaveAttribute(
    "href",
    "/admin/drivers/driver?tab=jobs",
  );
  expect(within(row).getByRole("link", { name: "1" })).toHaveAttribute(
    "href",
    "/admin/compliance/trips/flag-1",
  );
  expect(within(row).getByRole("link", { name: "Review photos" })).toHaveAttribute(
    "href",
    "/admin/compliance/installations/photo-1?job=job-1",
  );
  expect(within(row).getByRole("button", { name: "Start job" })).toBeVisible();
  expect(within(row).getByRole("button", { name: "Remove from campaign" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Trips under review" })).toBeVisible();
});

it("shows a campaign past its end date as Ended and offers none of the refused actions", async () => {
  setup({
    status: "finished",
    caps: ["assignments.manage", "campaigns.cancel", "campaigns.operate", "budget.resume"],
  });
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path.endsWith("/campaign-assignments")
      ? { data: { items: [{ ...job, status: "finished" }], total: 1 } }
      : normal(path, options),
  );
  await page({ tab: "cars" });
  expect(screen.getAllByText("Ended").length).toBeGreaterThan(0);
  for (const name of ["Cancel campaign", "Resume", "More actions", "Find cars"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  const row = screen.getAllByRole("row")[1]!;
  expect(within(row).getByText("Ended")).toBeVisible();
  expect(
    within(row).queryByRole("button", { name: /Withdraw|Remove from campaign|Start job/ }),
  ).toBeNull();
});

it("says when a car's job ends before the campaign, and why it wasn't carried on", async () => {
  setup({ caps: ["assignments.manage"] });
  const normal = mocks.get.getMockImplementation()!;
  const early = {
    ...job,
    status: "active",
    ends_at: "2027-01-31T17:00:00Z",
    early_end: "booked_elsewhere",
    campaign: { id, end_at: "2027-02-28T17:00:00Z" },
  };
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path.endsWith("/campaign-assignments")
      ? { data: { items: [early], total: 1 } }
      : normal(path, options),
  );
  await page({ tab: "cars" });
  const row = within(screen.getAllByRole("row")[1]!);
  expect(row.getByText("Ends Sun 31 Jan")).toBeVisible();
  expect(row.getByText("Not carried on: booked elsewhere")).toBeVisible();
});

it("leaves out the trips column when no car has a trip under review", async () => {
  setup({ caps: ["assignments.manage"] });
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path.endsWith("/fraud-flags") ? { data: { items: [], total: 0 } } : normal(path, options),
  );
  await page({ tab: "cars" });
  expect(screen.getByRole("link", { name: "Ada Okafor" })).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Trips under review" })).toBeNull();
});

it("offers Start job only when the job can start, and says what it waits for otherwise", async () => {
  setup({ caps: ["assignments.manage"] });
  mocks.readiness = {
    ready: false,
    blocker_code: "APPROVED_INSTALLATION_EVIDENCE_REQUIRED",
    message: "Installation photos must be approved",
  };
  await page({ tab: "cars" });
  expect(mocks.get).toHaveBeenCalledWith(
    "/api/v1/admin/campaign-assignments/{assignment_id}/readiness",
    { params: { path: { assignment_id: "job-1" } } },
  );
  const row = screen.getAllByRole("row")[1]!;
  expect(within(row).queryByRole("button", { name: "Start job" })).toBeNull();
  expect(within(row).getByText("Photos not approved")).toBeVisible();
});

it("lists cars to offer as Find cars opens, before any area is chosen", async () => {
  setup({ caps: ["assignments.manage", "campaigns.operate"] });
  await page({ tab: "cars", find: "1", offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments/recommendations", {
    params: { query: { campaign_id: id, area: undefined, limit: 25, offset: 25 } },
  });
  expect(screen.getByRole("cell", { name: "KJA-1 Toyota Corolla" })).toBeVisible();
  expect(screen.getByText(/already had an offer or a job here aren't listed/)).toBeVisible();
  // It stands in for the campaign's own cars, and the button that opened it is gone.
  expect(screen.queryByRole("table", { name: "Cars on this campaign" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Find cars" })).toBeNull();
  expect(screen.getByRole("link", { name: "Close" })).toHaveAttribute(
    "href",
    `/admin/campaigns/${id}?tab=cars`,
  );
  // Who is near the campaign is said as such; the others show where they do drive.
  expect(screen.getByRole("cell", { name: "Jabi, Wuse II Near this campaign" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "Kubwa" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    `/admin/campaigns/${id}?tab=cars&find=1&offset=50`,
  );
});

it("filters Find cars by area and offers each candidate a job", async () => {
  setup({ caps: ["assignments.manage", "campaigns.operate"] });
  await page({ tab: "cars", find: "1", area: "wuse_ii" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments/recommendations", {
    params: { query: { campaign_id: id, area: "wuse_ii", limit: 25, offset: 0 } },
  });
  expect(screen.getByRole("combobox", { name: "Usually drives in" })).toHaveValue("wuse_ii");
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    `/admin/campaigns/${id}?tab=cars&find=1&area=wuse_ii&offset=25`,
  );
  expect(screen.getByRole("cell", { name: "KJA-1 Toyota Corolla" })).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Offer a job" })).toHaveLength(2);
});

it("ignores an area that is not in the list", async () => {
  setup({ caps: ["assignments.manage"] });
  await page({ tab: "cars", find: "1", area: "Lagos" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments/recommendations", {
    params: { query: { campaign_id: id, area: undefined, limit: 25, offset: 0 } },
  });
});

it("offers Find cars only when the server's offer rule allows an offer on the campaign", async () => {
  // Allowed: approved, pay terms, usable artwork, target area (the server's answer).
  setup({ caps: ["assignments.manage"] });
  await page({ tab: "cars" });
  expect(screen.getByRole("link", { name: "Find cars" })).toBeVisible();
  cleanup();
  await page({ tab: "cars", find: "1" });
  expect(screen.getByRole("search", { name: "Find cars" })).toBeVisible();
  cleanup();
  mocks.get.mockClear();

  // Excluded: approved with complete pay terms but no usable artwork, so the offer write
  // and the driver's "Offer a job" list refuse it. No Find cars, and its panel stays shut.
  setup({ caps: ["assignments.manage"] });
  mocks.campaign.mockResolvedValue({ data: { ...campaign, offerable: false } });
  await page({ tab: "cars", find: "1" });
  expect(screen.queryByRole("link", { name: "Find cars" })).toBeNull();
  expect(screen.queryByRole("search", { name: "Find cars" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Offer a job" })).toBeNull();
  expect(mocks.get).not.toHaveBeenCalledWith(
    "/api/v1/admin/campaign-assignments/recommendations",
    expect.anything(),
  );
});

it("says Finance's pay terms are missing where Find cars is, and only then", async () => {
  const words = "You can find cars once Finance sets the pay terms.";
  const open = async (rules: object[], caps = ["assignments.manage"]) => {
    cleanup();
    setup({ caps });
    mocks.campaign.mockResolvedValue({ data: { ...campaign, offerable: false } });
    mocks.rules.mockResolvedValue({ data: { items: rules } });
    const base = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path: string, options: unknown) =>
      path.endsWith("/campaign-assignments")
        ? { data: { items: [], total: 0 } }
        : base(path, options),
    );
    await page({ tab: "cars" });
    expect(screen.getByText("No cars offered, accepted or running.")).toBeVisible();
  };
  await open([]);
  expect(screen.getByText(words)).toBeVisible();
  // Something else is missing, such as artwork.
  await open([{ status: "active" }]);
  expect(screen.queryByText(words)).toBeNull();
  // Someone who can't offer jobs isn't told how to.
  await open([], []);
  expect(screen.queryByText(words)).toBeNull();
});

it("does not open matching for staff who cannot offer jobs", async () => {
  setup({ caps: ["campaigns.operate"] });
  await page({ tab: "cars", find: "1", area: "wuse_ii" });
  expect(screen.queryByRole("search", { name: "Find cars" })).toBeNull();
});

it("decides a pending change on the Changes tab", async () => {
  setup({ status: "active", caps: ["campaigns.operate"] });
  await page({ tab: "changes" });
  expect(screen.getByText("New end date")).toBeVisible();
  expect(screen.getByRole("button", { name: "Approve change" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Reject change" })).toBeVisible();
  // Not the campaign's own approval (that is in Activity), only the changes.
  expect(screen.queryByText("Review history")).toBeNull();
  expect(mocks.get).not.toHaveBeenCalledWith(
    "/api/v1/admin/campaigns/{campaign_id}/review-history",
    expect.anything(),
  );
});

const finance = [
  "quotes.manage",
  "invoices.manage",
  "receipts.manage",
  "settlements.record",
  "funding.approve",
  "pay_terms.manage",
];

it("shows the campaign's money on the Money tab", async () => {
  setup({ caps: finance });
  await page({ tab: "money" });
  expect(screen.getByText("Campaign money")).toBeVisible();
});

it("shows each artwork itself on the Artwork tab", async () => {
  setup({ caps: ["artwork.review"] });
  const normal = mocks.get.getMockImplementation()!;
  const art = { name: "Door panel", stored_file_id: "file", scan_status: "clean" };
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path.endsWith("/creatives")
      ? {
          data: {
            items: [
              { ...art, id: "a1", status: "approved", qr_scans: 1234 },
              { ...art, id: "a2", status: "pending_review", qr_scans: 0 },
            ],
            total: 2,
          },
        }
      : normal(path, options),
  );
  await page({ tab: "artwork" });
  expect(screen.getAllByText("Artwork image")).toHaveLength(2);
  expect(screen.getByText("QR scans: 1,234")).toBeVisible();
  expect(screen.getByText("QR scans: 0")).toBeVisible();
  expect(screen.getByRole("link", { name: "Review" })).toHaveAttribute(
    "href",
    `/admin/compliance/artwork/a2?campaign=${id}`,
  );
});

it("drops the In review chip and the Review link once the campaign is cancelled", async () => {
  setup({ status: "cancelled", caps: ["artwork.review"] });
  const normal = mocks.get.getMockImplementation()!;
  const art = { name: "Door panel", stored_file_id: "file", scan_status: "clean" };
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path.endsWith("/creatives")
      ? { data: { items: [{ ...art, id: "a2", status: "pending_review" }], total: 1 } }
      : normal(path, options),
  );
  await page({ tab: "artwork" });
  expect(screen.getByText("Door panel")).toBeVisible();
  expect(screen.queryByText("In review")).toBeNull();
  expect(screen.queryByRole("link", { name: "Review" })).toBeNull();
});

it("orders reports newest first and shows Version and Status only when they differ", async () => {
  setup();
  const normal = mocks.get.getMockImplementation()!;
  const report = { kind: "weekly", status: "ready", version: 1, legacy: false };
  const rows = [
    { ...report, id: "r1", start_date: "2026-11-03", end_date: "2026-11-23" },
    { ...report, id: "r2", start_date: "2026-11-24", end_date: "2026-11-30" },
  ];
  let items = rows;
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path === "/api/v1/admin/reports"
      ? { data: { items, total: items.length } }
      : normal(path, options),
  );
  await page({ tab: "reports" });
  const table = within(screen.getByRole("table", { name: "Reports" }));
  const cells = table
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent);
  expect(cells[0]).toMatch(/24 Nov.*Weekly report/);
  expect(cells[1]).toMatch(/3 Nov.*3-week report/);
  expect(table.queryByRole("columnheader", { name: "Version" })).toBeNull();
  expect(table.queryByRole("columnheader", { name: "Status" })).toBeNull();
  cleanup();
  items = [
    ...rows,
    {
      ...report,
      id: "r3",
      start_date: "2026-11-24",
      end_date: "2026-11-30",
      version: 2,
      status: "queued",
    },
  ];
  await page({ tab: "reports" });
  const again = within(screen.getByRole("table", { name: "Reports" }));
  expect(again.getByRole("columnheader", { name: "Version" })).toBeVisible();
  expect(again.getByRole("columnheader", { name: "Status" })).toBeVisible();
  expect(again.getByText("Preparing")).toBeVisible();
});

it("says a failed campaign read is unavailable", async () => {
  setup();
  mocks.campaign.mockRejectedValue(new Error("offline"));
  await page();
  expect(screen.getByText("Couldn't load this campaign.")).toBeVisible();
});

it("does not read a malformed campaign id", async () => {
  await expect(page({}, "nope")).rejects.toThrow("not found");
  expect(mocks.campaign).not.toHaveBeenCalled();
});

it("shows failed reads as unavailable rather than as a state", async () => {
  setup({ caps: ["campaigns.operate", "installation.review"] });
  mocks.commercial.mockRejectedValue(new Error("offline"));
  await page();
  // Never "Waiting for funding approval" when funding could not be read.
  expect(screen.queryByText(/Waiting for funding/)).toBeNull();
  expect(screen.getByText("Unavailable")).toBeVisible();

  setup({ caps: ["installation.review"] });
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path.endsWith("/installation-evidence/pending")
      ? Promise.reject(new Error("offline"))
      : normal(path, options),
  );
  await page({ tab: "cars" });
  expect(screen.getByText("Couldn't load photos to review.")).toBeVisible();
});

describe("opened from a cancellation request", () => {
  const requestId = "00000000-0000-4000-8000-000000000009";
  const request = {
    id: requestId,
    category: "campaign_cancellation",
    campaign_id: id,
    party_name: "PalmPay",
    created_at: "2026-11-28T09:00:00Z",
    with_operations: true,
    messages: [
      { author_side: "complainant", body: "Our budget was cut." },
      { author_side: "staff", body: "We are looking into it." },
      { author_side: "complainant", body: "Any news?" },
    ],
  };
  const withRequest = (over: Record<string, unknown> = {}) => {
    const base = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path: string, options: unknown) =>
      path.endsWith("/complaints/{complaint_id}")
        ? { data: { ...request, ...over } }
        : base(path, options),
    );
  };

  it("puts both answers side by side: Cancel campaign in danger tone, and Keep running", async () => {
    mocks.keep.mockResolvedValue({ done: "Kept running" });
    setup({ status: "active", caps: ["campaigns.operate", "campaigns.cancel"] });
    withRequest();
    await page({ request: requestId });
    const cancelButton = screen.getByRole("button", { name: "Cancel campaign" });
    expect(cancelButton).toHaveClass("staff-btn-danger");
    expect(cancelButton).not.toHaveClass("staff-btn-primary");
    fireEvent.click(cancelButton);
    const cancel = within(screen.getByRole("dialog", { name: "Cancel PalmPay Wuse?" }));
    // Who asked and why, what cancelling does, and who reads the reason typed here.
    expect(cancel.getByText(/Asked by PalmPay on Sat 28 Nov/)).toBeVisible();
    expect(cancel.getByText("“Our budget was cut.”")).toBeVisible();
    expect(cancel.getByText(/This can't be undone\. All its jobs end/)).toHaveTextContent(
      "drivers are paid for trips already driven. The time for a refund has passed, so no refund is due.",
    );
    expect(cancel.getByText("The advertiser doesn't see this.")).toBeVisible();
    fireEvent.click(cancel.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("menuitem", { name: "Keep running" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep running" }));
    const keep = within(screen.getByRole("dialog", { name: "Keep this campaign running?" }));
    expect(keep.getByText(/Asked by PalmPay on Sat 28 Nov/)).toBeVisible();
    expect(keep.getByText("“Our budget was cut.”")).toBeVisible();
    expect(keep.getByText("They're told it's still running.")).toBeVisible();
    expect(keep.getByRole("button", { name: "Back" })).toBeVisible();
    fireEvent.click(keep.getByRole("button", { name: "Keep running" }));
    await waitFor(() => expect(mocks.keep).toHaveBeenCalledOnce());
    const sent = Object.fromEntries(mocks.keep.mock.calls[0]![0]);
    expect(sent).toMatchObject({ campaign_id: id, complaint_id: requestId });
    expect(sent.client_request_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    [{ campaign_id: "00000000-0000-4000-8000-000000000008" }],
    [{ category: "billing_or_invoice" }],
    [{ with_operations: false }],
  ])("opens as usual when the request is not this campaign's to decide: %o", async (over) => {
    setup({ status: "active", caps: ["campaigns.operate", "campaigns.cancel"] });
    withRequest(over);
    await page({ request: requestId });
    // Cancel campaign is then one of the other actions, not an answer to a request.
    expect(screen.getByRole("button", { name: "Cancel campaign" })).not.toHaveClass(
      "staff-btn-primary",
    );
    expect(screen.queryByRole("button", { name: "Keep running" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Keep running" })).toBeNull();
  });

  it("keeps two other actions named beside both answers to a cancellation request", async () => {
    setup({
      status: "active",
      caps: ["campaigns.operate", "campaigns.cancel", "assignments.manage"],
    });
    withRequest();
    await page({ request: requestId });
    expect(screen.getByRole("button", { name: "Cancel campaign" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Keep running" })).toBeVisible();
    // The two answers are not counted: the two other actions stay named too.
    expect(screen.getByRole("button", { name: "Start production" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Find cars" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /More/ })).toBeNull();
  });

  it("finds the open request when the page is opened without one, and shows it", async () => {
    setup({ status: "active", caps: ["campaigns.operate", "campaigns.cancel"] });
    const base = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path: string, options: unknown) =>
      path === "/api/v1/admin/complaints"
        ? { data: { items: [request], total: 1 } }
        : base(path, options),
    );
    withRequest();
    await page();
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/complaints", {
      params: {
        query: { queue: "with_operations", campaign_id: id, oldest_first: true, limit: 1 },
      },
    });
    const note = screen.getByRole("note");
    expect(note).toHaveTextContent("Cancellation request");
    expect(note).toHaveTextContent("Asked by PalmPay on Sat 28 Nov“Our budget was cut.”");
    expect(screen.getByRole("button", { name: "Cancel campaign" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Keep running" })).toBeVisible();
  });

  it("keeps the request and its answers when the company's words couldn't be read", async () => {
    setup({ status: "active", caps: ["campaigns.operate", "campaigns.cancel"] });
    const base = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path: string, options: unknown) => {
      if (path.endsWith("/complaints/{complaint_id}")) throw new Error("offline");
      return path === "/api/v1/admin/complaints"
        ? { data: { items: [{ ...request, messages: undefined }], total: 1 } }
        : base(path, options);
    });
    await page();
    expect(screen.getByRole("note")).toHaveTextContent("Couldn't load their reason.");
    expect(screen.getByRole("button", { name: "Keep running" })).toBeVisible();
  });

  it("looks for no request on a campaign that can't be cancelled, or for a login that can't act", async () => {
    setup({ status: "finished", caps: ["campaigns.operate", "campaigns.cancel"] });
    await page();
    setup({ status: "active", caps: ["campaigns.review"] });
    await page();
    expect(mocks.get).not.toHaveBeenCalledWith("/api/v1/admin/complaints", expect.anything());
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("does not read a malformed request id", async () => {
    setup({ status: "active", caps: ["campaigns.operate", "campaigns.cancel"] });
    await page({ request: "nope" });
    expect(mocks.get).not.toHaveBeenCalledWith(
      "/api/v1/admin/complaints/{complaint_id}",
      expect.anything(),
    );
  });
});

const money = (over: object) =>
  ({
    invoices: [],
    funding_approved: true,
    production_can_start: false,
    production_start: null,
    waiver: null,
    revisions: [],
    terms: null,
    ...over,
  }) as never;

it.each([
  [true, ["Can start after Sun 27 Dec, 15:05"]],
  [false, ["Waiting for funding approval", "Can start after Sun 27 Dec, 15:05"]],
])("says when printing can start during the 24 hours (approved: %s)", async (approved, lines) => {
  setup({
    commercial: money({ funding_approved: approved, printing_from: "2026-12-27T14:05:00Z" }),
  });
  await page();
  for (const line of lines) expect(screen.getByText(line)).toBeVisible();
});

it("says production had started on a cancelled campaign, and nothing when it never did", async () => {
  setup({
    status: "cancelled",
    commercial: money({ production_start: { started_at: "2026-12-01T09:00:00Z" } }),
  });
  await page();
  expect(screen.getByText("Cancelled")).toHaveClass("staff-chip");
  expect(screen.getByText("Production")).toBeVisible();
  expect(screen.getByText("Started Tue 1 Dec, then cancelled")).toBeVisible();
  cleanup();

  setup({ status: "cancelled", commercial: money({ production_start: null }) });
  await page();
  expect(screen.queryByText("Production")).toBeNull();
});

it.each([
  ["payment", "Waiting for the advertiser's payment"],
  ["approval", "Waiting for funding approval"],
  ["no_price", "Campaign price is ₦0"],
])("says that a running campaign's cars can't start new trips, and why (%s)", async (stop, why) => {
  setup({
    status: "active",
    commercial: money({
      production_start: { started_at: "2026-12-01T09:00:00Z" },
      held_up_by: stop,
      trips_stopped: true,
    }),
  });
  await page();
  const note = within(screen.getByRole("region", { name: "New trips stopped" }));
  expect(note.getByText(`Cars can't start new trips. ${why}.`)).toBeVisible();
  cleanup();

  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/campaign-assignments")
      ? { data: { items: [{ ...job, status: "active", held_up_by: stop }], total: 1 } }
      : { data: { items: [], total: 0 } },
  );
  await page({ tab: "cars" });
  const cars = within(screen.getByRole("table", { name: "Cars on this campaign" }));
  expect(cars.getByText("New trips stopped")).toBeVisible();
  expect(cars.getByText(why)).toBeVisible();
  expect(cars.queryByText("Running")).toBeNull();
});

it.each([
  ["payment", "Jobs", "Waiting for the advertiser's payment"],
  ["approval", "Jobs", "Waiting for funding approval"],
  ["driver_pay", "Some jobs", "Driver pay limit too low. Finance raises it on the Money tab"],
])("says what holds up a campaign still to start, on its record (%s)", async (stop, what, why) => {
  const started = { started_at: "2026-12-01T09:00:00Z" };
  setup({ commercial: money({ production_start: started, held_up_by: stop }) });
  await page();
  const note = within(screen.getByRole("region", { name: "Jobs held up" }));
  expect(note.getByText(`${what} can't start. ${why}.`)).toBeVisible();
  cleanup();

  if (stop === "driver_pay") {
    // One car runs already and another is held.
    setup({
      status: "active",
      commercial: money({ production_start: started, held_up_by: stop, trips_stopped: false }),
    });
    await page();
    expect(screen.getByRole("region", { name: "Jobs held up" })).toHaveTextContent(
      `Some jobs can't start. ${why}.`,
    );
    expect(screen.queryByText("New trips stopped")).toBeNull();
    cleanup();
  }

  // Until production starts, its own line names the payment or the approval, once.
  setup({ commercial: money({ held_up_by: stop, funding_approved: stop !== "approval" }) });
  await page();
  const shown = screen.queryByRole("region", { name: "Jobs held up" });
  expect(Boolean(shown)).toBe(stop === "driver_pay");
});
