import Link from "next/link";
import type { ReactNode } from "react";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, TableToolbar, type ToolbarFilter } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { STAFF_STATUS, STAFF_TOPIC } from "@/lib/complaints/labels";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { moneyFigure, shortDay, waitingFor } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { sumSources } from "@/lib/staff/workspaces";
import { RecordOutcome, isOpenTask, outcomeWords } from "./contact";
import { EnquiryActions, EnquiryText } from "./enquiries";
import {
  COMPLAINT_QUEUES,
  INBOX_TYPES,
  TOPICS,
  contactPurpose,
  inboxHref,
  isFiltered,
  listsFinished,
  viewHref,
  viewQuery,
  type ComplaintQueue,
  type InboxView,
} from "./query";
import { PAGE, readView, waitingSince, type InboxRow, type Summary } from "./sources";

export type InboxCan = { handle: boolean; record: boolean; manage: boolean };

const TYPE_WORD: Record<InboxRow["kind"], string> = {
  complaint: "Complaint",
  dispute: "Trip dispute",
  contact: "Driver contact",
  enquiry: "Enquiry",
};
const REVIEW: Record<string, string> = {
  open: "For review",
  confirmed: "Problem confirmed",
  dismissed: "Cleared",
};
const SEARCH_LABEL: Record<InboxView["type"], string> = {
  all: "Name, company or email",
  complaints: "Driver or company name",
  disputes: "Driver name",
  contact: "Driver name",
  enquiries: "Company, contact or email",
};
const COMPLAINTS_EMPTY: Record<ComplaintQueue, string> = {
  needs_reply: "No conversations need a reply.",
  with_operations: "No cancellation requests with Operations.",
  waiting: "No conversations waiting on them.",
  resolved: "No resolved conversations.",
};

/** A Type choice with its waiting count, when the count is known. */
const counted = (label: string, count: number | undefined) =>
  count === undefined ? label : `${label} (${count})`;

/** What a view says when it has no rows. */
function emptyWords(view: InboxView): string {
  if (view.q) return `No match for "${view.q}".`;
  switch (view.type) {
    case "complaints":
      return COMPLAINTS_EMPTY[view.queue];
    case "disputes":
      return view.replied ? "No replied disputes." : "No disputes waiting.";
    case "contact":
      return view.all ? "No contact tasks." : "No drivers to contact.";
    case "enquiries":
      return {
        new: "No new enquiries.",
        added: "No enquiries added yet.",
        closed: "No closed enquiries.",
      }[view.status];
    default:
      return "Nothing waiting.";
  }
}

/** The Status dropdown of the chosen Type (and, for Complaints, From and Topic); none for All. */
function statusFilters(view: InboxView): ToolbarFilter[] {
  switch (view.type) {
    case "complaints":
      return [
        {
          name: "queue",
          label: "Status",
          value: view.queue === "needs_reply" ? "" : view.queue,
          options: COMPLAINT_QUEUES.map((item) => ({
            value: item.value === "needs_reply" ? "" : item.value,
            label: item.label,
          })),
        },
        {
          name: "from",
          label: "From",
          phone: "more",
          value: view.from ?? "",
          options: [
            { value: "", label: "All" },
            { value: "driver", label: "Drivers" },
            { value: "advertiser", label: "Companies" },
          ],
        },
        {
          name: "topic",
          label: "Topic",
          phone: "more",
          value: view.topic ?? "",
          options: [
            { value: "", label: "All" },
            ...TOPICS.map((value) => ({ value, label: STAFF_TOPIC[value] })),
          ],
        },
      ];
    case "disputes":
      return [
        {
          name: "status",
          label: "Status",
          value: view.replied ? "replied" : "",
          options: [
            { value: "", label: "Waiting" },
            { value: "replied", label: "Replied" },
          ],
        },
      ];
    case "contact":
      return [
        {
          name: "status",
          label: "Status",
          value: view.all ? "all" : "",
          options: [
            { value: "", label: "Open" },
            { value: "all", label: "All" },
          ],
        },
      ];
    case "enquiries":
      return [
        {
          name: "status",
          label: "Status",
          value: view.status === "new" ? "" : view.status,
          options: [
            { value: "", label: "New" },
            { value: "added", label: "Added" },
            { value: "closed", label: "Closed" },
          ],
        },
      ];
    default:
      return [];
  }
}

/** A conversation is Customer Service's to answer: open and not with Operations. */
const needsReply = (row: Summary) => row.status === "open" && !row.with_operations;

/** The day a finished row finished; for a row still open, the day it came in. */
function finishedOn(item: InboxRow): string | null | undefined {
  switch (item.kind) {
    case "complaint":
      return item.row.resolved_at ?? item.row.last_message_at;
    case "dispute":
      return item.row.replied_at ?? item.row.created_at;
    case "contact":
      return item.row.completed_at ?? item.row.created_at;
    case "enquiry":
      return (
        (item.row.status === "added" ? item.row.converted_at : item.row.closed_at) ??
        item.row.created_at
      );
  }
}

/** Who it is from, linked to their record when they have one, and what they are. */
function From({ item }: { item: InboxRow }) {
  const name = (text: string, href: string | null | undefined) =>
    href ? (
      <Link href={href} className="staff-row-link font-medium">
        {text}
      </Link>
    ) : (
      <span className="font-medium">{text}</span>
    );
  const driver = (id: string) => `/admin/drivers/${id}`;
  switch (item.kind) {
    case "complaint": {
      const row = item.row;
      const href =
        row.party === "driver"
          ? row.driver_profile_id && driver(row.driver_profile_id)
          : row.advertiser_organization_id && `/admin/companies/${row.advertiser_organization_id}`;
      return (
        <>
          {name(row.party_name, href)}
          <span className="staff-sub">{row.party === "driver" ? "Driver" : "Company"}</span>
        </>
      );
    }
    case "dispute":
    case "contact":
      return (
        <>
          {name(item.row.driver_name ?? "Driver", driver(item.row.driver_profile_id))}
          <span className="staff-sub">Driver</span>
        </>
      );
    case "enquiry":
      return (
        <>
          {name(
            item.row.company,
            item.row.organization_id && `/admin/companies/${item.row.organization_id}`,
          )}
          <span className="staff-sub" data-feedback-private>
            {item.row.contact_name}
          </span>
        </>
      );
  }
}

/** What it is about. */
function Topic({ item }: { item: InboxRow }) {
  switch (item.kind) {
    case "complaint":
      return (
        <div className="grid min-w-0 gap-0.5">
          <span>{STAFF_TOPIC[item.row.category]}</span>
          {item.row.preview ? (
            <span className="staff-inbox-preview">{item.row.preview}</span>
          ) : null}
        </div>
      );
    case "dispute": {
      const row = item.row;
      const day = shortDay(row.trip_started_at);
      const held = moneyFigure(row.held_amount);
      return (
        <div className="grid min-w-0 gap-0.5">
          <span>
            {[day ? `Trip ${day}` : "Trip", row.campaign_name].filter(Boolean).join(" · ")}
          </span>
          {held ? <span className="staff-sub staff-num">{held} held</span> : null}
        </div>
      );
    }
    case "contact":
      return (
        <div className="grid min-w-0 gap-0.5">
          <span>
            {/* A phone row has no column names: "Other" alone says nothing. */}
            <span className="sm:hidden">Why: </span>
            {contactPurpose(item.row.purpose)}
          </span>
          <span className="staff-sub staff-num">{item.row.masked_phone}</span>
        </div>
      );
    case "enquiry":
      return <EnquiryText row={item.row} />;
  }
}

function Status({ item }: { item: InboxRow }) {
  const chip = (label: string, tone?: ChipTone) => <Chip tone={tone}>{label}</Chip>;
  switch (item.kind) {
    case "complaint": {
      const row = item.row;
      if (row.with_operations) return chip("With Operations", "gold");
      return chip(STAFF_STATUS[row.status], row.status === "resolved" ? "green" : undefined);
    }
    case "dispute": {
      const row = item.row;
      const review = row.flag_status ? REVIEW[row.flag_status] : undefined;
      const note = [review, row.flag_reason_label].filter(Boolean).join(" · ");
      return (
        <span className="grid justify-items-start gap-1">
          {row.status === "replied" ? chip("Replied", "green") : chip("Waiting")}
          {note ? <span className="staff-sub">{note}</span> : null}
        </span>
      );
    }
    case "contact":
      return isOpenTask(item.row)
        ? chip("Open")
        : chip(
            outcomeWords(item.row.completion_outcome),
            item.row.completion_outcome === "reached" ? "green" : undefined,
          );
    case "enquiry":
      return item.row.status === "added"
        ? chip("Added", "green")
        : chip(item.row.status === "closed" ? "Closed" : "New");
  }
}

/** The one Inbox table: every kind of work in the same columns, the action last. */
export async function InboxTable({ view, can }: { view: InboxView; can: InboxCan }) {
  const [counts, page] = await Promise.all([
    readSourceCounts(),
    readView(createApiClient(await getSessionToken()), view),
  ]);
  const finished = listsFinished(view);
  const timeWord = finished ? "Updated" : "Waiting";
  const now = new Date();
  const scoped = view.type === "complaints" && Boolean(view.user || view.company);
  const selected = INBOX_TYPES.find((item) => item.id === view.type);

  const time = (item: InboxRow): ReactNode => {
    const value = finished ? shortDay(finishedOn(item)) : waitingFor(waitingSince(item), now);
    return value ? (
      <span className="staff-num">
        {/* A phone row has no column names: the time says what it is. */}
        <span className="sm:hidden">{timeWord} </span>
        {value}
      </span>
    ) : (
      NONE
    );
  };
  const action = (item: InboxRow): ReactNode => {
    switch (item.kind) {
      case "complaint": {
        const reply = can.handle && needsReply(item.row);
        return (
          <Link
            href={viewHref(view, { open: item.row.id })}
            className="staff-btn staff-btn-secondary"
          >
            {reply ? "Reply" : "Open"}
          </Link>
        );
      }
      case "dispute":
        return (
          <Link
            href={`/admin/compliance/trips/${item.row.fraud_flag_id}`}
            className="staff-btn staff-btn-secondary"
          >
            Review
          </Link>
        );
      case "contact":
        return can.record && isOpenTask(item.row) ? <RecordOutcome task={item.row} /> : null;
      case "enquiry":
        return can.manage && item.row.status === "new" ? <EnquiryActions row={item.row} /> : null;
    }
  };

  const hidden: Record<string, string> = {};
  if (view.type === "complaints" && view.user) hidden.user = view.user;
  if (view.type === "complaints" && view.company) hidden.company = view.company;

  return (
    <>
      <TableToolbar
        label="Find in the Inbox"
        q={view.q ?? ""}
        searchLabel={SEARCH_LABEL[view.type]}
        autoApply
        hidden={hidden}
        filters={[
          {
            name: "type",
            label: "Type",
            value: view.type === "all" ? "" : view.type,
            // One person's or company's conversations are complaints only; Clear leaves them.
            options: scoped
              ? [{ value: "complaints", label: "Complaints" }]
              : [
                  {
                    value: "",
                    label: counted(
                      "All",
                      sumSources(
                        counts,
                        INBOX_TYPES.map((item) => item.source),
                      ),
                    ),
                  },
                  ...INBOX_TYPES.map((item) => ({
                    value: item.id,
                    label: counted(item.label, sourceCount(counts, item.source)),
                  })),
                ],
          },
          ...statusFilters(view),
        ]}
        clearHref={isFiltered(view) ? inboxHref({ type: viewQuery(view).type }) : undefined}
      />
      <section className="staff-surface" aria-label={selected?.label ?? "Everything waiting"}>
        {!page ? (
          <Unavailable retryHref={viewHref(view)} />
        ) : (
          <DataTable<InboxRow>
            caption={selected?.label ?? "Everything waiting on Customer Service"}
            rows={page.items}
            rowKey={(item) => `${item.kind}:${item.row.id}`}
            stack="rows"
            empty={<Empty>{emptyWords(view)}</Empty>}
            columns={[
              { key: "from", header: "From", cell: (item) => <From item={item} /> },
              { key: "type", header: "Type", cell: (item) => TYPE_WORD[item.kind] },
              { key: "topic", header: "Topic", cell: (item) => <Topic item={item} /> },
              { key: "status", header: "Status", cell: (item) => <Status item={item} /> },
              { key: "time", header: timeWord, align: "end", cell: time },
              { key: "action", header: "Action", align: "end", cell: action },
            ]}
          />
        )}
      </section>
      {page ? (
        <Pagination
          total={page.total}
          limit={PAGE}
          offset={view.offset}
          hrefFor={(offset) => viewHref(view, { offset })}
        />
      ) : null}
    </>
  );
}
