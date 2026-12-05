import Link from "next/link";
import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { companyLine, shortDay, waitingFor } from "@/lib/staff/format";
import { offsetOf } from "@/lib/staff/query";
import { paymentsHref, type PaymentQuery } from "./query";

const PAGE = 25;

/** Quotations the advertiser asked for and Finance hasn't sent, oldest first. */
export async function Quotations({ query }: { query: PaymentQuery }) {
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/quote-requests/open", {
      params: { query: { limit: PAGE, offset, oldest_first: true } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const href = (next: number) => paymentsHref({ tab: "quotations", offset: next });
  const now = new Date();
  return (
    <>
      <section className="staff-surface" aria-label="Quotations to send">
        {!page ? (
          <Unavailable retryHref={href(offset)} />
        ) : (
          <DataTable
            caption="Quotations to send"
            rows={page.items}
            rowKey={(row) => row.id}
            stack="rows"
            empty={<Empty>No quotations to send.</Empty>}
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
                // Not again when the campaign's name already starts with it.
                cell: (row) =>
                  companyLine(row.campaign_name, row.organization_name) ?? (
                    <span className="max-sm:hidden">{row.organization_name}</span>
                  ),
              },
              {
                key: "requested",
                header: "Requested",
                cell: (row) => (
                  <span className="staff-num">
                    <span className="sm:hidden">Requested </span>
                    {shortDay(row.requested_at)}
                  </span>
                ),
              },
              {
                key: "waiting",
                header: "Waiting",
                align: "end",
                cell: (row) => (
                  <span className="staff-num">
                    <span className="sm:hidden">Waiting </span>
                    {waitingFor(row.requested_at, now)}
                  </span>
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
