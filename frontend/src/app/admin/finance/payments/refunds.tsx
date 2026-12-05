import Link from "next/link";
import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { companyLine, moneyFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { offsetOf } from "@/lib/staff/query";
import { paymentsHref, type PaymentQuery } from "./query";

const PAGE = 25;

/** What is owed back after a cancellation: refunds, and company credit to settle. */
export async function Refunds({ query }: { query: PaymentQuery }) {
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/money-queues", {
      params: { query: { queue: "refunds_due", limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const href = (next: number) => paymentsHref({ tab: "refunds", offset: next });
  return (
    <>
      <section className="staff-surface" aria-label="Refunds due">
        {!page ? (
          <Unavailable retryHref={href(offset)} />
        ) : (
          <DataTable
            caption="Refunds due"
            rows={page.items}
            rowKey={(row) => `${row.campaign_id}:${row.kind}`}
            stack="rows"
            empty={<Empty>No refunds due.</Empty>}
            columns={[
              {
                key: "campaign",
                header: "Campaign",
                cell: (row) => (
                  <Link
                    href={`/admin/campaigns/${row.campaign_id}?tab=money`}
                    className="staff-row-link font-medium"
                  >
                    {row.campaign_name}
                  </Link>
                ),
              },
              {
                key: "company",
                header: "Company",
                cell: (row) =>
                  companyLine(row.campaign_name, row.organization_name) ?? (
                    <span className="max-sm:hidden">{row.organization_name}</span>
                  ),
              },
              {
                key: "cancelled",
                header: "Cancelled on",
                cell: (row) =>
                  row.since ? (
                    <span className="staff-num">
                      <span className="sm:hidden">Cancelled </span>
                      {shortDay(row.since)}
                    </span>
                  ) : (
                    NONE
                  ),
              },
              {
                key: "kind",
                header: "What",
                // On a phone a refund says nothing more: the tab already says so.
                cell: (row) =>
                  row.kind === "credit_settlement" ? (
                    "Credit payment due"
                  ) : (
                    <span className="max-sm:hidden">Refund</span>
                  ),
              },
              {
                key: "amount",
                header: "Amount",
                align: "end",
                cell: (row) => (
                  <span className="staff-num">{moneyFigure(row.amount, row.currency) ?? NONE}</span>
                ),
              },
            ]}
          />
        )}
      </section>
      {page ? <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={href} /> : null}
    </>
  );
}
