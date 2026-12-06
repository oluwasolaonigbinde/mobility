import type { Metadata } from "next";
import Link from "next/link";
import { PortalIcon } from "@/components/brand/portal-icon";
import { DataTable, type Column } from "@/components/staff/data-table";
import { FiguresBand } from "@/components/staff/figures-band";
import { Empty, Unavailable } from "@/components/staff/states";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { moneyFigure, shortDay, waitingFor } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { offsetOf } from "@/lib/staff/query";
import { WORK_SOURCES } from "@/lib/staff/workspaces";
import { readOldestAcross, readQueueSource, type QueueTask } from "../work-queue";

export const metadata: Metadata = { title: "Dashboard" };

const SHOWN = 10;
const PAGE = 25;
/** Problems first: a failed payment is the most urgent thing Finance has. */
const MONEY_OUT = ["failed_payments", "payment_alerts", "to_pay", "bank_checks", "corrections"];
const MONEY_IN = [
  "quotes",
  "to_invoice",
  "to_fund",
  "changes_funding",
  "budget_paused",
  "refunds_due",
];
/** Problems list before everything else. */
const PROBLEMS = new Set(["failed_payments", "payment_alerts"]);

type Row = QueueTask & { source: string; name: string; reason: string; href: string };

async function describe(source: string, tasks: QueueTask[]): Promise<Row[]> {
  return Promise.all(tasks.map(async (task) => ({ ...task, ...(await task.describe()), source })));
}
const oldestFirst = (a: Row, b: Row) =>
  Date.parse(a.at) - Date.parse(b.at) || a.key.localeCompare(b.key);

/**
 * Money out mixes drivers' payments, payout alerts and bank checks: each row says which
 * kind it is. An automatic run's problem is dated, so it reads as past, not as automatic
 * payouts being off now.
 */
function what(row: Row): string {
  if (row.source === "failed_payments") return "Driver payment failed";
  if (row.source === "to_pay") return row.reason.replace(/^To pay · /, "Driver payment to send · ");
  if (row.source === "payment_alerts") {
    const words = row.reason.charAt(0).toLowerCase() + row.reason.slice(1);
    // An alert with no driver is about payouts as a whole (a run, a batch or their health),
    // not one payment; the date keeps it reading as something that happened then.
    return row.name === "Automatic payouts"
      ? `Payouts alert · ${words} on ${shortDay(row.at)}`
      : `Driver payment · ${words}`;
  }
  return row.reason;
}

/** One ledger for every money list: who, what, how long it has waited, and the amount. */
const ledger = (now: Date): Column<Row>[] => [
  {
    key: "name",
    header: "Name",
    cell: (row) => (
      <Link href={row.href} className="staff-row-link font-medium">
        {row.name}
      </Link>
    ),
  },
  { key: "what", header: "What", cell: what },
  {
    key: "waiting",
    header: "Waiting",
    cell: (row) => <span className="staff-num">{waitingFor(row.at, now)}</span>,
  },
  {
    key: "amount",
    header: "Amount",
    align: "end",
    cell: (row) =>
      row.amount ? (
        <span className="staff-num">{moneyFigure(row.amount.value, row.amount.currency)}</span>
      ) : (
        NONE
      ),
  },
];

/** "1 Dec": the start of this month in Nigeria. */
function monthStart(now = new Date()) {
  return `1 ${new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", month: "short" }).format(now)}`;
}

/**
 * Finance's home: the four cash figures the Overview shows, then what waits, split into
 * money going out to drivers and money coming in from advertisers. `?source=` lists one
 * kind in full, so every count has a list that equals it.
 */
export default async function FinanceDashboard({
  searchParams,
}: {
  searchParams: Promise<{ source?: string; offset?: string }>;
}) {
  const { refusal } = await workspaceAccess("finance");
  if (refusal) return refusal;
  const params = await searchParams;
  const selected = [...MONEY_OUT, ...MONEY_IN].find((id) => id === params.source);
  const offset = offsetOf(params.offset);
  const api = createApiClient(await getSessionToken());

  const [figures, counts, out, inward, one] = await Promise.all([
    api
      .GET("/api/v1/admin/finance-summary")
      .then(({ data }) => data?.figures)
      .catch(adminValueFailure),
    readSourceCounts(),
    selected ? undefined : readOldestAcross(MONEY_OUT, SHOWN),
    selected ? undefined : readOldestAcross(MONEY_IN, SHOWN),
    selected ? readQueueSource(selected, PAGE, offset) : undefined,
  ]);

  const money = (value: string | null | undefined, href?: string) => {
    const text = moneyFigure(value);
    if (text === undefined) return undefined;
    return href ? (
      <Link href={href}>
        <span className="staff-num">{text}</span>
        <PortalIcon name="arrow" />
      </Link>
    ) : (
      <span className="staff-num">{text}</span>
    );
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
            value: money(
              figures?.received_this_month,
              "/admin/finance/payments?tab=received&month=this",
            ),
            note: `Advertiser payments recorded since ${month}.`,
          },
          {
            label: "Owed by advertisers",
            value: money(
              figures?.owed_by_advertisers,
              "/admin/finance/payments?tab=invoices&state=owing",
            ),
            note: "Issued invoices not yet paid.",
          },
          {
            label: "Paid to drivers this month",
            value: money(
              figures?.paid_to_drivers_this_month,
              "/admin/finance/payouts?tab=paid&month=this",
            ),
            note: `Payments the bank confirmed since ${month}.`,
          },
          {
            label: "Owed to drivers",
            value: money(figures?.owed_to_drivers),
            note:
              onHold && Number(figures?.owed_to_drivers_on_hold) > 0
                ? `Earned and not yet paid; ${onHold} of it on hold.`
                : "Earned and not yet paid.",
          },
        ]}
      />
      {selected ? (
        <OneSource id={selected} read={one} offset={offset} />
      ) : (
        <div className="staff-cols staff-cols-even mt-8">
          <WaitingList
            id="money-out"
            title="Money out"
            reads={out}
            counts={counts}
            sources={MONEY_OUT}
          />
          <WaitingList
            id="money-in"
            title="Money in"
            reads={inward}
            counts={counts}
            sources={MONEY_IN}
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
  const now = new Date();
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
            columns={ledger(now)}
          />
        )}
        {rows && more.length ? (
          <p className="staff-list-foot">
            {/* One phrase with its links: "See all waiting: To pay (12)". */}
            <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span>See all waiting:</span>
              {more.map((item) => (
                <Link
                  key={item.source}
                  href={`/admin/finance?source=${item.source}`}
                  className="staff-link"
                >
                  {/* One piece of text: the link's flex gap would split "(12)". */}
                  <span>
                    {WORK_SOURCES[item.source]!.label} (
                    <span className="staff-num">{item.total}</span>)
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
  const now = new Date();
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
            columns={ledger(now)}
          />
        )}
      </div>
      {rows && read ? (
        <Pagination total={read.total} limit={PAGE} offset={offset} hrefFor={href} />
      ) : null}
    </section>
  );
}
