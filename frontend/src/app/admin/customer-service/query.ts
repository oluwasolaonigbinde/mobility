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
  /** complaints, disputes, contact or enquiries; none is All. */
  type?: string;
  /** waiting or closed; none is Open. The same three choices for every Type. */
  status?: string;
  from?: string;
  topic?: string;
  q?: string;
  /** One person's or one company's conversations (from their record page). */
  user?: string;
  company?: string;
  /** A conversation shown alone. */
  open?: string;
  /** A website enquiry shown alone. */
  enquiry?: string;
  offset?: string;
};

/** The Status choices, the same for every Type: Open is the default and has no address value. */
export const INBOX_STATUSES = [
  { value: "open", label: "Open" },
  { value: "waiting", label: "Waiting" },
  { value: "closed", label: "Closed" },
] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number]["value"];
export const TOPICS = Object.keys(STAFF_TOPIC) as Category[];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuid = (value: string | undefined) => (value && UUID.test(value) ? value : undefined);

/** What the table shows: the chosen Type and Status, with the filters that belong to the Type. */
export type InboxView = { q?: string; offset: number; status: InboxStatus } & (
  | { type: "all" | "disputes" | "contact" | "enquiries" }
  | {
      type: "complaints";
      from?: "driver" | "advertiser";
      topic?: Category;
      user?: string;
      company?: string;
    }
);

/**
 * The view an address asks for. A value the Inbox doesn't know falls back to the default;
 * a person or company named by a record page always means Complaints.
 */
export function inboxView(query: InboxQuery): InboxView {
  const q = searchOf(query.q);
  const offset = offsetOf(query.offset);
  const status =
    oneOf(
      INBOX_STATUSES.map((item) => item.value),
      query.status,
    ) ?? "open";
  const user = uuid(query.user);
  const company = uuid(query.company);
  const type =
    user || company ? "complaints" : INBOX_TYPES.find((item) => item.id === query.type)?.id;
  if (type === "complaints")
    return {
      type,
      status,
      q,
      offset,
      from: oneOf(["driver", "advertiser"] as const, query.from),
      topic: oneOf(TOPICS, query.topic),
      user,
      company,
    };
  return { type: type ?? "all", status, q, offset };
}

/** The address values of a view (defaults left out by `inboxHref`). */
export function viewQuery(view: InboxView): InboxQuery {
  const { q, status } = view;
  const offset = String(view.offset);
  const type = view.type === "all" ? undefined : view.type;
  if (view.type === "complaints") {
    const { from, topic, user, company } = view;
    return { type, status, from, topic, q, user, company, offset };
  }
  return { type, status, q, offset };
}

/** The view's address, on another page or with a conversation or enquiry open. */
export function viewHref(
  view: InboxView,
  changes: { offset?: number; open?: string; enquiry?: string } = {},
) {
  return inboxHref({
    ...viewQuery(view),
    offset: String(changes.offset ?? view.offset),
    open: changes.open,
    enquiry: changes.enquiry,
  });
}

/** True when anything beyond the Type's defaults narrows the view. */
export function isFiltered(view: InboxView): boolean {
  if (view.q || view.status !== "open") return true;
  return (
    view.type === "complaints" && Boolean(view.from || view.topic || view.user || view.company)
  );
}

/** The Inbox URL with only the values given; the default status and page are left out. */
export function inboxHref(values: InboxQuery): string {
  return hrefWith(INBOX, {
    ...values,
    status: values.status === "open" ? undefined : values.status,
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
