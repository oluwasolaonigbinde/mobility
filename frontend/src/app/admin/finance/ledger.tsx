import Link from "next/link";
import type { Column } from "@/components/staff/data-table";
import { moneyFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import type { QueueTask } from "../work-queue";

/** Finance's waiting work as one ledger: the Dashboard's lists and the Funding tab share it. */
export type Row = QueueTask & { source: string; name: string; reason: string; href: string };

export async function describe(source: string, tasks: QueueTask[]): Promise<Row[]> {
  return Promise.all(tasks.map(async (task) => ({ ...task, ...(await task.describe()), source })));
}
export const oldestFirst = (a: Row, b: Row) =>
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

/** One ledger for every money list: who, what, since when, and the amount. */
export const ledger: Column<Row>[] = [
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
    // Each kind starts waiting at its own event: the cell names it with its day.
    key: "date",
    header: "Date",
    cell: (row) => (
      <span className="staff-num">
        {row.event} {shortDay(row.at)}
      </span>
    ),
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
