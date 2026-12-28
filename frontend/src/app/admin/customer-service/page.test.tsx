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
import { compareTimes, mergeRows, type InboxRow } from "./sources";
import { rowStatus } from "./status";
import { pinToday } from "@/test/pin-today";

pinToday();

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
const E = "44444444-4444-4444-8444-444444444444";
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
  flag_reason_label: "Route",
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
/** The first cell as it reads: a driver contact's closed pop-up sits in it, unseen. */
const firstCells = () =>
  bodyRows().map((row) => {
    const cell = within(row).getAllByRole("cell")[0]!.cloneNode(true) as HTMLElement;
    cell.querySelectorAll("dialog").forEach((dialog) => dialog.remove());
    return cell.textContent;
  });
const options = (name: string) =>
  within(screen.getByRole("combobox", { name }))
    .getAllByRole("option")
    .map((option) => option.textContent);

describe("Inbox · All", () => {
  it("merges everything open from the four sources, oldest first, in one table", async () => {
    replies["/complaints"] = () =>
      list(
        [
          summary({
            preview: "My Tuesday trip ended near Garki",
            last_message_at: "2026-11-25T09:00:00Z",
          }),
        ],
        20,
      );
    replies["/fraud-disputes"] = () => list([dispute({ created_at: "2026-11-27T09:00:00Z" })], 3);
    replies["/manual-driver-contact-tasks"] = () =>
      list([task({ created_at: "2026-11-28T09:00:00Z" })], 3);
    replies["/campaign-enquiries"] = () =>
      list([enquiry({ created_at: "2026-11-24T09:00:00Z" })], 3);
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
      "Messages (2)",
      "Trip disputes (1)",
      "Driver contact (4)",
      "Enquiries",
    ]);
    expect(options("Status")).toEqual(["Open", "Waiting", "Closed"]);
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
    expect(headers()).toEqual(["From", "Type", "About", "Received", "Status", "Action"]);
    expect(firstCells()).toEqual([
      "Lagoon FitnessDayo Bello",
      "Ada ObiDriver",
      "Bola Ade",
      "Chidi Eze",
    ]);
    const [enquiryRow, complaintRow, disputeRow, contactRow] = bodyRows() as HTMLElement[];

    // The name, and so the whole row, opens what View opens.
    expect(within(complaintRow!).getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
      "href",
      `${INBOX}?open=${A}`,
    );
    expect(within(complaintRow!).getAllByRole("cell")[1]).toHaveTextContent(/^Message$/);
    expect(complaintRow).toHaveTextContent("Driver message, PayMy Tuesday trip ended near Garki");
    // A phone row has no column names, so the day carries its word.
    expect(complaintRow).toHaveTextContent("Received Wed 25 Nov");
    expect(within(complaintRow!).getByText("Open", { selector: ".staff-chip" })).toBeVisible();
    expect(within(complaintRow!).getByRole("link", { name: "View Ada Obi" })).toHaveAttribute(
      "href",
      `${INBOX}?open=${A}`,
    );

    expect(within(disputeRow!).getByRole("link", { name: "Bola Ade" })).toHaveAttribute(
      "href",
      "/admin/compliance/trips/f1",
    );
    expect(disputeRow).toHaveTextContent("Trip dispute");
    expect(disputeRow).toHaveTextContent("Marula KitchensTrip Sat 28 Nov");
    expect(disputeRow).toHaveTextContent("₦8,000.00 held");
    expect(disputeRow).toHaveTextContent("OpenIn reviewRoute");
    expect(disputeRow).toHaveTextContent("Received Fri 27 Nov");
    expect(within(disputeRow!).getByRole("link", { name: "View Bola Ade" })).toHaveAttribute(
      "href",
      "/admin/compliance/trips/f1",
    );

    expect(contactRow).toHaveTextContent("Driver contact");
    expect(contactRow).toHaveTextContent("Driver contact, Pay released+234 *** *** 0000");
    expect(within(contactRow!).getByText("Open", { selector: ".staff-chip" })).toBeVisible();
    expect(contactRow).toHaveTextContent("Received Sat 28 Nov");
    expect(within(contactRow!).getByRole("button", { name: "View Chidi Eze" })).toBeVisible();
    // A phone row leaves View out: the name and the row open the same pop-up.
    expect(
      within(contactRow!).getByRole("button", { name: "View Chidi Eze" }).closest("span"),
    ).toHaveClass("max-sm:hidden");
    fireEvent.click(within(contactRow!).getByRole("button", { name: "Chidi Eze" }));
    const contact = screen.getByRole("dialog", { name: "Contact Chidi Eze" });
    expect(within(contact).getByRole("link", { name: "Open driver" })).toHaveAttribute(
      "href",
      "/admin/drivers/d3",
    );
    fireEvent.click(within(contact).getByRole("button", { name: "Cancel" }));

    expect(enquiryRow).toHaveTextContent("Enquiry");
    expect(within(enquiryRow!).getByText("Dayo Bello")).toHaveAttribute("data-feedback-private");
    // One line of what they wrote; View shows the rest.
    const line = enquiryRow!.querySelector(".staff-inbox-oneline")!;
    expect(line).toHaveAttribute("data-feedback-private");
    expect(line.textContent).toBe(LONG);
    expect(enquiryRow!.querySelector("details")).toBeNull();
    expect(within(enquiryRow!).queryByText("Read all")).toBeNull();
    expect(enquiryRow).not.toHaveTextContent("dayo@lagoon.ng");
    expect(within(enquiryRow!).getByText("Open", { selector: ".staff-chip" })).toBeVisible();
    expect(enquiryRow).toHaveTextContent("Received Tue 24 Nov");
    expect(within(enquiryRow!).getByRole("link", { name: "View Lagoon Fitness" })).toHaveAttribute(
      "href",
      `${INBOX}?enquiry=e1`,
    );

    // One action word in the whole table.
    const table = screen.getByRole("table");
    for (const control of [
      ...within(table).queryAllByRole("button"),
      ...within(table).getAllByRole("link"),
    ].filter((element) => element.classList.contains("staff-btn") && !element.closest("dialog")))
      expect(control.textContent).toMatch(/^View /);
    for (const word of ["Reply", "Review", "Record outcome", "Add as company", "Close enquiry"])
      expect(within(table).queryByText(word)).toBeNull();
    expect(table).not.toHaveTextContent(/\d+ (days?|hours?)\b|Needs a reply|Waiting on them/);

    expect(bodyRows()[0]!.closest("table")).toHaveAttribute("data-stack", "rows");
    // Total = 20 + 3 + 3 + 3, so there is a second page.
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      `${INBOX}?offset=25`,
    );
  });

  it("Waiting lists only complaints: with Operations and waiting on the customer, oldest first", async () => {
    replies["/complaints"] = ({ queue }) =>
      queue === "with_operations"
        ? list([
            summary({
              id: C,
              party: "advertiser",
              party_name: "Lagoon Fitness",
              driver_profile_id: null,
              advertiser_organization_id: "o2",
              category: "campaign_cancellation",
              with_operations: true,
              last_message_at: "2026-11-30T09:00:00Z",
            }),
          ])
        : list([
            summary({
              id: B,
              status: "answered",
              party_name: "Bola Ade",
              last_message_at: "2026-11-25T09:00:00Z",
            }),
          ]);
    await open({ status: "waiting" });
    expect(queriesOf("/complaints")).toEqual([
      { queue: "with_operations", q: undefined, oldest_first: true, limit: 25, offset: 0 },
      { queue: "waiting", q: undefined, oldest_first: true, limit: 25, offset: 0 },
    ]);
    for (const end of ["/fraud-disputes", "/manual-driver-contact-tasks", "/campaign-enquiries"])
      expect(queriesOf(end)).toEqual([]);
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("waiting");
    // The Type counts are what is Open, so they are not shown beside Waiting.
    expect(options("Type")).toEqual([
      "All",
      "Messages",
      "Trip disputes",
      "Driver contact",
      "Enquiries",
    ]);
    expect(headers()).toContain("Received");
    const [customer, operations] = bodyRows();
    expect(customer).toHaveTextContent("Bola Ade");
    expect(customer).toHaveTextContent("Waiting on the customer");
    expect(customer).toHaveTextContent("Received Wed 25 Nov");
    expect(operations).toHaveTextContent("Waiting on Operations");
    expect(within(operations!).getByRole("link", { name: "View Lagoon Fitness" })).toHaveAttribute(
      "href",
      `${INBOX}?status=waiting&open=${C}`,
    );
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", INBOX);

    replies["/complaints"] = () => list([]);
    await open({ status: "waiting" });
    expect(screen.getByText("Nothing waiting.")).toBeVisible();
  });

  it("Closed merges what each source finished, newest close first, and says when", async () => {
    replies["/complaints"] = () =>
      list([summary({ status: "resolved", resolved_at: "2026-11-30T09:00:00Z" })]);
    replies["/fraud-disputes"] = () =>
      list([dispute({ status: "replied", replied_at: "2026-12-02T09:00:00Z" })]);
    replies["/manual-driver-contact-tasks"] = () =>
      list([
        task({
          status: "completed",
          completed_at: "2026-12-01T09:00:00Z",
          completion_outcome: "reached",
        }),
      ]);
    replies["/campaign-enquiries"] = ({ status }) =>
      status === "added"
        ? list([
            enquiry({
              status: "added",
              organization_id: "o9",
              converted_at: "2026-11-28T09:00:00Z",
            }),
          ])
        : list([
            enquiry({
              id: "e2",
              company: "Ikoyi Bakes",
              status: "closed",
              closed_at: "2026-12-03T09:00:00Z",
            }),
          ]);
    await open({ status: "closed" });
    expect(queryOf("/complaints")).toEqual({
      queue: "resolved",
      q: undefined,
      oldest_first: false,
      limit: 25,
      offset: 0,
    });
    expect(queryOf("/fraud-disputes")).toEqual({
      status: "replied",
      q: undefined,
      oldest_first: false,
      limit: 25,
      offset: 0,
    });
    // Only finished calls, newest finished first, paged by the server like the others.
    expect(queriesOf("/manual-driver-contact-tasks")).toEqual([
      { completed_only: true, history: false, q: undefined, limit: 25, offset: 0 },
    ]);
    expect(queriesOf("/campaign-enquiries")).toEqual([
      { status: "added", q: undefined, oldest_first: false, limit: 25, offset: 0 },
      { status: "closed", q: undefined, oldest_first: false, limit: 25, offset: 0 },
    ]);
    expect(headers()).toEqual(["From", "Type", "About", "Closed", "Status", "Action"]);
    expect(firstCells()).toEqual([
      "Ikoyi BakesDayo Bello",
      "Bola Ade",
      "Chidi Eze",
      "Ada ObiDriver",
      "Lagoon FitnessDayo Bello",
    ]);
    const [closedEnquiry, replied, called, resolved, added] = bodyRows();
    expect(closedEnquiry).toHaveTextContent("Closed Thu 3 Dec");
    expect(replied).toHaveTextContent("ClosedReplied");
    expect(replied).toHaveTextContent("Closed Wed 2 Dec");
    expect(called).toHaveTextContent("ClosedReached");
    // A finished call's View is read only: nothing to record.
    expect(within(called!).getByRole("button", { name: "View Chidi Eze" })).toBeVisible();
    expect(resolved).toHaveTextContent("Closed Mon 30 Nov");
    expect(within(resolved!).getByRole("link", { name: "View Ada Obi" })).toHaveAttribute(
      "href",
      `${INBOX}?status=closed&open=${A}`,
    );
    expect(added).toHaveTextContent("ClosedAdded as a company");
    expect(screen.queryByText("Still Open")).toBeNull();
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
      ...disputes.slice(0, 12).map((row) => row.driver_name),
    ]);
    await open({ offset: "25" });
    expect(queryOf("/fraud-disputes")).toMatchObject({ limit: 50, offset: 0 });
    expect(firstCells()).toEqual(["Dispute 12"]);
    expect(screen.getByRole("link", { name: /Prev/ })).toHaveAttribute("href", INBOX);
  });

  it("orders by the full time, microseconds included", async () => {
    replies["/complaints"] = () =>
      list([summary({ last_message_at: "2026-12-01T09:00:00.123456Z" })]);
    replies["/fraud-disputes"] = () =>
      list([dispute({ created_at: "2026-12-01T09:00:00.123455+00:00" })]);
    await open();
    expect(firstCells()).toEqual(["Bola Ade", "Ada ObiDriver"]);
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
    replies["/fraud-disputes"] = () => list([]);
    replies["/manual-driver-contact-tasks"] = () => new Error("down");
    await open({ status: "closed" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `${INBOX}?status=closed`,
    );
  });

  it("searches all four sources, and says when nothing matches or nothing is open", async () => {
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
    expect(screen.getByText("Nothing open.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull();
    await open({ status: "closed" });
    expect(screen.getByText("Nothing closed yet.")).toBeVisible();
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
  const replied = (iso: string | null, id: string): InboxRow =>
    ({ kind: "dispute", row: dispute({ id, status: "replied", replied_at: iso }) }) as InboxRow;

  it("compares full times, microseconds and offsets included", () => {
    expect(compareTimes("2026-12-01T09:00:00.123455Z", "2026-12-01T09:00:00.123456Z")).toBe(-1);
    expect(compareTimes("2026-12-01T10:00:00+01:00", "2026-12-01T09:00:00Z")).toBe(0);
    expect(compareTimes("2026-12-01T09:00:01Z", "2026-12-01T09:00:00.999999Z")).toBe(1);
  });

  it("never reorders a source: it takes the earliest head each time", () => {
    const merged = mergeRows(
      [
        [at("2026-12-03T00:00:00Z", "a1"), at("2026-12-01T00:00:00Z", "a2")],
        [at("2026-12-02T00:00:00Z", "b1")],
      ],
      10,
    );
    expect(merged.map((item) => item.row.id)).toEqual(["b1", "a1", "a2"]);
  });

  it("for Closed takes the newest close each time, a row without one last, never reordering", () => {
    const merged = mergeRows(
      [
        [replied("2026-12-01T00:00:00Z", "a1"), replied("2026-12-04T00:00:00Z", "a2")],
        [replied(null, "b1"), replied("2026-12-03T00:00:00Z", "b2")],
        [replied("2026-12-02T00:00:00Z", "c1")],
      ],
      10,
      true,
    );
    expect(merged.map((item) => item.row.id)).toEqual(["c1", "a1", "a2", "b1", "b2"]);
  });
});

describe("Inbox · status words", () => {
  const word = (item: unknown) => rowStatus(item as InboxRow);

  it("says Open, Waiting or Closed for every kind of work, with a short note", () => {
    const open = { word: "Open", label: "Open", notes: [] };
    const closed = { word: "Closed", label: "Closed", notes: [] };
    expect(word({ kind: "complaint", row: summary() })).toEqual(open);
    expect(word({ kind: "complaint", row: summary({ with_operations: true }) })).toEqual({
      word: "Waiting",
      label: "Waiting on Operations",
      notes: [],
    });
    expect(word({ kind: "complaint", row: summary({ status: "answered" }) })).toEqual({
      word: "Waiting",
      label: "Waiting on the customer",
      notes: [],
    });
    expect(word({ kind: "complaint", row: summary({ status: "resolved" }) })).toEqual(closed);
    expect(word({ kind: "dispute", row: dispute() })).toEqual({
      ...open,
      notes: ["In review", "Route"],
    });
    expect(
      word({ kind: "dispute", row: dispute({ flag_status: null, flag_reason_label: null }) }),
    ).toEqual(open);
    expect(word({ kind: "dispute", row: dispute({ status: "replied" }) })).toEqual({
      ...closed,
      notes: ["Replied"],
    });
    expect(word({ kind: "contact", row: task() })).toEqual(open);
    expect(
      word({
        kind: "contact",
        row: task({ status: "completed", completed_at: hoursAgo(1), completion_outcome: "failed" }),
      }),
    ).toEqual({ ...closed, notes: ["Couldn't reach"] });
    expect(word({ kind: "enquiry", row: enquiry() })).toEqual(open);
    expect(word({ kind: "enquiry", row: enquiry({ status: "added" }) })).toEqual({
      ...closed,
      notes: ["Added as a company"],
    });
    expect(word({ kind: "enquiry", row: enquiry({ status: "closed" }) })).toEqual(closed);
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
      [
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
    ],
    [
      {
        type: "complaints",
        status: "closed",
        from: "advertiser",
        topic: "billing_or_invoice",
        q: "Ma",
        offset: "25",
      },
      "/complaints",
      [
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
    ],
    [
      { type: "complaints", status: "waiting", from: "driver" },
      "/complaints",
      ["with_operations", "waiting"].map((queue) => ({
        queue,
        party: "driver",
        category: undefined,
        q: undefined,
        user_id: undefined,
        organization_id: undefined,
        oldest_first: true,
        limit: 25,
        offset: 0,
      })),
    ],
    [
      { type: "disputes" },
      "/fraud-disputes",
      [{ status: "open", q: undefined, oldest_first: true, limit: 25, offset: 0 }],
    ],
    [
      { type: "disputes", status: "closed", q: "Bola" },
      "/fraud-disputes",
      [{ status: "replied", q: "Bola", oldest_first: false, limit: 25, offset: 0 }],
    ],
    [
      { type: "contact" },
      "/manual-driver-contact-tasks",
      [
        {
          open_only: true,
          history: false,
          q: undefined,
          oldest_first: true,
          limit: 25,
          offset: 0,
        },
      ],
    ],
    [
      { type: "contact", status: "closed", q: "Chidi" },
      "/manual-driver-contact-tasks",
      [{ completed_only: true, history: false, q: "Chidi", limit: 25, offset: 0 }],
    ],
    [
      { type: "enquiries" },
      "/campaign-enquiries",
      [{ status: "new", q: undefined, oldest_first: true, limit: 25, offset: 0 }],
    ],
    [
      { type: "enquiries", status: "closed", offset: "50" },
      "/campaign-enquiries",
      ["added", "closed"].map((status) => ({
        status,
        q: undefined,
        oldest_first: false,
        limit: 75,
        offset: 0,
      })),
    ],
  ])("%o reads only its own list", async (params, end, queries) => {
    await open(params);
    expect(queriesOf(end)).toEqual(queries);
    for (const other of ENDS.filter((item) => item !== end)) expect(queriesOf(other)).toEqual([]);
  });

  it.each([
    [{ type: "disputes", status: "waiting" }, "No trip disputes waiting."],
    [{ type: "contact", status: "waiting" }, "No driver contacts waiting."],
    [{ type: "enquiries", status: "waiting" }, "No enquiries waiting."],
  ])("%o has no waiting state: it reads nothing and says so", async (params, words) => {
    await open(params);
    for (const end of ENDS) expect(queriesOf(end)).toEqual([]);
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("waiting");
    expect(screen.getByText(words)).toBeVisible();
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      `${INBOX}?type=${params.type}`,
    );
  });

  it("keeps a closed source's order and lets the server page the finished calls", async () => {
    const tasks = Array.from({ length: 70 }, (_, i) =>
      task({
        id: `k${i}`,
        driver_name: `Done ${i}`,
        status: "completed",
        completed_at: hoursAgo(i),
        completion_outcome: "reached",
      }),
    );
    replies["/manual-driver-contact-tasks"] = paged(tasks);
    await open({ type: "contact", status: "closed", offset: "25" });
    // One read of just the page: no reading every task to find the finished ones.
    expect(queriesOf("/manual-driver-contact-tasks")).toEqual([
      { completed_only: true, history: false, q: undefined, limit: 25, offset: 25 },
    ]);
    expect(firstCells()).toEqual(tasks.slice(25, 50).map((row) => row.driver_name));
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=contact&status=closed&offset=50`,
    );
  });

  it.each([
    [{ type: "complaints", queue: "resolved" }, "/complaints", { queue: "needs_reply" }],
    [{ type: "complaints", queue: "with_operations" }, "/complaints", { queue: "needs_reply" }],
    [{ type: "disputes", status: "replied" }, "/fraud-disputes", { status: "open" }],
    [{ type: "disputes", replied: "true" }, "/fraud-disputes", { status: "open" }],
    [{ type: "contact", status: "all" }, "/manual-driver-contact-tasks", { open_only: true }],
    [{ type: "contact", all: "true" }, "/manual-driver-contact-tasks", { open_only: true }],
    [{ type: "enquiries", status: "added" }, "/campaign-enquiries", { status: "new" }],
    [{ type: "enquiries", status: "new" }, "/campaign-enquiries", { status: "new" }],
    [
      { type: "complaints", from: "nobody", topic: "x", user: "not-an-id" },
      "/complaints",
      { queue: "needs_reply", party: undefined, category: undefined, user_id: undefined },
    ],
    [{ type: "nonsense", status: "everything" }, "/fraud-disputes", { status: "open" }],
  ])("%o is an old or unknown address value: it reads Open", async (params, end, query) => {
    await open(params);
    expect(queryOf(end)).toMatchObject(query);
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull();
  });

  it.each(["", "complaints", "disputes", "contact", "enquiries"])(
    "Type %o offers the same Status choices",
    async (type) => {
      await open(type ? { type } : {});
      expect(screen.getByRole("combobox", { name: "Type" })).toHaveValue(type);
      expect(options("Status")).toEqual(["Open", "Waiting", "Closed"]);
    },
  );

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
    await open({ type: "disputes" });
    expect(screen.queryByRole("combobox", { name: "From" })).toBeNull();
  });

  it("dates each row: the day its wait began, or under Closed the day it closed", async () => {
    replies["/manual-driver-contact-tasks"] = () =>
      list([task({ created_at: "2026-11-28T09:00:00Z" })]);
    await open({ type: "contact" });
    expect(headers()).toContain("Received");
    expect(headers()).not.toContain("Closed");
    expect(bodyRows()[0]).toHaveTextContent("Received Sat 28 Nov");

    replies["/manual-driver-contact-tasks"] = () =>
      list([
        task({
          status: "completed",
          created_at: "2026-11-20T09:00:00Z",
          completed_at: "2026-12-01T09:00:00Z",
          completion_outcome: "attempted",
        }),
      ]);
    await open({ type: "contact", status: "closed" });
    expect(headers()).toContain("Closed");
    expect(headers()).not.toContain("Received");
    const [done] = bodyRows();
    expect(done).toHaveTextContent("ClosedNo answer");
    expect(done).toHaveTextContent("Closed Tue 1 Dec");
    // One Type chosen: the filter says it, so there is no Type column.
    expect(headers()).toEqual(["From", "About", "Closed", "Status", "Action"]);
    expect(done).toHaveTextContent("Reason: Pay released");
    // A finished call opens read only: why and what came of it, with nothing to save.
    fireEvent.click(within(done!).getByRole("button", { name: "View Chidi Eze" }));
    const facts = within(screen.getByRole("dialog"));
    expect(facts.getByText("Reason")).toBeVisible();
    expect(facts.getByText("Outcome").nextElementSibling).toHaveTextContent("No answer");
    expect(facts.getByText("Recorded").nextElementSibling).toHaveTextContent("Tue 1 Dec");
    expect(facts.queryByRole("button", { name: "Save outcome" })).toBeNull();
    expect(facts.queryByRole("radio")).toBeNull();

    replies["/fraud-disputes"] = () =>
      list([
        dispute({
          status: "replied",
          flag_status: "dismissed",
          held_amount: null,
          replied_at: "2026-12-01T09:00:00Z",
        }),
        dispute({
          id: "x2",
          status: "replied",
          flag_status: null,
          trip_started_at: null,
          campaign_name: null,
        }),
      ]);
    await open({ type: "disputes", status: "closed" });
    const [replied, bare] = bodyRows();
    expect(replied).toHaveTextContent("ClosedReplied");
    expect(replied).toHaveTextContent("Closed Tue 1 Dec");
    expect(replied).not.toHaveTextContent("held");
    expect(within(replied!).getByRole("link", { name: "View Bola Ade" })).toBeVisible();
    expect(bare).toHaveTextContent("Trip");
    expect(bare).toHaveTextContent("—");

    replies["/complaints"] = () =>
      list([summary({ status: "resolved", resolved_at: "2026-11-30T09:00:00Z" })]);
    await open({ type: "complaints", status: "closed" });
    expect(bodyRows()[0]).toHaveTextContent("Closed Mon 30 Nov");
    expect(within(bodyRows()[0]!).getByRole("link", { name: "View Ada Obi" })).toBeVisible();
  });

  it.each([
    [{ type: "complaints" }, "No open messages."],
    [{ type: "complaints", status: "waiting" }, "No messages waiting."],
    [{ type: "complaints", status: "closed" }, "No closed messages."],
    [{ type: "disputes" }, "No open trip disputes."],
    [{ type: "disputes", status: "closed" }, "No closed trip disputes."],
    [{ type: "contact" }, "No drivers to contact."],
    [{ type: "contact", status: "closed" }, "No closed driver contacts."],
    [{ type: "enquiries" }, "No open enquiries."],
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
    await open({ type: "disputes", status: "closed" });
    expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=disputes&status=closed&offset=25`,
    );
  });
});

describe("Inbox · View", () => {
  it("opens every conversation with View, whether or not this login can reply", async () => {
    replies["/complaints"] = ({ queue }) =>
      queue === "waiting"
        ? list([
            summary({
              id: B,
              status: "answered",
              party_name: "Bola Ade",
              last_message_at: "2026-11-26T09:00:00Z",
            }),
          ])
        : list([
            summary({
              id: C,
              last_message_at: "2026-11-25T09:00:00Z",
              party: "advertiser",
              party_name: "Lagoon Fitness",
              driver_profile_id: null,
              advertiser_organization_id: "o2",
              category: "campaign_cancellation",
              with_operations: true,
            }),
          ]);
    await open({ type: "complaints", status: "waiting", q: "a" });
    const [first, second] = bodyRows();
    expect(within(first!).getByRole("link", { name: "View Lagoon Fitness" })).toHaveAttribute(
      "href",
      `${INBOX}?type=complaints&status=waiting&q=a&open=${C}`,
    );
    expect(first).toHaveTextContent("Lagoon FitnessCompany");
    expect(first).toHaveTextContent("Cancellation request");
    expect(second).toHaveTextContent("Waiting on the customer");
    expect(within(second!).getByRole("link", { name: "View Bola Ade" })).toBeVisible();

    mocks.capabilities = [];
    replies["/complaints"] = () => list([summary(), summary({ id: B, party_name: "Bola Ade" })]);
    await open({ type: "complaints" });
    expect(screen.getAllByRole("link", { name: /^View / })).toHaveLength(2);
  });

  it("opens a driver to call with View: the masked number, why, then the outcome", async () => {
    replies["/manual-driver-contact-tasks"] = () => list([task()]);
    await open({ type: "contact" });
    fireEvent.click(within(bodyRows()[0]!).getByRole("button", { name: "View Chidi Eze" }));
    const dialog = within(screen.getByRole("dialog", { name: "Contact Chidi Eze" }));
    // The title names the driver.
    expect(dialog.queryByText("Driver", { selector: "dt" })).toBeNull();
    expect(dialog.getByText("Phone", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "+234 *** *** 0000",
    );
    expect(dialog.getByText("Phone", { selector: "dt" }).nextElementSibling).not.toHaveAttribute(
      "data-feedback-private",
    );
    expect(dialog.queryByRole("link", { name: /\+234/ })).toBeNull();
    expect(dialog.getByText("Reason", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "Pay released",
    );
    expect(dialog.getByRole("radio", { name: "No answer" })).toBeVisible();
    expect(dialog.getByRole("textbox", { name: "Note" })).toBeVisible();
    expect(dialog.getByRole("button", { name: "Save outcome" })).toBeVisible();
    expect(headers().at(-1)).toBe("Action");

    // Without the right to record: the same facts, nothing to act with.
    mocks.capabilities = [];
    await open({ type: "contact" });
    fireEvent.click(screen.getByRole("button", { name: "View Chidi Eze" }));
    const read = within(screen.getByRole("dialog", { name: "Contact Chidi Eze" }));
    expect(read.getByText("Pay released")).toBeVisible();
    expect(read.queryByRole("radio")).toBeNull();
    expect(read.queryByRole("button", { name: "Save outcome" })).toBeNull();
  });

  it("shows the full number as a call link when the server sends it, kept out of feedback captures", async () => {
    replies["/manual-driver-contact-tasks"] = () => list([task({ phone: "+2348030000000" })]);
    await open({ type: "contact" });
    fireEvent.click(within(bodyRows()[0]!).getByRole("button", { name: "View Chidi Eze" }));
    const dialog = within(screen.getByRole("dialog", { name: "Contact Chidi Eze" }));
    const cell = dialog.getByText("Phone", { selector: "dt" }).nextElementSibling!;
    expect(cell).toHaveAttribute("data-feedback-private");
    expect(
      within(cell as HTMLElement).getByRole("link", { name: "+2348030000000" }),
    ).toHaveAttribute("href", "tel:+2348030000000");
    expect(dialog.queryByText("+234 *** *** 0000")).toBeNull();
  });

  it("opens an enquiry with View, from the view it was in", async () => {
    replies["/campaign-enquiries"] = () => list([enquiry({ id: E })]);
    await open({ type: "enquiries", q: "Lag" });
    expect(
      within(bodyRows()[0]!).getByRole("link", { name: "View Lagoon Fitness" }),
    ).toHaveAttribute("href", `${INBOX}?type=enquiries&q=Lag&enquiry=${E}`);
    expect(screen.queryByRole("button", { name: "Add as company" })).toBeNull();
  });
});

describe("Inbox · enquiry", () => {
  it("opens alone with all they wrote, how to reach them, and the two actions", async () => {
    replies["/campaign-enquiries/{enquiry_id}"] = ({ enquiry_id }) =>
      enquiry({ id: enquiry_id, created_at: "2026-11-24T09:00:00Z" });
    await open({ type: "enquiries", q: "Lag", enquiry: E });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("search")).toBeNull();
    expect(queriesOf("/campaign-enquiries")).toEqual([]);
    // The company is the page's title, not a second one under "Inbox".
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
      "Lagoon Fitness",
    ]);
    const region = screen.getByRole("region", { name: "Enquiry" });
    const pane = within(region);
    expect(screen.getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "href",
      `${INBOX}?type=enquiries&q=Lag`,
    );
    expect(screen.queryByText("Open", { selector: ".staff-chip" })).toBeNull();
    expect(pane.getByText("Contact", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "Dayo Bello",
    );
    expect(pane.getByText("Email", { selector: "dt" }).nextElementSibling).toHaveAttribute(
      "data-feedback-private",
    );
    expect(pane.getByRole("link", { name: "dayo@lagoon.ng" })).toHaveAttribute(
      "href",
      "mailto:dayo@lagoon.ng",
    );
    expect(pane.getByRole("link", { name: "+2348030000000" })).toHaveAttribute(
      "href",
      "tel:+2348030000000",
    );
    expect(screen.getByText("Website enquiry, received Tue 24 Nov")).toBeVisible();
    const text = region.querySelector(".staff-inbox-text")!;
    expect(text.textContent).toBe(LONG);
    expect(text).toHaveAttribute("data-feedback-private");

    fireEvent.click(pane.getByRole("button", { name: "Add as company" }));
    const add = screen.getByRole("dialog", { name: "Add Lagoon Fitness as a company" });
    // One dialog at a time: the action's dialog sits in the pane, not inside another dialog.
    expect(add.parentElement!.closest("dialog")).toBeNull();
    expect(within(add).getByText("The login invite goes to this email.")).toBeVisible();
    expect(within(add).getByRole("textbox", { name: "Login email" })).toHaveValue("dayo@lagoon.ng");
    fireEvent.click(pane.getByRole("button", { name: "Close enquiry" }));
    const close = within(
      screen.getByRole("dialog", { name: "Close the enquiry from Lagoon Fitness?" }),
    );
    expect(close.getByText("They aren't told, and it can't be reopened.")).toBeVisible();
    expect(close.getByRole("textbox", { name: "Reason" })).toBeVisible();
    expect(close.getByText("Only staff see this.")).toBeVisible();
  });

  it("shows a login without the right the enquiry but no actions", async () => {
    mocks.capabilities = [];
    replies["/campaign-enquiries/{enquiry_id}"] = () => enquiry({ id: E });
    await open({ enquiry: E });
    expect(screen.getByText("dayo@lagoon.ng")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add as company" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close enquiry" })).toBeNull();
    expect(screen.getByRole("link", { name: /Inbox/ })).toHaveAttribute("href", INBOX);
  });

  it("shows an added enquiry as Closed, linked to its company, with nothing to act on", async () => {
    replies["/campaign-enquiries/{enquiry_id}"] = () =>
      enquiry({
        id: E,
        status: "added",
        organization_id: "o9",
        converted_at: "2026-11-28T09:00:00Z",
      });
    await open({ type: "enquiries", status: "closed", enquiry: E });
    const pane = within(screen.getByRole("region", { name: "Enquiry" }));
    expect(screen.getByRole("link", { name: "Lagoon Fitness" })).toHaveAttribute(
      "href",
      "/admin/companies/o9",
    );
    expect(screen.getByText("Closed", { selector: ".staff-chip" })).toBeVisible();
    expect(pane.getByText("Added as a company")).toBeVisible();
    expect(pane.getByText("Closed", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "Sat 28 Nov",
    );
    expect(pane.queryByRole("button", { name: "Add as company" })).toBeNull();
    expect(screen.getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "href",
      `${INBOX}?type=enquiries&status=closed`,
    );
  });

  it("says an enquiry no longer exists, or can't be read", async () => {
    replies["/campaign-enquiries/{enquiry_id}"] = () =>
      new ApiError(404, { code: "CAMPAIGN_ENQUIRY_NOT_FOUND", message: "gone" });
    await open({ enquiry: E });
    expect(screen.getByText("This enquiry no longer exists.")).toBeVisible();
    replies["/campaign-enquiries/{enquiry_id}"] = () => new Error("down");
    await open({ type: "enquiries", enquiry: E });
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=enquiries&enquiry=${E}`,
    );
  });
});

describe("Inbox · records and links", () => {
  it("lists one driver's or one company's conversations, whatever Type says", async () => {
    await open({ user: A, type: "disputes" });
    expect(queriesOf("/complaints")).toEqual([
      expect.objectContaining({ queue: "needs_reply", user_id: A, organization_id: undefined }),
    ]);
    expect(queriesOf("/fraud-disputes")).toEqual([]);
    expect(options("Type")).toEqual(["Messages"]);
    expect(options("Status")).toEqual(["Open", "Waiting", "Closed"]);
    expect(screen.getByText("No open messages.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      `${INBOX}?type=complaints`,
    );
    const form = screen.getByRole("search", { name: "Find in the Inbox" });
    expect(form.querySelector('input[type="hidden"][name="user"]')).toHaveValue(A);

    await open({ company: B, status: "closed" });
    expect(queryOf("/complaints")).toMatchObject({
      queue: "resolved",
      organization_id: B,
      user_id: undefined,
    });
    expect(screen.getByRole("combobox", { name: "Type" })).toHaveValue("complaints");
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("closed");
  });

  it("reads the address rules", () => {
    expect(inboxView({ type: "disputes", user: A })).toMatchObject({ type: "complaints", user: A });
    expect(inboxView({ type: "contact", status: "replied" })).toMatchObject({ status: "open" });
    expect(inboxView({ type: "contact", status: "waiting" })).toMatchObject({
      type: "contact",
      status: "waiting",
    });
    expect(inboxView({ tab: "disputes", queue: "resolved" } as never)).toEqual({
      type: "all",
      status: "open",
      q: undefined,
      offset: 0,
    });
    expect(contactPurpose("campaign_assignment_offer")).toBe("Job offer");
    expect(contactPurpose("something_new")).toBe("Other");
    expect(inboxHref({ status: "open", offset: "0" })).toBe(INBOX);
    expect(inboxHref({ type: "disputes", status: "closed", offset: "0" })).toBe(
      `${INBOX}?type=disputes&status=closed`,
    );
  });
});

describe("Inbox · conversation", () => {
  it("opens alone, whatever Type is chosen, with a way back to that table", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ type: "enquiries", status: "closed", open: A });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("search")).toBeNull();
    expect(queriesOf("/campaign-enquiries")).toEqual([]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Ada Obi");
    expect(screen.getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "href",
      `${INBOX}?type=enquiries&status=closed`,
    );
  });

  it("goes back to the filtered page it was opened from", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ type: "complaints", status: "waiting", q: "Ada", offset: "25", open: A });
    expect(screen.getByRole("link", { name: /Inbox/ })).toHaveAttribute(
      "href",
      `${INBOX}?type=complaints&status=waiting&q=Ada&offset=25`,
    );
  });

  it("shows who wrote, a few facts and the thread", async () => {
    replies["/complaints/{complaint_id}"] = () =>
      detail({ reference_type: "trip", reference_id: "t1", reference_label: "Trip on 28 Nov" });
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Conversation" }));
    expect(screen.getByRole("link", { name: "Ada Obi" })).toHaveAttribute(
      "href",
      "/admin/drivers/d1",
    );
    // Open is the normal state: nothing beside the name.
    expect(screen.queryByText("Open", { selector: ".staff-chip" })).toBeNull();
    expect(screen.getByRole("link", { name: "Trip on 28 Nov" }).closest("p")).toHaveTextContent(
      /^Pay, Trip on 28 Nov$/,
    );
    expect(screen.getByRole("link", { name: "Trip on 28 Nov" })).toHaveAttribute(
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
    expect(messages[0]).toHaveTextContent("Ada ObiTue 1 Dec, 10:00");
    expect(messages[1]).toHaveAttribute("data-side", "staff");
    expect(pane.getByRole("button", { name: "Send" })).toBeVisible();
    expect(pane.getByRole("button", { name: "Send and resolve" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Inbox" })).toHaveAttribute("href", INBOX);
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
    mocks.reply.mockResolvedValue({ done: "Reply sent and resolved" });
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
    await open({ type: "complaints", open: A });
    expect(queryOf("/complaints")).toMatchObject({ queue: "needs_reply", limit: 100, offset: 0 });
    expect(await sendAndResolve()).toBe(`${INBOX}?type=complaints&open=${B}`);
  });

  it("from Waiting, the next complaint is the next of both waiting queues merged", async () => {
    replies["/complaints"] = ({ queue }) =>
      queue === "with_operations"
        ? list([summary({ id: C, with_operations: true, last_message_at: "2026-11-27T09:00:00Z" })])
        : list([
            summary({ status: "answered", last_message_at: "2026-11-25T09:00:00Z" }),
            summary({ id: B, status: "answered", last_message_at: "2026-11-29T09:00:00Z" }),
          ]);
    replies["/complaints/{complaint_id}"] = () => detail({ status: "answered" });
    await open({ type: "complaints", status: "waiting", open: A });
    expect(queriesOf("/complaints")).toEqual([
      expect.objectContaining({ queue: "with_operations", limit: 100, offset: 0 }),
      expect.objectContaining({ queue: "waiting", limit: 100, offset: 0 }),
    ]);
    expect(await sendAndResolve()).toBe(`${INBOX}?type=complaints&status=waiting&open=${C}`);
  });

  it("from All, Send and resolve goes to the next complaint of the same Status", async () => {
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

    await open({ type: "disputes", status: "closed", open: A });
    expect(queriesOf("/complaints")).toEqual([]);
    expect(await sendAndResolve()).toBe(`${INBOX}?type=disputes&status=closed`);
  });

  it("resolves without a reply", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ open: A });
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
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
      owing: [
        { currency: "NGN", amount: "150000.00" },
        { currency: "USD", amount: "900.00" },
      ],
    });
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Conversation" }));
    expect(screen.getByRole("link", { name: "Marula Foods" })).toHaveAttribute(
      "href",
      "/admin/companies/o1",
    );
    expect(screen.getByRole("link", { name: "Marula Kitchens" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1",
    );
    expect(screen.getByText(/^Billing,/)).toBeVisible();
    expect(pane.getByText("Status", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "Invite sent until Sat 5 Dec",
    );
    expect(pane.getByText("2")).toBeVisible();
    expect(pane.getByText("₦150,000.00")).toBeVisible();
    expect(pane.getByText("US$900.00")).toBeVisible();
  });

  it("marks a cancellation request Waiting on Operations: reply only, no resolve", async () => {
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
    await open({ type: "complaints", status: "waiting", open: C });
    const pane = within(screen.getByRole("region", { name: "Conversation" }));
    expect(screen.getByText("Waiting on Operations")).toBeVisible();
    expect(pane.getByText("Operations cancels this campaign.")).toBeVisible();
    expect(pane.queryByRole("link", { name: "Open campaign" })).toBeNull();
    expect(pane.getByRole("button", { name: "Send" })).toBeVisible();
    expect(pane.queryByRole("button", { name: "Send and resolve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
  });

  it("offers Reopen on a resolved conversation", async () => {
    replies["/complaints/{complaint_id}"] = () => detail({ status: "resolved" });
    await open({ type: "complaints", status: "closed", open: A });
    expect(queryOf("/complaints")).toMatchObject({ queue: "resolved", oldest_first: false });
    expect(screen.getByText("Closed", { selector: ".staff-chip" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(screen.getByRole("dialog", { name: "Reopen this conversation?" })).toBeVisible();
  });

  it("shows a login that can't handle complaints the thread but no reply box", async () => {
    mocks.capabilities = [];
    replies["/complaints/{complaint_id}"] = () => detail();
    await open({ open: A });
    expect(screen.getByText("Looking into it.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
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
    expect(screen.queryByText("Status", { selector: "dt" })).toBeNull();
  });

  it("says Not given for a driver with no phone and None for no current job", async () => {
    replies["/complaints/{complaint_id}"] = () => detail();
    replies["/drivers/{driver_profile_id}"] = () => ({
      id: "d1",
      stage: "on_a_job",
      phone: null,
      current_job: null,
    });
    await open({ open: A });
    const pane = within(screen.getByRole("region", { name: "Conversation" }));
    expect(pane.getByText("Phone", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "Not given",
    );
    expect(pane.getByText("Current job", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "None",
    );
  });

  it("names a writer with no record plainly, and links a campaign with no label", async () => {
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
    expect(screen.getByRole("heading", { name: "Marula Foods", level: 1 })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Marula Foods" })).toBeNull();
    expect(screen.getByText("Billing, Trip on 28 Nov")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Trip on 28 Nov" })).toBeNull();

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
    const facts = within(screen.getByRole("region", { name: "Conversation" }));
    // An active company needs no Status.
    expect(facts.queryByText("Status", { selector: "dt" })).toBeNull();
    expect(facts.getByText("Owing", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "₦0.00",
    );
    expect(screen.getByRole("link", { name: "open the campaign" })).toHaveAttribute(
      "href",
      "/admin/campaigns/c1",
    );
  });
});
