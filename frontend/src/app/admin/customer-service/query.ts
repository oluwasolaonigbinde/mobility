import { hrefWith } from "@/lib/staff/query";

export const INBOX = "/admin/customer-service";

export const INBOX_TABS = [
  { id: "complaints", label: "Complaints", source: "complaints" },
  { id: "disputes", label: "Trip disputes", source: "disputes" },
  { id: "contact", label: "Driver contact", source: "contacts" },
  { id: "enquiries", label: "Enquiries", source: "enquiries" },
] as const;
export type InboxTab = (typeof INBOX_TABS)[number]["id"];

/** Everything the Inbox keeps in the address bar. */
export type InboxQuery = {
  tab?: string;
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

/** The Inbox URL with only the values given; the default tab and queue are left out. */
export function inboxHref(values: InboxQuery): string {
  return hrefWith(INBOX, {
    ...values,
    tab: values.tab === "complaints" ? undefined : values.tab,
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
