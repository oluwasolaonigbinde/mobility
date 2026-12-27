import { Chip } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { companyLine, moneyFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { CampaignCell } from "./campaign-cell";
import { paymentsHref, receiptState, type PaymentQuery } from "./query";

const PAGE = 25;

/** The campaign's Money tab with this payment marked at the top of its Payments. */
export const paymentHref = (campaignId: string, receiptId: string) =>
  `/admin/campaigns/${campaignId}?tab=money&payment=${receiptId}#money-payments`;

const lagosDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lagos",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
/** The day the payment was counted, when it is not the day the money arrived. */
export function recordedDay(observed: string | null, confirmed: string | null | undefined) {
  if (!observed || !confirmed) return undefined;
  const [a, b] = [Date.parse(observed), Date.parse(confirmed)];
  if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
  return lagosDay.format(a) === lagosDay.format(b) ? undefined : shortDay(confirmed);
}

/**
 * Payments from advertisers. The month filter reads the day a payment was counted, so a
 * row counted on another day than the money arrived says "Recorded <date>".
 */
export async function Received({ query }: { query: PaymentQuery }) {
  const month = oneOf(["this", "last"] as const, query.month);
  const q = searchOf(query.q);
  const offset = offsetOf(query.offset);
  const href = (next: number) => paymentsHref({ tab: "received", month, q, offset: next });
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/receipts", { params: { query: { month, q, limit: PAGE, offset } } })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  return (
    <>
      <TableToolbar
        label="Find payments"
        q={q ?? ""}
        searchLabel="Company"
        autoApply
        hidden={{ tab: "received" }}
        filters={[
          {
            name: "month",
            label: "Month",
            value: month ?? "",
            options: [
              { value: "", label: "All" },
              { value: "this", label: "This month" },
              { value: "last", label: "Last month" },
            ],
          },
        ]}
        clearHref={month || q ? paymentsHref({ tab: "received" }) : undefined}
      />
      <section className="staff-surface" aria-label="Payments received">
        {!page ? (
          <Unavailable what="payments" retryHref={href(offset)} />
        ) : (
          <DataTable
            caption="Payments received"
            stack="rows"
            rows={page.items}
            rowKey={(row) => row.id}
            empty={
              <Empty>
                {q
                  ? `No match for "${q}".`
                  : month === "this"
                    ? "No payments this month."
                    : month === "last"
                      ? "No payments last month."
                      : "No payments received."}
              </Empty>
            }
            columns={[
              {
                key: "date",
                header: "Date",
                cell: (row) => {
                  const recorded = recordedDay(row.observed_at, row.confirmed_at);
                  return (
                    <>
                      <span className="staff-num">{shortDay(row.observed_at) ?? NONE}</span>
                      {recorded ? (
                        <span className="staff-sub staff-num">Recorded {recorded}</span>
                      ) : null}
                    </>
                  );
                },
              },
              {
                key: "company",
                header: "Company",
                // Not again on a phone when every campaign's name already starts with it, or
                // when there is no campaign and the company leads the row instead.
                cell: (row) =>
                  row.campaigns.every(
                    (campaign) => !companyLine(campaign.name, row.organization_name),
                  ) ? (
                    <span className="max-sm:hidden">{row.organization_name}</span>
                  ) : (
                    row.organization_name
                  ),
              },
              {
                key: "campaign",
                header: "Campaign",
                // On a phone the row leads with what it opens: the campaign.
                phone: "lead",
                cell: (row) =>
                  row.campaigns.length ? (
                    <span className="grid gap-1">
                      {/* The row opens its first campaign. */}
                      {row.campaigns.map((campaign) => (
                        <CampaignCell
                          key={`${campaign.id}:${campaign.design_change_id}`}
                          name={campaign.name}
                          href={paymentHref(campaign.id, row.id)}
                          newDesign={Boolean(campaign.design_change_id)}
                        />
                      ))}
                    </span>
                  ) : (
                    <>
                      <span className="font-medium sm:hidden">{row.organization_name}</span>
                      {NONE}
                    </>
                  ),
              },
              {
                key: "how",
                header: "How",
                cell: (row) => (
                  <span className="whitespace-nowrap">
                    {row.method === "online" ? "Online" : "Bank transfer"}
                  </span>
                ),
              },
              {
                key: "status",
                header: "Status",
                cell: (row) => {
                  const state = receiptState(row.status);
                  // On a phone only a payment that is not plainly received says its state.
                  return (
                    <span className={row.status === "received" ? "max-sm:hidden" : undefined}>
                      <Chip tone={state.tone}>{state.label}</Chip>
                    </span>
                  );
                },
              },
              {
                key: "amount",
                header: "Amount",
                align: "end",
                // Reversed, not received or not counted: shown, but not as money in.
                cell: (row) => (
                  <span
                    className={
                      row.status === "received" ? "staff-num" : "staff-num text-muted font-normal"
                    }
                  >
                    {moneyFigure(row.amount, row.currency) ?? NONE}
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
