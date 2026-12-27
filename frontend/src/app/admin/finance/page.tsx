import type { Metadata } from "next";
import Link from "next/link";
import { DataTable } from "@/components/staff/data-table";
import { FiguresBand } from "@/components/staff/figures-band";
import { Empty, Unavailable } from "@/components/staff/states";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { moneyFigure, namesTogether, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { WORK_SOURCES } from "@/lib/staff/workspaces";
import { readOldestAcross } from "../work-queue";

export const metadata: Metadata = { title: "Dashboard" };

/** Problems first, then driver pay, then advertiser money: one line per kind of waiting work. */
const KINDS = [
  "failed_payments",
  "payment_alerts",
  "to_pay",
  "bank_checks",
  "corrections",
  "quotes",
  "to_invoice",
  "to_fund",
  "changes_funding",
  "budget_paused",
  "designs_not_printed",
  "refunds_due",
];

type Kind = {
  id: string;
  count: number | undefined;
  oldest: string | undefined;
  /** Its number is known, but the read that has its oldest day failed. */
  dayUnread: boolean;
};

/**
 * Finance's home: the four cash figures the Overview shows, then one line per kind of work
 * waiting, with how many and the day the oldest began. Each line opens the tab that lists
 * exactly that kind.
 */
export default async function FinanceDashboard() {
  const { refusal } = await workspaceAccess("finance");
  if (refusal) return refusal;
  const api = createApiClient(await getSessionToken());

  // Each kind's list comes oldest first, so its first row is the oldest and its total the count.
  const [figures, counts, reads] = await Promise.all([
    api
      .GET("/api/v1/admin/finance-summary")
      .then(({ data }) => data?.figures)
      .catch(adminValueFailure),
    readSourceCounts(),
    readOldestAcross(KINDS, 1),
  ]);
  const kinds: Kind[] = reads.map(({ id, read }) => {
    const count = read?.total ?? sourceCount(counts, id);
    return { id, count, oldest: read?.items[0]?.at, dayUnread: !read && count !== undefined };
  });
  // One whose number still shows below says there that its oldest day is missing.
  const failed = kinds
    .filter((kind) => kind.count === undefined)
    .map((kind) => WORK_SOURCES[kind.id]!.label);

  const money = (value: string | null | undefined) => {
    const text = moneyFigure(value);
    return text === undefined ? undefined : <span className="staff-num">{text}</span>;
  };
  const onHold = moneyFigure(figures?.owed_to_drivers_on_hold);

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
          },
          {
            label: "Owed by advertisers",
            value: money(figures?.owed_by_advertisers),
            href: "/admin/finance/payments?tab=invoices&state=owing&currency=NGN",
          },
          {
            label: "Paid to drivers this month",
            value: money(figures?.paid_to_drivers_this_month),
            href: "/admin/finance/payouts?tab=paid&month=this",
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
      <WaitingForFinance kinds={kinds} failed={failed} />
    </>
  );
}

function WaitingForFinance({ kinds, failed }: { kinds: Kind[]; failed: string[] }) {
  // A kind with nothing waiting is left out; one that can't be counted still shows.
  const waiting = kinds.filter((kind) => kind.count !== 0);
  return (
    <section aria-labelledby="waiting-for-finance" className="mt-8">
      <h2 id="waiting-for-finance" className="staff-section-title">
        Waiting for Finance
      </h2>
      <div className="staff-surface">
        {failed.length ? (
          <Unavailable what={namesTogether(failed)} retryHref="/admin/finance" />
        ) : null}
        <DataTable
          caption="Waiting for Finance"
          rows={waiting}
          rowKey={(kind) => kind.id}
          empty={failed.length ? null : <Empty>Nothing waiting.</Empty>}
          stack="rows"
          columns={[
            {
              key: "kind",
              header: "Kind",
              cell: (kind) => (
                <Link href={WORK_SOURCES[kind.id]!.href} className="staff-row-link font-medium">
                  {WORK_SOURCES[kind.id]!.label}
                </Link>
              ),
            },
            {
              key: "waiting",
              header: "Waiting",
              align: "end",
              phone: "amount",
              cell: (kind) =>
                kind.count === undefined ? NONE : <span className="staff-num">{kind.count}</span>,
            },
            {
              key: "oldest",
              header: "Oldest",
              cell: (kind) => {
                const oldest = kind.dayUnread ? "Unavailable" : shortDay(kind.oldest);
                return oldest ? (
                  <span className="staff-num">
                    <span className="sm:hidden">Oldest </span>
                    {oldest}
                  </span>
                ) : (
                  <span className="max-sm:hidden">{NONE}</span>
                );
              },
            },
          ]}
        />
      </div>
    </section>
  );
}
