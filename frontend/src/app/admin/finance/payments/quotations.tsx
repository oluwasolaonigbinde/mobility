import { DataTable } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { askedFor, companyLine, shortDay } from "@/lib/staff/format";
import { offsetOf } from "@/lib/staff/query";
import { CampaignCell } from "./campaign-cell";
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
  return (
    <>
      <section className="staff-surface" aria-label="Quotations to send">
        {!page ? (
          <Unavailable what="quotations" retryHref={href(offset)} />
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
                  <CampaignCell
                    name={row.campaign_name}
                    href={`/admin/campaigns/${row.campaign_id}?tab=money`}
                    newDesign={Boolean(row.design_change_id)}
                  />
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
                key: "asked",
                header: "Asked for",
                // A new design is priced on its own, whatever the campaign asked for.
                cell: (row) =>
                  row.design_change_id ? null : askedFor(row.cars_wanted, row.guarantee_wanted),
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
            ]}
          />
        )}
        {page ? <ListFoot total={page.total} limit={PAGE} offset={offset} hrefFor={href} /> : null}
      </section>
    </>
  );
}
