import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  departments: ["finance"] as string[],
  counts: {} as Record<string, number> | undefined,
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
  readSourceCounts: async () => mocks.counts,
}));

import { shortDay } from "@/lib/staff/format";
import { resolveServerTree } from "@/test/server-tree";
import FinanceDashboard from "./page";

type Reply = (query: Record<string, unknown>) => unknown;
let replies: Record<string, Reply>;

const figures = {
  received_this_month: "1200000.00",
  owed_by_advertisers: "500000.00",
  paid_to_drivers_this_month: "300000.00",
  owed_to_drivers: "90000.00",
  owed_to_drivers_on_hold: "40000.00",
};
const page = (items: unknown[], total = items.length) => ({ items, total, limit: 10, offset: 0 });
const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();

beforeEach(() => {
  mocks.departments = ["finance"];
  mocks.counts = {};
  vi.spyOn(console, "warn").mockImplementation(() => {});
  replies = { "/finance-summary": () => ({ figures }) };
  mocks.get.mockImplementation(
    (path: string, options?: { params?: { query?: Record<string, unknown> } }) => {
      const found = Object.entries(replies).find(([end]) => path.endsWith(end));
      if (!found) return Promise.resolve({ data: page([]) });
      const data = found[1](options?.params?.query ?? {});
      return data instanceof Error ? Promise.reject(data) : Promise.resolve({ data });
    },
  );
});

async function open(params: Record<string, string> = {}) {
  render(
    <>
      {await resolveServerTree(await FinanceDashboard({ searchParams: Promise.resolve(params) }))}
    </>,
  );
}

describe("Finance Dashboard", () => {
  it("shows the four cash figures, each linking to the list that makes it", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    const cash = within(screen.getByRole("region", { name: "Cash" }));
    expect(cash.getByRole("link", { name: /₦1,200,000.00/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=received&month=this",
    );
    expect(cash.getByRole("link", { name: /₦500,000.00/ })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=invoices&state=owing&currency=NGN",
    );
    expect(cash.getByRole("link", { name: /₦300,000.00/ })).toHaveAttribute(
      "href",
      "/admin/finance/payouts?tab=paid&month=this",
    );
    // Earned, not yet paid: no list holds exactly this total, so it opens nothing.
    expect(cash.getByText("Earned, not yet paid")).toBeVisible();
    expect(cash.getByText("₦90,000.00").closest("a")).toBeNull();
    expect(cash.getByText("₦40,000.00 of it on hold.")).toBeVisible();
    // Each linked tile has the one link look; the plain one has none.
    expect(cash.getByText("₦90,000.00").closest(".staff-figure")).not.toHaveAttribute("data-link");
    expect(
      cash.getByRole("link", { name: /₦300,000.00/ }).closest(".staff-figure"),
    ).toHaveAttribute("data-link");
    expect(cash.getByText(/^Advertiser payments recorded since 1 [A-Z][a-z]{2}\.$/)).toBeVisible();
  });

  it("says a figure is unavailable rather than zero", async () => {
    replies["/finance-summary"] = () => ({
      figures: { ...figures, owed_to_drivers: null, owed_to_drivers_on_hold: "0" },
    });
    await open();
    const cash = within(screen.getByRole("region", { name: "Cash" }));
    expect(cash.getAllByText("Unavailable")).toHaveLength(1);
    replies["/finance-summary"] = () => new Error("down");
  });

  it("lists driver payouts work, problems first, then advertiser payments work, each row to its exact place", async () => {
    replies["/payout-lines"] = () =>
      page([
        {
          id: "l1",
          driver_name: "Bola Ade",
          amount: "8000.00",
          currency: "NGN",
          failed_at: day(1),
        },
      ]);
    replies["/payout-batches/eligible"] = () =>
      page([
        {
          driver_profile_id: "d1",
          kind: "to_pay",
          driver_name: "Emeka Nwankwo",
          amount: "10000.00",
          currency: "NGN",
          oldest_at: day(5),
          reason: "new_bank_account",
        },
      ]);
    replies["/money-queues"] = (query) =>
      query.queue === "to_invoice"
        ? page([
            {
              campaign_id: "c1",
              campaign_name: "Marula Kitchens",
              organization_name: "Marula Foods",
              since: day(2),
              amount: "2500000.00",
              currency: "NGN",
              kind: null,
            },
            {
              campaign_id: "c2",
              campaign_name: "Zenith Bank — Lekki",
              organization_name: "Zenith Bank",
              since: day(3),
              amount: "100000.00",
              currency: "NGN",
              kind: null,
            },
          ])
        : page([]);
    await open();
    const out = within(screen.getByRole("region", { name: /Driver payouts/ }));
    // A ledger: Name · What · Date · Amount, with no icons.
    expect(out.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Name",
      "What",
      "Date",
      "Amount",
    ]);
    const rows = out.getAllByRole("row").slice(1);
    const cells = (row: HTMLElement) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent);
    // Each row says its kind in words.
    expect(cells(rows[0]!)).toEqual([
      "Bola Ade",
      "Driver payment failed",
      `Returned ${shortDay(day(1))}`,
      "₦8,000.00",
    ]);
    expect(within(rows[0]!).getByRole("link", { name: "Bola Ade" })).toHaveAttribute(
      "href",
      "/admin/finance/payouts?tab=problems",
    );
    expect(cells(rows[1]!)).toEqual([
      "Emeka Nwankwo",
      "Driver payment to send · New bank account",
      `Since ${shortDay(day(5))}`,
      "₦10,000.00",
    ]);
    expect(within(rows[1]!).getByRole("link", { name: "Emeka Nwankwo" })).toHaveAttribute(
      "href",
      "/admin/finance/payouts?tab=to-pay&q=Emeka%20Nwankwo",
    );
    expect(out.queryByRole("img")).toBeNull();
    const inward = within(screen.getByRole("region", { name: /Advertiser payments/ }));
    expect(inward.getByRole("link", { name: /Marula Kitchens/ })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1?tab=money",
    );
    // The company shows unless the campaign's name already says it.
    expect(inward.getByText("Invoice to issue · Marula Foods")).toBeVisible();
    expect(inward.getByText("Invoice to issue")).toBeVisible();
  });

  it("says nothing waits, and when a kind can't be read", async () => {
    replies["/payout-lines"] = () => new Error("down");
    await open();
    const out = within(screen.getByRole("region", { name: /Driver payouts/ }));
    expect(out.getByText(/Couldn.t load Failed payments/)).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: /Advertiser payments/ })).getByText(
        "Nothing waiting.",
      ),
    ).toBeVisible();
  });

  it("offers the full list of a kind with more waiting than shown", async () => {
    replies["/campaigns"] = () =>
      page(
        Array.from({ length: 10 }, (_, index) => ({
          id: `c${index}`,
          name: `Campaign ${index}`,
          updated_at: day(index + 1),
          organization: { name: "Zenith" },
        })),
        14,
      );
    await open();
    const inward = within(screen.getByRole("region", { name: /Advertiser payments/ }));
    expect(screen.getByRole("heading", { name: "Advertiser payments 14 waiting" })).toBeVisible();
    // Funding work's full list is Advertiser payments' Funding tab.
    // The foot says what each number counts: rows shown of the heading's count, then each list's own.
    expect(
      inward.getByText((_, node) => node?.textContent === "Showing 10 of 14. Full lists:"),
    ).toBeVisible();
    expect(inward.getByRole("link", { name: "Paused by budget, all 14" })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=funding&show=budget-paused",
    );
  });

  it("dates a past automatic run's problem and names a driver's alert as a driver payment", async () => {
    const at = new Date("2026-12-04T09:00:00Z").toISOString();
    replies["/payouts/automatic/alerts"] = (query) =>
      query.department === "finance"
        ? page([
            { id: "a1", kind: "submission_blocked", created_at: at },
            {
              id: "a2",
              kind: "duplicate_payment",
              created_at: at,
              driver_name: "Kemi Balogun",
              amount: "500.00",
              currency: "NGN",
            },
          ])
        : page([]);
    await open();
    const out = within(screen.getByRole("region", { name: /Driver payouts/ }));
    expect(out.getByText("Payouts alert · couldn't be sent on Fri 4 Dec")).toBeVisible();
    expect(out.getByText("Driver payment · paid twice")).toBeVisible();
  });

  it("offers each cut kind's full list when the kinds together pass the rows shown", async () => {
    // 13 waiting across three kinds, each read in full: only 10 rows fit.
    const lines = (count: number, from: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `l${from + index}`,
        driver_name: `Ada ${from + index}`,
        driver_profile_id: `d${from + index}`,
        failed_at: day(from + index + 1),
        amount: "1000.00",
        currency: "NGN",
      }));
    replies["/payout-lines"] = () => page(lines(3, 0));
    replies["/payout-batches/eligible"] = () =>
      page(
        Array.from({ length: 8 }, (_, index) => ({
          driver_profile_id: `p${index}`,
          kind: "to_pay",
          driver_name: `Payee ${index}`,
          amount: "1000.00",
          currency: "NGN",
          oldest_at: day(index + 1),
          reason: null,
        })),
      );
    replies["/payouts/correction-orders"] = () =>
      page([
        { id: "k1", created_at: day(30), campaign_name: "Wuse" },
        { id: "k2", created_at: day(31), campaign_name: "Ikeja" },
      ]);
    await open();
    expect(screen.getByRole("heading", { name: "Driver payouts 13 waiting" })).toBeVisible();
    const out = within(screen.getByRole("region", { name: /Driver payouts/ }));
    expect(out.getAllByRole("row").slice(1)).toHaveLength(10);
    // Every kind with a row left out can be opened in full; the count is always reachable.
    const shown = (prefix: string) =>
      out
        .getAllByRole("row")
        .slice(1)
        .filter((item) => item.textContent?.includes(prefix)).length;
    const cut = out
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("/admin/finance?source="));
    const cutSources = cut.map((link) => link.getAttribute("href")!.split("=")[1]);
    expect(shown("Ada") + shown("Payee") + shown("Wuse") + shown("Ikeja")).toBe(10);
    for (const [source, prefix, total] of [
      ["failed_payments", "Ada", 3],
      ["to_pay", "Payee", 8],
    ] as const)
      expect(cutSources.includes(source)).toBe(shown(prefix) < total);
    expect(cutSources.includes("corrections")).toBe(shown("Wuse") + shown("Ikeja") < 2);
    expect(cut.length).toBeGreaterThan(0);
  });

  it("lists one kind in full with a way back", async () => {
    replies["/campaign-change-requests/pending"] = () =>
      page(
        [
          {
            id: "ch1",
            campaign_id: "c1",
            campaign_name: "Marula Kitchens",
            created_at: day(3),
            reviewed_at: day(2),
            requested_liability_amount: "50000.00",
          },
        ],
        1,
      );
    await open({ source: "changes_funding" });
    expect(screen.getByRole("heading", { name: "Changes waiting for funding" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/finance");
    const row = screen.getByRole("row", { name: /Marula Kitchens/ });
    expect(row).toHaveTextContent("₦50,000.00");
    expect(row).toHaveTextContent(`Approved ${shortDay(day(2))}`);
    expect(screen.queryByRole("region", { name: /Driver payouts/ })).toBeNull();
  });

  it("says when one kind can't be read", async () => {
    replies["/campaign-change-requests/pending"] = () => new Error("down");
    await open({ source: "changes_funding" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/finance?source=changes_funding",
    );
  });

  it("belongs to Finance", async () => {
    mocks.departments = ["operations"];
    await open();
    expect(screen.getByText(/belongs to Finance/)).toBeVisible();
  });
});
