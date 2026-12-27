import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { FilterChips } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { sourceCount, type readSourceCounts } from "@/lib/staff/counts";
import { offsetOf, oneOf } from "@/lib/staff/query";
import { WORK_SOURCES } from "@/lib/staff/workspaces";
import { readQueueSource } from "../../work-queue";
import { describe, fundingLedger, type Row } from "../ledger";
import { FUNDING_VIEWS, paymentsHref, type PaymentQuery } from "./query";

const PAGE = 25;
const EMPTY: Record<(typeof FUNDING_VIEWS)[number]["value"], string> = {
  "to-fund": "No funding to approve.",
  "budget-paused": "No campaign is paused by its budget.",
  "changes-funding": "No change is waiting for funding.",
};

/**
 * Funding work, one kind at a time so each count opens exactly its rows: funding to
 * approve, campaigns paused by their budget, and changes waiting for funding. The tab's
 * number is the three counts together. Each row opens the campaign's Money tab.
 */
export async function Funding({
  query,
  counts,
}: {
  query: PaymentQuery;
  counts: Awaited<ReturnType<typeof readSourceCounts>>;
}) {
  const chosen = oneOf(
    FUNDING_VIEWS.map((view) => view.value),
    query.show,
  );
  // With no kind chosen, open the first that has rows, so the tab's number meets a list.
  const view =
    FUNDING_VIEWS.find((item) => item.value === chosen) ??
    FUNDING_VIEWS.find((item) => (sourceCount(counts, item.source) ?? 0) > 0) ??
    FUNDING_VIEWS[0];
  const offset = offsetOf(query.offset);
  const href = (show: string, next = 0) =>
    paymentsHref({ tab: "funding", show, offset: next || undefined });
  const read = await readQueueSource(view.source, PAGE, offset);
  let rows: Row[] | undefined;
  try {
    rows = read ? await describe(view.source, read.items) : undefined;
  } catch (error) {
    rows = adminValueFailure(error);
  }
  const label = WORK_SOURCES[view.source]!.label;
  return (
    <>
      <FilterChips
        label="Funding work"
        items={FUNDING_VIEWS.map((item) => ({
          href: href(item.value),
          label: WORK_SOURCES[item.source]!.label,
          active: item.value === view.value,
          // A kind with nothing waiting shows no number, as the tabs do.
          count: sourceCount(counts, item.source) || undefined,
        }))}
      />
      <section className="staff-surface" aria-label={label}>
        {!rows ? (
          <Unavailable what="this list" retryHref={href(view.value, offset)} />
        ) : (
          <DataTable
            caption={label}
            rows={rows}
            rowKey={(row) => row.key}
            stack="rows"
            empty={<Empty>{EMPTY[view.value]}</Empty>}
            columns={fundingLedger(rows)}
          />
        )}
      </section>
      {rows && read ? (
        <Pagination
          total={read.total}
          limit={PAGE}
          offset={offset}
          hrefFor={(next) => href(view.value, next)}
        />
      ) : null}
    </>
  );
}
