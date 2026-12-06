import Link from "next/link";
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
import { paymentsHref, receiptState, type PaymentQuery } from "./query";

const PAGE = 25;

const campaignLink = (id: string, name: string) => (
  <Link href={`/admin/campaigns/${id}?tab=money`} className="staff-row-link font-medium">
    {name}
  </Link>
);

/** Payments from advertisers, or with "Funding to approve" what still needs approving. */
export async function Received({ query }: { query: PaymentQuery }) {
  const toFund = query.show === "to-fund";
  const month = toFund ? undefined : oneOf(["this", "last"] as const, query.month);
  const q = toFund ? undefined : searchOf(query.q);
  const offset = offsetOf(query.offset);
  const href = (next: number) =>
    paymentsHref({ tab: "received", show: toFund ? "to-fund" : undefined, month, q, offset: next });
  const api = createApiClient(await getSessionToken());
  const [receipts, due] = await Promise.all([
    toFund
      ? undefined
      : api
          .GET("/api/v1/admin/receipts", { params: { query: { month, q, limit: PAGE, offset } } })
          .then(({ data }) => data)
          .catch(adminValueFailure),
    toFund
      ? api
          .GET("/api/v1/admin/money-queues", {
            params: { query: { queue: "to_fund", limit: PAGE, offset } },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure)
      : undefined,
  ]);
  const page = toFund ? due : receipts;
  return (
    <>
      <TableToolbar
        label="Find payments"
        q={q ?? ""}
        searchLabel="Company"
        hidden={{ tab: "received" }}
        filters={[
          {
            name: "show",
            label: "Show",
            value: toFund ? "to-fund" : "",
            options: [
              { value: "", label: "Payments" },
              { value: "to-fund", label: "Funding to approve" },
            ],
          },
          ...(toFund
            ? []
            : [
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
              ]),
        ]}
        clearHref={toFund || month || q ? paymentsHref({ tab: "received" }) : undefined}
      />
      <section
        className="staff-surface"
        aria-label={toFund ? "Funding to approve" : "Payments received"}
      >
        {!page ? (
          <Unavailable retryHref={href(offset)} />
        ) : due ? (
          <DataTable
            caption="Funding to approve"
            stack="rows"
            rows={due.items}
            rowKey={(row) => row.campaign_id}
            empty={<Empty>No funding to record.</Empty>}
            columns={[
              {
                key: "campaign",
                header: "Campaign",
                cell: (row) => campaignLink(row.campaign_id, row.campaign_name),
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
                key: "since",
                header: "Since",
                cell: (row) =>
                  row.since ? (
                    <span className="staff-num">
                      <span className="sm:hidden">Since </span>
                      {shortDay(row.since)}
                    </span>
                  ) : (
                    NONE
                  ),
              },
              {
                key: "how",
                header: "Pays",
                cell: (row) => (row.kind === "credit" ? "Company credit" : "In advance"),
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
        ) : (
          <DataTable
            caption="Payments received"
            stack="rows"
            rows={receipts!.items}
            rowKey={(row) => row.id}
            empty={
              <Empty>
                {q
                  ? `No match for "${q}".`
                  : month
                    ? "No payments in this month."
                    : "No payments received."}
              </Empty>
            }
            columns={[
              {
                key: "date",
                header: "Date",
                cell: (row) => (
                  <span className="staff-num">{shortDay(row.observed_at) ?? NONE}</span>
                ),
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
                    <span className="grid">
                      {row.campaigns.map((campaign) => (
                        <span key={campaign.id}>
                          <Link
                            href={`/admin/campaigns/${campaign.id}?tab=money`}
                            className="staff-link"
                          >
                            {campaign.name}
                          </Link>
                        </span>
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
                cell: (row) => (row.method === "online" ? "Online" : "Bank transfer"),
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
