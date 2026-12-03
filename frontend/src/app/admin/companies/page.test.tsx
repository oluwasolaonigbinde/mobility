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
vi.mock("./actions", () => ({
  addCompanyAction: vi.fn(),
  addFromEnquiryAction: vi.fn(),
  closeEnquiryAction: vi.fn(),
}));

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
const enquiry = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  company: "Lagoon Fitness",
  contact_name: "Ada Obi",
  email: "ada@lagoon.ng",
  phone: "+2348030000000",
  brief: "Ten cars around Lekki for a month.",
  created_at: new Date(Date.now() - 5 * 3_600_000).toISOString(),
  status: "new",
  organization_id: null,
  converted_at: null,
  closed_at: null,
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
    expect(screen.getByRole("heading", { level: 1, name: "Companies" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Enquiries/ })).toHaveTextContent("3");
    expect(queryOf("/advertiser-organizations")).toEqual({
      q: undefined,
      login: undefined,
      limit: 25,
      offset: 0,
    });
    const first = screen.getByRole("row", { name: /Marula Foods/ });
    expect(within(first).getByRole("link", { name: "Marula Foods" })).toHaveAttribute(
      "href",
      "/admin/companies/o1",
    );
    expect(first).toHaveTextContent("Active");
    expect(first).toHaveTextContent("₦150,000.00");
    expect(screen.getByRole("row", { name: /Wren Hill/ })).toHaveTextContent("Invite expired");
    // Nothing owed is an amount, not a dash.
    expect(screen.getByRole("row", { name: /Wren Hill/ })).toHaveTextContent("₦0.00");
    expect(screen.getByRole("row", { name: /Wren Hill/ })).not.toHaveTextContent("—");
    expect(screen.getByRole("row", { name: /Old Co/ })).toHaveTextContent("Company suspended");
  });

  it("adds a company from the header", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Add company" }));
    const dialog = within(screen.getByRole("dialog", { name: "Add company" }));
    expect(dialog.getByRole("textbox", { name: "Company name" })).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Login email" })).toBeVisible();
  });

  it("filters companies whose invite expired, and searches", async () => {
    await open({ login: "needs_invite", q: "Wren" });
    expect(queryOf("/advertiser-organizations")).toMatchObject({
      login: "needs_invite",
      q: "Wren",
    });
    expect(screen.getByText('No match for "Wren".')).toBeVisible();
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/companies");
  });

  it("says when there are none, and when they can't be read", async () => {
    await open({ login: "bogus" });
    expect(queryOf("/advertiser-organizations")).toMatchObject({ login: undefined });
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

describe("Enquiries", () => {
  it("lists new enquiries with Add company and Close enquiry", async () => {
    replies["/campaign-enquiries"] = () => list([enquiry()]);
    await open({ tab: "enquiries" });
    expect(queryOf("/campaign-enquiries")).toEqual({
      status: "new",
      q: undefined,
      limit: 25,
      offset: 0,
    });
    // Only the row's own Add company: none in the header here.
    expect(screen.getAllByRole("button", { name: "Add company" })).toHaveLength(1);
    const row = screen.getByRole("row", { name: /Lagoon Fitness/ });
    expect(row).toHaveTextContent("Ada Obi");
    expect(row).toHaveTextContent("5 hours");
    expect(row).toHaveTextContent("Ten cars around Lekki");
    fireEvent.click(within(row).getByRole("button", { name: "Add company" }));
    const dialog = within(screen.getByRole("dialog", { name: "Enquiry from Lagoon Fitness" }));
    expect(dialog.getByText("+2348030000000")).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Login email" })).toHaveValue("ada@lagoon.ng");
    fireEvent.click(within(row).getByRole("button", { name: "More actions for Lagoon Fitness" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close enquiry" }));
    expect(
      within(
        screen.getByRole("dialog", { name: "Close the enquiry from Lagoon Fitness?" }),
      ).getByRole("textbox", { name: "Reason" }),
    ).toBeVisible();
  });

  it("links added enquiries to their company, with no actions", async () => {
    replies["/campaign-enquiries"] = () =>
      list([
        enquiry({ status: "added", organization_id: "o9", created_at: "2026-11-28T09:00:00Z" }),
      ]);
    await open({ tab: "enquiries", status: "added" });
    expect(queryOf("/campaign-enquiries")).toMatchObject({ status: "added" });
    const row = screen.getByRole("row", { name: /Lagoon Fitness/ });
    expect(within(row).getByRole("link", { name: "Lagoon Fitness" })).toHaveAttribute(
      "href",
      "/admin/companies/o9",
    );
    expect(row).toHaveTextContent("Sat 28 Nov");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("offers no actions to a login that can't add companies", async () => {
    mocks.capabilities = [];
    replies["/campaign-enquiries"] = () => list([enquiry()]);
    await open({ tab: "enquiries" });
    expect(screen.queryByRole("button", { name: "Add company" })).toBeNull();
  });

  it.each([
    [{}, "No new enquiries."],
    [{ status: "added" }, "No enquiries added yet."],
    [{ status: "closed" }, "No closed enquiries."],
    [{ q: "Zed" }, 'No match for "Zed".'],
  ])("says when %o has none", async (params, words) => {
    await open({ tab: "enquiries", ...params });
    expect(screen.getByText(words)).toBeVisible();
  });

  it("says when enquiries can't be read", async () => {
    replies["/campaign-enquiries"] = () => new Error("down");
    await open({ tab: "enquiries", status: "closed" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/companies?tab=enquiries&status=closed",
    );
  });

  it("keeps default values out of the address", () => {
    expect(companiesHref({ tab: "companies", status: "new", offset: "0" })).toBe(
      "/admin/companies",
    );
  });
});
