import { cleanup, render, screen, within } from "@testing-library/react";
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

import { shortDay } from "@/lib/staff/format";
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

it("opens on all campaigns in one table, drawing how far each running one has run", async () => {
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
        {
          ...campaign,
          id: "c9",
          name: "PalmPay — Draft",
          status: "draft",
          start_at: null,
          end_at: null,
        },
      ],
      total: 2,
    },
  });
  render(await page());
  const tabs = within(screen.getByRole("navigation", { name: "Campaigns" }));
  expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual([
    "Campaigns",
    expect.stringMatching(/^To decide/),
  ]);
  expect(tabs.getByRole("link", { name: "Campaigns" })).toHaveAttribute("aria-current", "page");
  expect(get).toHaveBeenCalledWith("/api/v1/admin/campaigns", {
    params: { query: { status: undefined, q: undefined, limit: 25, offset: 0 } },
  });
  expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
    "Campaign",
    "Dates",
    "Status",
    "Progress",
    "Cars on jobs",
  ]);
  const [running, draft] = screen.getAllByRole("row").slice(1);
  const progress = within(running!).getByText("Day 31 of 91").parentElement!;
  expect(progress.querySelector("[style]")).toHaveStyle({ width: `${(31 / 91) * 100}%` });
  expect(within(running!).getByText("Active")).toHaveClass("staff-chip");
  expect(within(draft!).getByText("Draft")).toHaveClass("staff-chip");
  // The name already says whose campaign it is.
  expect(screen.queryByText("PalmPay")).toBeNull();
});

it("offers every status in staff words, the same words as the chips", async () => {
  render(await page());
  expect(
    within(screen.getByRole("combobox", { name: "Status" }))
      .getAllByRole("option")
      .map((option) => [option.getAttribute("value"), option.textContent]),
  ).toEqual([
    ["", "All"],
    ["draft", "Draft"],
    ["pending_review", "In review"],
    ["approved", "Approved"],
    ["active", "Active"],
    ["paused", "Paused"],
    ["finished", "Ended"],
    ["cancelled", "Cancelled"],
    ["rejected", "Changes asked"],
    ["design_to_print", "New design to print"],
  ]);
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
  expect(rows[0]).toHaveTextContent("Change request");
  // A change row shows its campaign's real dates.
  expect(rows[0]).toHaveTextContent("Sat 5 Sept – Mon 5 Oct");
  expect(within(rows[1]!).getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1",
  );
  expect(rows[1]).toHaveTextContent("Campaign to approve");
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

it.each(["approved", "active", "paused", "finished", "cancelled", "pending_review"])(
  "reads the %s status and keeps it and the search in paging",
  async (status) => {
    render(await page({ status, q: " Wuse ", offset: "25" }));
    expect(get).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/campaigns", {
      params: { query: { status, q: "Wuse", limit: 25, offset: 25 } },
    });
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(status);
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      `/admin/campaigns?status=${status}&q=Wuse&offset=50`,
    );
  },
);

it("lists finished and cancelled campaigns apart, each with its own total", async () => {
  get.mockImplementation(async (_path: string, options) =>
    options.params.query.status === "cancelled"
      ? {
          data: {
            items: [{ ...campaign, id: "x1", name: "Stopped Run", status: "cancelled" }],
            total: 30,
          },
        }
      : { data: { items: [], total: 0 } },
  );
  render(await page({ status: "cancelled" }));
  expect(get).toHaveBeenCalledTimes(1);
  expect(within(screen.getAllByRole("row")[1]!).getByText("Cancelled")).toHaveClass("staff-chip");
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    "/admin/campaigns?status=cancelled&offset=25",
  );
});

it("ignores the old tab names and an unknown status", async () => {
  render(await page({ tab: "ended", status: "ended" }));
  expect(get).toHaveBeenCalledWith("/api/v1/admin/campaigns", {
    params: { query: { status: undefined, q: undefined, limit: 25, offset: 0 } },
  });
});

it("leaves To decide out for a login that decides neither campaigns nor changes", async () => {
  caps.list = [];
  render(await page({ tab: "decide" }));
  expect(screen.queryByRole("link", { name: /To decide/ })).toBeNull();
  // One tab alone would go nowhere.
  expect(screen.queryByRole("navigation", { name: "Campaigns" })).toBeNull();
  expect(screen.getByRole("heading", { level: 1, name: "Campaigns" })).toBeVisible();
  expect(get).not.toHaveBeenCalledWith(
    "/api/v1/admin/campaign-change-requests/pending",
    expect.anything(),
  );
});

it("dates a campaign from when it was submitted, not from when the draft was started", async () => {
  const submitted = new Date(Date.now() - 3 * 86_400_000).toISOString();
  get.mockImplementation(async (path: string) =>
    path.endsWith("/pending-review")
      ? {
          data: {
            items: [{ ...campaign, submitted_at: submitted }],
            total: 1,
          },
        }
      : { data: { items: [], total: 0 } },
  );
  render(await page({ tab: "decide" }));
  expect(screen.getAllByRole("row")[1]).toHaveTextContent(`Received ${shortDay(submitted)}`);
});

it("shows cars on running jobs without wrapping the count, named on a phone row", async () => {
  render(await page({ status: "active" }));
  // The running-job rule (4 jobs stored Active, 3 on a running campaign): the record's count.
  const cell = screen.getByRole("cell", { name: "3 cars on jobs" });
  expect(cell.querySelector("span")).toHaveClass("staff-num");
  expect(screen.getByRole("table")).toHaveAttribute("data-stack", "rows");
});

it("says a failed read is unavailable, never an empty list", async () => {
  get.mockRejectedValue(new Error("offline"));
  render(await page({ status: "paused" }));
  expect(screen.queryByText("No campaigns match.")).toBeNull();
  expect(screen.getByText("Couldn't load campaigns.")).toBeVisible();
});

it.each([
  ["paused", "No paused campaigns."],
  ["finished", "No ended campaigns."],
  ["pending_review", "No campaigns in review."],
  ["design_to_print", "No new designs to print."],
  ["", "No campaigns yet."],
])(
  "says what is missing when the %s list is empty, and when nothing matches a search",
  async (status, words) => {
    get.mockResolvedValue({ data: { items: [], total: 0 } });
    render(await page({ status }));
    expect(screen.getByText(words)).toBeVisible();
    cleanup();
    render(await page({ status, q: "Wuse" }));
    expect(screen.getByText("No campaigns match.")).toBeVisible();
  },
);

it.each(["", "active", "paused"])(
  "shows Progress and Cars on jobs on the %s list, a zero included",
  async (status) => {
    get.mockResolvedValue({
      data: {
        items: [{ ...campaign, job_counts: { ...campaign.job_counts, running: 0 } }],
        total: 1,
      },
    });
    render(await page({ status }));
    expect(screen.getByRole("columnheader", { name: "Progress" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "0 cars on jobs" })).toBeVisible();
  },
);

it.each([
  "draft",
  "pending_review",
  "approved",
  "finished",
  "cancelled",
  "rejected",
  "design_to_print",
])("leaves Progress and Cars on jobs out of the %s list, where no car runs", async (status) => {
  render(await page({ status }));
  expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "Campaign",
    "Dates",
    "Status",
  ]);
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
  expect(first).toHaveTextContent("Cancellation request");
  // It has no dates: a dash fills the table's column and a phone row leaves it out.
  expect(within(first).getByText("—")).toHaveClass("max-sm:hidden");
});

it("lists the campaigns with a new design to print, each opening its Artwork tab", async () => {
  render(await page({ status: "design_to_print" }));
  expect(get.mock.calls.find(([path]) => path.endsWith("/campaigns"))?.[1].params.query).toEqual({
    design_to_print: true,
    q: undefined,
    limit: 25,
    offset: 0,
  });
  const table = screen.getByRole("table", { name: "Campaigns with a new design to print" });
  expect(within(table).getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=artwork",
  );
});
