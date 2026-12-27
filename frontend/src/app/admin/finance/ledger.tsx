import Link from "next/link";
import type { Column } from "@/components/staff/data-table";
import { moneyFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import type { QueueTask, QueueWords } from "../work-queue";

/** Finance's waiting work as one ledger: the Funding tab's rows. */
export type Row = QueueTask & QueueWords & { source: string };

export async function describe(source: string, tasks: QueueTask[]): Promise<Row[]> {
  return Promise.all(tasks.map(async (task) => ({ ...task, ...(await task.describe()), source })));
}

/** What a row says after its kind, its first line: the chosen chip already names that. */
const details = (row: Row) => row.lines.slice(1).join(", ");

/** The Funding tab's ledger; Details goes when no row has anything to say in it. */
export const fundingLedger = (rows: Row[]): Column<Row>[] => [
  {
    key: "name",
    header: "Name",
    cell: (row) => (
      <Link href={row.href} className="staff-row-link font-medium">
        {row.name}
      </Link>
    ),
  },
  ...(rows.some(details)
    ? [{ key: "what", header: "Details", cell: (row: Row) => details(row) || NONE }]
    : []),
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
