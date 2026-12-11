import Link from "next/link";
import type { Column } from "@/components/staff/data-table";
import { moneyFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import type { QueueTask } from "../work-queue";

/** Finance's waiting work as one ledger: the Funding tab's rows. */
export type Row = QueueTask & { source: string; name: string; reason: string; href: string };

export async function describe(source: string, tasks: QueueTask[]): Promise<Row[]> {
  return Promise.all(tasks.map(async (task) => ({ ...task, ...(await task.describe()), source })));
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
  { key: "what", header: "What", cell: (row) => row.reason },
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

/** How each funding kind's reason starts: its chip on the Funding tab already says it. */
const FUNDING_LEAD: Record<string, string> = {
  to_fund: "Funding to approve",
  budget_paused: "Paused by budget",
  changes_funding: "Change waiting for funding",
};
/** A funding row's reason after its kind: "Pay in advance", a company, or nothing. */
const fundingDetail = (row: Row) => {
  const lead = FUNDING_LEAD[row.source];
  if (!lead || !row.reason.startsWith(lead)) return row.reason;
  return row.reason.slice(lead.length).replace(/^ · /, "");
};

/**
 * The Funding tab's ledger: the chosen chip names the kind, so each row says only what
 * follows it ("Pay in advance"), and the column goes when no row has anything more to say.
 */
export function fundingLedger(rows: Row[]): Column<Row>[] {
  const details = rows.some((row) => fundingDetail(row));
  return ledger.flatMap((column) =>
    column.key !== "what"
      ? [column]
      : details
        ? [{ ...column, header: "Details", cell: (row: Row) => fundingDetail(row) || NONE }]
        : [],
  );
}
