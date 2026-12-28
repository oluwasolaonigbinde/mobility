import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  login: {
    status: "active",
    company_status: "active",
    email: "a@marula.ng",
    invite_expires_at: null,
  },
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
  it("lists every company in one table with its contact, status, running campaigns and what it owes", async () => {
    replies["/advertiser-organizations"] = () =>
      list([
        company({
          operational_contact_name: "Ngozi Ade",
          operational_contact_email: "ngozi@marula.ng",
        }),
        company({
          id: "o2",
          name: "Wren Hill Stationers",
          live_campaign_count: 0,
          login: {
            status: "expired",
            company_status: "expired",
            email: null,
            invite_expires_at: null,
          },
          outstanding: [],
        }),
        company({
          id: "o6",
          name: "Two Purses",
          outstanding: [
            { amount: "645000.00", currency: "NGN" },
            { amount: "1200.00", currency: "USD" },
          ],
        }),
        company({
          id: "o3",
          name: "Old Co",
          status: "suspended",
          login: {
            status: "active",
            company_status: "suspended",
            email: "x@old.ng",
            invite_expires_at: null,
          },
        }),
        company({
          id: "o5",
          name: "Fresh Bakes",
          login: {
            status: "invited",
            company_status: "invited",
            email: "f@bakes.ng",
            invite_expires_at: "2026-12-05T10:00:00Z",
          },
        }),
      ]);
    await open();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Companies",
    ]);
    // One directory: no tabs, no enquiries, no separate invite block.
    expect(screen.queryByRole("navigation", { name: /Companies/ })).toBeNull();
    expect(screen.queryByText(/Enquir/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Needs an invite" })).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search" })).toHaveAttribute(
      "placeholder",
      "Company or contact",
    );
    expect(queryOf("/advertiser-organizations")).toEqual({
      q: undefined,
      login: undefined,
      sort: undefined,
      limit: 25,
      offset: 0,
    });
    const directory = within(screen.getByRole("table", { name: "Companies" }));
    expect(directory.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Company",
      "Campaign contact",
      "Status",
      "Active campaigns",
      "Owing",
      "Action",
    ]);
    const first = directory.getByRole("row", { name: /Marula Foods/ });
    expect(within(first).getByRole("link", { name: "Marula Foods" })).toHaveAttribute(
      "href",
      "/admin/companies/o1",
    );
    expect(first).toHaveTextContent("Ngozi Ade");
    expect(first).toHaveTextContent("ngozi@marula.ng");
    expect(first).toHaveTextContent("Active");
    expect(first).toHaveTextContent("₦150,000.00");
    expect(first).toHaveTextContent("2 active campaigns");
    expect(within(first).queryByRole("button")).toBeNull();
    const wren = directory.getByRole("row", { name: /Wren Hill/ });
    expect(wren).toHaveTextContent("Invite expired");
    // Nothing owed is an amount, not a dash.
    expect(wren).toHaveTextContent("₦0.00");
    // A phone row leaves out both zeros.
    expect(within(wren).getByText("₦0.00")).toHaveClass("max-sm:hidden");
    expect(within(wren).getByText("active campaigns").parentElement).toHaveClass("max-sm:hidden");
    expect(within(wren).getByRole("button", { name: "Send invite again" })).toBeVisible();
    // One amount a line, never joined with a dot.
    const purses = directory.getByRole("row", { name: /Two Purses/ });
    expect(purses).toHaveTextContent("₦645,000.00 owingUS$1,200.00 owing");
    // The company's own state comes first.
    const old = directory.getByRole("row", { name: /Old Co/ });
    expect(old).toHaveTextContent("Suspended");
    expect(within(old).queryByRole("button")).toBeNull();
    // A valid invite says until when, and offers nothing to send.
    const fresh = directory.getByRole("row", { name: /Fresh Bakes/ });
    expect(fresh).toHaveTextContent("Invite sent");
    expect(fresh).toHaveTextContent("Valid until Sat 5 Dec");
    expect(within(fresh).queryByRole("button")).toBeNull();
  });

  it("filters by status, with Needs an invite first, and sorts", async () => {
    await open();
    const status = screen.getByRole("combobox", { name: "Status" });
    expect(
      within(status)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "All",
      "Needs an invite",
      "No invite sent",
      "Invite sent",
      "Invite expired",
      "Active",
      "Suspended",
      "Disabled",
    ]);
    const sort = screen.getByRole("combobox", { name: "Sort" });
    expect(
      within(sort)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Name, A to Z", "Newest first", "Most active campaigns"]);
    // A choice applies at once.
    const submit = vi.fn((event: Event) => event.preventDefault());
    screen.getByRole("search").addEventListener("submit", submit);
    fireEvent.change(status, { target: { value: "expired" } });
    expect(submit).toHaveBeenCalledOnce();
    cleanup();
    mocks.get.mockClear();
    await open({ login: "expired", sort: "active_campaigns", q: "Wren" });
    expect(queryOf("/advertiser-organizations")).toEqual({
      q: "Wren",
      login: "expired",
      sort: "active_campaigns",
      limit: 25,
      offset: 0,
    });
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/companies");
    cleanup();
    mocks.get.mockClear();
    // A value the address made up is dropped, never sent.
    await open({ login: "nobody", sort: "oldest" });
    expect(queryOf("/advertiser-organizations")).toMatchObject({
      login: undefined,
      sort: undefined,
    });
  });

  it("opens the menu's invite count as exactly those companies, each with its invite button (REQ-359 V)", async () => {
    replies["/advertiser-organizations"] = (query) =>
      query.login === "needs_invite"
        ? list(
            [
              company({
                id: "o2",
                name: "Wren Hill Stationers and Office Supplies of Lekki Phase One Limited",
                login: {
                  status: "expired",
                  company_status: "expired",
                  email: "old@wren.ng",
                  invite_expires_at: null,
                },
              }),
              company({
                id: "o4",
                name: "Zed Paints",
                login: {
                  status: "none",
                  company_status: "none",
                  email: null,
                  invite_expires_at: null,
                },
                operational_contact_email: "ops@zed.ng",
              }),
            ],
            27,
          )
        : list([company()]);
    await open({ login: "needs_invite" });
    expect(queryOf("/advertiser-organizations")).toEqual({
      q: undefined,
      login: "needs_invite",
      sort: undefined,
      limit: 25,
      offset: 0,
    });
    const directory = within(screen.getByRole("table", { name: "Companies" }));
    const wren = directory.getByRole("row", { name: /Wren Hill/ });
    expect(wren).toHaveTextContent("Invite expired");
    fireEvent.click(within(wren).getByRole("button", { name: "Send invite again" }));
    expect(
      within(screen.getByRole("dialog", { name: "Send invite again" })).getByRole("textbox", {
        name: "Email",
      }),
    ).toHaveValue("old@wren.ng");
    const zed = directory.getByRole("row", { name: /Zed Paints/ });
    expect(zed).toHaveTextContent("No invite sent");
    fireEvent.click(within(zed).getByRole("button", { name: "Send invite" }));
    expect(
      within(screen.getByRole("dialog", { name: "Send invite" })).getByRole("textbox", {
        name: "Email",
      }),
    ).toHaveValue("ops@zed.ng");
    // Beyond one page: the filter stays in the next page's address.
    const next = screen.getByRole("link", { name: /Next/ }).getAttribute("href")!;
    expect(next).toContain("login=needs_invite");
    expect(next).toContain("offset=25");
  });

  it("says when no company needs an invite or has the status chosen", async () => {
    await open({ login: "needs_invite" });
    expect(screen.getByText("No company needs an invite.")).toBeVisible();
    cleanup();
    await open({ login: "suspended" });
    expect(screen.getByText("No companies with this status.")).toBeVisible();
    cleanup();
    await open({ q: "Wren" });
    expect(screen.getByText('No match for "Wren".')).toBeVisible();
  });

  it("offers no invite button to a login that can't add companies", async () => {
    mocks.capabilities = [];
    replies["/advertiser-organizations"] = () =>
      list([
        company({
          login: { status: "none", company_status: "none", email: null, invite_expires_at: null },
        }),
      ]);
    await open();
    expect(screen.getByRole("row", { name: /Marula Foods/ })).toHaveTextContent("No invite sent");
    expect(screen.queryByRole("button", { name: /Send invite/ })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
  });

  it("adds a company from the header", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Add company" }));
    const dialog = within(screen.getByRole("dialog", { name: "Add company" }));
    expect(dialog.getByRole("textbox", { name: "Company name" })).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Login email" })).toBeVisible();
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
  expect(companiesHref({ login: "needs_invite" })).toBe("/admin/companies?login=needs_invite");
});
