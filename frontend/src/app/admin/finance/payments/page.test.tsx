import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  departments: ["finance"] as string[],
  capabilities: [] as string[],
  counts: {} as Record<string, number> | undefined,
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({
    user: { id: "staff" },
    staff: { departments: mocks.departments, capabilities: mocks.capabilities },
  }),
}));
vi.mock("@/lib/staff/counts", async (original) => ({
  ...(await original<typeof import("@/lib/staff/counts")>()),
  readSourceCounts: async () => mocks.counts,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/finance/payments",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../campaigns/[campaignId]/money/actions", () => ({ issueInvoiceAction: vi.fn() }));

import { resolveServerTree } from "@/test/server-tree";
import AdvertiserPaymentsPage from "./page";
import { invoiceState, receiptState } from "./query";

type Reply = (query: Record<string, unknown>) => unknown;
let replies: Record<string, Reply>;
const list = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  items,
  total: items.length,
  limit: 25,
  offset: 0,
  ...extra,
});
const queued = (over: Record<string, unknown> = {}) => ({
  campaign_id: "c1",
  campaign_name: "Marula Kitchens",
  organization_id: "o1",
  organization_name: "Marula Foods",
  since: "2026-11-28T09:00:00Z",
  amount: "2500000.00",
  currency: "NGN",
  ...over,
});

beforeEach(() => {
  mocks.departments = ["finance"];
  mocks.capabilities = ["invoices.manage"];
  mocks.counts = { quotes: 2, to_invoice: 1, to_fund: 0, refunds_due: 3 };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  replies = {};
  mocks.get.mockImplementation(
    (path: string, options?: { params?: { query?: Record<string, unknown> } }) => {
      const found = Object.entries(replies).find(([end]) => path.endsWith(end));
      if (!found) return Promise.resolve({ data: list([]) });
      const data = found[1](options?.params?.query ?? {});
      return data instanceof Error ? Promise.reject(data) : Promise.resolve({ data });
    },
  );
});

async function open(params: Record<string, string> = {}) {
  render(
    <>
      {await resolveServerTree(
        await AdvertiserPaymentsPage({ searchParams: Promise.resolve(params) }),
      )}
    </>,
  );
}

describe("Advertiser payments", () => {
  it("lists quotations to send, oldest first, each to its campaign's Money tab", async () => {
    replies["/quote-requests/open"] = () =>
      list([
        {
          id: "q1",
          campaign_id: "c1",
          campaign_name: "Marula Kitchens",
          organization_name: "Marula Foods",
          requested_at: "2026-11-28T09:00:00Z",
          cars_wanted: 5,
          guarantee_wanted: true,
          design_change_id: null,
        },
        {
          id: "q2",
          campaign_id: "c2",
          campaign_name: "Eko Rides",
          organization_name: "Eko Foods",
          requested_at: "2026-11-29T09:00:00Z",
          cars_wanted: null,
          guarantee_wanted: false,
          design_change_id: "d1",
        },
      ]);
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Advertiser payments" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Quotations/ })).toHaveTextContent("2");
    expect(screen.getByRole("link", { name: /Refunds/ })).toHaveTextContent("3");
    expect(screen.getByRole("link", { name: "Marula Kitchens" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1?tab=money",
    );
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/quote-requests/open", {
      params: { query: { limit: 25, offset: 0, oldest_first: true } },
    });
    // One day column for the request: no running duration beside it.
    const table = screen.getByRole("table", { name: "Quotations to send" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Campaign", "Company", "Asked for", "Requested"]);
    expect(within(table).getByRole("row", { name: /Marula/ })).toHaveTextContent(
      "5 cars, guaranteed",
    );
    // Only a new design says what the price is for.
    expect(within(table).getByRole("row", { name: /Marula/ })).not.toHaveTextContent("New design");
    expect(within(table).getByRole("row", { name: /Eko Rides/ })).toHaveTextContent("New design");
  });

  it("says when there is nothing to send, and when it can't read", async () => {
    await open();
    expect(screen.getByText("No quotations to send.")).toBeVisible();
    replies["/quote-requests/open"] = () => new Error("down");
    await open({ tab: "quotations", offset: "25" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=quotations&offset=25",
    );
  });

  it("lists issued invoices with their state, filtered and searched", async () => {
    replies["/invoices"] = () =>
      list([
        {
          id: "i1",
          invoice_number: "TXM-2026-000010",
          organization_id: "o1",
          organization_name: "Marula Foods",
          campaign_id: "c1",
          campaign_name: "Marula Kitchens",
          currency: "NGN",
          net_amount: "2325581.40",
          vat_amount: "174418.60",
          gross_amount: "2500000.00",
          amount_after_notes: "2400000.00",
          issued_at: "2026-11-30T09:00:00Z",
          paid_amount: "1000000.00",
          outstanding_amount: "1400000.00",
          state: "part_paid",
        },
      ]);
    await open({ tab: "invoices", state: "owing", q: "Marula" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/invoices", {
      params: { query: { state: "owing", q: "Marula", limit: 25, offset: 0 } },
    });
    const row = screen.getByRole("row", { name: /TXM-2026-000010/ });
    expect(row).toHaveTextContent("Part paid");
    // Total is the amount after credit and debit notes, the figure used everywhere (K6).
    expect(row).toHaveTextContent("₦2,400,000.00");
    expect(row).not.toHaveTextContent("₦2,500,000.00");
    expect(row).toHaveTextContent("₦1,000,000.00");
    // The campaign, with its company beneath when the name doesn't already say it.
    expect(
      within(screen.getByRole("table", { name: "Invoices" }))
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Invoice", "Campaign", "Issued", "Total", "Paid", "Status"]);
    expect(row).toHaveTextContent("Marula KitchensMarula Foods");
    // A phone has no Paid column, so the total says what was paid of it.
    expect(within(row).getAllByRole("cell")[3]).toHaveTextContent(
      "₦1,000,000.00 of ₦2,400,000.00 paid",
    );
    // The number opens that invoice's own pop-up on the campaign's Money tab.
    expect(screen.getByRole("link", { name: "TXM-2026-000010" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1?tab=money&invoice=i1",
    );
  });

  it("asks the server for the Cancelled invoices, void ones included, under one filter", async () => {
    await open({ tab: "invoices", state: "cancelled" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/invoices", {
      params: { query: { state: "cancelled", limit: 25, offset: 0 } },
    });
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("cancelled");
    cleanup();
    // Money held for a new design whose campaign ended before printing has its own filter.
    await open({ tab: "invoices", state: "design_not_printed" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/invoices", {
      params: { query: { state: "design_not_printed", limit: 25, offset: 0 } },
    });
    expect(screen.getByRole("option", { name: "Paid designs not printed" })).toBeVisible();
    cleanup();
    // The old address for it is no longer a filter.
    await open({ tab: "invoices", state: "void" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/invoices", {
      params: { query: { limit: 25, offset: 0 } },
    });
  });

  it("says a phone's paid amount only when the total and status don't", async () => {
    const invoice = (id: string, state: string, paid: string) => ({
      id,
      invoice_number: id,
      organization_name: "Marula Kitchens",
      campaign_id: "c1",
      campaign_name: "Marula Kitchens — Garki",
      currency: "NGN",
      amount_after_notes: "500.00",
      issued_at: "2026-11-30T09:00:00Z",
      paid_amount: paid,
      state,
      design_change_id: id === "D" ? "d1" : null,
    });
    replies["/invoices"] = () =>
      list([
        invoice("A", "paid", "500.00"),
        invoice("B", "owing", "0.00"),
        // Money still on a cancelled invoice may be owed back: never hidden.
        invoice("C", "cancelled", "500.00"),
        invoice("D", "paid", "700.00"),
      ]);
    await open({ tab: "invoices" });
    const totals = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[3]!.textContent);
    expect(totals).toEqual([
      "₦500.00",
      "₦500.00",
      "₦500.00 of ₦500.00 paid",
      "₦700.00 of ₦500.00 paid",
    ]);
    const cells = within(screen.getByRole("row", { name: /^A/ })).getAllByRole("cell");
    // The company is not repeated, and a paid invoice is in plain words.
    expect(cells[1]).toHaveTextContent(/^Marula Kitchens — Garki$/);
    expect(within(cells[5]!).getByText("Paid")).toHaveAttribute("data-tone", "quiet");
    expect(screen.getByRole("row", { name: /^D/ })).toHaveTextContent("GarkiNew design");
  });

  it.each([
    ["owing", "No owing invoices."],
    ["paid", "No paid invoices."],
    ["cancelled", "No cancelled invoices."],
    ["design_not_printed", "No paid designs waiting."],
  ])("says which invoices there are none of (%s)", async (state, text) => {
    await open({ tab: "invoices", state });
    expect(screen.getByText(text)).toBeVisible();
  });

  it("applies a filter as it is chosen", async () => {
    const submit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => {});
    for (const [tab, name] of [
      ["invoices", "Status"],
      ["received", "Month"],
      ["funding", "Show"],
    ] as const) {
      submit.mockClear();
      await open({ tab });
      fireEvent.change(screen.getByRole("combobox", { name }), {
        target: { value: { invoices: "owing", received: "last", funding: "budget-paused" }[tab] },
      });
      expect(submit).toHaveBeenCalledOnce();
      cleanup();
    }
    submit.mockRestore();
  });

  it("lists naira invoices only when opened from Owed by advertisers, and says so", async () => {
    await open({ tab: "invoices", state: "owing", currency: "NGN" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/invoices", {
      params: { query: { state: "owing", currency: "NGN", limit: 25, offset: 0 } },
    });
    expect(screen.getByRole("combobox", { name: "Currency" })).toHaveValue("NGN");
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=invoices",
    );
    cleanup();
    // Without it, every currency is listed and the filter is not offered.
    await open({ tab: "invoices", state: "owing", currency: "USD" });
    expect(mocks.get).toHaveBeenLastCalledWith("/api/v1/admin/invoices", {
      params: { query: { state: "owing", limit: 25, offset: 0 } },
    });
    expect(screen.queryByRole("combobox", { name: "Currency" })).toBeNull();
  });

  it("searches with nothing found", async () => {
    await open({ tab: "invoices", q: "Zed" });
    expect(screen.getByText('No match for "Zed".')).toBeVisible();
  });

  it("offers To issue only while an accepted campaign still has no invoice", async () => {
    await open({ tab: "invoices" });
    expect(screen.getByRole("combobox", { name: "Show" })).toBeVisible();
    cleanup();
    mocks.counts = { to_invoice: 0 };
    await open({ tab: "invoices" });
    expect(screen.queryByRole("combobox", { name: "Show" })).toBeNull();
    expect(screen.queryByText("To issue")).toBeNull();
    cleanup();
    // An unreadable count never hides a campaign that may be waiting.
    mocks.counts = undefined;
    await open({ tab: "invoices" });
    expect(screen.getByRole("combobox", { name: "Show" })).toBeVisible();
    cleanup();
    // Opened from a link while the list is empty: the filter stays so it can be left.
    mocks.counts = { to_invoice: 0 };
    replies["/money-queues"] = () => list([], { issuing_available: true });
    await open({ tab: "invoices", show: "to-issue" });
    expect(screen.getByRole("combobox", { name: "Show" })).toHaveValue("to-issue");
    expect(screen.getByText("No invoices to issue.")).toBeVisible();
    // The server can't search this list, so its one filter stands alone.
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
  });

  it("issues an invoice in one step from To issue", async () => {
    replies["/money-queues"] = () => list([queued()], { issuing_available: true });
    await open({ tab: "invoices", show: "to-issue" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/money-queues", {
      params: { query: { queue: "to_invoice", limit: 25, offset: 0 } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Issue invoice" }));
    const dialog = within(screen.getByRole("dialog", { name: "Issue invoice for ₦2,500,000.00?" }));
    expect(dialog.getByText("Marula Kitchens for Marula Foods")).toBeVisible();
  });

  it("says one line and offers no Issue while Terrax's details are missing", async () => {
    replies["/money-queues"] = () => list([queued()], { issuing_available: false });
    await open({ tab: "invoices", show: "to-issue" });
    expect(
      screen.getByText(
        "Invoices can't be issued yet: Terrax Media's invoice details are missing. Tell the developer.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Issue invoice" })).toBeNull();
  });

  it("offers no Issue to a login that can't issue", async () => {
    mocks.capabilities = [];
    replies["/money-queues"] = () => list([queued()], { issuing_available: true });
    await open({ tab: "invoices", show: "to-issue" });
    expect(screen.queryByRole("button", { name: "Issue invoice" })).toBeNull();
    expect(screen.getByText("Marula Kitchens")).toBeVisible();
  });

  it("lists payments received this month with their campaigns", async () => {
    replies["/receipts"] = () =>
      list([
        {
          id: "r1",
          observed_at: "2026-12-01T10:00:00Z",
          organization_id: "o1",
          organization_name: "Marula Foods",
          // One transfer for the campaign's own price and its new design.
          campaigns: [
            { id: "c1", name: "Marula Kitchens", design_change_id: null },
            { id: "c1", name: "Marula Kitchens", design_change_id: "design" },
          ],
          method: "manual_transfer",
          amount: "1000000.00",
          currency: "NGN",
          status: "received",
          confirmed_at: "2026-12-01T15:00:00Z",
        },
        {
          id: "r2",
          observed_at: "2026-12-02T10:00:00Z",
          organization_id: "o1",
          organization_name: "Marula Foods",
          campaigns: [],
          method: "online",
          amount: "5000.00",
          currency: "NGN",
          status: "reversed",
        },
      ]);
    await open({ tab: "received", month: "this" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/receipts", {
      params: { query: { month: "this", q: undefined, limit: 25, offset: 0 } },
    });
    expect(screen.getByRole("row", { name: /Bank transfer/ })).toHaveTextContent("Received");
    expect(screen.getByRole("row", { name: /Online/ })).toHaveTextContent("Reversed");
    // The campaign opens its Money tab with this payment marked at the top of Payments.
    const [own, design] = screen.getAllByRole("link", { name: "Marula Kitchens" });
    expect(own).toHaveAttribute("href", "/admin/campaigns/c1?tab=money&payment=r1#money-payments");
    const campaigns = own!.closest("td")!;
    expect(campaigns).toHaveTextContent(/^Marula KitchensMarula KitchensNew design$/);
    // Pressing the row opens its first campaign.
    expect(campaigns.querySelector("a.staff-row-link")).toBe(own);
    expect(design).toHaveAttribute("href", own!.getAttribute("href"));
    // Counted the day it arrived: no second date.
    expect(screen.queryByText(/Recorded/)).toBeNull();
    // Received is a plain list: no Show filter, no number on its tab.
    expect(screen.queryByRole("combobox", { name: "Show" })).toBeNull();
  });

  it("says when a payment was counted on another day than it arrived (K7)", async () => {
    replies["/receipts"] = () =>
      list([
        {
          id: "r3",
          // Arrived on 30 Nov in Nigeria, counted on 1 Dec: in December's list.
          observed_at: "2026-11-30T20:00:00Z",
          confirmed_at: "2026-12-01T09:00:00Z",
          organization_id: "o1",
          organization_name: "Marula Foods",
          campaigns: [{ id: "c1", name: "Marula Kitchens" }],
          method: "manual_transfer",
          amount: "1000.00",
          currency: "NGN",
          status: "received",
        },
      ]);
    await open({ tab: "received", month: "this" });
    const row = screen.getByRole("row", { name: /Bank transfer/ });
    expect(row).toHaveTextContent("Mon 30 Nov");
    expect(row).toHaveTextContent("Recorded Tue 1 Dec");
  });

  it("says which month has no payments", async () => {
    await open({ tab: "received", month: "last" });
    expect(screen.getByText("No payments last month.")).toBeVisible();
    cleanup();
    await open({ tab: "received", month: "this" });
    expect(screen.getByText("No payments this month.")).toBeVisible();
  });

  it("opens a counted tab on exactly the rows its count holds, and the whole list at zero", async () => {
    mocks.counts = {
      quotes: 0,
      to_invoice: 2,
      to_fund: 3,
      budget_paused: 1,
      changes_funding: 2,
      designs_not_printed: 1,
      refunds_due: 0,
    };
    await open();
    const tabs = within(screen.getByRole("navigation", { name: "Advertiser payments" }));
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Quotations",
      "Invoices3",
      "Funding6",
      "Received",
      "Refunds",
    ]);
    // Funding's number is its three kinds together; Received has none.
    expect(tabs.getByRole("link", { name: /Funding/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=funding",
    );
    expect(tabs.getByRole("link", { name: /Received/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=received",
    );
    expect(tabs.getByRole("link", { name: /Invoices/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=invoices&show=to-issue",
    );
    document.body.innerHTML = "";
    mocks.counts = { to_invoice: 0, designs_not_printed: 1 };
    await open();
    expect(screen.getByRole("link", { name: /Invoices/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=invoices&state=design_not_printed",
    );
    // No count, no chip, and the tab opens its whole list.
    document.body.innerHTML = "";
    mocks.counts = { quotes: 0, to_invoice: 0, to_fund: 0, refunds_due: 0 };
    await open();
    const plain = within(screen.getByRole("navigation", { name: "Advertiser payments" }));
    expect(plain.getByRole("link", { name: /Funding/ })).toHaveTextContent(/^Funding$/);
    expect(plain.getByRole("link", { name: /Invoices/ })).toHaveTextContent(/^Invoices$/);
    // A count that cannot be read is said, never shown as a false number.
    document.body.innerHTML = "";
    mocks.counts = { to_fund: 1, budget_paused: -1 };
    await open();
    expect(
      within(screen.getByRole("navigation", { name: "Advertiser payments" })).getByRole("link", {
        name: /Funding/,
      }),
    ).not.toHaveTextContent(/\d/);
  });

  it("lists the three kinds of funding work, one per view, each count its own rows", async () => {
    mocks.counts = { to_fund: 1, budget_paused: 1, changes_funding: 0 };
    replies["/money-queues"] = () => list([queued({ amount: "300000.00" })]);
    replies["/admin/campaigns"] = () =>
      list([
        {
          id: "c5",
          name: "Ikeja Push",
          updated_at: "2026-12-01T09:00:00Z",
          organization: { name: "Zenith" },
        },
      ]);
    await open({ tab: "funding" });
    const show = screen.getByRole("combobox", { name: "Show" });
    expect(
      within(show)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "Funding to approve (1)",
      "Paused by budget (1)",
      "Changes waiting for funding (0)",
    ]);
    // With no kind chosen, the first with rows opens.
    expect(show).toHaveValue("to-fund");
    const headers = () => screen.getAllByRole("columnheader").map((th) => th.textContent);
    // The day's column is named by what happened that day.
    expect(headers()).toEqual(["Campaign", "Details", "Since", "Amount"]);
    const row = screen.getByRole("row", { name: /Marula Kitchens/ });
    // The filter names the kind once; the row says only what follows it.
    expect(within(row).getAllByRole("cell")[1]).toHaveTextContent(/^Marula Foods$/);
    expect(row).not.toHaveTextContent("Funding to approve");
    expect(row).toHaveTextContent("₦300,000.00");
    expect(within(row).getByRole("link", { name: "Marula Kitchens" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1?tab=money",
    );
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/money-queues", {
      params: { query: { queue: "to_fund", limit: 25, offset: 0 } },
    });
    cleanup();
    await open({ tab: "funding", show: "budget-paused" });
    const paused = screen.getByRole("row", { name: /Ikeja Push/ });
    expect(paused).toHaveTextContent("Zenith");
    expect(paused).not.toHaveTextContent("Paused by budget");
    // No row has an amount, so there is no column of dashes.
    expect(headers()).toEqual(["Campaign", "Details", "Paused"]);
    cleanup();
    await open({ tab: "funding", show: "changes-funding" });
    expect(screen.getByText("No change is waiting for funding.")).toBeVisible();
    cleanup();
    // Nothing waits in the first kind: the tab opens the next one that has rows.
    mocks.counts = { to_fund: 0, budget_paused: 2, changes_funding: 0 };
    await open({ tab: "funding" });
    expect(screen.getByRole("combobox", { name: "Show" })).toHaveValue("budget-paused");
  });

  it("pages a funding kind beyond one page", async () => {
    mocks.counts = { to_fund: 30 };
    replies["/money-queues"] = (query) =>
      list(
        Array.from({ length: query.offset === 25 ? 5 : 25 }, (_, index) =>
          queued({ campaign_id: `c${index}`, campaign_name: `Campaign ${index}` }),
        ),
        { total: 30 },
      );
    await open({ tab: "funding", show: "to-fund", offset: "25" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/money-queues", {
      params: { query: { queue: "to_fund", limit: 25, offset: 25 } },
    });
    expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=funding&show=to-fund",
    );
  });

  it("lists refunds due", async () => {
    replies["/money-queues"] = () => list([queued({ amount: "900000.00" })]);
    await open({ tab: "refunds" });
    expect(screen.getByRole("row", { name: /Marula Kitchens/ })).toHaveTextContent("₦900,000.00");
  });

  it("says when payments or funding can't be read, retrying the same view", async () => {
    replies["/receipts"] = () => new Error("down");
    await open({ tab: "received", month: "this", q: "Marula" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=received&month=this&q=Marula",
    );
    cleanup();
    replies["/money-queues"] = () => new Error("down");
    await open({ tab: "funding", show: "to-fund" });
    expect(screen.getByRole("region", { name: "Funding to approve" })).toHaveTextContent(
      "Try again",
    );
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=funding&show=to-fund",
    );
  });

  it("says when nothing was received or matched, and dashes what is missing", async () => {
    await open({ tab: "received" });
    expect(screen.getByText("No payments received.")).toBeVisible();
    cleanup();
    await open({ tab: "received", q: "Zed" });
    expect(screen.getByText('No match for "Zed".')).toBeVisible();
  });

  it("dashes what an invoice is missing, and says when invoices can't be read", async () => {
    replies["/invoices"] = () =>
      list([
        {
          id: "i2",
          invoice_number: null,
          organization_id: "o1",
          organization_name: "Marula Foods",
          campaign_id: "c1",
          campaign_name: "Marula Kitchens",
          currency: "NGN",
          net_amount: null,
          vat_amount: null,
          gross_amount: null,
          issued_at: null,
          amount_after_notes: null,
          paid_amount: null,
          outstanding_amount: null,
          state: "cancelled",
        },
      ]);
    await open({ tab: "invoices" });
    const row = screen.getByRole("row", { name: /Marula Kitchens/ });
    expect(within(row).getByRole("link", { name: "Invoice" })).toBeVisible();
    expect(row).toHaveTextContent("—");
    cleanup();
    replies["/invoices"] = () => new Error("down");
    await open({ tab: "invoices", state: "owing" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=invoices&state=owing",
    );
    cleanup();
    replies["/invoices"] = () => list([]);
    await open({ tab: "invoices" });
    expect(screen.getByText("No invoices.")).toBeVisible();
  });

  it("names the campaign when an invoice to issue has no amount yet", async () => {
    replies["/money-queues"] = () =>
      list([queued({ since: null, amount: null })], { issuing_available: true });
    await open({ tab: "invoices", show: "to-issue" });
    expect(screen.getByRole("row", { name: /Marula Kitchens/ })).toHaveTextContent("—");
    fireEvent.click(screen.getByRole("button", { name: "Issue invoice" }));
    expect(screen.getByRole("dialog", { name: "Issue invoice for this campaign?" })).toBeVisible();
  });

  it("dashes a refund's missing date", async () => {
    replies["/money-queues"] = () => list([queued({ since: null })]);
    await open({ tab: "refunds" });
    const row = screen.getByRole("row", { name: /Marula Kitchens/ });
    expect(row.textContent?.match(/—/g)).toHaveLength(1);
  });

  it("says no refunds due, and when they can't be read", async () => {
    await open({ tab: "refunds" });
    expect(screen.getByText("No refunds due.")).toBeVisible();
    replies["/money-queues"] = () => new Error("down");
    await open({ tab: "refunds" });
    expect(screen.getByRole("link", { name: /Try again/ })).toBeVisible();
  });

  it("belongs to Finance", async () => {
    mocks.departments = ["customer_service"];
    await open();
    expect(screen.getByText(/belongs to Finance/)).toBeVisible();
  });
});

describe("state words", () => {
  it("names every state and falls back to a neutral word", () => {
    expect(invoiceState("owing").label).toBe("Owing");
    expect(invoiceState("void").label).toBe("Cancelled");
    expect(invoiceState("cancelled").label).toBe("Cancelled");
    expect(invoiceState("something_new").label).toBe("Other");
    expect(receiptState("not_received").label).toBe("Not received");
    expect(receiptState("x").label).toBe("Other");
  });
});
