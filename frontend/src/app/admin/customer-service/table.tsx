import Link from "next/link";
import type { ReactNode } from "react";
import { DataTable, TableToolbar, type ToolbarFilter } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { Empty, Unavailable } from "@/components/staff/states";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { STAFF_TOPIC } from "@/lib/complaints/labels";
import { counted, readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { moneyFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { noMatch } from "@/lib/staff/query";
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
    waiting: "No messages waiting.",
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

/** What a view says when it has no rows. */
const emptyWords = (view: InboxView) => (view.q ? noMatch(view.q) : EMPTY[view.type][view.status]);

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
      narrow: true,
      value: view.topic ?? "",
      options: [
        { value: "", label: "All" },
        ...TOPICS.map((value) => ({ value, label: STAFF_TOPIC[value] })),
      ],
    },
  ];
}

/** Who a row is from. */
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

/** What a row opens: the conversation, the trip review or the enquiry; a contact is a pop-up. */
function itemHref(view: InboxView, item: Exclude<InboxRow, { kind: "contact" }>): string {
  switch (item.kind) {
    case "complaint":
      return viewHref(view, { open: item.row.id });
    case "dispute":
      return `/admin/compliance/trips/${item.row.fraud_flag_id}`;
    case "enquiry":
      return viewHref(view, { enquiry: item.row.id });
  }
}

/** Who a complaint's side is, in the list's words. */
const partyOf = (item: Extract<InboxRow, { kind: "complaint" }>) =>
  item.row.party === "driver" ? "Driver" : "Company";

/**
 * Who it is from. The name opens the item itself, as the whole row does; what is opened links
 * their record.
 */
function From({ item, view, canRecord }: { item: InboxRow; view: InboxView; canRecord: boolean }) {
  if (item.kind === "contact")
    return (
      <ContactView
        opener="name"
        task={item.row}
        canRecord={canRecord}
        finished={!isOpenTask(item.row)}
      />
    );
  return (
    <>
      <Link href={itemHref(view, item)} className="staff-row-link font-medium">
        {whoOf(item)}
      </Link>
      {item.kind === "complaint" ? (
        // On a phone it leads what the message is about.
        <span className="max-sm:hidden">
          <span className="staff-sub">{partyOf(item)}</span>
        </span>
      ) : item.kind === "enquiry" ? (
        <span className="staff-sub" data-feedback-private>
          {item.row.contact_name}
        </span>
      ) : null}
    </>
  );
}

/** What it is about. On a phone, which has no Type column, the type leads it. */
function About({ item, typed }: { item: InboxRow; typed: boolean }) {
  const phone = (words: string) => <span className="sm:hidden">{words}</span>;
  switch (item.kind) {
    case "complaint":
      return (
        <div className="grid min-w-0 gap-0.5">
          <span>
            {phone(`${partyOf(item)} message, `)}
            {STAFF_TOPIC[item.row.category]}
          </span>
          {item.row.preview ? (
            <span className="staff-inbox-preview">{item.row.preview}</span>
          ) : null}
        </div>
      );
    case "dispute": {
      const row = item.row;
      const day = shortDay(row.trip_started_at);
      const trip = day ? `Trip ${day}` : "Trip";
      const held = moneyFigure(row.held_amount);
      return (
        <div className="grid min-w-0 gap-0.5">
          <span>
            {typed ? null : phone("Trip dispute, ")}
            {row.campaign_name ?? trip}
          </span>
          {row.campaign_name ? <span className="staff-sub">{trip}</span> : null}
          {held ? <span className="staff-sub staff-num">{held} held</span> : null}
        </div>
      );
    }
    case "contact":
      return (
        <div className="grid min-w-0 gap-0.5">
          <span>
            {/* "Other" alone says nothing. */}
            {phone(typed ? "Reason: " : "Driver contact, ")}
            {contactPurpose(item.row.purpose)}
          </span>
          <span className="staff-sub staff-num">{item.row.masked_phone}</span>
        </div>
      );
    case "enquiry":
      return (
        <div className="grid min-w-0 gap-0.5">
          {typed ? null : phone("Enquiry")}
          <EnquiryLine row={item.row} />
        </div>
      );
  }
}

/** The one Inbox table: every kind of work in the same columns; the whole row opens its item. */
export async function InboxTable({ view, can }: { view: InboxView; can: { record: boolean } }) {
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
      <span className="staff-num max-sm:text-muted max-sm:text-sm max-sm:font-normal">
        {/* A phone row has no column names: the day says what it is. */}
        <span className="sm:hidden">{dayWord} </span>
        {value}
      </span>
    ) : (
      NONE
    );
  };
  // A phone row leaves View out: the row and its arrow open the same thing.
  const action = (item: InboxRow): ReactNode => (
    <span className="max-sm:hidden">
      {item.kind === "contact" ? (
        // A finished call opens read only: why and what came of it.
        <ContactView
          opener="view"
          task={item.row}
          canRecord={can.record}
          finished={!isOpenTask(item.row)}
        />
      ) : (
        <Link href={itemHref(view, item)} className="staff-btn staff-btn-secondary">
          View <span className="sr-only">{whoOf(item)}</span>
        </Link>
      )}
    </span>
  );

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
            // Messages have two filters more, and all of them fit one line.
            narrow: view.type === "complaints",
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
              {
                key: "from",
                header: "From",
                cell: (item) => <From item={item} view={view} canRecord={can.record} />,
              },
              // One type chosen: the filter says it.
              ...(selected
                ? []
                : [
                    {
                      key: "type",
                      header: "Type",
                      cell: (item: InboxRow) => (
                        <span className="whitespace-nowrap max-sm:hidden">
                          {TYPE_WORD[item.kind]}
                        </span>
                      ),
                    },
                  ]),
              {
                key: "about",
                header: "About",
                cell: (item) => <About item={item} typed={Boolean(selected)} />,
              },
              { key: "day", header: dayWord, phone: "amount", cell: day },
              { key: "status", header: "Status", cell: (item) => <RowStatus item={item} /> },
              { key: "action", header: "Action", align: "end", cell: action },
            ]}
          />
        )}
        {page ? (
          <ListFoot
            total={page.total}
            limit={PAGE}
            offset={view.offset}
            hrefFor={(offset) => viewHref(view, { offset })}
          />
        ) : null}
      </section>
    </>
  );
}
