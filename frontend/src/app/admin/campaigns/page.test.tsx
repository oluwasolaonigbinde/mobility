import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
const caps = vi.hoisted(() => ({ list: ["campaigns.review", "campaigns.operate"] }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({ can: (cap: string) => caps.list.includes(cap) }),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/counts", () => ({
  readSourceCounts: async () => ({ campaigns: 1, changes: 1 }),
}));

import { resolveServerTree } from "@/test/server-tree";
import CampaignsPage from "./page";

const campaign = {
  id: "c1",
  name: "Wuse Blitz",
  organization: { name: "PalmPay" },
  status: "active",
  start_at: "2026-09-01T00:00:00Z",
  end_at: "2026-10-01T00:00:00Z",
  created_at: "2026-08-20T00:00:00Z",
  job_counts: { offered: 0, accepted: 1, active: 4, running: 3 },
};
const page = async (query: Record<string, string> = {}) =>
  resolveServerTree(await CampaignsPage({ searchParams: Promise.resolve(query) }));

beforeEach(() => {
  caps.list = ["campaigns.review", "campaigns.operate"];
  get.mockReset().mockImplementation(async (path: string) => {
    if (path.endsWith("/campaigns")) return { data: { items: [campaign], total: 60 } };
    if (path.endsWith("/pending-review")) return { data: { items: [campaign], total: 1 } };
    if (path.endsWith("/campaign-change-requests/pending"))
      return {
        data: {
          items: [
            {
              id: "r1",
              campaign_id: "c2",
              campaign_name: "Ikeja Push",
              campaign_start_at: "2026-09-05T00:00:00Z",
              campaign_end_at: "2026-10-05T00:00:00Z",
              created_at: "2026-08-10T00:00:00Z",
            },
          ],
          total: 1,
        },
      };
    return { data: { items: [], total: 0 } };
  });
});

it("opens on Active, drawing how far each campaign has run", async () => {
  const day = 86_400_000;
  get.mockResolvedValue({
    data: {
      items: [
        {
          ...campaign,
          name: "PalmPay — Wuse",
          start_at: new Date(Date.now() - 30 * day).toISOString(),
          end_at: new Date(Date.now() + 60 * day).toISOString(),
        },
      ],
      total: 1,
    },
  });
  render(await page());
  expect(screen.getByRole("link", { name: "Active" })).toHaveAttribute("aria-current", "page");
  // The stage between approval and start has one name: Approved, as the status chip says.
  expect(screen.getByRole("link", { name: /^Approved/ })).toHaveAttribute(
    "href",
    "/admin/campaigns?tab=ready",
  );
  expect(get).toHaveBeenCalledWith("/api/v1/admin/campaigns", {
    params: { query: { status: "active", q: undefined, limit: 25, offset: 0 } },
  });
  const progress = screen.getByText("Day 31 of 91").parentElement!;
  expect(progress.querySelector("[style]")).toHaveStyle({ width: `${(31 / 91) * 100}%` });
  // The name already says whose campaign it is.
  expect(screen.queryByText("PalmPay")).toBeNull();
});

it("lists approvals and changes to decide, longest waiting first, with the count on the tab", async () => {
  render(await page({ tab: "decide" }));
  expect(screen.getByRole("link", { name: /To decide/ })).toHaveTextContent("2");
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(2);
  expect(within(rows[0]!).getByRole("link", { name: "Ikeja Push" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c2?tab=changes",
  );
  expect(rows[0]).toHaveTextContent("Change");
  // A change row shows its campaign's real dates.
  expect(rows[0]).toHaveTextContent("Sat 5 Sept – Mon 5 Oct");
  expect(within(rows[1]!).getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1",
  );
  expect(rows[1]).toHaveTextContent("Approval");
});

it("pages To decide past the API's largest page", async () => {
  const rows = Array.from({ length: 130 }, (_, index) => ({
    ...campaign,
    id: `c${index}`,
    name: `Campaign ${index}`,
    created_at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
  }));
  get.mockImplementation(async (path: string, options) => {
    const { limit, offset } = options.params.query;
    return path.endsWith("/pending-review")
      ? { data: { items: rows.slice(offset, offset + limit), total: rows.length } }
      : { data: { items: [], total: 0 } };
  });
  render(await page({ tab: "decide", offset: "100" }));
  expect(screen.getByRole("link", { name: "Campaign 100" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Campaign 124" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/campaigns?tab=decide&offset=125",
  );
});

it.each([
  ["ready", "approved"],
  ["active", "active"],
  ["paused", "paused"],
])("reads the %s tab by status and keeps the search in paging", async (tab, status) => {
  render(await page({ tab, q: " Wuse ", offset: "25" }));
  expect(get).toHaveBeenCalledWith("/api/v1/admin/campaigns", {
    params: { query: { status, q: "Wuse", limit: 25, offset: 25 } },
  });
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    `/admin/campaigns?${tab === "active" ? "" : `tab=${tab}&`}q=Wuse&offset=50`,
  );
  expect(screen.getByRole("columnheader", { name: "Cars on jobs" })).toBeVisible();
});

it("lists finished and cancelled campaigns under Ended, newest first, with their status", async () => {
  get.mockImplementation(async (path: string, options) => {
    const { status } = options.params.query;
    if (status === "finished")
      return {
        data: {
          items: [{ ...campaign, id: "f1", name: "Old Run", status: "finished" }],
          total: 1,
        },
      };
    if (status === "cancelled")
      return {
        data: {
          items: [
            {
              ...campaign,
              id: "x1",
              name: "Stopped Run",
              status: "cancelled",
              created_at: "2026-08-25T00:00:00Z",
            },
          ],
          total: 1,
        },
      };
    return { data: { items: [], total: 0 } };
  });
  render(await page({ tab: "ended", q: "Run" }));
  for (const status of ["finished", "cancelled"])
    expect(get).toHaveBeenCalledWith("/api/v1/admin/campaigns", {
      params: { query: { status, q: "Run", limit: 25, offset: 0 } },
    });
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("Stopped Run"),
    expect.stringContaining("Old Run"),
  ]);
  expect(within(rows[0]!).getByText("Cancelled")).toBeVisible();
  expect(within(rows[1]!).getByText("Finished")).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Cars on jobs" })).toBeNull();
});

it("leaves To decide out for a login that decides neither campaigns nor changes", async () => {
  caps.list = [];
  render(await page({ tab: "decide" }));
  expect(screen.queryByRole("link", { name: /To decide/ })).toBeNull();
  expect(screen.getByRole("link", { name: "Active" })).toHaveAttribute("aria-current", "page");
  expect(get).not.toHaveBeenCalledWith(
    "/api/v1/admin/campaign-change-requests/pending",
    expect.anything(),
  );
});

it("waits from the submitted time, not from when the draft was started", async () => {
  get.mockImplementation(async (path: string) =>
    path.endsWith("/pending-review")
      ? {
          data: {
            items: [
              { ...campaign, submitted_at: new Date(Date.now() - 3 * 86_400_000).toISOString() },
            ],
            total: 1,
          },
        }
      : { data: { items: [], total: 0 } },
  );
  render(await page({ tab: "decide" }));
  expect(screen.getByText("3 days")).toBeVisible();
});

it("shows cars on running jobs without wrapping the count, named on a phone row", async () => {
  render(await page({ tab: "active" }));
  // The running-job rule (4 jobs stored Active, 3 on a running campaign): the record's count.
  const cell = screen.getByRole("cell", { name: "3 cars on jobs" });
  expect(cell.querySelector("span")).toHaveClass("staff-num");
  expect(screen.getByRole("table")).toHaveAttribute("data-stack", "rows");
});

it("says a failed read is unavailable, never an empty list", async () => {
  get.mockRejectedValue(new Error("offline"));
  render(await page({ tab: "paused" }));
  expect(screen.queryByText("No campaigns here.")).toBeNull();
  expect(screen.getByText("Unavailable")).toBeVisible();
});

it("lists cancellation requests in To decide, opening the campaign with the request", async () => {
  const base = get.getMockImplementation()!;
  get.mockImplementation(async (path: string, options) =>
    path.endsWith("/admin/complaints")
      ? {
          data: {
            items: [
              {
                id: "m1",
                campaign_id: "c3",
                reference_label: "Lekki launch",
                party_name: "Lagoon Fitness",
                created_at: "2026-08-01T00:00:00Z",
              },
              {
                id: "m2",
                campaign_id: null,
                reference_label: null,
                party_name: "X",
                created_at: "2026-08-02T00:00:00Z",
              },
            ],
            total: 2,
          },
        }
      : base(path, options),
  );
  render(await page({ tab: "decide" }));
  expect(get).toHaveBeenCalledWith("/api/v1/admin/complaints", {
    params: { query: { queue: "with_operations", oldest_first: true, limit: 25, offset: 0 } },
  });
  const first = screen.getAllByRole("row")[1]!;
  expect(within(first).getByRole("link", { name: "Lekki launch" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c3?request=m1",
  );
  expect(first).toHaveTextContent("Lagoon Fitness");
  expect(first).toHaveTextContent("Cancellation");
});
