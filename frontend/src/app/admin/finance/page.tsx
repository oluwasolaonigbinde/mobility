import type { Metadata } from "next";
import Link from "next/link";
import { DataTable } from "@/components/staff/data-table";
import { FiguresBand } from "@/components/staff/figures-band";
import { Empty, Unavailable } from "@/components/staff/states";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { moneyFigure } from "@/lib/staff/format";
import { offsetOf } from "@/lib/staff/query";
import { FUNDING_SOURCES, WORK_SOURCES } from "@/lib/staff/workspaces";
import { readOldestAcross, readQueueSource } from "../work-queue";
import { describe, ledger, oldestFirst, type Row } from "./ledger";

export const metadata: Metadata = { title: "Dashboard" };

const SHOWN = 10;
const PAGE = 25;
/** Problems first: a failed payment is the most urgent thing Finance has. */
const DRIVER_WORK = ["failed_payments", "payment_alerts", "to_pay", "bank_checks", "corrections"];
const ADVERTISER_WORK = [
  "quotes",
  "to_invoice",
  "to_fund",
  "changes_funding",
  "budget_paused",
  "refunds_due",
];
/** Problems list before everything else. */
const PROBLEMS = new Set(["failed_payments", "payment_alerts"]);

/** Funding work lives on Advertiser payments' Funding tab; every other kind lists here in full. */
const seeAllHref = (source: string) =>
  (FUNDING_SOURCES as readonly string[]).includes(source)
    ? WORK_SOURCES[source]!.href
    : `/admin/finance?source=${source}`;

/** "1 Dec": the start of this month in Nigeria. */
function monthStart(now = new Date()) {
  return `1 ${new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", month: "short" }).format(now)}`;
}

/**
 * Finance's home: the four cash figures the Overview shows, then what waits, split as the
 * menu splits it: driver payouts work and advertiser payments work (a refund is advertiser
 * work though the money goes out). `?source=` lists one kind in full, so every count has a
 * list that equals it.
 */
export default async function FinanceDashboard({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; offset?: string }>;
}) {
  const { refusal } = await workspaceAccess("finance");
  if (refusal) return refusal;
  const params = await searchParams;
  const selected = [...DRIVER_WORK, ...ADVERTISER_WORK].find((id) => id === params.source);
  const offset = offsetOf(params.offset);
  const api = createApiClient(await getSessionToken());

  const [figures, counts, out, inward, one] = await Promise.all([
    api
      .GET("/api/v1/admin/finance-summary")
      .then(({ data }) => data?.figures)
      .catch(adminValueFailure),
    readSourceCounts(),
    selected ? undefined : readOldestAcross(DRIVER_WORK, SHOWN),
    selected ? undefined : readOldestAcross(ADVERTISER_WORK, SHOWN),
    selected ? readQueueSource(selected, PAGE, offset) : undefined,
  ]);

  const money = (value: string | null | undefined) => {
    const text = moneyFigure(value);
    return text === undefined ? undefined : <span className="staff-num">{text}</span>;
  };
  const onHold = moneyFigure(figures?.owed_to_drivers_on_hold);
  const month = monthStart();

  return (
    <>
      <div className="staff-skyline" aria-hidden="true" />
      <header className="staff-head">
        <h1>Dashboard</h1>
      </header>
      <FiguresBand
        label="Cash"
        figures={[
          {
            label: "Received this month",
            value: money(figures?.received_this_month),
            href: "/admin/finance/payments?tab=received&month=this",
            note: `Advertiser payments recorded since ${month}.`,
          },
          {
            label: "Owed by advertisers",
            value: money(figures?.owed_by_advertisers),
            href: "/admin/finance/payments?tab=invoices&state=owing&currency=NGN",
            note: "Issued invoices not yet paid.",
          },
          {
            label: "Paid to drivers this month",
            value: money(figures?.paid_to_drivers_this_month),
            href: "/admin/finance/payouts?tab=paid&month=this",
            note: `Payments the bank confirmed since ${month}.`,
          },
          {
            // No list holds exactly this total (To pay nets money owed back), so it stays plain.
            label: "Earned, not yet paid",
            value: money(figures?.owed_to_drivers),
            note:
              onHold && Number(figures?.owed_to_drivers_on_hold) > 0
                ? `${onHold} of it on hold.`
                : undefined,
          },
        ]}
      />
      {selected ? (
        <OneSource id={selected} read={one} offset={offset} />
      ) : (
        // One list above the other at every width: a four-column ledger needs the page's full
        // width (at most 1120 px), so two side by side would cut the amounts or scroll sideways.
        <div className="mt-8 grid grid-cols-1 gap-8">
          <WaitingList
            id="driver-payouts"
            title="Driver payouts"
            reads={out}
            counts={counts}
            sources={DRIVER_WORK}
          />
          <WaitingList
            id="advertiser-payments"
            title="Advertiser payments"
            reads={inward}
            counts={counts}
            sources={ADVERTISER_WORK}
          />
        </div>
      )}
    </>
  );
}

async function WaitingList({
  id,
  title,
  reads,
  counts,
  sources,
}: {
  id: string;
  title: string;
  reads: Awaited<ReturnType<typeof readOldestAcross>> | undefined;
  counts: Awaited<ReturnType<typeof readSourceCounts>>;
  sources: string[];
}) {
  let rows: Row[] | undefined;
  try {
    rows = reads
      ? (
          await Promise.all(
            reads.map((read) => (read.read ? describe(read.id, read.read.items) : [])),
          )
        )
          .flat()
          .sort((a, b) => {
            // Problems before everything else, then oldest first.
            const rank = (row: Row) => (PROBLEMS.has(row.source) ? 0 : 1);
            return rank(a) - rank(b) || oldestFirst(a, b);
          })
      : undefined;
  } catch (error) {
    rows = adminValueFailure(error);
  }
  const failed = (reads ?? [])
    .filter((read) => !read.read)
    .map((read) => WORK_SOURCES[read.id]!.label);
  const totals = sources.map((source) => ({
    source,
    total:
      (reads ?? []).find((read) => read.id === source)?.read?.total ?? sourceCount(counts, source),
  }));
  const total = totals.every((item) => item.total !== undefined)
    ? totals.reduce((sum, item) => sum + item.total!, 0)
    : undefined;
  // The list shows the first rows across every source, so a source can be cut even when
  // all of its rows were read: offer its full list whenever fewer of its rows show than it counts.
  const shown = rows?.slice(0, SHOWN) ?? [];
  const more = totals.filter(
    (item) => (item.total ?? 0) > shown.filter((row) => row.source === item.source).length,
  );
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="staff-section-title">
        {title}
        {total ? (
          <>
            {" "}
            <span className="staff-title-count">{total} waiting</span>
          </>
        ) : null}
      </h2>
      <div className="staff-surface">
        {failed.length ? (
          <Unavailable retryHref="/admin/finance">
            Couldn&apos;t load {failed.join(", ")}
          </Unavailable>
        ) : null}
        {!rows ? (
          <Unavailable retryHref="/admin/finance" />
        ) : !rows.length ? (
          failed.length ? null : (
            <Empty>Nothing waiting.</Empty>
          )
        ) : (
          <DataTable
            caption={title}
            rows={shown}
            rowKey={(row) => row.key}
            empty={null}
            stack="rows"
            columns={ledger}
          />
        )}
        {rows && more.length ? (
          <p className="staff-list-foot">
            {/* "Showing 10 of 13. Full lists: To pay, all 10": the first count matches the
                heading's, each link's count is its own list's. */}
            <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span>
                {total ? (
                  <>
                    Showing <span className="staff-num">{shown.length}</span> of{" "}
                    <span className="staff-num">{total}</span>.{" "}
                  </>
                ) : null}
                Full lists:
              </span>
              {more.map((item) => (
                <Link key={item.source} href={seeAllHref(item.source)} className="staff-link">
                  {/* One piece of text: the link's flex gap would split the count. */}
                  <span>
                    {WORK_SOURCES[item.source]!.label}, all{" "}
                    <span className="staff-num">{item.total}</span>
                  </span>
                </Link>
              ))}
            </span>
          </p>
        ) : null}
      </div>
    </section>
  );
}

async function OneSource({
  id,
  read,
  offset,
}: {
  id: string;
  read: Awaited<ReturnType<typeof readQueueSource>>;
  offset: number;
}) {
  let rows: Row[] | undefined;
  try {
    rows = read ? await describe(id, read.items) : undefined;
  } catch (error) {
    rows = adminValueFailure(error);
  }
  const href = (next: number) => `/admin/finance?source=${id}${next ? `&offset=${next}` : ""}`;
  return (
    <section aria-labelledby="one-source" className="mt-8">
      <div className="staff-section-head">
        <h2 id="one-source" className="staff-section-title">
          {WORK_SOURCES[id]!.label}
        </h2>
        <Link href="/admin/finance" className="staff-link">
          Clear
        </Link>
      </div>
      <div className="staff-surface">
        {!rows ? (
          <Unavailable retryHref={href(offset)} />
        ) : (
          <DataTable
            caption={WORK_SOURCES[id]!.label}
            rows={rows}
            rowKey={(row) => row.key}
            empty={<Empty>Nothing waiting.</Empty>}
            stack="rows"
            columns={ledger}
          />
        )}
      </div>
      {rows && read ? (
        <Pagination total={read.total} limit={PAGE} offset={offset} hrefFor={href} />
      ) : null}
    </section>
  );
}
