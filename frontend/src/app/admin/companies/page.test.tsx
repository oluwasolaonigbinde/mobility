import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  departments: ["customer_service"] as string[],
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
  usePathname: () => "/admin/companies",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./actions", () => ({ addCompanyAction: vi.fn(), sendInviteAction: vi.fn() }));

import { resolveServerTree } from "@/test/server-tree";
import CompaniesPage from "./page";
import { companiesHref } from "./query";

type Reply = (query: Record<string, unknown>) => unknown;
let replies: Record<string, Reply>;
const list = (items: unknown[], total = items.length) => ({ items, total, limit: 25, offset: 0 });
const company = (over: Record<string, unknown> = {}) => ({
  id: "o1",
  name: "Marula Foods",
  status: "active",
  live_campaign_count: 2,
  login: { status: "active", email: "a@marula.ng", invite_expires_at: null },
  outstanding: [{ amount: "150000.00", currency: "NGN" }],
  ...over,
});
beforeEach(() => {
  mocks.departments = ["customer_service"];
  mocks.capabilities = ["advertisers.manage"];
  mocks.counts = { enquiries: 3, invites: 1 };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  replies = {};
  mocks.get.mockReset();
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
    <>{await resolveServerTree(await CompaniesPage({ searchParams: Promise.resolve(params) }))}</>,
  );
}
const queryOf = (end: string) =>
  mocks.get.mock.calls.find(([path]) => (path as string).endsWith(end))?.[1]?.params?.query;

describe("Companies", () => {
  it("lists companies with their login, live campaigns and what they owe", async () => {
    replies["/advertiser-organizations"] = () =>
      list([
        company(),
        company({
          id: "o2",
          name: "Wren Hill Stationers",
          live_campaign_count: 0,
          login: { status: "expired", email: null, invite_expires_at: null },
          outstanding: [],
        }),
        company({ id: "o3", name: "Old Co", status: "suspended" }),
      ]);
    await open();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Companies",
    ]);
    // A plain directory: no tabs, no enquiries, no Login filter.
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByText(/Enquir/)).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search" })).toBeVisible();
    expect(queryOf("/advertiser-organizations")).toEqual({
      q: undefined,
      login: undefined,
      limit: 25,
      offset: 0,
    });
    const directory = within(screen.getByRole("table", { name: "Companies" }));
    const first = directory.getByRole("row", { name: /Marula Foods/ });
    expect(within(first).getByRole("link", { name: "Marula Foods" })).toHaveAttribute(
      "href",
      "/admin/companies/o1",
    );
    expect(first).toHaveTextContent("Active");
    expect(first).toHaveTextContent("₦150,000.00");
    expect(first).toHaveTextContent("2 active campaigns");
    const wren = directory.getByRole("row", { name: /Wren Hill/ });
    expect(wren).toHaveTextContent("Invite expired");
    // Nothing owed is an amount, not a dash.
    expect(wren).toHaveTextContent("₦0.00 owing");
    expect(wren).not.toHaveTextContent("—");
    expect(directory.getByRole("row", { name: /Old Co/ })).toHaveTextContent("Company suspended");
  });

  it("adds a company from the header", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Add company" }));
    const dialog = within(screen.getByRole("dialog", { name: "Add company" }));
    expect(dialog.getByRole("textbox", { name: "Company name" })).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Login email" })).toBeVisible();
  });

  it("shows those needing an invite first, each with its own invite button", async () => {
    replies["/advertiser-organizations"] = (query) =>
      query.login === "needs_invite"
        ? list(
            [
              company({
                id: "o2",
                name: "Wren Hill Stationers and Office Supplies of Lekki Phase One Limited",
                login: { status: "expired", email: "old@wren.ng", invite_expires_at: null },
              }),
              company({
                id: "o4",
                name: "Zed Paints",
                login: { status: "none", email: null, invite_expires_at: null },
                operational_contact_email: "ops@zed.ng",
              }),
            ],
            27,
          )
        : list([company()]);
    await open();
    expect(queryOf("/advertiser-organizations")).toBeDefined();
    const calls = mocks.get.mock.calls.map(([, options]) => options.params.query);
    expect(calls).toContainEqual({ q: undefined, login: "needs_invite", limit: 25, offset: 0 });
    const block = within(screen.getByRole("region", { name: "Needs an invite" }));
    const wren = block.getByRole("row", { name: /Wren Hill/ });
    expect(wren).toHaveTextContent("Invite expired");
    fireEvent.click(within(wren).getByRole("button", { name: "Send invite again" }));
    expect(
      within(screen.getByRole("dialog", { name: "Send invite again" })).getByRole("textbox", {
        name: "Email",
      }),
    ).toHaveValue("old@wren.ng");
    const zed = block.getByRole("row", { name: /Zed Paints/ });
    expect(zed).toHaveTextContent("No invite sent yet");
    fireEvent.click(within(zed).getByRole("button", { name: "Send invite" }));
    expect(
      within(screen.getByRole("dialog", { name: "Send invite" })).getByRole("textbox", {
        name: "Email",
      }),
    ).toHaveValue("ops@zed.ng");
    expect(block.getByText(/25 more companies need an invite/)).toBeVisible();
  });

  it("leaves the invite block out when none need one, and while searching or paging", async () => {
    replies["/advertiser-organizations"] = (query) =>
      query.login === "needs_invite" ? list([]) : list([company()]);
    await open();
    expect(screen.queryByRole("region", { name: "Needs an invite" })).toBeNull();
    mocks.get.mockClear();
    await open({ q: "Wren" });
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(queryOf("/advertiser-organizations")).toMatchObject({ q: "Wren", login: undefined });
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/companies");
    mocks.get.mockClear();
    await open({ offset: "25" });
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it("offers no invite button to a login that can't add companies", async () => {
    mocks.capabilities = [];
    replies["/advertiser-organizations"] = (query) =>
      query.login === "needs_invite"
        ? list([company({ login: { status: "none", email: null, invite_expires_at: null } })])
        : list([]);
    await open();
    expect(screen.getByRole("region", { name: "Needs an invite" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Send invite/ })).toBeNull();
  });

  it("says when there are none, and when they can't be read", async () => {
    await open();
    expect(screen.getByText("No companies.")).toBeVisible();
    replies["/advertiser-organizations"] = () => new Error("down");
    await open({ offset: "25" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/companies?offset=25",
    );
  });

  it("offers no Add company to a login that can't add one", async () => {
    mocks.capabilities = [];
    await open();
    expect(screen.queryByRole("button", { name: "Add company" })).toBeNull();
  });

  it("belongs to Customer Service", async () => {
    mocks.departments = ["operations"];
    await open();
    expect(screen.getByText(/belongs to Customer Service/)).toBeVisible();
  });
});

it("keeps default values out of the address", () => {
  expect(companiesHref({ offset: "0" })).toBe("/admin/companies");
  expect(companiesHref({ q: "Wren", offset: "25" })).toBe("/admin/companies?q=Wren&offset=25");
});
