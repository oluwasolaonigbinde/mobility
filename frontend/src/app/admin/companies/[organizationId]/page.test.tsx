import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  profile: vi.fn(),
  login: vi.fn<(form: FormData) => Promise<{ done: string }>>(async () => ({
    done: "Login suspended",
  })),
  caps: [] as string[],
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({
    me: { user: { id: "staff" } },
    departments: ["super_admin"],
    can: (cap: string) => mocks.caps.includes(cap),
  }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../../entity-reads", () => ({ readAdvertiserCompany: mocks.profile }));
vi.mock("../actions", () => ({
  companyStatusAction: vi.fn(),
  editCompanyAction: vi.fn(),
  loginStatusAction: mocks.login,
  sendInviteAction: vi.fn(),
}));

import { ApiError } from "@/lib/api/errors";
import { resolveServerTree } from "@/test/server-tree";
import CompanyPage, { generateMetadata } from "./page";

const id = "00000000-0000-4000-8000-000000000001";
const list = (items: unknown[], total = items.length) => ({ items, total, limit: 25, offset: 0 });
let record: Record<string, unknown> | Error;
let replies: Record<string, unknown>;
const profile = {
  name: "Marula Foods",
  industry: "Food",
  billing_contact_name: "Bola Ade",
  billing_email: "billing@marula.ng",
  billing_contact_phone: null,
  operational_contact_name: "Chi Eze",
  operational_contact_email: "ops@marula.ng",
  operational_contact_phone: "+2348030000001",
  address_line_1: "1 Marina",
  address_line_2: null,
  address_city: "Lagos",
  address_region: null,
  address_postal_code: null,
  address_country_code: "NG",
  profile_notes: "Pays on the 5th.",
};

beforeEach(() => {
  mocks.caps = ["advertisers.manage"];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  record = {
    id,
    name: "Marula Foods",
    status: "active",
    created_at: "2026-11-01T00:00:00Z",
    joined: "added_by_staff",
    login: {
      status: "active",
      company_status: "active",
      email: "a@marula.ng",
      invite_expires_at: null,
    },
    owing: [{ amount: "150000.00", currency: "NGN" }],
    campaigns: {},
    open_conversations: 0,
    queues: [],
  };
  replies = {};
  mocks.profile.mockReset();
  mocks.profile.mockResolvedValue({ data: profile });
  mocks.get.mockReset();
  mocks.get.mockImplementation((path: string) => {
    if (path.endsWith("{organization_id}"))
      return record instanceof Error ? Promise.reject(record) : Promise.resolve({ data: record });
    const found = Object.entries(replies).find(([end]) => path.endsWith(end));
    if (!found) return Promise.resolve({ data: list([]) });
    return found[1] instanceof Error
      ? Promise.reject(found[1])
      : Promise.resolve({ data: found[1] });
  });
});

async function open(query: Record<string, string> = {}) {
  render(
    <>
      {await resolveServerTree(
        await CompanyPage({
          params: Promise.resolve({ organizationId: id }),
          searchParams: Promise.resolve(query),
        }),
      )}
    </>,
  );
}
const queryOf = (end: string) =>
  mocks.get.mock.calls.find(([path]) => (path as string).endsWith(end))?.[1]?.params?.query;

describe("Company page", () => {
  it("shows who to contact, with the five tabs", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Marula Foods" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Companies" })).toHaveAttribute(
      "href",
      "/admin/companies",
    );
    const tabs = within(screen.getByRole("navigation", { name: "Company" }));
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Overview",
      "Campaigns",
      "Money",
      "Messages",
      "Activity",
    ]);
    const overview = within(screen.getByRole("region", { name: "Overview" }));
    // Active is the normal state: nothing beside the name.
    expect(screen.queryByText("Active", { selector: ".staff-chip" })).toBeNull();
    expect(overview.getByText("a@marula.ng")).toBeVisible();
    const fact = (label: string) =>
      overview.getByText(label, { selector: "dt" }).nextElementSibling as HTMLElement;
    // The contacts read as on the company's own profile; an email and a phone can be pressed.
    expect(fact("Billing contact")).toHaveTextContent("Bola Ade");
    expect(within(fact("Billing contact")).getByRole("link")).toHaveAttribute(
      "href",
      "mailto:billing@marula.ng",
    );
    expect(
      within(fact("Campaign contact"))
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["mailto:ops@marula.ng", "tel:+2348030000001"]);
    expect(fact("Address")).toHaveTextContent(/^1 Marina, Lagos, Nigeria$/);
    expect(overview.getByText("Pays on the 5th.")).toBeVisible();
    expect(overview.getByText("How they joined")).toBeVisible();
    expect(overview.getByText("Added by staff")).toBeVisible();
  });

  it("says a new company gave no contacts or address, and leaves out what is empty", async () => {
    mocks.profile.mockResolvedValue({ data: { name: "Marula Foods" } });
    await open();
    const overview = within(screen.getByRole("region", { name: "Overview" }));
    expect(overview.getAllByText("Not given")).toHaveLength(3);
    expect(overview.queryByText("Industry")).toBeNull();
    expect(overview.queryByText("Notes")).toBeNull();
    expect(overview.queryByText("—")).toBeNull();
  });

  it("says when a company registered itself online", async () => {
    (record as Record<string, unknown>).joined = "registered_online";
    await open();
    expect(screen.getByText("Registered online")).toBeVisible();
  });

  it("names the page after the company", async () => {
    expect(await generateMetadata({ params: Promise.resolve({ organizationId: id }) })).toEqual({
      title: "Marula Foods",
    });
    mocks.profile.mockRejectedValueOnce(new Error("down"));
    expect(await generateMetadata({ params: Promise.resolve({ organizationId: id }) })).toEqual({
      title: "Company",
    });
  });

  // `status` is the login's own state; the server sends `company_status` as the one word shown.
  const login = (status: string, email: string | null, until: string | null = null) => {
    (record as Record<string, unknown>).login = {
      status: status === "none" ? "none" : status,
      company_status: status,
      email,
      invite_expires_at: until,
    };
  };

  it("offers Send invite again, as a button, once the invite has expired", async () => {
    login("expired", "new@marula.ng");
    await open();
    expect(screen.getByText("Invite expired", { selector: ".staff-chip" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit details" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Send invite again" }));
    const dialog = within(screen.getByRole("dialog", { name: "Send invite again" }));
    expect(dialog.getByText("The login invite goes to this email.")).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Email" })).toHaveValue("new@marula.ng");
  });

  it("offers Send invite when none was sent, to the contact's email", async () => {
    login("none", null);
    await open();
    expect(screen.getByText("No invite sent", { selector: ".staff-chip" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));
    expect(
      within(screen.getByRole("dialog", { name: "Send invite" })).getByRole("textbox", {
        name: "Email",
      }),
    ).toHaveValue("ops@marula.ng");
  });

  it("offers no invite while the one sent can still be used, and says until when once", async () => {
    login("invited", "new@marula.ng", "2026-12-05T10:00:00Z");
    await open();
    expect(screen.getByText("Invite sent", { selector: ".staff-chip" })).toBeVisible();
    expect(screen.getAllByText(/Sat 5 Dec/)).toHaveLength(1);
    expect(screen.getByText("Valid until Sat 5 Dec")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Send invite/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("reads Suspended when the company is active but its login is suspended", async () => {
    login("suspended", "a@marula.ng");
    await open();
    expect(screen.getByText("Suspended", { selector: ".staff-chip" })).toBeVisible();
  });

  it("reads Disabled for a disabled company, whatever its login", async () => {
    (record as Record<string, unknown>).status = "disabled";
    login("disabled", "a@marula.ng");
    await open();
    expect(screen.getByText("Disabled", { selector: ".staff-chip" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Send invite/ })).toBeNull();
  });

  it("shows only the details before the login was ever used, unless there is history", async () => {
    login("invited", "new@marula.ng", "2026-12-05T10:00:00Z");
    (record as Record<string, unknown>).owing = [];
    (record as Record<string, unknown>).campaigns = { draft: 0, active: 0 };
    await open({ tab: "money" });
    expect(screen.queryByRole("navigation", { name: "Company" })).toBeNull();
    expect(screen.getByRole("region", { name: "Overview" })).toBeVisible();
    expect(mocks.get.mock.calls.some(([path]) => (path as string).endsWith("/invoices"))).toBe(
      false,
    );
  });

  it.each([
    ["a campaign", { campaigns: { draft: 1 } }],
    ["money owed", { owing: [{ amount: "5000.00", currency: "NGN" }] }],
    ["a conversation", { open_conversations: 1 }],
  ])("keeps every tab for a company without a login that has %s", async (_, over) => {
    login("expired", null);
    Object.assign(record as Record<string, unknown>, { owing: [], campaigns: {}, ...over });
    await open();
    expect(
      within(screen.getByRole("navigation", { name: "Company" })).getAllByRole("link"),
    ).toHaveLength(5);
  });

  it("lets Customer Service edit every detail", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    const dialog = within(screen.getByRole("dialog", { name: "Edit details" }));
    expect(dialog.getByRole("textbox", { name: "Company name" })).toHaveValue("Marula Foods");
    expect(dialog.getByRole("textbox", { name: "Campaign contact" })).toHaveValue("Chi Eze");
    expect(dialog.getByRole("textbox", { name: "Campaign contact email" })).toBeVisible();
    expect(dialog.queryByRole("textbox", { name: "Billing email" })).toBeNull();
  });

  it("picks the country from the list, and keeps a saved code that is no country's", async () => {
    mocks.caps = ["advertisers.billing_details"];
    mocks.profile.mockResolvedValue({ data: { ...profile, address_country_code: "zz" } });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit billing details" }));
    const country = screen.getByRole("combobox", { name: "Country" });
    expect(country).toHaveValue("ZZ");
    fireEvent.change(country, { target: { value: "GH" } });
    expect(country).toHaveDisplayValue("Ghana");
  });

  it("lets Finance edit only the billing details", async () => {
    mocks.caps = ["advertisers.billing_details"];
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit billing details" }));
    const dialog = within(screen.getByRole("dialog", { name: "Edit billing details" }));
    expect(dialog.getByRole("textbox", { name: "Billing email" })).toHaveValue("billing@marula.ng");
    expect(dialog.queryByRole("textbox", { name: "Company name" })).toBeNull();
  });

  it("lets Super Admin suspend the company and its login", async () => {
    mocks.caps = ["advertisers.manage", "advertisers.billing_details", "staff.manage"];
    replies["/members"] = list([
      { user: { id: "u-old", role: "advertiser", status: "disabled" } },
      { user: { id: "u1", role: "advertiser", status: "active" } },
    ]);
    await open();
    // The everyday button comes first.
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Edit details",
      "Suspend company",
      "Suspend login",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Suspend company" }));
    // Says exactly what suspension does: pages and notifications stop, logins don't.
    expect(
      within(screen.getByRole("dialog", { name: /^Suspend .*\?$/ })).getByText(
        "Its people can't use their Cardvert pages and its notifications stop, until you restore it. Their logins still work.",
      ),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Suspend login" }));
    const dialog = within(screen.getByRole("dialog", { name: "Suspend this login?" }));
    // Only that person stops signing in; the company's own status is left as it is.
    expect(
      dialog.getByText(
        "a@marula.ng can't sign in until you restore the login. The company stays as it is.",
      ),
    ).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: "Suspend" }));
    await waitFor(() => expect(mocks.login).toHaveBeenCalled());
    expect(Object.fromEntries(mocks.login.mock.calls[0]![0])).toMatchObject({
      organization_id: id,
      user_id: "u1",
      status: "suspended",
    });
  });

  it("offers Restore first on a suspended company, and no login actions without its login", async () => {
    mocks.caps = ["staff.manage"];
    record = {
      ...(record as Record<string, unknown>),
      status: "suspended",
      // The company's own state comes first in the one status word.
      login: {
        status: "active",
        company_status: "suspended",
        email: "a@marula.ng",
        invite_expires_at: null,
      },
    };
    replies["/members"] = new Error("down");
    await open();
    expect(screen.getByText("Suspended", { selector: ".staff-chip *, .staff-chip" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Restore company" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("offers the same buttons on every tab, so the tabs stay where they are", async () => {
    mocks.caps = ["advertisers.manage", "advertisers.billing_details", "staff.manage"];
    replies["/members"] = list([{ user: { id: "u1", role: "advertiser", status: "active" } }]);
    for (const tab of ["overview", "campaigns", "money", "messages", "activity"]) {
      await open({ tab });
      expect(
        screen.getAllByRole("button").map((button) => button.textContent),
        tab,
      ).toEqual(["Edit details", "Suspend company", "Suspend login"]);
      cleanup();
    }
  });

  it("offers nothing to a login without company rights", async () => {
    mocks.caps = [];
    await open();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("still names the login when the details can't be read", async () => {
    mocks.profile.mockRejectedValue(new Error("down"));
    await open();
    expect(screen.getByText("a@marula.ng")).toBeVisible();
    expect(screen.getByText("Couldn't load the company's details.")).toBeVisible();
    // Editing needs the details, so there is nothing to offer.
    expect(screen.queryByRole("button", { name: "Edit details" })).toBeNull();
  });

  it("is not found when the company doesn't exist, and says when it can't be read", async () => {
    record = new ApiError(404, { code: "ORGANIZATION_NOT_FOUND", message: "x" });
    await expect(open()).rejects.toThrow("NEXT_NOT_FOUND");
    record = new Error("down");
    await open();
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `/admin/companies/${id}`,
    );
  });

  it("lists the company's campaigns", async () => {
    replies["/campaigns"] = list([
      {
        id: "c1",
        name: "Lekki launch",
        status: "active",
        start_at: "2026-11-28T00:00:00Z",
        end_at: null,
      },
      { id: "c2", name: "Draft idea", status: "draft", start_at: null, end_at: null },
      {
        id: "c3",
        name: "Yaba run",
        status: "approved",
        start_at: "2026-11-28T00:00:00Z",
        end_at: "2026-12-05T00:00:00Z",
      },
    ]);
    await open({ tab: "campaigns" });
    expect(queryOf("/campaigns")).toEqual({ organization_id: id, limit: 25, offset: 0 });
    const row = screen.getByRole("row", { name: /Lekki launch/ });
    expect(within(row).getByRole("link")).toHaveAttribute("href", "/admin/campaigns/c1");
    expect(row).toHaveTextContent("From Sat 28 Nov");
    expect(screen.getByRole("row", { name: /Draft idea/ })).toHaveTextContent("No dates yet");
    expect(screen.getByRole("row", { name: /Yaba run/ })).toHaveTextContent(
      "Sat 28 Nov – Sat 5 Dec",
    );
  });

  it.each([
    ["campaigns", "No campaigns."],
    ["money", "No invoices."],
    ["messages", "No messages."],
    ["activity", "No activity yet."],
  ])("says when %s has none", async (tab, words) => {
    await open({ tab });
    expect(screen.getByText(words)).toBeVisible();
  });

  it.each([["campaigns"], ["money"], ["messages"]])("says when %s can't be read", async (tab) => {
    replies[tab === "money" ? "/invoices" : tab === "messages" ? "/complaints" : "/campaigns"] =
      new Error("down");
    await open({ tab, offset: "25" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `/admin/companies/${id}?tab=${tab}&offset=25`,
    );
  });

  it("shows what the company owes and its invoices", async () => {
    replies["/invoices"] = list([
      {
        id: "i1",
        campaign_id: "c1",
        campaign_name: "Lekki launch",
        invoice_number: "INV-0001",
        organization_name: "Marula Foods",
        issued_at: "2026-11-28T00:00:00Z",
        gross_amount: "150000.00",
        paid_amount: "0.00",
        currency: "NGN",
        state: "issued",
      },
    ]);
    await open({ tab: "money" });
    expect(screen.getByText("₦150,000.00", { selector: "strong" })).toBeVisible();
    expect(screen.queryByText(/not yet paid/)).toBeNull();
    const row = screen.getByRole("row", { name: /INV-0001/ });
    expect(row).toHaveTextContent("Lekki launch");
    expect(screen.queryByRole("columnheader", { name: "Company" })).toBeNull();
  });

  it("gives each currency owed its own line", async () => {
    (record as Record<string, unknown>).owing = [
      { amount: "645000.00", currency: "NGN" },
      { amount: "1200.00", currency: "USD" },
    ];
    await open({ tab: "money" });
    expect(screen.getByText("₦645,000.00")).toBeVisible();
    expect(screen.getByText("US$1,200.00")).toBeVisible();
  });

  it("shows nothing owing as ₦0", async () => {
    (record as Record<string, unknown>).owing = [];
    await open({ tab: "money" });
    expect(screen.getByText("₦0.00")).toBeVisible();
  });

  it("links each conversation to the Inbox", async () => {
    replies["/complaints"] = list([
      {
        id: "m1",
        category: "campaign_cancellation",
        reference_label: "Lekki launch",
        last_message_at: "2026-12-24T09:00:00Z",
        status: "open",
        with_operations: true,
      },
      {
        id: "m2",
        category: "billing_or_invoice",
        reference_label: null,
        last_message_at: new Date().toISOString(),
        status: "resolved",
        with_operations: false,
      },
    ]);
    await open({ tab: "messages" });
    expect(queryOf("/complaints")).toEqual({ organization_id: id, limit: 25, offset: 0 });
    const first = screen.getByRole("row", { name: /Cancellation request/ });
    expect(within(first).getByRole("link")).toHaveAttribute(
      "href",
      "/admin/customer-service?open=m1",
    );
    expect(first).toHaveTextContent("Waiting on Operations");
    // The day, not a count of days.
    expect(first).toHaveTextContent("Thu 24 Dec");
    expect(screen.getByRole("columnheader", { name: "About" })).toBeVisible();
    expect(screen.getByRole("row", { name: /Billing/ })).toHaveTextContent("Closed");
  });

  it("leaves About out when no message on the page is about anything", async () => {
    replies["/complaints"] = list([
      {
        id: "m2",
        category: "account",
        reference_label: null,
        last_message_at: "2026-12-24T09:00:00Z",
        status: "open",
        with_operations: false,
      },
    ]);
    await open({ tab: "messages" });
    expect(screen.queryByRole("columnheader", { name: "About" })).toBeNull();
    // This list holds every status, so a phone row says it too.
    expect(screen.getByText("Open", { selector: ".staff-chip" }).closest(".max-sm\\:hidden")).toBe(
      null,
    );
  });

  it("names the campaign each activity row is about", async () => {
    replies["/activity"] = list([
      {
        id: "a1",
        action: "admin.campaign.paused",
        actor: { kind: "staff", name: "Ada" },
        occurred_at: "2026-11-28T10:00:00Z",
        campaign: { id: "c1", name: "Lekki launch" },
        details: {},
      },
    ]);
    await open({ tab: "activity" });
    expect(screen.getByText("Campaign paused")).toBeVisible();
    expect(screen.getByRole("link", { name: "Lekki launch" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1",
    );
  });
});
