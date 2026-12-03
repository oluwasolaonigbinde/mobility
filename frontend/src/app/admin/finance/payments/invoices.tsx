import Link from "next/link";
import { ActionDialog } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { moneyFigure, shortDay } from "@/lib/staff/format";
import { offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { issueInvoiceAction } from "../../campaigns/[campaignId]/money/actions";
import { invoiceState, paymentsHref, type PaymentQuery } from "./query";

const PAGE = 25;
type Invoice = components["schemas"]["InvoiceListRow"];

const money = (value: string | null | undefined, currency: string) => (
  <span className="staff-num">{moneyFigure(value, currency) ?? "—"}</span>
);

/** Issued invoices, the same columns wherever they are listed (here and on a company). */
export function InvoiceTable({
  rows,
  empty,
  company = true,
}: {
  rows: Invoice[];
  empty: string;
  company?: boolean;
}) {
  return (
    <DataTable
      caption="Invoices"
      stack="rows"
      rows={rows}
      rowKey={(row) => row.id}
      empty={<Empty>{empty}</Empty>}
      columns={[
        {
          key: "invoice",
          header: "Invoice",
          cell: (row) => (
            <Link
              href={`/admin/campaigns/${row.campaign_id}?tab=money`}
              className="staff-row-link font-medium whitespace-nowrap"
            >
              {row.invoice_number ?? "Invoice"}
            </Link>
          ),
        },
        ...(company
          ? [{ key: "company", header: "Company", cell: (row: Invoice) => row.organization_name }]
          : []),
        { key: "campaign", header: "Campaign", cell: (row) => row.campaign_name },
        {
          key: "issued",
          header: "Issued",
          cell: (row) => <span className="staff-num">{shortDay(row.issued_at) ?? "—"}</span>,
        },
        {
          key: "total",
          header: "Total",
          align: "end",
          phone: "amount",
          cell: (row) => money(row.gross_amount, row.currency),
        },
        {
          key: "paid",
          header: "Paid",
          align: "end",
          cell: (row) => money(row.paid_amount, row.currency),
        },
        {
          key: "state",
          header: "Status",
          cell: (row) => {
            const state = invoiceState(row.state);
            return <Chip tone={state.tone}>{state.label}</Chip>;
          },
        },
      ]}
    />
  );
}

/**
 * Invoices, or with "To issue" the accepted campaigns still waiting for one. The server
 * issues the invoice when a quotation is accepted, so that list only fills when Terrax's
 * invoice details were missing then; the filter is offered only while it has rows.
 */
export async function Invoices({
  query,
  canIssue,
  toIssueCount,
}: {
  query: PaymentQuery;
  canIssue: boolean;
  /** The to_invoice count; undefined when unreadable, which keeps the filter offered. */
  toIssueCount: number | undefined;
}) {
  const toIssue = query.show === "to-issue";
  const offerToIssue = toIssue || toIssueCount !== 0;
  const state = toIssue ? undefined : oneOf(["owing", "paid", "void"] as const, query.state);
  const q = toIssue ? undefined : searchOf(query.q);
  const offset = offsetOf(query.offset);
  const base = { tab: "invoices", show: toIssue ? "to-issue" : undefined, state, q };
  const href = (next: number) => paymentsHref({ ...base, offset: next });
  const api = createApiClient(await getSessionToken());
  const [invoices, due] = await Promise.all([
    toIssue
      ? undefined
      : api
          .GET("/api/v1/admin/invoices", { params: { query: { state, q, limit: PAGE, offset } } })
          .then(({ data }) => data)
          .catch(adminValueFailure),
    toIssue
      ? api
          .GET("/api/v1/admin/money-queues", {
            params: { query: { queue: "to_invoice", limit: PAGE, offset } },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure)
      : undefined,
  ]);
  const page = toIssue ? due : invoices;
  return (
    <>
      <TableToolbar
        label="Find invoices"
        q={q ?? ""}
        searchLabel="Invoice, company or campaign"
        hidden={{ tab: "invoices" }}
        filters={[
          ...(offerToIssue
            ? [
                {
                  name: "show",
                  label: "Show",
                  value: toIssue ? "to-issue" : "",
                  options: [
                    { value: "", label: "Issued" },
                    { value: "to-issue", label: "To issue" },
                  ],
                },
              ]
            : []),
          ...(toIssue
            ? []
            : [
                {
                  name: "state",
                  label: "Status",
                  value: state ?? "",
                  options: [
                    { value: "", label: "All" },
                    { value: "owing", label: "Owing" },
                    { value: "paid", label: "Paid" },
                    { value: "void", label: "Cancelled" },
                  ],
                },
              ]),
        ]}
        clearHref={toIssue || state || q ? paymentsHref({ tab: "invoices" }) : undefined}
      />
      {due && due.issuing_available === false ? (
        <p className="staff-note staff-surface mb-4">Terrax&apos;s invoice details are missing.</p>
      ) : null}
      <section className="staff-surface" aria-label={toIssue ? "Invoices to issue" : "Invoices"}>
        {!page ? (
          <Unavailable retryHref={href(offset)} />
        ) : due ? (
          <DataTable
            caption="Invoices to issue"
            stack="rows"
            rows={due.items}
            rowKey={(row) => row.campaign_id}
            empty={<Empty>No invoices to issue.</Empty>}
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
              { key: "company", header: "Company", cell: (row) => row.organization_name },
              {
                key: "accepted",
                header: "Accepted",
                cell: (row) => <span className="staff-num">{shortDay(row.since) ?? "—"}</span>,
              },
              {
                key: "total",
                header: "Total",
                align: "end",
                phone: "amount",
                cell: (row) => money(row.amount, row.currency),
              },
              ...(canIssue && due.issuing_available !== false
                ? [
                    {
                      key: "issue",
                      header: "Action",
                      align: "end" as const,
                      phone: "action" as const,
                      cell: (row: (typeof due.items)[number]) => (
                        <ActionDialog
                          label="Issue"
                          className="staff-btn staff-btn-secondary staff-btn-small"
                          title={`Issue invoice for ${moneyFigure(row.amount, row.currency) ?? "this campaign"}?`}
                          description={`${row.campaign_name} · ${row.organization_name}`}
                          confirmLabel="Issue"
                          action={issueInvoiceAction}
                          hidden={{ campaign_id: row.campaign_id }}
                        />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        ) : (
          <InvoiceTable
            rows={invoices!.items}
            empty={q ? `No match for "${q}".` : "No invoices."}
          />
        )}
      </section>
      {page ? <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={href} /> : null}
    </>
  );
}
