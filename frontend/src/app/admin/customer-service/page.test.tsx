import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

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
  usePathname: () => "/admin/customer-service",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./actions", () => ({
  replyAction: vi.fn(),
  setConversationStatusAction: vi.fn(),
  recordContactAction: vi.fn(),
}));
vi.mock("../companies/actions", () => ({
  addFromEnquiryAction: vi.fn(),
  closeEnquiryAction: vi.fn(),
}));

import { resolveServerTree } from "@/test/server-tree";
import InboxPage from "./page";
import { contactPurpose, inboxHref } from "./query";

type Reply = (query: Record<string, unknown>) => unknown;
let replies: Record<string, Reply>;
const list = (items: unknown[], total = items.length) => ({ items, total, limit: 25, offset: 0 });
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const summary = (over: Record<string, unknown> = {}) => ({
  id: A,
  party: "driver",
  party_name: "Ada Obi",
  category: "pay_or_payout",
  status: "open",
  with_operations: false,
  driver_profile_id: "d1",
  advertiser_organization_id: null,
  campaign_id: null,
  created_at: hoursAgo(30),
  last_message_at: hoursAgo(26),
  raised_by_name: "Ada Obi",
  raised_by_user_id: "u1",
  reference_id: null,
  reference_label: null,
  reference_type: null,
  resolved_at: null,
  revision: 1,
  ...over,
});
const detail = (over: Record<string, unknown> = {}) => ({
  ...summary(),
  messages: [
    {
      id: "m1",
      author_name: "Ada Obi",
      author_side: "complainant",
      author_user_id: "u1",
      body: "I wasn't paid for Saturday.",
      sent_at: "2026-12-01T09:00:00Z",
      status_after: "open",
    },
    {
      id: "m2",
      author_name: "Chiamaka Obi",
      author_side: "staff",
      author_user_id: "staff",
      body: "Looking into it.",
      sent_at: "2026-12-01T10:00:00Z",
      status_after: "answered",
    },
  ],
  ...over,
});

beforeEach(() => {
  mocks.departments = ["customer_service"];
  mocks.capabilities = ["complaints.handle", "driver_contact.manage"];
  mocks.counts = { complaints: 2, disputes: 1, contacts: 4 };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  replies = {
    "/drivers/{driver_profile_id}": () => ({
      id: "d1",
      stage: "on_a_job",
      phone: "+2348030000000",
      current_job: { campaign_id: "c9", campaign_name: "Marula Kitchens" },
    }),
  };
  mocks.get.mockReset();
  mocks.get.mockImplementation(
    (
      path: string,
      options?: { params?: { query?: Record<string, unknown>; path?: Record<string, string> } },
    ) => {
      const found = Object.entries(replies).find(([end]) => path.endsWith(end));
      if (!found) return Promise.resolve({ data: list([]) });
      const data = found[1]({ ...options?.params?.query, ...options?.params?.path });
      return data instanceof Error ? Promise.reject(data) : Promise.resolve({ data });
    },
  );
});

async function open(params: Record<string, string> = {}) {
  render(
    <>{await resolveServerTree(await InboxPage({ searchParams: Promise.resolve(params) }))}</>,
  );
}
const queryOf = (end: string) =>
  mocks.get.mock.calls.find(([path]) => (path as string).endsWith(end))?.[1]?.params?.query;

describe("Inbox · Complaints", () => {
  it("lists conversations needing a reply, oldest first, and opens the oldest at once", async () => {
    replies["/complaints"] = () =>
      list([
        summary(),
        summary({ id: B, party_name: "Bola Ade", category: "campaign_cancellation" }),
      ]);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Complaints/ })).toHaveTextContent("2");
    expect(screen.getByRole("link", { name: /Driver contact/ })).toHaveTextContent("4");
    expect(queryOf("/complaints")).toEqual({
      queue: "needs_reply",
      party: undefined,
      category: undefined,
      q: undefined,
      user_id: undefined,
      organization_id: undefined,
      oldest_first: true,
      limit: 25,
      offset: 0,
    });
    const rows = within(screen.getByRole("region", { name: "Conversations" })).getAllByRole("link");
    expect(rows[0]).toHaveAttribute("aria-current", "true");
    expect(rows[0]).toHaveAttribute("href", `/admin/customer-service?open=${A}`);
    expect(rows[0]).toHaveTextContent("Pay");
    expect(rows[0]).toHaveTextContent("1 day");
    expect(rows[1]).toHaveTextContent("Cancellation request");
    expect(
      screen.getByRole("heading", { name: "Ada Obi", level: 2 }).closest(".staff-inbox"),
    ).toHaveAttribute("data-open", "first");
  });

  it("opens a pay conversation's payment on the driver's Payments tab", async () => {
    replies["/complaints"] = () => list([summary()]);
    replies["/complaints/{complaint_id}"] = () =>
      detail({ reference_type: "payout", reference_id: "l1", reference_label: "Pay for 28 Nov" });
    await open({ open: A });
    expect(screen.getByRole("link", { name: "Pay for 28 Nov" })).toHaveAttribute(
      "href",
      "/admin/drivers/d1?tab=payments",
    );
  });

  it("shows the conversation with who wrote, a few facts and the thread", async () => {
    replies["/complaints"] = () => list([summary()]);
    replies["/complaints/{complaint_id}"] = () =>
      detail({ reference_type: "trip", reference_id: "t1", reference_label: "Trip on 28 Nov" });
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Ada Obi" }));
    expect(pane.getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
      "href",
      "/admin/drivers/d1",
    );
    expect(pane.getByText("Needs a reply")).toBeVisible();
    expect(pane.getByRole("link", { name: "Trip on 28 Nov" })).toHaveAttribute(
      "href",
      "/admin/drivers/d1?tab=trips",
    );
    expect(pane.getByText("On a job")).toBeVisible();
    // Masked as Driver contact masks it.
    expect(pane.getByText("+23*******0000")).toBeVisible();
    expect(pane.queryByText("+2348030000000")).toBeNull();
    expect(pane.getByRole("link", { name: "Marula Kitchens" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c9",
    );
    const messages = pane.getAllByRole("listitem");
    expect(messages[0]).toHaveAttribute("data-side", "complainant");
    expect(messages[0]).toHaveTextContent("Ada Obi · 1 Dec 2026, 10:00 WAT");
    expect(messages[1]).toHaveAttribute("data-side", "staff");
    expect(pane.getByRole("button", { name: "Send" })).toBeVisible();
    expect(pane.getByRole("button", { name: "Send and resolve" })).toBeVisible();
    expect(pane.getByRole("link", { name: /Inbox/ })).toHaveAttribute(
      "href",
      "/admin/customer-service",
    );
    expect(screen.getByRole("region", { name: "Ada Obi" }).closest(".staff-inbox")).toHaveAttribute(
      "data-open",
      "chosen",
    );
  });

  it("resolves without a reply from More, then opens the next one", async () => {
    replies["/complaints"] = () => list([summary(), summary({ id: B, party_name: "Bola Ade" })]);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Resolve" }));
    expect(screen.getByRole("dialog", { name: "Resolve without replying?" })).toBeVisible();
  });

  it("names a company's status, live campaigns and what it owes", async () => {
    replies["/complaints"] = () =>
      list([
        summary({
          party: "advertiser",
          party_name: "Marula Foods",
          driver_profile_id: null,
          advertiser_organization_id: "o1",
          category: "billing_or_invoice",
          reference_type: "campaign",
          reference_id: "c1",
          reference_label: "Marula Kitchens",
        }),
      ]);
    replies["/complaints/{complaint_id}"] = () =>
      detail({
        party: "advertiser",
        party_name: "Marula Foods",
        driver_profile_id: null,
        advertiser_organization_id: "o1",
        category: "billing_or_invoice",
        reference_type: "campaign",
        reference_id: "c1",
        reference_label: "Marula Kitchens",
      });
    replies["/advertiser-organizations/{organization_id}"] = () => ({
      login: {
        status: "invited",
        company_status: "invited",
        email: "a@marula.ng",
        invite_expires_at: "2026-12-05T10:00:00Z",
      },
      campaigns: { active: 2 },
      owing: [{ currency: "NGN", amount: "150000.00" }],
    });
    await open();
    const pane = within(screen.getByRole("region", { name: "Marula Foods" }));
    expect(pane.getByRole("link", { name: "Marula Foods" })).toHaveAttribute(
      "href",
      "/admin/companies/o1",
    );
    expect(pane.getByRole("link", { name: "Marula Kitchens" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1",
    );
    expect(pane.getByText("Billing")).toBeVisible();
    expect(pane.getByText("Status", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "Invite sent until Sat 5 Dec",
    );
    expect(pane.getByText("2")).toBeVisible();
    expect(pane.getByText("₦150,000.00")).toBeVisible();
  });

  it("marks a cancellation request With Operations: reply only, no resolve", async () => {
    const request = {
      id: C,
      party: "advertiser",
      party_name: "Lagoon Fitness",
      driver_profile_id: null,
      advertiser_organization_id: "o2",
      category: "campaign_cancellation",
      with_operations: true,
      campaign_id: "c2",
    };
    replies["/complaints"] = () => list([summary(request)]);
    replies["/complaints/{complaint_id}"] = () => detail(request);
    await open({ queue: "with_operations" });
    expect(queryOf("/complaints")).toMatchObject({ queue: "with_operations" });
    const row = within(screen.getByRole("region", { name: "Conversations" })).getByRole("link");
    expect(row).toHaveTextContent("With Operations");
    const pane = within(screen.getByRole("region", { name: "Lagoon Fitness" }));
    expect(pane.getByText("With Operations")).toBeVisible();
    expect(pane.getByText("Operations cancels this campaign.")).toBeVisible();
    expect(pane.queryByRole("link", { name: "Open campaign" })).toBeNull();
    expect(pane.getByRole("button", { name: "Send" })).toBeVisible();
    expect(pane.queryByRole("button", { name: "Send and resolve" })).toBeNull();
    expect(pane.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("offers Reopen on a resolved conversation, newest first", async () => {
    replies["/complaints"] = () => list([summary({ status: "resolved" })]);
    replies["/complaints/{complaint_id}"] = () => detail({ status: "resolved" });
    await open({ queue: "resolved" });
    expect(queryOf("/complaints")).toMatchObject({ queue: "resolved", oldest_first: false });
    expect(screen.getByText("Resolved", { selector: ".staff-chip" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Reopen" })).toBeVisible();
  });

  it("shows a login that can't handle complaints the thread but no reply box", async () => {
    mocks.capabilities = [];
    replies["/complaints"] = () => list([summary()]);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open();
    expect(screen.getByText("Looking into it.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("filters by status, sender, topic, name, person and company", async () => {
    await open({
      queue: "waiting",
      from: "advertiser",
      topic: "pay_or_payout",
      q: "Ada",
      user: A,
      company: B,
      offset: "25",
    });
    expect(queryOf("/complaints")).toEqual({
      queue: "waiting",
      party: "advertiser",
      category: "pay_or_payout",
      q: "Ada",
      user_id: A,
      organization_id: B,
      oldest_first: true,
      limit: 25,
      offset: 25,
    });
    expect(screen.getByText('No match for "Ada".')).toBeVisible();
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      "/admin/customer-service",
    );
  });

  it("ignores filters it doesn't know", async () => {
    await open({ queue: "everything", from: "nobody", topic: "x", user: "not-an-id" });
    expect(queryOf("/complaints")).toMatchObject({
      queue: "needs_reply",
      party: undefined,
      category: undefined,
      user_id: undefined,
    });
    expect(screen.getByText("No conversations need a reply.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull();
  });

  it.each([
    ["with_operations", "No cancellation requests with Operations."],
    ["waiting", "No conversations waiting on them."],
    ["resolved", "No resolved conversations."],
  ])("says when %s is empty", async (queue, words) => {
    await open({ queue });
    expect(screen.getByText(words)).toBeVisible();
  });

  it("says when the list can't be read", async () => {
    replies["/complaints"] = () => new Error("down");
    await open({ queue: "waiting" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/customer-service?queue=waiting",
    );
  });

  it("says a conversation no longer exists, or can't be read", async () => {
    replies["/complaints/{complaint_id}"] = () =>
      new ApiError(404, { code: "COMPLAINT_NOT_FOUND", message: "gone" });
    await open({ open: A });
    expect(screen.getByText("This conversation no longer exists.")).toBeVisible();
    replies["/complaints/{complaint_id}"] = () => new Error("down");
    await open({ open: B });
    expect(screen.getAllByRole("link", { name: /Try again/ }).at(-1)).toHaveAttribute(
      "href",
      `/admin/customer-service?open=${B}`,
    );
  });

  it("leaves out the facts when the person's record can't be read", async () => {
    replies["/complaints"] = () => list([summary()]);
    replies["/complaints/{complaint_id}"] = () => detail();
    replies["/drivers/{driver_profile_id}"] = () => new Error("down");
    await open();
    expect(screen.getByText("I wasn't paid for Saturday.")).toBeVisible();
    expect(screen.queryByText("Stage")).toBeNull();
  });

  it("belongs to Customer Service", async () => {
    mocks.departments = ["finance"];
    await open();
    expect(screen.getByText(/belongs to Customer Service/)).toBeVisible();
  });
});

describe("Inbox · Trip disputes", () => {
  const dispute = (over: Record<string, unknown> = {}) => ({
    id: "x1",
    fraud_flag_id: "f1",
    driver_name: "Ada Obi",
    driver_profile_id: "d1",
    created_at: hoursAgo(5),
    trip_started_at: "2026-11-28T09:00:00Z",
    campaign_name: "Marula Kitchens",
    flag_status: "open",
    flag_reason_label: "Route needs review",
    held_amount: "8000.00",
    message: "I drove the route.",
    replied_at: null,
    status: "open",
    ...over,
  });

  it("lists disputes waiting, each to its trip review", async () => {
    replies["/fraud-disputes"] = () => list([dispute()]);
    await open({ tab: "disputes" });
    expect(queryOf("/fraud-disputes")).toEqual({
      status: "open",
      oldest_first: true,
      limit: 25,
      offset: 0,
    });
    const row = screen.getByRole("row", { name: /Ada Obi/ });
    expect(within(row).getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
      "href",
      "/admin/compliance/trips/f1",
    );
    expect(row).toHaveTextContent("Sat 28 Nov · Marula Kitchens");
    expect(row).toHaveTextContent("For review");
    expect(row).toHaveTextContent("Route needs review");
    // A phone row has no column names, so each value carries its word.
    expect(row).toHaveTextContent("Held ₦8,000.00");
    expect(row).toHaveTextContent("Waiting 5 hours");
    expect(row.closest("table")).toHaveAttribute("data-stack", "rows");
  });

  it("lists replied disputes with their outcome and reply day", async () => {
    replies["/fraud-disputes"] = () =>
      list([
        dispute({
          flag_status: "dismissed",
          held_amount: null,
          replied_at: "2026-12-01T09:00:00Z",
        }),
        dispute({ id: "x2", flag_status: null, trip_started_at: null, campaign_name: null }),
        dispute({ id: "x3", flag_status: "confirmed" }),
      ]);
    await open({ tab: "disputes", status: "replied" });
    expect(queryOf("/fraud-disputes")).toMatchObject({ status: "replied", oldest_first: false });
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("Cleared");
    expect(rows[0]).toHaveTextContent("Tue 1 Dec");
    expect(rows[1]).toHaveTextContent("—");
    // The trip review's own words for the outcome.
    expect(rows[2]).toHaveTextContent("Problem confirmed");
  });

  it("says when none wait, and when they can't be read", async () => {
    await open({ tab: "disputes" });
    expect(screen.getByText("No disputes waiting.")).toBeVisible();
    replies["/fraud-disputes"] = () => new Error("down");
    await open({ tab: "disputes", status: "replied" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/customer-service?tab=disputes&status=replied",
    );
  });
});

describe("Inbox · Driver contact", () => {
  const task = (over: Record<string, unknown> = {}) => ({
    id: "k1",
    driver_profile_id: "d1",
    driver_name: "Ada Obi",
    purpose: "earnings_release",
    masked_phone: "+234 *** *** 0000",
    status: "open",
    created_at: hoursAgo(3),
    completed_at: null,
    completion_outcome: null,
    ...over,
  });

  it("lists drivers to call, oldest first, with Record outcome", async () => {
    replies["/manual-driver-contact-tasks"] = () => list([task()]);
    await open({ tab: "contact" });
    expect(queryOf("/manual-driver-contact-tasks")).toEqual({
      open_only: true,
      history: false,
      oldest_first: true,
      limit: 25,
      offset: 0,
    });
    const row = screen.getByRole("row", { name: /Ada Obi/ });
    expect(row).toHaveTextContent("Why: Pay released");
    expect(row).toHaveTextContent("+234 *** *** 0000");
    expect(row.closest("table")).toHaveAttribute("data-stack", "rows");
    expect(row).toHaveTextContent("3 hours");
    fireEvent.click(within(row).getByRole("button", { name: "Record outcome" }));
    const dialog = within(screen.getByRole("dialog", { name: "Contact Ada Obi" }));
    expect(dialog.getByRole("radio", { name: "No answer" })).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Note" })).toBeVisible();
  });

  it("shows every task with what happened, and no action to a login without the right", async () => {
    mocks.capabilities = [];
    replies["/manual-driver-contact-tasks"] = () =>
      list([
        task({
          status: "completed",
          completed_at: "2026-12-01T09:00:00Z",
          completion_outcome: "attempted",
        }),
        task({ id: "k2", purpose: "campaign_assignment_offer" }),
      ]);
    await open({ tab: "contact", status: "all" });
    expect(queryOf("/manual-driver-contact-tasks")).toEqual({
      history: false,
      limit: 25,
      offset: 0,
    });
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("No answer · Tue 1 Dec");
    expect(rows[1]).toHaveTextContent("Job offer");
    expect(rows[1]).toHaveTextContent("Open");
    expect(screen.queryByRole("button", { name: "Record outcome" })).toBeNull();
  });

  it("says when nobody needs a call, and when the list can't be read", async () => {
    await open({ tab: "contact" });
    expect(screen.getByText("No drivers to contact.")).toBeVisible();
    replies["/manual-driver-contact-tasks"] = () => new Error("down");
    await open({ tab: "contact" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/customer-service?tab=contact",
    );
  });
});

describe("Inbox · Enquiries", () => {
  const LONG = "Ten cars around Lekki for a month.\nStart in January.\n" + "x".repeat(400);
  const enquiry = (over: Record<string, unknown> = {}) => ({
    id: "e1",
    company: "Lagoon Fitness",
    contact_name: "Ada Obi",
    email: "ada@lagoon.ng",
    phone: "+2348030000000",
    brief: LONG,
    created_at: hoursAgo(5),
    status: "new",
    organization_id: null,
    converted_at: null,
    closed_at: null,
    ...over,
  });
  beforeEach(() => {
    mocks.capabilities = ["advertisers.manage"];
    mocks.counts = { complaints: 2, enquiries: 3 };
  });

  it("is the Inbox's fourth tab, with its waiting count", async () => {
    await open({ tab: "enquiries" });
    const tabs = within(screen.getByRole("navigation", { name: "Inbox" })).getAllByRole("link");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Complaints2",
      "Trip disputes",
      "Driver contact",
      "Enquiries3",
    ]);
    expect(tabs[3]).toHaveAttribute("href", "/admin/customer-service?tab=enquiries");
    expect(tabs[3]).toHaveAttribute("aria-current", "page");
  });

  it("shows each enquiry in full, with how to reach them, without acting", async () => {
    replies["/campaign-enquiries"] = () => list([enquiry()]);
    await open({ tab: "enquiries" });
    expect(queryOf("/campaign-enquiries")).toEqual({
      status: "new",
      q: undefined,
      limit: 25,
      offset: 0,
    });
    // The search box says everything it searches.
    expect(screen.getByRole("searchbox", { name: "Company, contact or email" })).toBeVisible();
    const row = screen.getByRole("row", { name: /Lagoon Fitness/ });
    expect(row).toHaveTextContent("Ada Obi");
    expect(row).toHaveTextContent("5 hours");
    // The whole message is there, line breaks kept, behind one tap.
    const details = row.querySelector("details")!;
    expect(details.querySelector(".staff-disclosure-text")!.textContent).toBe(LONG);
    expect(details).toHaveAttribute("data-feedback-private");
    expect(within(row).getByText("Read all")).toBeInTheDocument();
    fireEvent.click(within(row).getByText("Read all"));
    expect(details.open).toBe(true);
    expect(within(details).getByText("ada@lagoon.ng · +2348030000000")).toBeVisible();
  });

  it("has two named actions: Add as company and Close enquiry", async () => {
    replies["/campaign-enquiries"] = () => list([enquiry()]);
    await open({ tab: "enquiries" });
    const row = screen.getByRole("row", { name: /Lagoon Fitness/ });
    expect(within(row).queryByRole("button", { name: /More actions/ })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Add as company" }));
    const add = within(screen.getByRole("dialog", { name: "Add Lagoon Fitness as a company" }));
    expect(add.getByText(/in the same step, sends the login invite to this email/)).toBeVisible();
    expect(add.getByRole("textbox", { name: "Login email" })).toHaveValue("ada@lagoon.ng");
    fireEvent.click(within(row).getByRole("button", { name: "Close enquiry" }));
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
    expect(screen.queryByRole("button", { name: "Add as company" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close enquiry" })).toBeNull();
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

  it("says when enquiries can't be read, and pages and clears within the tab", async () => {
    replies["/campaign-enquiries"] = () => new Error("down");
    await open({ tab: "enquiries", status: "closed" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      "/admin/customer-service?tab=enquiries&status=closed",
    );
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      "/admin/customer-service?tab=enquiries",
    );
  });
});

describe("Inbox words", () => {
  it("names each contact purpose and leaves defaults out of the address", () => {
    expect(contactPurpose("campaign_assignment_offer")).toBe("Job offer");
    expect(contactPurpose("something_new")).toBe("Other");
    expect(inboxHref({ tab: "complaints", queue: "needs_reply" })).toBe("/admin/customer-service");
    expect(inboxHref({ tab: "disputes", offset: "0" })).toBe(
      "/admin/customer-service?tab=disputes",
    );
  });
});

describe("Inbox list", () => {
  it("draws every conversation alike: who wrote, its age, the topic and the message", async () => {
    replies["/complaints"] = () =>
      list([
        summary({ preview: "My Tuesday trip ended near Garki and I was not paid for it" }),
        summary({
          id: B,
          party: "advertiser",
          party_name: "Marula Kitchens",
          driver_profile_id: null,
          advertiser_organization_id: "o1",
          category: "billing_or_invoice",
          status: "answered",
          preview: "Could you send the invoice",
        }),
      ]);
    await open({ q: "Ma" });
    const search = screen.getByRole("searchbox", { name: "Search" });
    expect(search).toHaveAttribute("placeholder", "Driver or company name");
    expect(search).toHaveValue("Ma");
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      "/admin/customer-service",
    );
    const rows = within(screen.getByRole("region", { name: "Conversations" })).getAllByRole("link");
    expect(rows.map((row) => row.className)).toEqual([rows[0]!.className, rows[0]!.className]);
    expect(rows[0]).toHaveTextContent(/^Ada ObiDriverNeeds a reply.*1 dayPayMy Tuesday trip/);
    expect(rows[0]!.querySelector(".staff-inbox-preview")).toHaveTextContent(
      "My Tuesday trip ended near Garki and I was not paid for it",
    );
    expect(within(rows[0]!).getByText("Needs a reply")).toHaveClass("sr-only");
    expect(rows[1]).toHaveTextContent(/^Marula KitchensCompany.*BillingCould you send/);
    expect(within(rows[1]!).queryByText("Needs a reply")).toBeNull();
    // The open one says so; going back to the list is a plain link.
    expect(rows[0]).toHaveAttribute("aria-current", "true");
    expect(rows[1]).not.toHaveAttribute("aria-current");
  });

  it("shows each conversation's latest message, so two on one topic differ", async () => {
    replies["/complaints"] = () =>
      list([
        summary({ id: "k1", party_name: "Marula Kitchens", preview: "Invoice 19 is wrong" }),
        summary({ id: "k2", party_name: "Marula Kitchens", preview: "Please resend the receipt" }),
      ]);
    await open();
    const rows = within(screen.getByRole("region", { name: "Conversations" })).getAllByRole("link");
    expect(rows[0]).toHaveTextContent("Invoice 19 is wrong");
    expect(rows[1]).toHaveTextContent("Please resend the receipt");
  });

  it("keeps From and Topic behind Filters on a phone, open when one is set", async () => {
    await open();
    const toggle = screen.getByRole("button", { name: "Filters" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.getByRole("combobox", { name: "Status" }).closest(".staff-toolbar-more"),
    ).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "From" }).closest(".staff-toolbar-more"),
    ).not.toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    document.body.innerHTML = "";
    await open({ topic: "billing_or_invoice" });
    expect(screen.getByRole("button", { name: "Filters" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });
});

describe("Inbox · Complaints with sparse records", () => {
  const company = {
    party: "advertiser",
    party_name: "Marula Foods",
    driver_profile_id: null,
    advertiser_organization_id: "o1",
    category: "billing_or_invoice",
  };
  const dd = (pane: ReturnType<typeof within>, label: string) =>
    pane.getByText(label, { selector: "dt" }).nextElementSibling;

  it("shows a dash for a driver with no phone and None for no current job", async () => {
    replies["/complaints"] = () => list([summary()]);
    replies["/complaints/{complaint_id}"] = () => detail();
    replies["/drivers/{driver_profile_id}"] = () => ({
      id: "d1",
      stage: "on_a_job",
      phone: null,
      current_job: null,
    });
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Ada Obi" }));
    expect(dd(pane, "Phone")).toHaveTextContent("—");
    expect(dd(pane, "Current job")).toHaveTextContent("None");
  });

  it("shows no facts when the driver's or company's record comes back empty", async () => {
    replies["/complaints"] = () => list([summary()]);
    replies["/complaints/{complaint_id}"] = () => detail();
    replies["/drivers/{driver_profile_id}"] = () => null;
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Ada Obi" }));
    expect(pane.queryByText("Stage", { selector: "dt" })).toBeNull();
    expect(pane.getByText("I wasn't paid for Saturday.")).toBeVisible();

    document.body.innerHTML = "";
    replies["/complaints"] = () => list([summary(company)]);
    replies["/complaints/{complaint_id}"] = () => detail(company);
    replies["/advertiser-organizations/{organization_id}"] = () => null;
    await open({ open: A });
    const companyPane = within(screen.getByRole("region", { name: "Marula Foods" }));
    expect(companyPane.queryByText("Status", { selector: "dt" })).toBeNull();
  });

  it("says a company owes nothing, and links a campaign with no label as About", async () => {
    const about = { ...company, reference_type: "campaign", reference_id: "c1" };
    replies["/complaints"] = () => list([summary(about)]);
    replies["/complaints/{complaint_id}"] = () => detail(about);
    replies["/advertiser-organizations/{organization_id}"] = () => ({
      login: { status: "active", company_status: "active", email: "a@marula.ng" },
      campaigns: { active: 0 },
      owing: [],
    });
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Marula Foods" }));
    expect(dd(pane, "Owing")).toHaveTextContent("Nothing");
    expect(pane.getByRole("link", { name: "About" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1",
    );
  });

  it("names a writer with no record plainly, and its trip label without a link", async () => {
    const orphan = {
      ...company,
      advertiser_organization_id: null,
      reference_type: "trip",
      reference_id: "t1",
      reference_label: "Trip on 28 Nov",
    };
    replies["/complaints"] = () => list([summary(orphan)]);
    replies["/complaints/{complaint_id}"] = () => detail(orphan);
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Marula Foods" }));
    expect(pane.getByRole("heading", { name: "Marula Foods", level: 2 })).toBeVisible();
    expect(pane.queryByRole("link", { name: "Marula Foods" })).toBeNull();
    expect(pane.getByText("Trip on 28 Nov")).toBeVisible();
    expect(pane.queryByRole("link", { name: "Trip on 28 Nov" })).toBeNull();
    expect(pane.queryByText("Status", { selector: "dt" })).toBeNull();
  });

  it("pages a long conversation list", async () => {
    replies["/complaints"] = () => list([summary()], 30);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open();
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      "/admin/customer-service?offset=25",
    );
  });
});
