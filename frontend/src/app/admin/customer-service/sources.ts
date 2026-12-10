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

export type Read = (limit: number, offset: number) => Promise<InboxPage | undefined>;

const page = <T>(items: T[], total: number | null | undefined, wrap: (row: T) => InboxRow) =>
  typeof total === "number" ? { items: items.map(wrap), total } : undefined;

/** A complaints queue the API keeps; the Inbox's Waiting is two of them. */
type Queue = "needs_reply" | "with_operations" | "waiting" | "resolved";
const QUEUES: Record<InboxView["status"], Queue[]> = {
  open: ["needs_reply"],
  waiting: ["with_operations", "waiting"],
  closed: ["resolved"],
};

/** What the complaints list is asked for, once per queue the view's Status covers. */
export function complaintsQueries(view: InboxView) {
  const oldest_first = view.status !== "closed";
  return QUEUES[view.status].map((queue) =>
    view.type === "complaints"
      ? {
          queue,
          party: view.from,
          category: view.topic,
          q: view.q,
          user_id: view.user,
          organization_id: view.company,
          oldest_first,
        }
      : { queue, q: view.q, oldest_first },
  );
}

/** A task still waiting for someone to call the driver. */
export const isOpenTask = (task: Task) => task.status === "open" && !task.completed_at;

/** The reads behind the complaints of a view (one per queue); none for the other Types. */
export function complaintReads(api: ApiClient, view: InboxView): Read[] {
  if (view.type !== "complaints" && view.type !== "all") return [];
  return complaintsQueries(view).map(
    (query) => (limit, offset) =>
      api
        .GET("/api/v1/admin/complaints", { params: { query: { ...query, limit, offset } } })
        .then(({ data }) =>
          page(data?.items ?? [], data?.total, (row) => ({ kind: "complaint", row })),
        )
        .catch(adminValueFailure),
  );
}

/**
 * Each source's reads for a view, in a fixed order that also settles equal times in a merged
 * list. Open is what waits on Customer Service; Waiting is only complaints (with Operations,
 * or waiting on the customer); Closed is what was finished.
 */
function reads(api: ApiClient, view: InboxView): Read[] {
  const { q, status } = view;
  const wants = (type: InboxView["type"]) => view.type === "all" || view.type === type;
  const sources: Read[] = [...complaintReads(api, view)];

  if (wants("disputes") && status !== "waiting") {
    const query =
      status === "closed"
        ? { status: "replied" as const, q, oldest_first: false }
        : { status: "open" as const, q, oldest_first: true };
    sources.push((limit, offset) =>
      api
        .GET("/api/v1/admin/fraud-disputes", { params: { query: { ...query, limit, offset } } })
        .then(({ data }) =>
          page(data?.items ?? [], data?.total, (row) => ({ kind: "dispute", row })),
        )
        .catch(adminValueFailure),
    );
  }

  if (wants("contact") && status !== "waiting") {
    const contacts: Read = (limit, offset) =>
      api
        .GET("/api/v1/admin/manual-driver-contact-tasks", {
          params: {
            query:
              status === "closed"
                ? { history: false, q, limit, offset }
                : { open_only: true, history: false, q, oldest_first: true, limit, offset },
          },
        })
        .then(({ data }) =>
          page(data?.items ?? [], data?.total, (row) => ({ kind: "contact", row })),
        )
        .catch(adminValueFailure);
    sources.push(status === "closed" ? doneOnly(contacts) : contacts);
  }

  if (wants("enquiries") && status !== "waiting")
    for (const which of status === "closed" ? (["added", "closed"] as const) : (["new"] as const))
      sources.push((limit, offset) =>
        api
          .GET("/api/v1/admin/campaign-enquiries", {
            params: { query: { status: which, q, oldest_first: which === "new", limit, offset } },
          })
          .then(({ data }) =>
            page(data?.items ?? [], data?.total, (row) => ({ kind: "enquiry", row })),
          )
          .catch(adminValueFailure),
      );

  return sources;
}

/**
 * The finished contact tasks. The API lists open and finished tasks together, newest first,
 * so the whole list is read once and the finished ones kept in its order.
 */
function doneOnly(read: Read): Read {
  let everything: Promise<InboxPage | undefined> | undefined;
  return async (limit, offset) => {
    everything ??= readFirst(read, Infinity);
    const all = await everything;
    if (!all) return undefined;
    const done = all.items.filter((item) => item.kind === "contact" && !isOpenTask(item.row));
    return { items: done.slice(offset, offset + limit), total: done.length };
  };
}

/**
 * Several reads as one: each is read far enough to fill the page exactly and the rows merged,
 * oldest wait first (newest close first for Closed). A read that fails fails the whole list
 * rather than show part of it.
 */
export function combined(sources: Read[], closed: boolean): Read {
  if (sources.length === 1) return sources[0]!;
  return async (limit, offset) => {
    const lists = await Promise.all(sources.map((read) => readFirst(read, offset + limit)));
    if (lists.some((list) => !list)) return undefined;
    return {
      total: lists.reduce((sum, list) => sum + list!.total, 0),
      items: mergeRows(
        lists.map((list) => list!.items),
        offset + limit,
        closed,
      ).slice(offset),
    };
  };
}

/** One page of the view. */
export function readView(api: ApiClient, view: InboxView): Promise<InboxPage | undefined> {
  return combined(reads(api, view), view.status === "closed")(PAGE, view.offset);
}

/** When a finished row was finished: resolved, replied, called, added or closed. */
export function closedOn(item: InboxRow): string | null {
  switch (item.kind) {
    case "complaint":
      return item.row.resolved_at;
    case "dispute":
      return item.row.replied_at;
    case "contact":
      return item.row.completed_at;
    case "enquiry":
      return item.row.converted_at ?? item.row.closed_at;
  }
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

/** True when row `a` comes before row `b`: the older wait, or for Closed the newer close. */
function before(a: InboxRow, b: InboxRow, closed: boolean): boolean {
  if (!closed) return compareTimes(waitingSince(a), waitingSince(b)) < 0;
  const [atA, atB] = [closedOn(a), closedOn(b)];
  // A row without a close time goes after those with one.
  if (!atA) return false;
  if (!atB) return true;
  return compareTimes(atA, atB) > 0;
}

/**
 * The first `count` rows of several lists as one list. Each list keeps its own order: the
 * head that comes first is taken each time, and a tie goes to the list given first.
 */
export function mergeRows(lists: InboxRow[][], count: number, closed = false): InboxRow[] {
  const heads = lists.map(() => 0);
  const merged: InboxRow[] = [];
  while (merged.length < count) {
    let pick = -1;
    lists.forEach((list, index) => {
      const head = list[heads[index]!];
      if (!head) return;
      if (pick < 0 || before(head, lists[pick]![heads[pick]!]!, closed)) pick = index;
    });
    if (pick < 0) break;
    merged.push(lists[pick]![heads[pick]!]!);
    heads[pick] = heads[pick]! + 1;
  }
  return merged;
}
