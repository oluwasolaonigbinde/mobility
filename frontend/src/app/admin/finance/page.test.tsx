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

async function open() {
  render(<>{await resolveServerTree(await FinanceDashboard())}</>);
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
    // The labels say it all: only money on hold adds a line.
    expect(cash.queryByText(/since|not yet paid\./)).toBeNull();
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

  it("lists each kind of waiting work once: problems, then driver pay, then advertiser money", async () => {
    replies["/payout-lines"] = (query) =>
      query.state === "failed"
        ? page([{ id: "l1", driver_name: "Bola Ade", fleet_name: null, failed_at: day(1) }], 2)
        : page([]);
    replies["/payout-batches/eligible"] = () =>
      page(
        [
          {
            driver_profile_id: "d1",
            kind: "to_pay",
            driver_name: "Emeka Nwankwo",
            fleet_name: null,
            amount: "10000.00",
            currency: "NGN",
            oldest_at: day(9),
            reason: "new_bank_account",
          },
        ],
        12,
      );
    replies["/money-queues"] = (query) =>
      query.queue === "refunds_due"
        ? page(
            [
              {
                campaign_id: "c1",
                campaign_name: "Marula Kitchens",
                organization_name: "Marula Foods",
                since: day(3),
                amount: "2500.00",
                currency: "NGN",
                kind: null,
              },
            ],
            1,
          )
        : page([]);
    replies["/admin/invoices"] = () =>
      page(
        [
          {
            id: "i1",
            campaign_id: "c3",
            campaign_name: "Eko",
            organization_name: "Eko Rides",
            issued_at: day(4),
            paid_amount: "107.50",
            currency: "NGN",
          },
        ],
        1,
      );
    replies["/quote-requests/open"] = () =>
      page(
        [
          {
            id: "q1",
            campaign_id: "c2",
            campaign_name: "Zenith",
            organization_name: "Zenith Bank",
            requested_at: day(5),
          },
        ],
        2,
      );
    await open();
    const waiting = within(screen.getByRole("region", { name: "Waiting for Finance" }));
    expect(waiting.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Kind",
      "Waiting",
      "Oldest",
    ]);
    const rows = waiting.getAllByRole("row").slice(1);
    const cells = (row: HTMLElement) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent);
    // On a phone, without column names, the day says it is the oldest.
    const oldest = (daysAgo: number) => `Oldest ${shortDay(day(daysAgo))}`;
    // Each row reads only the oldest item: the count is the list's total, the date its first row's.
    expect(rows.map(cells)).toEqual([
      ["Failed driver payments", "2", oldest(1)],
      ["Drivers to pay", "12", oldest(9)],
      ["Quotations to send", "2", oldest(5)],
      ["Paid designs not printed", "1", oldest(4)],
      ["Refunds due", "1", oldest(3)],
    ]);
    // Each kind opens the tab that lists exactly it.
    for (const [name, href] of [
      ["Failed driver payments", "/admin/finance/payouts?tab=problems"],
      ["Drivers to pay", "/admin/finance/payouts?tab=to-pay"],
      ["Quotations to send", "/admin/finance/payments?tab=quotations"],
      ["Paid designs not printed", "/admin/finance/payments?tab=invoices&state=design_not_printed"],
      ["Refunds due", "/admin/finance/payments?tab=refunds"],
    ])
      expect(waiting.getByRole("link", { name })).toHaveAttribute("href", href);
    // No mixed rows, no "N waiting" headings and no "See all" links.
    expect(screen.queryByText(/Bola Ade|Emeka Nwankwo/)).toBeNull();
    expect(screen.queryByText(/waiting$/)).toBeNull();
    expect(screen.queryByText(/Full lists|See all/)).toBeNull();
    for (const query of mocks.get.mock.calls
      .map(([path, options]) => [path, options?.params?.query])
      .filter(([path]) => !String(path).endsWith("/finance-summary")))
      expect(query[1]).toMatchObject({ limit: 1 });
  });

  it("says nothing waits", async () => {
    await open();
    const waiting = within(screen.getByRole("region", { name: "Waiting for Finance" }));
    expect(waiting.getByText("Nothing waiting.")).toBeVisible();
    expect(waiting.queryByRole("table")).toBeNull();
  });

  it("counts a kind it can't read from the menu's numbers, and names those it can't count", async () => {
    replies["/payout-lines"] = () => new Error("down");
    replies["/money-queues"] = () => new Error("down");
    mocks.counts = { failed_payments: 3 };
    await open();
    const waiting = within(screen.getByRole("region", { name: "Waiting for Finance" }));
    // Failed driver payments is counted below: only its oldest day is missing.
    expect(waiting.getByText(/^Couldn.t load/)).toHaveTextContent(
      "Couldn't load invoices to issue, funding to approve and refunds due.",
    );
    const row = waiting.getByRole("row", { name: /Failed driver payments/ });
    expect(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["Failed driver payments", "3", "Oldest Unavailable"]);
    expect(waiting.queryByText("Nothing waiting.")).toBeNull();
  });

  it("belongs to Finance", async () => {
    mocks.departments = ["operations"];
    await open();
    expect(screen.getByText(/belongs to Finance/)).toBeVisible();
  });
});
