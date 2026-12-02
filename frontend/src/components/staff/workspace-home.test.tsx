import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ get: vi.fn(), departments: ["finance"] }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({
    user: { id: "u1", role: "admin" },
    staff: { departments: mocks.departments, capabilities: [] },
  }),
}));
vi.mock("@/app/admin/payouts/automatic/controls", () => ({
  ResolveAlertForm: ({ alertId }: { alertId: string }) => <p>Resolve form {alertId}</p>,
}));
import FinanceHome from "@/app/admin/finance/page";
import OperationsHome from "@/app/admin/operations/page";
import ComplianceHome from "@/app/admin/compliance/page";
import CustomerServiceHome from "@/app/admin/customer-service/page";
import type { WorkspaceId } from "@/lib/staff/workspaces";
import { WorkspaceHome } from "./workspace-home";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const quote = (id: string, hours: number) => ({
  id,
  campaign_id: `c-${id}`,
  campaign_name: `Campaign ${id}`,
  organization_name: "Marula Kitchens",
  requested_at: hoursAgo(hours),
});
const run = (id: string, hours: number) => ({
  id,
  created_at: hoursAgo(hours),
  status: "reserved",
  approval_mode: "manual",
  approved_at: null,
  outcomes: {},
});
const page = (id: WorkspaceId, query: Record<string, string> = {}) =>
  WorkspaceHome({ id, searchParams: Promise.resolve(query) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.departments = ["finance"];
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/badge-summary"))
      return {
        data: {
          source_counts: {
            quotes: 2,
            batches: 1,
            payment_alerts: 0,
            bank_checks: 1,
            budget_paused: 0,
          },
        },
      };
    if (path.endsWith("/quote-requests/open"))
      return { data: { items: [quote("q1", 60), quote("q2", 3)], total: 2 } };
    if (path.endsWith("/payout-batches/summaries"))
      return { data: { items: [run("r1", 30)], total: 1 } };
    if (path.endsWith("/driver-applications"))
      return {
        data: {
          items: [
            { id: "a1", driver_profile_id: "d1", full_name: "Ada", created_at: hoursAgo(10) },
          ],
          total: 1,
        },
      };
    return { data: { items: [], total: 0 } };
  });
});

it("merges the oldest work across the workspace's lists, oldest first", async () => {
  render(await page("finance"));
  expect(screen.getByRole("heading", { level: 1, name: "Finance" })).toBeVisible();
  const chips = within(screen.getByRole("navigation", { name: "Work lists" }));
  // All is the rail's Waiting count (the same server counts, summed) and every one is listed.
  expect(chips.getByRole("link", { name: /All/ })).toHaveTextContent("4");
  // Lists with nothing waiting are left out.
  expect(chips.queryByRole("link", { name: /Budget pauses/ })).toBeNull();
  expect(chips.queryByRole("link", { name: /Payment problems/ })).toBeNull();
  expect(chips.getByRole("link", { name: /Quotes to send/ })).toHaveAttribute(
    "href",
    "/admin/finance?source=quotes",
  );
  expect(chips.getByRole("link", { name: /Bank checks/ })).toHaveAttribute(
    "href",
    "/admin/finance?source=bank_checks",
  );
  expect(chips.getByRole("link", { name: /Bank checks/ })).toHaveTextContent("1");
  const rows = within(screen.getByRole("region", { name: "All waiting work" })).getAllByRole(
    "link",
  );
  expect(rows.map((row) => row.getAttribute("href"))).toEqual([
    "/admin/campaigns/c-q1#money",
    "/admin/money?tab=runs&batch=r1",
    "/admin/drivers/d1?application=a1#documents",
    "/admin/campaigns/c-q2#money",
  ]);
  expect(rows[0]).toHaveTextContent("Quote requested by Marula Kitchens");
  expect(rows[0]).not.toHaveTextContent("Quotes to send");
  expect(rows[0]).toHaveTextContent("2 days");
});

it("shows one list with paging when a source is chosen", async () => {
  render(await page("finance", { source: "quotes", offset: "25" }));
  const chips = within(screen.getByRole("navigation", { name: "Work lists" }));
  expect(chips.getByRole("link", { name: /Quotes to send/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const list = screen.getByRole("region", { name: "Quotes to send" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  expect(within(list).getAllByRole("listitem")[0]).not.toHaveTextContent("Quotes to send ·");
  const quoteReads = mocks.get.mock.calls.filter(([path]) => path.endsWith("/quote-requests/open"));
  expect(quoteReads.map(([, options]) => options.params.query.offset)).toEqual(
    expect.arrayContaining([0, 25]),
  );
});

it("names a failed list and never counts it as nothing", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/quote-requests/open")) throw new Error("offline");
    if (path.endsWith("/badge-summary")) throw new Error("offline");
    return { data: { items: [], total: 0 } };
  });
  render(await page("finance"));
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load Quotes to send");
  const all = within(screen.getByRole("navigation", { name: "Work lists" })).getByRole("link", {
    name: /All/,
  });
  expect(all).not.toHaveTextContent(/\d/);
  expect(screen.getByText("Nothing waiting.")).toBeVisible();
});

it("shows a failed chosen list as unavailable", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/quote-requests/open")) throw new Error("offline");
    return { data: { items: [], total: 0 } };
  });
  render(await page("finance", { source: "quotes" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Unavailable");
  expect(screen.queryByText("Nothing waiting.")).toBeNull();
});

it("lets Operations resolve an open tracking alert from its home", async () => {
  mocks.departments = ["operations"];
  mocks.get.mockImplementation(
    async (path: string, options?: { params?: { query?: { department?: string } } }) => {
      if (path.endsWith("/automatic/alerts") && options?.params?.query?.department === "operations")
        return {
          data: {
            items: [
              {
                id: "alert-1",
                created_at: hoursAgo(4),
                kind: "business_health",
                driver_name: null,
                detail: { check: "gps_telemetry_unavailable", count: 1 },
                batch_id: null,
              },
            ],
            total: 1,
          },
        };
      if (path.endsWith("/badge-summary"))
        return { data: { source_counts: { tracking_alerts: 1 } } };
      return { data: { items: [], total: 0 } };
    },
  );
  render(await page("operations"));
  const list = within(screen.getByRole("region", { name: "All waiting work" }));
  const row = list.getByText("GPS check is not working").closest("li")!;
  expect(within(row).queryByRole("link")).toBeNull();
  expect(within(row).getByText("Resolve")).toBeVisible();
  expect(within(row).getByText("Resolve form alert-1", { exact: true })).toBeInTheDocument();
});

it("tells staff from another department who the workspace belongs to", async () => {
  render(await page("operations"));
  expect(screen.getByRole("heading", { name: "This belongs to Operations" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Go to Finance/ })).toHaveAttribute(
    "href",
    "/admin/finance",
  );
  expect(mocks.get).not.toHaveBeenCalled();
});

it("gives every department its own home", async () => {
  const query = Promise.resolve({});
  for (const [Home, id] of [
    [OperationsHome, "operations"],
    [ComplianceHome, "compliance"],
    [FinanceHome, "finance"],
    [CustomerServiceHome, "customer_service"],
  ] as const) {
    const element = Home({ searchParams: query });
    expect(element.type).toBe(WorkspaceHome);
    expect(element.props).toEqual({ id, searchParams: query });
  }
  mocks.departments = ["super_admin"];
  render(await page("customer_service"));
  expect(screen.getByRole("heading", { level: 1, name: "Customer Service" })).toBeVisible();
});
