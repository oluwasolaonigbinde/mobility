import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  caps: ["overview.read"],
  departments: ["super_admin"],
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({
    user: { id: "u1", role: "admin" },
    staff: { departments: mocks.departments, capabilities: mocks.caps },
  }),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: mocks.redirect,
}));
import OverviewPage from "./page";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const summary = (overrides: Record<string, unknown> = {}) => ({
  currency: "NGN",
  figures: {
    active_campaigns: 14,
    cars_drove_today: 41,
    cars_on_jobs: 52,
    received_this_month: "18450000.00",
    paid_to_drivers_this_month: "6120000.50",
    owed_by_advertisers: "2300000",
    owed_to_drivers: "940000",
    owed_to_drivers_on_hold: "120000",
  },
  sources: [
    { id: "quotes", department: "finance", count: 2, oldest_at: hoursAgo(50) },
    { id: "to_pay", department: "finance", count: 1, oldest_at: hoursAgo(5) },
    { id: "applications", department: "compliance", count: 0, oldest_at: null },
    { id: "complaints", department: "customer_service", count: 3, oldest_at: hoursAgo(2) },
    { id: "system_alerts", department: "super_admin", count: 1, oldest_at: hoursAgo(1) },
  ],
  attention: [
    { kind: "suspicious_trips_past_review", count: 2, since: "2026-11-21T09:00:00Z" },
    { kind: "inactive_cars", count: 1, since: null },
    { kind: "failed_driver_payments", count: 0, since: null },
    { kind: "system_health_alerts", count: 1, since: null },
  ],
  pipelines: {
    campaigns: { in_review: 3, approved: 2, active: 14, paused: 1, ended: 40 },
    drivers: { applied: 9, approved: 30, available: 12, on_a_job: 52 },
  },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.caps = ["overview.read"];
  mocks.departments = ["super_admin"];
  mocks.get.mockResolvedValue({ data: summary() });
});

describe("Overview", () => {
  it("shows the six figures in plain terms, with notes only where they add something", async () => {
    render(await OverviewPage());
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/overview-summary");
    const band = screen.getByRole("region", { name: "This month and today" });
    const figure = (label: string) => within(band).getByText(label).parentElement!;
    expect(figure("Active campaigns")).toHaveTextContent("14");
    // One rule, a running job, for both: the first is a share of the second.
    expect(figure("Cars that drove today")).toHaveTextContent("41of 52 cars on running jobs");
    expect(figure("Received this month")).toHaveTextContent("₦18,450,000.00");
    expect(figure("Paid to drivers this month")).toHaveTextContent("₦6,120,000.50");
    expect(figure("Owed by advertisers")).toHaveTextContent("₦2,300,000.00");
    expect(figure("Earned, not yet paid")).toHaveTextContent("₦940,000.00₦120,000.00 on hold");
    expect(within(band).queryByText("Owed to drivers")).toBeNull();
    expect(document.body).not.toHaveTextContent(/profit/i);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("opens each figure's own list from the whole tile, and leaves the others plain (K1, K2)", async () => {
    render(await OverviewPage());
    const band = screen.getByRole("region", { name: "This month and today" });
    const tile = (label: string) => within(band).getByText(label).parentElement!;
    const opens = (label: string) => within(tile(label)).queryByRole("link")?.getAttribute("href");
    // Each opens the list that reads the same rule as the figure (server tests compare them).
    expect(opens("Active campaigns")).toBe("/admin/campaigns?status=active");
    expect(opens("Received this month")).toBe("/admin/finance/payments?tab=received&month=this");
    expect(opens("Paid to drivers this month")).toBe("/admin/finance/payouts?tab=paid&month=this");
    expect(opens("Owed by advertisers")).toBe(
      "/admin/finance/payments?tab=invoices&state=owing&currency=NGN",
    );
    // No list holds exactly these: plain, with no link look at all.
    expect(opens("Cars that drove today")).toBeUndefined();
    expect(opens("Earned, not yet paid")).toBeUndefined();
    for (const label of ["Active campaigns", "Owed by advertisers"])
      expect(tile(label)).toHaveAttribute("data-link");
    expect(tile("Earned, not yet paid")).not.toHaveAttribute("data-link");
  });

  it("opens nothing from an unreadable figure, and still opens a list at zero", async () => {
    const base = summary().figures;
    mocks.get.mockResolvedValue({
      data: summary({ figures: { ...base, active_campaigns: null, owed_by_advertisers: "0" } }),
    });
    render(await OverviewPage());
    const band = screen.getByRole("region", { name: "This month and today" });
    const tile = (label: string) => within(band).getByText(label).parentElement!;
    // Unreadable: Unavailable and no link. Zero: still opens its (empty) list.
    expect(tile("Active campaigns")).toHaveTextContent("Unavailable");
    expect(within(tile("Active campaigns")).queryByRole("link")).toBeNull();
    expect(within(tile("Owed by advertisers")).getByRole("link")).toHaveTextContent("₦0.00");
  });

  it("marks each unreadable figure Unavailable on its own, never zero", async () => {
    const base = summary().figures;
    for (const key of Object.keys(base)) {
      mocks.get.mockResolvedValue({ data: summary({ figures: { ...base, [key]: null } }) });
      const { unmount } = render(await OverviewPage());
      const band = screen.getByRole("region", { name: "This month and today" });
      const missing = within(band).queryAllByText("Unavailable");
      // The on-hold figure only feeds a note; the note disappears instead.
      if (key === "owed_to_drivers_on_hold") {
        expect(missing).toHaveLength(0);
        expect(within(band).queryByText(/on hold/)).toBeNull();
      } else if (key === "cars_on_jobs") {
        expect(missing).toHaveLength(0);
        expect(within(band).queryByText(/running jobs/)).toBeNull();
      } else expect(missing).toHaveLength(1);
      unmount();
    }
  });

  it("lists departments with their waiting work, linked to each list", async () => {
    render(await OverviewPage());
    const table = screen.getByRole("table", { name: "Waiting work by department" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(
      rows.map((row) => within(row).getAllByRole("cell")[0]!.querySelector("a")!.textContent),
    ).toEqual(["Operations", "Compliance", "Finance", "Customer Service"]);
    const finance = rows[2]!;
    expect(within(finance).getByRole("link", { name: "Finance" })).toHaveAttribute(
      "href",
      "/admin/finance",
    );
    expect(within(finance).getByRole("link", { name: "Quotations to send 2" })).toHaveAttribute(
      "href",
      "/admin/finance/payments?tab=quotations",
    );
    // No Waiting or Oldest column: the department's own counts are the row.
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Department"]);
    expect(finance).not.toHaveTextContent("2 days");
    expect(rows[0]).toHaveTextContent("Nothing waiting");
    expect(within(table).queryByText(/System health/)).toBeNull();
  });

  it("shows a department's waiting count as Unavailable when a count is bad", async () => {
    mocks.get.mockResolvedValue({
      data: summary({
        sources: [{ id: "quotes", department: "finance", count: -1, oldest_at: null }],
      }),
    });
    render(await OverviewPage());
    const finance = within(screen.getByRole("table")).getAllByRole("row")[3]!;
    expect(finance).toHaveTextContent("Waiting count unavailable");
  });

  it("names what needs attention, who owns it and since when", async () => {
    render(await OverviewPage());
    const list = within(screen.getByRole("region", { name: "Needs attention" }));
    // A count links only to its exact list: late trips open Reviews > Trips, Late.
    expect(list.getByRole("link", { name: /past the 7-day review/ })).toHaveAttribute(
      "href",
      "/admin/compliance?kind=trips&late=1",
    );
    // Cars is shared by two departments: the link names the one whose menu lists it.
    expect(list.getByRole("link", { name: /inactive for 7 days/ })).toHaveAttribute(
      "href",
      "/admin/cars?status=inactive_7_days&in=operations",
    );
    expect(list.getByText("Compliance · since Sat 21 Nov")).toBeVisible();
    expect(list.getByText("1 car inactive for 7 days")).toBeVisible();
    expect(list.getByText("Operations")).toBeVisible();
    // Named as the refusal page names the owner.
    expect(list.getByText("Super Admin")).toBeVisible();
    expect(list.queryByText(/failed payment/)).toBeNull();
  });

  it("says when nothing needs attention", async () => {
    mocks.get.mockResolvedValue({ data: summary({ attention: [] }) });
    render(await OverviewPage());
    expect(screen.getByText("Nothing needs attention.")).toBeVisible();
  });

  it("draws both pipelines with linked counts and unreadable ones marked", async () => {
    render(await OverviewPage());
    const campaigns = screen.getByRole("list", { name: "Campaigns by stage" });
    expect(within(campaigns).getByRole("link", { name: /14\s*Active/ })).toHaveAttribute(
      "href",
      "/admin/campaigns?status=active",
    );
    expect(within(campaigns).getByRole("link", { name: /2\s*Approved/ })).toHaveAttribute(
      "href",
      "/admin/campaigns?status=approved",
    );
    expect(within(campaigns).getByRole("link", { name: /1\s*Paused/ })).toHaveAttribute(
      "href",
      "/admin/campaigns?status=paused",
    );
    expect(
      within(campaigns)
        .getAllByRole("listitem")
        .map((stop) => stop.textContent),
    ).toEqual(["3In review", "2Approved", "14Active", "1Paused", "40Ended"]);
    expect(within(campaigns).queryByRole("link", { name: /Ended/ })).toBeNull();
    // In review opens Campaigns to decide on the Operations home: In review campaigns only.
    expect(within(campaigns).getByRole("link", { name: /3\s*In review/ })).toHaveAttribute(
      "href",
      "/admin/operations?source=campaigns",
    );
    const drivers = screen.getByRole("list", { name: "Drivers by stage" });
    expect(within(drivers).getByRole("link", { name: /9\s*Applied/ })).toHaveAttribute(
      "href",
      "/admin/drivers?status=applied",
    );
    expect(
      within(drivers)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/admin/drivers?status=applied",
      "/admin/drivers?status=approved",
      "/admin/drivers?status=available",
      "/admin/drivers?status=on_a_job",
    ]);

    mocks.get.mockResolvedValue({
      data: summary({ pipelines: { campaigns: null, drivers: null } }),
    });
    render(await OverviewPage());
    const unreadDrivers = within(screen.getAllByRole("list", { name: "Drivers by stage" })[1]!);
    expect(unreadDrivers.getAllByText("Unavailable")).toHaveLength(4);
    // A stop that cannot be read opens nothing and carries no arrow.
    const unreadCampaigns = within(screen.getAllByRole("list", { name: "Campaigns by stage" })[1]!);
    expect(unreadCampaigns.getAllByText("Unavailable")).toHaveLength(5);
    expect(unreadDrivers.queryAllByRole("link")).toHaveLength(0);
    expect(unreadCampaigns.queryAllByRole("link")).toHaveLength(0);
    expect(
      screen.getAllByRole("list", { name: "Drivers by stage" })[1]!.querySelector("svg"),
    ).toBeNull();
  });

  it("keeps a pipeline stop at zero a link", async () => {
    mocks.get.mockResolvedValue({
      data: summary({
        pipelines: {
          campaigns: { in_review: 0, approved: 0, active: 0, paused: 0, ended: 0 },
          drivers: { applied: 0, approved: 0, available: 0, on_a_job: 0 },
        },
      }),
    });
    render(await OverviewPage());
    const drivers = screen.getByRole("list", { name: "Drivers by stage" });
    expect(within(drivers).getByRole("link", { name: /0\s*Applied/ })).toHaveAttribute(
      "href",
      "/admin/drivers?status=applied",
    );
  });

  it("shows the whole summary as unavailable when it cannot be read", async () => {
    mocks.get.mockRejectedValue(new Error("offline"));
    render(await OverviewPage());
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Unavailable");
    expect(screen.queryByText("0")).toBeNull();
  });

  it("sends staff without the Overview to their first workspace", async () => {
    mocks.caps = [];
    mocks.departments = ["finance", "compliance"];
    await expect(OverviewPage()).rejects.toThrow("redirect:/admin/compliance");
    expect(mocks.get).not.toHaveBeenCalled();
  });
});
