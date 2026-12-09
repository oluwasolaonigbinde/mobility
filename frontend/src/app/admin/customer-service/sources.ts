import { adminValueFailure } from "@/lib/api/admin-read";
import type { ApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { readFirst } from "@/lib/staff/read-first";
import type { InboxView } from "./query";

export type Summary = components["schemas"]["StaffComplaintSummaryRead"];
export type Dispute = components["schemas"]["AdminFraudDisputeRead"];
export type Task = components["schemas"]["ManualContactTaskRead"];
export type Enquiry = components["schemas"]["StaffCampaignEnquiryRead"];

/** One Inbox row, whatever kind of work it is. */
export type InboxRow =
  | { kind: "complaint"; row: Summary }
  | { kind: "dispute"; row: Dispute }
  | { kind: "contact"; row: Task }
  | { kind: "enquiry"; row: Enquiry };
export type InboxPage = { items: InboxRow[]; total: number };

export const PAGE = 25;

type Read = (limit: number, offset: number) => Promise<InboxPage | undefined>;

const page = <T>(items: T[], total: number | null | undefined, wrap: (row: T) => InboxRow) =>
  typeof total === "number" ? { items: items.map(wrap), total } : undefined;

/** What the complaints list is asked for: the Complaints view's filters, or for All those needing a reply. */
export function complaintsQuery(view: InboxView) {
  return view.type === "complaints"
    ? {
        queue: view.queue,
        party: view.from,
        category: view.topic,
        q: view.q,
        user_id: view.user,
        organization_id: view.company,
        oldest_first: view.queue !== "resolved",
      }
    : { queue: "needs_reply" as const, q: view.q, oldest_first: true };
}

/** Each source's read for a view; All reads every source's waiting rows, oldest first. */
function reads(api: ApiClient, view: InboxView): Read[] {
  const { q } = view;
  const complaints = complaintsQuery(view);
  const disputes =
    view.type === "disputes" && view.replied
      ? { status: "replied" as const, q, oldest_first: false }
      : { status: "open" as const, q, oldest_first: true };
  const contacts =
    view.type === "contact" && view.all
      ? { history: false, q }
      : { open_only: true, history: false, q, oldest_first: true };
  const status = view.type === "enquiries" ? view.status : "new";
  const enquiries = { status, q, oldest_first: status === "new" };

  const all: Record<"complaints" | "disputes" | "contact" | "enquiries", Read> = {
    complaints: (limit, offset) =>
      api
        .GET("/api/v1/admin/complaints", { params: { query: { ...complaints, limit, offset } } })
        .then(({ data }) =>
          page(data?.items ?? [], data?.total, (row) => ({ kind: "complaint", row })),
        )
        .catch(adminValueFailure),
    disputes: (limit, offset) =>
      api
        .GET("/api/v1/admin/fraud-disputes", { params: { query: { ...disputes, limit, offset } } })
        .then(({ data }) =>
          page(data?.items ?? [], data?.total, (row) => ({ kind: "dispute", row })),
        )
        .catch(adminValueFailure),
    contact: (limit, offset) =>
      api
        .GET("/api/v1/admin/manual-driver-contact-tasks", {
          params: { query: { ...contacts, limit, offset } },
        })
        .then(({ data }) =>
          page(data?.items ?? [], data?.total, (row) => ({ kind: "contact", row })),
        )
        .catch(adminValueFailure),
    enquiries: (limit, offset) =>
      api
        .GET("/api/v1/admin/campaign-enquiries", {
          params: { query: { ...enquiries, limit, offset } },
        })
        .then(({ data }) =>
          page(data?.items ?? [], data?.total, (row) => ({ kind: "enquiry", row })),
        )
        .catch(adminValueFailure),
  };
  // Fixed order: it also settles equal waiting times in the merged list.
  return view.type === "all"
    ? [all.complaints, all.disputes, all.contact, all.enquiries]
    : [all[view.type]];
}

/**
 * One page of the view. All merges the four sources: each is read far enough to fill this page
 * exactly, and a source that can't be read fails the whole list rather than show part of it.
 */
export async function readView(api: ApiClient, view: InboxView): Promise<InboxPage | undefined> {
  const sources = reads(api, view);
  if (view.type !== "all") return sources[0]!(PAGE, view.offset);
  const lists = await Promise.all(sources.map((read) => readFirst(read, view.offset + PAGE)));
  if (lists.some((list) => !list)) return undefined;
  return {
    total: lists.reduce((sum, list) => sum + list!.total, 0),
    items: mergeOldestFirst(
      lists.map((list) => list!.items),
      view.offset + PAGE,
    ).slice(view.offset),
  };
}

/** When a row started waiting: a conversation's latest message, otherwise when it came in. */
export const waitingSince = (item: InboxRow) =>
  item.kind === "complaint" ? item.row.last_message_at : item.row.created_at;

/**
 * An ISO time as [milliseconds, the rest of the fraction in nanoseconds], so times the API
 * gives in microseconds still order exactly. An unreadable time sorts last.
 */
function instant(iso: string): [number, number] {
  const fraction = /T[^.]*\.(\d+)/.exec(iso)?.[1] ?? "";
  const ms = Date.parse(fraction ? iso.replace(`.${fraction}`, `.${fraction.slice(0, 3)}`) : iso);
  return [Number.isFinite(ms) ? ms : Infinity, Number(fraction.slice(3, 9).padEnd(6, "0"))];
}

/** Negative when `a` is earlier than `b`, 0 when they are the same instant. */
export function compareTimes(a: string, b: string): number {
  const [msA, restA] = instant(a);
  const [msB, restB] = instant(b);
  if (msA !== msB) return msA < msB ? -1 : 1;
  return Math.sign(restA - restB);
}

/**
 * The first `count` rows of several oldest-first lists as one oldest-first list. Each list keeps
 * its own order: the earliest head is taken each time, and an equal time goes to the list given
 * first.
 */
export function mergeOldestFirst(lists: InboxRow[][], count: number): InboxRow[] {
  const heads = lists.map(() => 0);
  const merged: InboxRow[] = [];
  while (merged.length < count) {
    let pick = -1;
    lists.forEach((list, index) => {
      const head = list[heads[index]!];
      if (!head) return;
      if (
        pick < 0 ||
        compareTimes(waitingSince(head), waitingSince(lists[pick]![heads[pick]!]!)) < 0
      )
        pick = index;
    });
    if (pick < 0) break;
    merged.push(lists[pick]![heads[pick]!]!);
    heads[pick] = heads[pick]! + 1;
  }
  return merged;
}
