import type { components } from "@/lib/api/schema";
import { STAFF_TOPIC } from "@/lib/complaints/labels";
import { hrefWith, offsetOf, oneOf, searchOf } from "@/lib/staff/query";

type Category = components["schemas"]["ComplaintCategory"];

export const INBOX = "/admin/customer-service";

/** The Type choices: each kind of work Customer Service answers, with its menu count's source. */
export const INBOX_TYPES = [
  { id: "complaints", label: "Complaints", source: "complaints" },
  { id: "disputes", label: "Trip disputes", source: "disputes" },
  { id: "contact", label: "Driver contact", source: "contacts" },
  { id: "enquiries", label: "Enquiries", source: "enquiries" },
] as const;
export type InboxType = (typeof INBOX_TYPES)[number]["id"];

/** Everything the Inbox keeps in the address bar. */
export type InboxQuery = {
  /** complaints, disputes, contact or enquiries; none is All (everything waiting). */
  type?: string;
  /** Complaints: needs_reply (default), with_operations, waiting, resolved. */
  queue?: string;
  from?: string;
  topic?: string;
  q?: string;
  /** One person's or one company's conversations (from their record page). */
  user?: string;
  company?: string;
  open?: string;
  /** Trip disputes: replied; Driver contact: all; Enquiries: added or closed (new by default). */
  status?: string;
  offset?: string;
};

export const COMPLAINT_QUEUES = [
  { value: "needs_reply", label: "Needs a reply" },
  { value: "with_operations", label: "With Operations" },
  { value: "waiting", label: "Waiting on them" },
  { value: "resolved", label: "Resolved" },
] as const;
export type ComplaintQueue = (typeof COMPLAINT_QUEUES)[number]["value"];
export const TOPICS = Object.keys(STAFF_TOPIC) as Category[];
const ENQUIRY_STATUSES = ["new", "added", "closed"] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuid = (value: string | undefined) => (value && UUID.test(value) ? value : undefined);

/** What the table shows: the chosen Type with only the filters that belong to it. */
export type InboxView = { q?: string; offset: number } & (
  | { type: "all" }
  | {
      type: "complaints";
      queue: ComplaintQueue;
      from?: "driver" | "advertiser";
      topic?: Category;
      user?: string;
      company?: string;
    }
  | { type: "disputes"; replied: boolean }
  | { type: "contact"; all: boolean }
  | { type: "enquiries"; status: (typeof ENQUIRY_STATUSES)[number] }
);

/**
 * The view an address asks for. A value that doesn't belong to the chosen Type falls back to
 * that Type's default; a person or company named by a record page always means Complaints.
 */
export function inboxView(query: InboxQuery): InboxView {
  const q = searchOf(query.q);
  const offset = offsetOf(query.offset);
  const user = uuid(query.user);
  const company = uuid(query.company);
  const type =
    user || company ? "complaints" : INBOX_TYPES.find((item) => item.id === query.type)?.id;
  switch (type) {
    case "complaints":
      return {
        type,
        q,
        offset,
        queue:
          oneOf(
            COMPLAINT_QUEUES.map((item) => item.value),
            query.queue,
          ) ?? "needs_reply",
        from: oneOf(["driver", "advertiser"] as const, query.from),
        topic: oneOf(TOPICS, query.topic),
        user,
        company,
      };
    case "disputes":
      return { type, q, offset, replied: query.status === "replied" };
    case "contact":
      return { type, q, offset, all: query.status === "all" };
    case "enquiries":
      return { type, q, offset, status: oneOf(ENQUIRY_STATUSES, query.status) ?? "new" };
    default:
      return { type: "all", q, offset };
  }
}

/** The address values of a view (defaults left out by `inboxHref`). */
export function viewQuery(view: InboxView): InboxQuery {
  const { q } = view;
  const offset = String(view.offset);
  switch (view.type) {
    case "complaints": {
      const { queue, from, topic, user, company } = view;
      return { type: "complaints", queue, from, topic, q, user, company, offset };
    }
    case "disputes":
      return { type: "disputes", status: view.replied ? "replied" : undefined, q, offset };
    case "contact":
      return { type: "contact", status: view.all ? "all" : undefined, q, offset };
    case "enquiries":
      return {
        type: "enquiries",
        status: view.status === "new" ? undefined : view.status,
        q,
        offset,
      };
    default:
      return { q, offset };
  }
}

/** The view's address, on another page or with a conversation open. */
export function viewHref(view: InboxView, changes: { offset?: number; open?: string } = {}) {
  return inboxHref({
    ...viewQuery(view),
    offset: String(changes.offset ?? view.offset),
    open: changes.open,
  });
}

/** True when the view lists finished rows, so its time column says when each was updated. */
export function listsFinished(view: InboxView): boolean {
  return (
    (view.type === "complaints" && view.queue === "resolved") ||
    (view.type === "disputes" && view.replied) ||
    (view.type === "contact" && view.all) ||
    (view.type === "enquiries" && view.status !== "new")
  );
}

/** True when anything beyond the Type's defaults narrows the view. */
export function isFiltered(view: InboxView): boolean {
  if (view.q) return true;
  switch (view.type) {
    case "complaints":
      return Boolean(
        view.from || view.topic || view.user || view.company || view.queue !== "needs_reply",
      );
    case "all":
      return false;
    default:
      return listsFinished(view);
  }
}

/** The Inbox URL with only the values given; the default queue and page are left out. */
export function inboxHref(values: InboxQuery): string {
  return hrefWith(INBOX, {
    ...values,
    queue: values.queue === "needs_reply" ? undefined : values.queue,
    offset: values.offset === "0" ? undefined : values.offset,
  });
}

/** Why a driver is to be contacted, in staff words. */
export function contactPurpose(purpose: string): string {
  return (
    ({ campaign_assignment_offer: "Job offer", earnings_release: "Pay released" } as const)[
      purpose as "campaign_assignment_offer" | "earnings_release"
    ] ?? "Other"
  );
}
