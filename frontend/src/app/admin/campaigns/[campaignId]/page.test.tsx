import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  start: vi.fn(),
  get: vi.fn(),
  campaign: vi.fn(),
  commercial: vi.fn(),
  terms: vi.fn(),
  notFound: vi.fn(),
  readiness: { ready: true } as Record<string, unknown>,
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({
    me: { user: { id: "staff" } },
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
vi.mock("../pay-terms-read", () => ({ readPayTerms: mocks.terms }));
vi.mock("../actions", () => ({
  cancelCampaignAction: vi.fn(),
  decideCampaignAction: vi.fn(),
  decideChangeAction: vi.fn(),
  restartCampaignAction: vi.fn(),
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
vi.mock("../pay-terms-section", () => ({
  default: async ({ editable }: { editable: boolean }) => (
    <p>{editable ? "Pay terms form" : "Pay terms figures"}</p>
  ),
}));
vi.mock("../../billing/[campaignId]/content", () => ({
  default: async () => <p>Campaign money</p>,
}));
vi.mock("../../billing/[campaignId]/invoices/[invoiceId]/content", () => ({
  default: async () => <p>Invoice details</p>,
}));
vi.mock("../../billing/[campaignId]/closeout/content", () => ({
  default: async () => <p>Close-out details</p>,
}));
vi.mock("../../hub-drawer", () => ({
  HubDrawer: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section role="dialog" aria-label={title}>
      {children}
    </section>
  ),
}));

import { resolveServerTree } from "@/test/server-tree";
import CampaignPage from "./page";

const id = "00000000-0000-4000-8000-000000000001";
const invoice = "00000000-0000-4000-8000-000000000009";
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
    financial_authority: { id: "fa" } as { id: string } | null,
    production_can_start: true,
    production_start: null,
    waiver: null,
    revisions: [] as unknown[],
    invoices: [] as unknown[],
    terms: null,
  },
  caps = [] as string[],
} = {}) {
  mocks.caps = caps;
  mocks.campaign.mockResolvedValue({ data: { ...campaign, status } });
  mocks.commercial.mockResolvedValue({ data: commercial });
  mocks.terms.mockResolvedValue({ ready: true });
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
              service_city: "Lagos",
              vehicle_type: "car",
              matching_version: "matching_v1",
              components: { driver_load: 0 },
            },
          ],
        },
      };
    if (path.endsWith("/campaign-change-requests/pending"))
      return {
        data: {
          items: [{ id: "change-1", campaign_id: id, status: "pending_admin" }],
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
  mocks.notFound.mockImplementation(() => {
    throw new Error("not found");
  });
});

it("offers Compliance the approval with Ask for changes under More", async () => {
  setup({ status: "pending_review", caps: ["campaigns.review", "campaigns.cancel"] });
  await page();
  expect(screen.getByRole("heading", { name: "PalmPay Wuse" })).toBeVisible();
  // Said once, by the progress line; the breadcrumb names only the list.
  expect(screen.getAllByText("In review")).toHaveLength(1);
  expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent(/^Campaigns$/);
  expect(screen.getByRole("list", { name: "Campaign progress" })).toHaveTextContent(
    "In reviewApprovedActiveEnded",
  );
  expect(screen.getByRole("link", { name: "PalmPay" })).toHaveAttribute(
    "href",
    "/admin/advertisers/company",
  );
  expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /More/ }));
  const menu = screen.getByRole("menu");
  expect(within(menu).getByRole("menuitem", { name: "Ask for changes" })).toBeVisible();
  // Only approved, active or paused campaigns can be cancelled.
  expect(within(menu).queryByRole("menuitem", { name: "Cancel campaign" })).toBeNull();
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
  await page();
  expect(screen.getByText("Cancelled")).toBeVisible();
});

it("makes production start Operations' main action when the server says it can", async () => {
  setup({ caps: ["campaigns.operate", "assignments.manage"] });
  await page();
  expect(screen.getByRole("button", { name: "Start production" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /More/ }));
  expect(screen.getByRole("menuitem", { name: "Find cars" })).toHaveAttribute(
    "href",
    `/admin/campaigns/${id}?tab=cars&find=1`,
  );
});

it.each([
  ["prepaid_cash", "waiver-1"],
  // The server refuses a waiver on approved credit.
  ["approved_credit", ""],
])("starts production on %s with the right early-start agreement", async (authority, waiver) => {
  mocks.start.mockResolvedValue({ done: "Production started" });
  setup({
    caps: ["campaigns.operate"],
    commercial: {
      financial_authority: { authority_type: authority },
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
  expect(mocks.start.mock.calls[0]![0].get("waiver_id")).toBe(waiver);
});

it("does not offer production start to Finance or before funding", async () => {
  setup({ caps: ["budget.resume"] });
  await page();
  expect(screen.queryByRole("button", { name: "Start production" })).toBeNull();

  setup({
    caps: ["campaigns.operate"],
    commercial: {
      financial_authority: null,
      production_can_start: false,
      production_start: null,
      waiver: null,
    } as never,
  });
  await page();
  expect(screen.queryByRole("button", { name: "Start production" })).toBeNull();
  expect(screen.getByText("Waiting for funding")).toBeVisible();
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
  expect(within(row).getByRole("button", { name: "Cancel job" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Trips under review" })).toBeVisible();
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

it("lists cars to offer as Find cars opens, before any city is typed", async () => {
  setup({ caps: ["assignments.manage", "campaigns.operate"] });
  await page({ tab: "cars", find: "1", offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments/recommendations", {
    params: { query: { campaign_id: id, service_city: undefined, limit: 25, offset: 25 } },
  });
  expect(screen.getByText("KJA-1 · Toyota · Corolla")).toBeVisible();
  expect(screen.getByRole("cell", { name: "Lagos" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    `/admin/campaigns/${id}?tab=cars&find=1&offset=50`,
  );
});

it("filters Find cars by city and offers each candidate a job", async () => {
  setup({ caps: ["assignments.manage", "campaigns.operate"] });
  await page({ tab: "cars", find: "1", city: "Lagos" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/campaign-assignments/recommendations", {
    params: { query: { campaign_id: id, service_city: "Lagos", limit: 25, offset: 0 } },
  });
  expect(screen.getByRole("textbox", { name: "City" })).toHaveValue("Lagos");
  expect(screen.getByText("KJA-1 · Toyota · Corolla")).toBeVisible();
  expect(screen.getByRole("button", { name: "Offer" })).toBeVisible();
});

it("does not open matching for staff who cannot offer jobs", async () => {
  setup({ caps: ["campaigns.operate"] });
  await page({ tab: "cars", find: "1", city: "Lagos" });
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

it.each([[[]], [["invoices.manage"]]])(
  "shows figures and no money forms to staff without Finance's actions (%j)",
  async (caps) => {
    setup({
      status: "active",
      caps,
      commercial: {
        revisions: [
          {
            quote_reference: "TX-1",
            gross_amount: "3500000.00",
            currency: "NGN",
            payment_class: "standard_prepaid",
          },
        ],
        invoices: [
          {
            id: invoice,
            status: "issued",
            payment_status: "part_paid",
            invoice_number: "TXM-1",
            currency: "NGN",
            effective_obligation_amount: "3500000.00",
            funded_amount: "1000000.00",
          },
        ],
        terms: {},
      } as never,
    });
    await page({ tab: "money" });
    expect(screen.queryByText("Campaign money")).toBeNull();
    expect(screen.getByText("₦2,500,000.00")).toBeVisible();
    expect(screen.getByText("Part paid")).toBeVisible();
    expect(screen.getByRole("link", { name: "TXM-1" })).toHaveAttribute(
      "href",
      `/admin/campaigns/${id}?tab=money&drawer=invoice&invoice=${invoice}`,
    );
    // Pay terms read only, too.
    expect(screen.getByText("Pay terms")).toBeVisible();
    expect(screen.queryByText("Pay terms form")).toBeNull();
    expect(document.querySelector("main form, section form")).toBeNull();
  },
);

it("keeps Finance's money and its invoice drawer on the Money tab", async () => {
  setup({ caps: finance });
  await page({ tab: "money", drawer: "invoice", invoice });
  expect(screen.getByText("Campaign money")).toBeVisible();
  expect(screen.getByText("Pay terms form")).toBeVisible();
  expect(screen.getByRole("dialog", { name: "Invoice" })).toHaveTextContent("Invoice details");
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
              { ...art, id: "a1", status: "approved" },
              { ...art, id: "a2", status: "pending_review" },
            ],
            total: 2,
          },
        }
      : normal(path, options),
  );
  await page({ tab: "artwork" });
  expect(screen.getAllByText("Artwork image")).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Review" })).toHaveAttribute(
    "href",
    `/admin/compliance/artwork/a2?campaign=${id}`,
  );
});

it("drops the For review chip and the Review link once the campaign is cancelled", async () => {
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
  expect(screen.queryByText("For review")).toBeNull();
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
  await page({ tab: "results" });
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
  await page({ tab: "results" });
  const again = within(screen.getByRole("table", { name: "Reports" }));
  expect(again.getByRole("columnheader", { name: "Version" })).toBeVisible();
  expect(again.getByRole("columnheader", { name: "Status" })).toBeVisible();
  expect(again.getByText("Preparing")).toBeVisible();
});

it("says a failed campaign read is unavailable", async () => {
  setup();
  mocks.campaign.mockRejectedValue(new Error("offline"));
  await page();
  expect(screen.getByText("Unavailable")).toBeVisible();
});

it("does not read a malformed campaign id", async () => {
  await expect(page({}, "nope")).rejects.toThrow("not found");
  expect(mocks.campaign).not.toHaveBeenCalled();
});

it("shows failed reads as unavailable rather than as a state", async () => {
  setup({ caps: ["campaigns.operate", "installation.review"] });
  mocks.commercial.mockRejectedValue(new Error("offline"));
  await page();
  // Never "Waiting for funding" when funding could not be read.
  expect(screen.queryByText("Waiting for funding")).toBeNull();
  expect(screen.getByText("Unavailable")).toBeVisible();

  setup({ caps: ["installation.review"] });
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path.endsWith("/installation-evidence/pending")
      ? Promise.reject(new Error("offline"))
      : normal(path, options),
  );
  await page({ tab: "cars" });
  expect(screen.getByText("Couldn't load photos to review")).toBeVisible();
});
