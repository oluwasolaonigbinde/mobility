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

/** What a row says after its kind, its first line: the Show filter already names that. */
const details = (row: Row) => row.lines.slice(1).join(", ");

/** The Funding tab's ledger; Details and Amount go when no row has anything to say there. */
export const fundingLedger = (rows: Row[]): Column<Row>[] => [
  {
    key: "name",
    header: "Campaign",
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
    // Each kind starts waiting at its own event, the same for all its rows: it names the day.
    key: "date",
    header: rows[0]?.event ?? "Date",
    cell: (row) => (
      <span className="staff-num">
        <span className="sm:hidden">{row.event} </span>
        {shortDay(row.at)}
      </span>
    ),
  },
  ...(rows.some((row) => row.amount)
    ? [
        {
          key: "amount",
          header: "Amount",
          align: "end" as const,
          cell: (row: Row) =>
            row.amount ? (
              <span className="staff-num">
                {moneyFigure(row.amount.value, row.amount.currency)}
              </span>
            ) : (
              NONE
            ),
        },
      ]
    : []),
];
