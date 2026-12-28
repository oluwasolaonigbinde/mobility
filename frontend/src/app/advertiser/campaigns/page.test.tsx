import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ get: vi.fn(), role: vi.fn() }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: mocks.role,
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "session" }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));

import CampaignsPage from "./page";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockResolvedValue({ data: { items: [], total: 0 } });
});

it("offers campaign creation to advertisers", async () => {
  mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
  render(await CampaignsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("link", { name: "New campaign" })).toBeInTheDocument();
  expect(screen.getByText("No campaigns yet.")).toBeInTheDocument();
  // With no campaign at all there is nothing to choose between.
  expect(screen.queryByRole("navigation", { name: "Campaign groups" })).toBeNull();
});

it("shows only three campaign groups and marks the selected tab", async () => {
  mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
  mocks.get.mockResolvedValue({
    data: { items: [{ id: "one", name: "One", status: "active", currency: "NGN" }], total: 1 },
  });
  render(await CampaignsPage({ searchParams: Promise.resolve({ group: "setup" }) }));
  expect(screen.getByText("No campaigns being set up.")).toBeInTheDocument();
  const filters = screen.getByRole("navigation", { name: "Campaign groups" });
  const current = filters.querySelectorAll('[aria-current="page"]');
  expect(current).toHaveLength(1);
  expect(current[0]).toHaveAttribute("href", "/advertiser/campaigns?group=setup");
  expect(filters.querySelectorAll("a")).toHaveLength(3);
  expect(
    filters.querySelector('a[href="/advertiser/campaigns?group=running"]'),
  ).not.toHaveAttribute("aria-current");
});
it.each([
  ["running", ["active", "paused"]],
  ["setup", ["draft", "pending_review", "approved", "rejected"]],
  ["finished", ["finished", "cancelled"]],
])("groups every campaign status under %s", async (group, expected) => {
  mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
  const statuses = [
    "active",
    "paused",
    "draft",
    "pending_review",
    "approved",
    "rejected",
    "finished",
    "cancelled",
  ];
  mocks.get.mockResolvedValue({
    data: {
      items: statuses.map((status) => ({
        id: status,
        name: `Campaign ${status}`,
        status,
        currency: "NGN",
        budget_amount: "100",
        start_at: null,
        end_at: null,
      })),
      total: statuses.length,
    },
  });
  render(await CampaignsPage({ searchParams: Promise.resolve({ group: group as string }) }));
  for (const status of statuses)
    expect(screen.queryByRole("link", { name: `Campaign ${status}` }) !== null).toBe(
      (expected as string[]).includes(status),
    );
});
it("never calls a paused campaign running: the tab says running or paused", async () => {
  mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
  mocks.get.mockResolvedValue({
    data: {
      items: ["active", "active", "paused"].map((status, i) => ({
        id: `c${i}`,
        name: `Campaign ${i}`,
        status,
        currency: "NGN",
        budget_amount: "100",
        start_at: null,
        end_at: null,
      })),
      total: 3,
    },
  });
  render(await CampaignsPage({ searchParams: Promise.resolve({}) }));
  const filters = screen.getByRole("navigation", { name: "Campaign groups" });
  expect(filters.querySelector('[aria-current="page"]')).toHaveTextContent("Running or paused3");
  expect(filters).toHaveTextContent("Being set up0");
  const pausedRow = screen.getByRole("link", { name: "Campaign 2" }).closest("tr")!;
  expect(pausedRow).toHaveTextContent("Paused");
  // Running is the normal state of this tab.
  expect(screen.getByRole("link", { name: "Campaign 1" }).closest("tr")).not.toHaveTextContent(
    "Running",
  );
});
it("opens the first group that has campaigns, and keeps a chosen empty one", async () => {
  mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
  mocks.get.mockResolvedValue({
    data: { items: [{ id: "one", name: "One", status: "draft", currency: "NGN" }], total: 1 },
  });
  const view = render(await CampaignsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("link", { name: "One" })).toHaveAttribute("data-row-link");
  view.unmount();
  render(await CampaignsPage({ searchParams: Promise.resolve({ group: "running" }) }));
  expect(screen.getByText("No campaigns running or paused.")).toBeInTheDocument();
});
it("shows the last page when the list has become shorter than the address", async () => {
  mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
  mocks.get.mockResolvedValue({
    data: {
      items: Array.from({ length: 21 }, (_, i) => ({
        id: `c${i}`,
        name: `Campaign ${i}`,
        status: "active",
        currency: "NGN",
      })),
      total: 21,
    },
  });
  render(await CampaignsPage({ searchParams: Promise.resolve({ offset: "400" }) }));
  expect(screen.getByRole("link", { name: "Campaign 20" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
    "href",
    "/advertiser/campaigns?group=running",
  );
});
it("reads the complete population before applying a group filter", async () => {
  mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
  mocks.get
    .mockResolvedValueOnce({
      data: { items: [{ id: "draft", name: "Draft", status: "draft" }], total: 2 },
    })
    .mockResolvedValueOnce({
      data: {
        items: [{ id: "running", name: "Running campaign", status: "active", currency: "NGN" }],
        total: 2,
      },
    });
  render(await CampaignsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("link", { name: "Running campaign" })).toBeInTheDocument();
  expect(mocks.get).toHaveBeenLastCalledWith("/api/v1/advertiser/campaigns", {
    params: { query: { limit: 100, offset: 1 } },
  });
});
it.each(["failed", "empty", "duplicate", "changed-total", "oversized"])(
  "does not show a partial list as complete: %s",
  async (failure) => {
    mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
    mocks.get.mockResolvedValueOnce({
      data: { items: [{ id: "one", status: "active", name: "First campaign" }], total: 2 },
    });
    if (failure === "failed")
      mocks.get.mockRejectedValueOnce(
        new ApiError(503, { code: "UNAVAILABLE", message: "offline" }),
      );
    else
      mocks.get.mockResolvedValueOnce({
        data: {
          items:
            failure === "empty"
              ? []
              : failure === "duplicate"
                ? [{ id: "one", status: "active" }]
                : failure === "oversized"
                  ? [{ id: "two" }, { id: "two" }]
                  : [{ id: "two", status: "active" }],
          total: failure === "changed-total" ? 3 : 2,
        },
      });
    render(await CampaignsPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(/^Your campaigns couldn't be loaded\./)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Campaigns" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "First campaign" })).toBeNull();
    expect(screen.queryByText("No campaigns yet")).toBeNull();
  },
);

it("shows each campaign's own remaining budget, never a total, and a dash when it is missing", async () => {
  mocks.role.mockResolvedValue({ advertiser_organization: { membership_role: "advertiser" } });
  const row = (id: string, extra: Record<string, unknown>) => ({
    id,
    name: `Campaign ${id}`,
    status: "active",
    currency: "NGN",
    budget_amount: "1000.00",
    start_at: null,
    end_at: null,
    ...extra,
  });
  mocks.get.mockResolvedValue({
    data: {
      items: [
        row("full", {}),
        row("daily", {
          budget_amount: null,
        }),
        row("missing", { budget_amount: "invalid" }),
        // D159: what is left is a dash, with the budget under it.
        row("paused", { status: "paused", pause_kind: "budget" }),
      ],
      total: 4,
    },
  });
  render(await CampaignsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("columnheader", { name: "Budget" })).toBeInTheDocument();
  const cell = (id: string) =>
    screen.getByRole("link", { name: `Campaign ${id}` }).closest("tr")!.lastElementChild!;
  expect(cell("full")).toHaveTextContent("₦1,000 leftof ₦1,000");
  expect(cell("daily")).toHaveTextContent(/^—$/);
  expect(cell("missing")).toHaveTextContent(/^—$/);
  expect(cell("paused")).toHaveTextContent(/^— leftof ₦1,000$/);
  expect(document.body).not.toHaveTextContent("₦1,025.00");
});
