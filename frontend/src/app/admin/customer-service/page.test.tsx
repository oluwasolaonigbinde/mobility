import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  reply: vi.fn(),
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
  replyAction: mocks.reply,
  setConversationStatusAction: vi.fn(),
  recordContactAction: vi.fn(),
}));
vi.mock("../companies/actions", () => ({
  addFromEnquiryAction: vi.fn(),
  closeEnquiryAction: vi.fn(),
}));

import { resolveServerTree } from "@/test/server-tree";
import InboxPage from "./page";
import { contactPurpose, inboxHref, inboxView } from "./query";
import { compareTimes, mergeOldestFirst, type InboxRow } from "./sources";

type Query = Record<string, unknown> & { limit?: number; offset?: number };
type Reply = (query: Query) => unknown;
let replies: Record<string, Reply>;
const list = (items: unknown[], total = items.length) => ({ items, total, limit: 25, offset: 0 });
/** A list the mock pages as the API would. */
const paged =
  (items: unknown[]): Reply =>
  ({ limit = 25, offset = 0 }) =>
    list(items.slice(offset, offset + limit), items.length);
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const INBOX = "/admin/customer-service";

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
  preview: null,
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
const dispute = (over: Record<string, unknown> = {}) => ({
  id: "x1",
  fraud_flag_id: "f1",
  driver_name: "Bola Ade",
  driver_profile_id: "d2",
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
const task = (over: Record<string, unknown> = {}) => ({
  id: "k1",
  driver_profile_id: "d3",
  driver_name: "Chidi Eze",
  purpose: "earnings_release",
  masked_phone: "+234 *** *** 0000",
  status: "open",
  created_at: hoursAgo(3),
  completed_at: null,
  completion_outcome: null,
  ...over,
});
const LONG = "Ten cars around Lekki for a month.\nStart in January.\n" + "x".repeat(400);
const enquiry = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  company: "Lagoon Fitness",
  contact_name: "Dayo Bello",
  email: "dayo@lagoon.ng",
  phone: "+2348030000000",
  brief: LONG,
  created_at: hoursAgo(50),
  status: "new",
  organization_id: null,
  converted_at: null,
  closed_at: null,
  ...over,
});

beforeEach(() => {
  mocks.departments = ["customer_service"];
  mocks.capabilities = ["complaints.handle", "driver_contact.manage", "advertisers.manage"];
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
  mocks.reply.mockReset();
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
  document.body.innerHTML = "";
  mocks.get.mockClear();
  render(
    <>{await resolveServerTree(await InboxPage({ searchParams: Promise.resolve(params) }))}</>,
  );
}
const queriesOf = (end: string) =>
  mocks.get.mock.calls
    .filter(([path]) => (path as string).endsWith(end))
    .map(([, options]) => options?.params?.query);
const queryOf = (end: string) => queriesOf(end)[0];
const bodyRows = () => screen.getAllByRole("row").slice(1);
const headers = () => screen.getAllByRole("columnheader").map((cell) => cell.textContent);
const firstCells = () => bodyRows().map((row) => within(row).getAllByRole("cell")[0]!.textContent);
const options = (name: string) =>
  within(screen.getByRole("combobox", { name }))
    .getAllByRole("option")
    .map((option) => option.textContent);

describe("Inbox · All", () => {
  it("merges everything waiting from the four sources, oldest first, in one table", async () => {
    replies["/complaints"] = () =>
      list([summary({ preview: "My Tuesday trip ended near Garki" })], 20);
    replies["/fraud-disputes"] = () => list([dispute()], 3);
    replies["/manual-driver-contact-tasks"] = () => list([task()], 3);
    replies["/campaign-enquiries"] = () => list([enquiry()], 3);
    await open();

    expect(screen.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Inbox" })).toBeNull();
    expect(queryOf("/complaints")).toEqual({
      queue: "needs_reply",
      q: undefined,
      oldest_first: true,
      limit: 25,
      offset: 0,
    });
    expect(queryOf("/fraud-disputes")).toEqual({
      status: "open",
      q: undefined,
      oldest_first: true,
      limit: 25,
      offset: 0,
    });
    expect(queryOf("/manual-driver-contact-tasks")).toEqual({
      open_only: true,
      history: false,
      q: undefined,
      oldest_first: true,
      limit: 25,
      offset: 0,
    });
    expect(queryOf("/campaign-enquiries")).toEqual({
      status: "new",
      q: undefined,
      oldest_first: true,
      limit: 25,
      offset: 0,
    });

    expect(options("Type")).toEqual([
      "All (7)",
      "Complaints (2)",
      "Trip disputes (1)",
      "Driver contact (4)",
      "Enquiries",
    ]);
    expect(screen.queryByRole("combobox", { name: "Status" })).toBeNull();
    expect(headers()).toEqual(["From", "Type", "Topic", "Status", "Waiting", "Action"]);
    // Oldest first: the enquiry (50 h), the complaint (26 h), the dispute (5 h), the call (3 h).
    expect(firstCells()).toEqual([
      "Lagoon FitnessDayo Bello",
      "Ada ObiDriver",
      "Bola AdeDriver",
      "Chidi EzeDriver",
    ]);
    const [enquiryRow, complaintRow, disputeRow, contactRow] = bodyRows() as HTMLElement[];

    expect(within(complaintRow!).getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
      "href",
      "/admin/drivers/d1",
    );
    expect(complaintRow).toHaveTextContent("Complaint");
    expect(complaintRow).toHaveTextContent("PayMy Tuesday trip ended near Garki");
    expect(complaintRow).toHaveTextContent("Needs a reply");
    // A phone row has no column names, so the time carries its word.
    expect(complaintRow).toHaveTextContent("Waiting 1 day");
    expect(within(complaintRow!).getByRole("link", { name: "Reply" })).toHaveAttribute(
      "href",
      `${INBOX}?open=${A}`,
    );

    expect(within(disputeRow!).getByRole("link", { name: "Bola Ade" })).toHaveAttribute(
      "href",
      "/admin/drivers/d2",
    );
    expect(disputeRow).toHaveTextContent("Trip dispute");
    expect(disputeRow).toHaveTextContent("Trip Sat 28 Nov · Marula Kitchens");
    expect(disputeRow).toHaveTextContent("₦8,000.00 held");
    expect(disputeRow).toHaveTextContent("WaitingFor review · Route needs review");
    expect(disputeRow).toHaveTextContent("Waiting 5 hours");
    expect(within(disputeRow!).getByRole("link", { name: "Review" })).toHaveAttribute(
      "href",
      "/admin/compliance/trips/f1",
    );

    expect(contactRow).toHaveTextContent("Driver contact");
    expect(contactRow).toHaveTextContent("Why: Pay released+234 *** *** 0000");
    expect(contactRow).toHaveTextContent("Open");
    expect(contactRow).toHaveTextContent("Waiting 3 hours");
    expect(within(contactRow!).getByRole("button", { name: "Record outcome" })).toBeVisible();

    expect(enquiryRow).toHaveTextContent("Enquiry");
    expect(within(enquiryRow!).getByText("Dayo Bello")).toHaveAttribute("data-feedback-private");
    const details = enquiryRow!.querySelector("details")!;
    expect(details).toHaveAttribute("data-feedback-private");
    expect(details.querySelector(".staff-disclosure-text")!.textContent).toBe(LONG);
    fireEvent.click(within(enquiryRow!).getByText("Read all"));
    expect(within(details).getByText("dayo@lagoon.ng · +2348030000000")).toBeVisible();
    expect(enquiryRow).toHaveTextContent("New");
    expect(enquiryRow).toHaveTextContent("Waiting 2 days");
    expect(within(enquiryRow!).getByRole("button", { name: "Add as company" })).toBeVisible();
    expect(within(enquiryRow!).getByRole("button", { name: "Close enquiry" })).toBeVisible();

    expect(bodyRows()[0]!.closest("table")).toHaveAttribute("data-stack", "rows");
    // Total = 20 + 3 + 3 + 3, so there is a second page.
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      `${INBOX}?offset=25`,
    );
  });

  it("keeps each source's order and settles equal times by source across a page boundary", async () => {
    const at = "2026-12-01T09:00:00.000000Z";
    const complaints = Array.from({ length: 13 }, (_, i) =>
      summary({ id: `c${i}`, party_name: `Complaint ${i}`, last_message_at: at }),
    );
    const disputes = Array.from({ length: 13 }, (_, i) =>
      dispute({ id: `x${i}`, driver_name: `Dispute ${i}`, created_at: at }),
    );
    replies["/complaints"] = paged(complaints);
    replies["/fraud-disputes"] = paged(disputes);
    await open();
    expect(firstCells()).toEqual([
      ...complaints.map((row) => `${row.party_name}Driver`),
      ...disputes.slice(0, 12).map((row) => `${row.driver_name}Driver`),
    ]);
    await open({ offset: "25" });
    expect(queryOf("/fraud-disputes")).toMatchObject({ limit: 50, offset: 0 });
    expect(firstCells()).toEqual(["Dispute 12Driver"]);
    expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute("href", INBOX);
  });

  it("orders by the full time, microseconds included", async () => {
    replies["/complaints"] = () =>
      list([summary({ last_message_at: "2026-12-01T09:00:00.123456Z" })]);
    replies["/fraud-disputes"] = () =>
      list([dispute({ created_at: "2026-12-01T09:00:00.123455+00:00" })]);
    await open();
    expect(firstCells()).toEqual(["Bola AdeDriver", "Ada ObiDriver"]);
  });

  it("reads a source in two API pages when the page needs more than 100 of its rows", async () => {
    const complaints = Array.from({ length: 130 }, (_, i) =>
      summary({ id: `c${i}`, party_name: `Person ${i}`, last_message_at: hoursAgo(500 - i) }),
    );
    replies["/complaints"] = paged(complaints);
    replies["/fraud-disputes"] = paged([dispute({ created_at: hoursAgo(1) })]);
    await open({ offset: "100" });
    expect(queriesOf("/complaints").map((query) => [query.limit, query.offset])).toEqual([
      [100, 0],
      [100, 100],
    ]);
    expect(firstCells()).toEqual(
      complaints.slice(100, 125).map((row) => `${row.party_name}Driver`),
    );
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      `${INBOX}?offset=125`,
    );
  });

  it("shows the could-not-load state, never part of the list, when one source fails", async () => {
    replies["/complaints"] = () => list([summary()]);
    replies["/fraud-disputes"] = () => new Error("down");
    await open({ offset: "25" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `${INBOX}?offset=25`,
    );
  });

  it("searches all four sources, and says when nothing matches or nothing waits", async () => {
    await open({ q: "Ada" });
    for (const end of [
      "/complaints",
      "/fraud-disputes",
      "/manual-driver-contact-tasks",
      "/campaign-enquiries",
    ])
      expect(queryOf(end)).toMatchObject({ q: "Ada" });
    expect(screen.getByRole("searchbox", { name: "Name, company or email" })).toHaveValue("Ada");
    expect(screen.getByText('No match for "Ada".')).toBeVisible();
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", INBOX);
    await open();
    expect(screen.getByText("Nothing waiting.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull();
  });

  it("belongs to Customer Service", async () => {
    mocks.departments = ["finance"];
    await open();
    expect(screen.getByText(/belongs to Customer Service/)).toBeVisible();
  });
});

describe("Inbox · merge", () => {
  const at = (iso: string, id: string): InboxRow =>
    ({ kind: "dispute", row: dispute({ id, created_at: iso }) }) as InboxRow;

  it("compares full times, microseconds and offsets included", () => {
    expect(compareTimes("2026-12-01T09:00:00.123455Z", "2026-12-01T09:00:00.123456Z")).toBe(-1);
    expect(compareTimes("2026-12-01T10:00:00+01:00", "2026-12-01T09:00:00Z")).toBe(0);
    expect(compareTimes("2026-12-01T09:00:01Z", "2026-12-01T09:00:00.999999Z")).toBe(1);
  });

  it("never reorders a source: it takes the earliest head each time", () => {
    const merged = mergeOldestFirst(
      [
        [at("2026-12-03T00:00:00Z", "a1"), at("2026-12-01T00:00:00Z", "a2")],
        [at("2026-12-02T00:00:00Z", "b1")],
      ],
      10,
    );
    expect(merged.map((item) => item.row.id)).toEqual(["b1", "a1", "a2"]);
  });
});

describe("Inbox · Types", () => {
  const ENDS = [
    "/complaints",
    "/fraud-disputes",
    "/manual-driver-contact-tasks",
    "/campaign-enquiries",
  ];

  it.each([
    [
      { type: "complaints" },
      "/complaints",
      {
        queue: "needs_reply",
        party: undefined,
        category: undefined,
        q: undefined,
        user_id: undefined,
        organization_id: undefined,
        oldest_first: true,
        limit: 25,
        offset: 0,
      },
    ],
    [
      {
        type: "complaints",
        queue: "resolved",
        from: "advertiser",
        topic: "billing_or_invoice",
        q: "Ma",
        offset: "25",
      },
      "/complaints",
      {
        queue: "resolved",
        party: "advertiser",
        category: "billing_or_invoice",
        q: "Ma",
        user_id: undefined,
        organization_id: undefined,
        oldest_first: false,
        limit: 25,
        offset: 25,
      },
    ],
    [
      { type: "disputes" },
      "/fraud-disputes",
      { status: "open", q: undefined, oldest_first: true, limit: 25, offset: 0 },
    ],
    [
      { type: "disputes", status: "replied", q: "Bola" },
      "/fraud-disputes",
      { status: "replied", q: "Bola", oldest_first: false, limit: 25, offset: 0 },
    ],
    [
      { type: "contact" },
      "/manual-driver-contact-tasks",
      {
        open_only: true,
        history: false,
        q: undefined,
        oldest_first: true,
        limit: 25,
        offset: 0,
      },
    ],
    [
      { type: "contact", status: "all", q: "Chidi" },
      "/manual-driver-contact-tasks",
      { history: false, q: "Chidi", limit: 25, offset: 0 },
    ],
    [
      { type: "enquiries" },
      "/campaign-enquiries",
      { status: "new", q: undefined, oldest_first: true, limit: 25, offset: 0 },
    ],
    [
      { type: "enquiries", status: "closed", offset: "50" },
      "/campaign-enquiries",
      { status: "closed", q: undefined, oldest_first: false, limit: 25, offset: 50 },
    ],
  ])("%o reads only its own list", async (params, end, query) => {
    await open(params);
    expect(queriesOf(end)).toEqual([query]);
    for (const other of ENDS.filter((item) => item !== end)) expect(queriesOf(other)).toEqual([]);
  });

  it.each([
    [{ type: "enquiries", status: "replied" }, "/campaign-enquiries", { status: "new" }],
    [{ type: "disputes", status: "all" }, "/fraud-disputes", { status: "open" }],
    [{ type: "contact", status: "closed" }, "/manual-driver-contact-tasks", { open_only: true }],
    [
      { type: "complaints", queue: "everything", from: "nobody", topic: "x", user: "not-an-id" },
      "/complaints",
      { queue: "needs_reply", party: undefined, category: undefined, user_id: undefined },
    ],
    [{ type: "nonsense", status: "replied" }, "/fraud-disputes", { status: "open" }],
  ])("%o falls back to the Type's default", async (params, end, query) => {
    await open(params);
    expect(queryOf(end)).toMatchObject(query);
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull();
  });

  it.each([
    ["complaints", ["Needs a reply", "With Operations", "Waiting on them", "Resolved"]],
    ["disputes", ["Waiting", "Replied"]],
    ["contact", ["Open", "All"]],
    ["enquiries", ["New", "Added", "Closed"]],
  ])("%s offers its own statuses", async (type, statuses) => {
    await open({ type });
    expect(screen.getByRole("combobox", { name: "Type" })).toHaveValue(type);
    expect(options("Status")).toEqual(statuses);
  });

  it("keeps From and Topic behind Filters on a phone, open when one is set", async () => {
    await open({ type: "complaints" });
    const toggle = screen.getByRole("button", { name: "Filters" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.getByRole("combobox", { name: "Status" }).closest(".staff-toolbar-more"),
    ).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "From" }).closest(".staff-toolbar-more"),
    ).not.toBeNull();
    await open({ type: "complaints", topic: "billing_or_invoice" });
    expect(screen.getByRole("button", { name: "Filters" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("says Updated, with dates, on lists of finished work", async () => {
    replies["/manual-driver-contact-tasks"] = () =>
      list([
        task({
          status: "completed",
          completed_at: "2026-12-01T09:00:00Z",
          completion_outcome: "attempted",
        }),
        task({
          id: "k2",
          purpose: "campaign_assignment_offer",
          created_at: "2026-11-28T09:00:00Z",
        }),
      ]);
    await open({ type: "contact", status: "all" });
    expect(headers()).toContain("Updated");
    expect(headers()).not.toContain("Waiting");
    const [done, waiting] = bodyRows();
    expect(done).toHaveTextContent("No answer");
    expect(done).toHaveTextContent("Updated Tue 1 Dec");
    expect(within(done!).queryByRole("button")).toBeNull();
    expect(waiting).toHaveTextContent("Why: Job offer");
    expect(waiting).toHaveTextContent("Open");
    expect(waiting).toHaveTextContent("Updated Sat 28 Nov");

    replies["/fraud-disputes"] = () =>
      list([
        dispute({
          status: "replied",
          flag_status: "dismissed",
          held_amount: null,
          replied_at: "2026-12-01T09:00:00Z",
        }),
        dispute({ id: "x2", flag_status: null, trip_started_at: null, campaign_name: null }),
      ]);
    await open({ type: "disputes", status: "replied" });
    const [replied, bare] = bodyRows();
    expect(replied).toHaveTextContent("RepliedCleared");
    expect(replied).toHaveTextContent("Updated Tue 1 Dec");
    expect(replied).not.toHaveTextContent("held");
    expect(bare).toHaveTextContent("Trip");

    replies["/complaints"] = () =>
      list([summary({ status: "resolved", resolved_at: "2026-11-30T09:00:00Z" })]);
    await open({ type: "complaints", queue: "resolved" });
    expect(bodyRows()[0]).toHaveTextContent("Resolved");
    expect(bodyRows()[0]).toHaveTextContent("Updated Mon 30 Nov");
    expect(within(bodyRows()[0]!).getByRole("link", { name: "Open" })).toBeVisible();
  });

  it.each([
    [{ type: "complaints" }, "No conversations need a reply."],
    [{ type: "complaints", queue: "with_operations" }, "No cancellation requests with Operations."],
    [{ type: "complaints", queue: "waiting" }, "No conversations waiting on them."],
    [{ type: "complaints", queue: "resolved" }, "No resolved conversations."],
    [{ type: "disputes" }, "No disputes waiting."],
    [{ type: "disputes", status: "replied" }, "No replied disputes."],
    [{ type: "contact" }, "No drivers to contact."],
    [{ type: "contact", status: "all" }, "No contact tasks."],
    [{ type: "enquiries" }, "No new enquiries."],
    [{ type: "enquiries", status: "added" }, "No enquiries added yet."],
    [{ type: "enquiries", status: "closed" }, "No closed enquiries."],
    [{ type: "enquiries", q: "Zed" }, 'No match for "Zed".'],
  ])("%o says when it has none", async (params, words) => {
    await open(params);
    expect(screen.getByText(words)).toBeVisible();
  });

  it("retries, pages and clears within the Type", async () => {
    replies["/campaign-enquiries"] = () => new Error("down");
    await open({ type: "enquiries", status: "closed" });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=enquiries&status=closed`,
    );
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      `${INBOX}?type=enquiries`,
    );
    replies["/fraud-disputes"] = () => list([dispute()], 30);
    await open({ type: "disputes", status: "replied" });
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=disputes&status=replied&offset=25`,
    );
  });
});

describe("Inbox · row actions", () => {
  it("offers Reply only on a conversation that needs one, to a login that can reply", async () => {
    replies["/complaints"] = () =>
      list([
        summary(),
        summary({ id: B, status: "answered", party_name: "Bola Ade" }),
        summary({
          id: C,
          party: "advertiser",
          party_name: "Lagoon Fitness",
          driver_profile_id: null,
          advertiser_organization_id: "o2",
          category: "campaign_cancellation",
          with_operations: true,
        }),
      ]);
    await open({ type: "complaints", queue: "waiting", q: "a", offset: "25" });
    const [first, second, third] = bodyRows();
    expect(within(first!).getByRole("link", { name: "Reply" })).toHaveAttribute(
      "href",
      `${INBOX}?type=complaints&queue=waiting&q=a&offset=25&open=${A}`,
    );
    expect(second).toHaveTextContent("Waiting on them");
    expect(within(second!).getByRole("link", { name: "Open" })).toBeVisible();
    expect(third).toHaveTextContent("Lagoon FitnessCompany");
    expect(within(third!).getByRole("link", { name: "Lagoon Fitness" })).toHaveAttribute(
      "href",
      "/admin/companies/o2",
    );
    expect(third).toHaveTextContent("Cancellation request");
    expect(third).toHaveTextContent("With Operations");
    expect(within(third!).getByRole("link", { name: "Open" })).toBeVisible();

    mocks.capabilities = [];
    await open({ type: "complaints" });
    expect(screen.queryByRole("link", { name: "Reply" })).toBeNull();
    expect(screen.getAllByRole("link", { name: "Open" })).toHaveLength(3);
  });

  it("records outcomes only on open tasks, and only with the right", async () => {
    replies["/manual-driver-contact-tasks"] = () =>
      list([task(), task({ id: "k2", status: "completed", completed_at: hoursAgo(1) })]);
    await open({ type: "contact", status: "all" });
    const [waiting, done] = bodyRows();
    fireEvent.click(within(waiting!).getByRole("button", { name: "Record outcome" }));
    const dialog = within(screen.getByRole("dialog", { name: "Contact Chidi Eze" }));
    expect(dialog.getByRole("radio", { name: "No answer" })).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Note" })).toBeVisible();
    expect(within(done!).queryByRole("button")).toBeNull();
    expect(headers().at(-1)).toBe("Action");

    mocks.capabilities = [];
    await open({ type: "contact", status: "all" });
    expect(screen.queryByRole("button", { name: "Record outcome" })).toBeNull();
    // No row has an action, so the column is left out.
    expect(headers()).toEqual(["From", "Type", "Topic", "Status", "Updated"]);
  });

  it("adds or closes only new enquiries, and only with the right", async () => {
    replies["/campaign-enquiries"] = () => list([enquiry()]);
    await open({ type: "enquiries" });
    const row = bodyRows()[0]!;
    expect(within(row).queryByRole("button", { name: /More actions/ })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Add as company" }));
    const add = within(screen.getByRole("dialog", { name: "Add Lagoon Fitness as a company" }));
    expect(add.getByText(/in the same step, sends the login invite to this email/)).toBeVisible();
    expect(add.getByRole("textbox", { name: "Login email" })).toHaveValue("dayo@lagoon.ng");
    fireEvent.click(within(row).getByRole("button", { name: "Close enquiry" }));
    expect(
      within(
        screen.getByRole("dialog", { name: "Close the enquiry from Lagoon Fitness?" }),
      ).getByRole("textbox", { name: "Reason" }),
    ).toBeVisible();

    replies["/campaign-enquiries"] = () =>
      list([
        enquiry({
          status: "added",
          organization_id: "o9",
          converted_at: "2026-11-28T09:00:00Z",
        }),
      ]);
    await open({ type: "enquiries", status: "added" });
    const added = bodyRows()[0]!;
    expect(within(added).getByRole("link", { name: "Lagoon Fitness" })).toHaveAttribute(
      "href",
      "/admin/companies/o9",
    );
    expect(added).toHaveTextContent("Added");
    expect(added).toHaveTextContent("Updated Sat 28 Nov");
    expect(within(added).queryByRole("button", { name: "Add as company" })).toBeNull();

    mocks.capabilities = [];
    replies["/campaign-enquiries"] = () => list([enquiry()]);
    await open({ type: "enquiries" });
    expect(screen.queryByRole("button", { name: "Add as company" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close enquiry" })).toBeNull();
  });
});

describe("Inbox · records and links", () => {
  it("lists one driver's or one company's conversations, whatever Type says", async () => {
    await open({ user: A, type: "disputes", status: "replied" });
    expect(queriesOf("/complaints")).toEqual([
      expect.objectContaining({ queue: "needs_reply", user_id: A, organization_id: undefined }),
    ]);
    expect(queriesOf("/fraud-disputes")).toEqual([]);
    expect(options("Type")).toEqual(["Complaints"]);
    expect(screen.getByText("No conversations need a reply.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      `${INBOX}?type=complaints`,
    );
    const form = screen.getByRole("search", { name: "Find in the Inbox" });
    expect(form.querySelector('input[type="hidden"][name="user"]')).toHaveValue(A);

    await open({ company: B });
    expect(queryOf("/complaints")).toMatchObject({ organization_id: B, user_id: undefined });
    expect(screen.getByRole("combobox", { name: "Type" })).toHaveValue("complaints");
  });

  it("reads the address rules", () => {
    expect(inboxView({ type: "disputes", user: A })).toMatchObject({ type: "complaints", user: A });
    expect(inboxView({ type: "contact", status: "replied" })).toMatchObject({ all: false });
    expect(inboxView({ tab: "disputes" } as never)).toEqual({
      type: "all",
      q: undefined,
      offset: 0,
    });
    expect(contactPurpose("campaign_assignment_offer")).toBe("Job offer");
    expect(contactPurpose("something_new")).toBe("Other");
    expect(inboxHref({ queue: "needs_reply", offset: "0" })).toBe(INBOX);
    expect(inboxHref({ type: "disputes", offset: "0" })).toBe(`${INBOX}?type=disputes`);
  });
});

describe("Inbox · conversation", () => {
  it("opens alone, whatever Type is chosen, with a way back to that table", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ type: "enquiries", status: "closed", open: A });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("search")).toBeNull();
    expect(queriesOf("/campaign-enquiries")).toEqual([]);
    const pane = within(screen.getByRole("region", { name: "Ada Obi" }));
    expect(pane.getByRole("link", { name: /Inbox/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=enquiries&status=closed`,
    );
  });

  it("goes back to the filtered page it was opened from", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ type: "complaints", queue: "waiting", q: "Ada", offset: "25", open: A });
    expect(screen.getByRole("link", { name: /Inbox/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=complaints&queue=waiting&q=Ada&offset=25`,
    );
  });

  it("shows who wrote, a few facts and the thread", async () => {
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
    expect(pane.getByRole("link", { name: /Inbox/ })).toHaveAttribute("href", INBOX);
  });

  it("opens a pay conversation's payment on the driver's Payments tab", async () => {
    replies["/complaints/{complaint_id}"] = () =>
      detail({ reference_type: "payout", reference_id: "l1", reference_label: "Pay for 28 Nov" });
    await open({ open: A });
    expect(screen.getByRole("link", { name: "Pay for 28 Nov" })).toHaveAttribute(
      "href",
      "/admin/drivers/d1?tab=payments",
    );
  });

  async function sendAndResolve() {
    mocks.reply.mockResolvedValue({ done: "Reply sent · resolved" });
    fireEvent.change(screen.getByRole("textbox", { name: "Reply" }), {
      target: { value: "Paid now." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send and resolve" }));
    await waitFor(() => expect(mocks.reply).toHaveBeenCalled());
    return (mocks.reply.mock.calls.at(-1)![0] as FormData).get("next");
  }

  it("Send and resolve goes to the next complaint of the list it came from", async () => {
    replies["/complaints"] = () => list([summary(), summary({ id: B, party_name: "Bola Ade" })]);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ type: "complaints", queue: "waiting", open: A });
    expect(queryOf("/complaints")).toMatchObject({ queue: "waiting", limit: 100, offset: 0 });
    expect(await sendAndResolve()).toBe(`${INBOX}?type=complaints&queue=waiting&open=${B}`);
  });

  it("from All, Send and resolve goes to the next complaint needing a reply", async () => {
    replies["/complaints"] = () => list([summary(), summary({ id: C, party_name: "Chidi Eze" })]);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ offset: "25", open: A });
    expect(queryOf("/complaints")).toEqual({
      queue: "needs_reply",
      q: undefined,
      oldest_first: true,
      limit: 100,
      offset: 0,
    });
    expect(await sendAndResolve()).toBe(`${INBOX}?offset=25&open=${C}`);
  });

  it("finds the next complaint beyond the first read of the list", async () => {
    // The open complaint is the last of the first 100; the one after it is in the next read.
    const before = Array.from({ length: 99 }, (_, index) =>
      summary({ id: `99999999-9999-4999-8999-${String(index).padStart(12, "0")}` }),
    );
    replies["/complaints"] = paged([...before, summary(), summary({ id: C })]);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ open: A });
    expect(queriesOf("/complaints").map((query) => query.offset)).toEqual([0, 100]);
    expect(await sendAndResolve()).toBe(`${INBOX}?open=${C}`);
  });

  it("never goes back to an earlier complaint after the last of the list", async () => {
    replies["/complaints"] = () => list([summary({ id: B }), summary()]);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ open: A });
    expect(await sendAndResolve()).toBe(INBOX);
  });

  it("goes back to the table when no complaint follows", async () => {
    replies["/complaints"] = () => list([summary()]);
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ type: "complaints", open: A });
    expect(await sendAndResolve()).toBe(`${INBOX}?type=complaints`);

    await open({ type: "disputes", status: "replied", open: A });
    expect(queriesOf("/complaints")).toEqual([]);
    expect(await sendAndResolve()).toBe(`${INBOX}?type=disputes&status=replied`);
  });

  it("resolves without a reply from More", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ open: A });
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Resolve" }));
    expect(screen.getByRole("dialog", { name: "Resolve without replying?" })).toBeVisible();
  });

  it("names a company's status, live campaigns and what it owes", async () => {
    const company = {
      party: "advertiser",
      party_name: "Marula Foods",
      driver_profile_id: null,
      advertiser_organization_id: "o1",
      category: "billing_or_invoice",
      reference_type: "campaign",
      reference_id: "c1",
      reference_label: "Marula Kitchens",
    };
    replies["/complaints/{complaint_id}"] = () => detail(company);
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
    await open({ open: A });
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
    replies["/complaints/{complaint_id}"] = () =>
      detail({
        id: C,
        party: "advertiser",
        party_name: "Lagoon Fitness",
        driver_profile_id: null,
        advertiser_organization_id: "o2",
        category: "campaign_cancellation",
        with_operations: true,
        campaign_id: "c2",
      });
    await open({ type: "complaints", queue: "with_operations", open: C });
    const pane = within(screen.getByRole("region", { name: "Lagoon Fitness" }));
    expect(pane.getByText("With Operations")).toBeVisible();
    expect(pane.getByText("Operations cancels this campaign.")).toBeVisible();
    expect(pane.queryByRole("link", { name: "Open campaign" })).toBeNull();
    expect(pane.getByRole("button", { name: "Send" })).toBeVisible();
    expect(pane.queryByRole("button", { name: "Send and resolve" })).toBeNull();
    expect(pane.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("offers Reopen on a resolved conversation", async () => {
    replies["/complaints/{complaint_id}"] = () => detail({ status: "resolved" });
    await open({ type: "complaints", queue: "resolved", open: A });
    expect(queryOf("/complaints")).toMatchObject({ queue: "resolved", oldest_first: false });
    expect(screen.getByText("Resolved", { selector: ".staff-chip" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Reopen" })).toBeVisible();
  });

  it("shows a login that can't handle complaints the thread but no reply box", async () => {
    mocks.capabilities = [];
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ open: A });
    expect(screen.getByText("Looking into it.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("says a conversation no longer exists, or can't be read", async () => {
    replies["/complaints/{complaint_id}"] = () =>
      new ApiError(404, { code: "COMPLAINT_NOT_FOUND", message: "gone" });
    await open({ open: A });
    expect(screen.getByText("This conversation no longer exists.")).toBeVisible();
    replies["/complaints/{complaint_id}"] = () => new Error("down");
    await open({ type: "complaints", open: B });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=complaints&open=${B}`,
    );
    expect(screen.getByRole("link", { name: /Inbox/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=complaints`,
    );
  });

  it("leaves out the facts when the person's record can't be read or is empty", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    replies["/drivers/{driver_profile_id}"] = () => new Error("down");
    await open({ open: A });
    expect(screen.getByText("I wasn't paid for Saturday.")).toBeVisible();
    expect(screen.queryByText("Stage")).toBeNull();

    const company = {
      party: "advertiser",
      party_name: "Marula Foods",
      driver_profile_id: null,
      advertiser_organization_id: "o1",
      category: "billing_or_invoice",
    };
    replies["/complaints/{complaint_id}"] = () => detail(company);
    replies["/advertiser-organizations/{organization_id}"] = () => null;
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Marula Foods" }));
    expect(pane.queryByText("Status", { selector: "dt" })).toBeNull();
  });

  it("shows a dash for a driver with no phone and None for no current job", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    replies["/drivers/{driver_profile_id}"] = () => ({
      id: "d1",
      stage: "on_a_job",
      phone: null,
      current_job: null,
    });
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Ada Obi" }));
    expect(pane.getByText("Phone", { selector: "dt" }).nextElementSibling).toHaveTextContent("—");
    expect(pane.getByText("Current job", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "None",
    );
  });

  it("names a writer with no record plainly, and links a campaign with no label as About", async () => {
    const orphan = {
      party: "advertiser",
      party_name: "Marula Foods",
      driver_profile_id: null,
      advertiser_organization_id: null,
      category: "billing_or_invoice",
      reference_type: "trip",
      reference_id: "t1",
      reference_label: "Trip on 28 Nov",
    };
    replies["/complaints/{complaint_id}"] = () => detail(orphan);
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Marula Foods" }));
    expect(pane.getByRole("heading", { name: "Marula Foods", level: 2 })).toBeVisible();
    expect(pane.queryByRole("link", { name: "Marula Foods" })).toBeNull();
    expect(pane.getByText("Trip on 28 Nov")).toBeVisible();
    expect(pane.queryByRole("link", { name: "Trip on 28 Nov" })).toBeNull();

    replies["/complaints/{complaint_id}"] = () =>
      detail({
        ...orphan,
        advertiser_organization_id: "o1",
        reference_type: "campaign",
        reference_id: "c1",
        reference_label: null,
      });
    replies["/advertiser-organizations/{organization_id}"] = () => ({
      login: { status: "active", company_status: "active", email: "a@marula.ng" },
      campaigns: { active: 0 },
      owing: [],
    });
    await open({ open: A });
    const about = within(screen.getByRole("region", { name: "Marula Foods" }));
    expect(about.getByText("Owing", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "Nothing",
    );
    expect(about.getByRole("link", { name: "About" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1",
    );
  });
});
