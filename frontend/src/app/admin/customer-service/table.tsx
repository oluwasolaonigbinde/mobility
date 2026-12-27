import Link from "next/link";
import type { ReactNode } from "react";
import { DataTable, TableToolbar, type ToolbarFilter } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { STAFF_TOPIC } from "@/lib/complaints/labels";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { moneyFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { sumSources } from "@/lib/staff/workspaces";
import { ContactView } from "./contact";
import { EnquiryLine } from "./enquiries";
import {
  INBOX_STATUSES,
  INBOX_TYPES,
  TOPICS,
  contactPurpose,
  inboxHref,
  isFiltered,
  viewHref,
  viewQuery,
  type InboxStatus,
  type InboxView,
} from "./query";
import { PAGE, closedOn, isOpenTask, readView, waitingSince, type InboxRow } from "./sources";
import { RowStatus } from "./status";

export type InboxCan = { handle: boolean; record: boolean; manage: boolean };

const TYPE_WORD: Record<InboxRow["kind"], string> = {
  // A conversation may be a question or a request as well as a complaint (the company record
  // calls them Messages too); the address and API keep "complaints".
  complaint: "Message",
  dispute: "Trip dispute",
  contact: "Driver contact",
  enquiry: "Enquiry",
};
const SEARCH_LABEL: Record<InboxView["type"], string> = {
  all: "Name, company or email",
  complaints: "Driver or company name",
  disputes: "Driver name",
  contact: "Driver name",
  enquiries: "Company, contact or email",
};
/** What each Type says when a Status has no rows (a Type with no Waiting just says so). */
const EMPTY: Record<InboxView["type"], Record<InboxStatus, string>> = {
  all: { open: "Nothing open.", waiting: "Nothing waiting.", closed: "Nothing closed yet." },
  complaints: {
    open: "No open messages.",
    waiting: "No messages waiting on Operations or the customer.",
    closed: "No closed messages.",
  },
  disputes: {
    open: "No open trip disputes.",
    waiting: "No trip disputes waiting.",
    closed: "No closed trip disputes.",
  },
  contact: {
    open: "No drivers to contact.",
    waiting: "No driver contacts waiting.",
    closed: "No closed driver contacts.",
  },
  enquiries: {
    open: "No open enquiries.",
    waiting: "No enquiries waiting.",
    closed: "No closed enquiries.",
  },
};

/** A Type choice with its waiting count, when the count is known. */
const counted = (label: string, count: number | undefined) =>
  count === undefined ? label : `${label} (${count})`;

/** What a view says when it has no rows. */
const emptyWords = (view: InboxView) =>
  view.q ? `No match for "${view.q}".` : EMPTY[view.type][view.status];

/** The Status dropdown, the same for every Type; Messages add From and Topic. */
function filtersOf(view: InboxView): ToolbarFilter[] {
  const status: ToolbarFilter = {
    name: "status",
    label: "Status",
    value: view.status === "open" ? "" : view.status,
    options: INBOX_STATUSES.map((item) => ({
      value: item.value === "open" ? "" : item.value,
      label: item.label,
    })),
  };
  if (view.type !== "complaints") return [status];
  return [
    status,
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

/** Who a row is from, for the View button's full name. */
function whoOf(item: InboxRow): string {
  switch (item.kind) {
    case "complaint":
      return item.row.party_name;
    case "dispute":
    case "contact":
      return item.row.driver_name ?? "Driver";
    case "enquiry":
      return item.row.company;
  }
}

/** What it is about. */
function About({ item }: { item: InboxRow }) {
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
      return <EnquiryLine row={item.row} />;
  }
}

/** The one Inbox table: every kind of work in the same columns, View last. */
export async function InboxTable({ view, can }: { view: InboxView; can: InboxCan }) {
  const [counts, page] = await Promise.all([
    readSourceCounts(),
    readView(createApiClient(await getSessionToken()), view),
  ]);
  const closed = view.status === "closed";
  // Closed lists say when each row closed; the others when its current wait began.
  const dayWord = closed ? "Closed" : "Received";
  const scoped = view.type === "complaints" && Boolean(view.user || view.company);
  const selected = INBOX_TYPES.find((item) => item.id === view.type);
  // The counts are what waits on Customer Service, so they are shown only beside Open.
  const count = (value: number | undefined) => (view.status === "open" ? value : undefined);

  const day = (item: InboxRow): ReactNode => {
    const value = shortDay(closed ? closedOn(item) : waitingSince(item));
    return value ? (
      <span className="staff-num">
        {/* A phone row has no column names: the day says what it is. */}
        <span className="sm:hidden">{dayWord} </span>
        {value}
      </span>
    ) : (
      NONE
    );
  };
  const viewLink = (href: string, item: InboxRow) => (
    <Link href={href} className="staff-btn staff-btn-secondary">
      View <span className="sr-only">{whoOf(item)}</span>
    </Link>
  );
  const action = (item: InboxRow): ReactNode => {
    switch (item.kind) {
      case "complaint":
        return viewLink(viewHref(view, { open: item.row.id }), item);
      case "dispute":
        return viewLink(`/admin/compliance/trips/${item.row.fraud_flag_id}`, item);
      case "contact":
        // A finished call opens read only: who, why and what came of it.
        return (
          <ContactView task={item.row} canRecord={can.record} finished={!isOpenTask(item.row)} />
        );
      case "enquiry":
        return viewLink(viewHref(view, { enquiry: item.row.id }), item);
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
            // One person's or company's conversations are messages only; Clear leaves them.
            options: scoped
              ? [{ value: "complaints", label: "Messages" }]
              : [
                  {
                    value: "",
                    label: counted(
                      "All",
                      count(
                        sumSources(
                          counts,
                          INBOX_TYPES.map((item) => item.source),
                        ),
                      ),
                    ),
                  },
                  ...INBOX_TYPES.map((item) => ({
                    value: item.id,
                    label: counted(item.label, count(sourceCount(counts, item.source))),
                  })),
                ],
          },
          ...filtersOf(view),
        ]}
        clearHref={isFiltered(view) ? inboxHref({ type: viewQuery(view).type }) : undefined}
      />
      <section className="staff-surface" aria-label={selected?.label ?? "Everything"}>
        {!page ? (
          <Unavailable what="the inbox" retryHref={viewHref(view)} />
        ) : (
          <DataTable<InboxRow>
            caption={selected?.label ?? "Everything for Customer Service"}
            rows={page.items}
            rowKey={(item) => `${item.kind}:${item.row.id}`}
            stack="rows"
            empty={<Empty>{emptyWords(view)}</Empty>}
            columns={[
              { key: "from", header: "From", cell: (item) => <From item={item} /> },
              { key: "type", header: "Type", cell: (item) => TYPE_WORD[item.kind] },
              { key: "about", header: "About", cell: (item) => <About item={item} /> },
              { key: "day", header: dayWord, cell: day },
              { key: "status", header: "Status", cell: (item) => <RowStatus item={item} /> },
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
