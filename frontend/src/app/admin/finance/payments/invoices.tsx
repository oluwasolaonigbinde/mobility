import Link from "next/link";
import { ActionDialog } from "@/components/staff/action-dialog";
import { ListFoot } from "@/components/staff/list-foot";
import { PortalIcon } from "@/components/brand/portal-icon";
import { Chip } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { companyLine, moneyFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { noMatch, offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { issueInvoiceAction } from "../../campaigns/[campaignId]/money/actions";
import { CampaignCell } from "./campaign-cell";
import { invoiceState, paymentsHref, type PaymentQuery } from "./query";

const PAGE = 25;
type Invoice = components["schemas"]["InvoiceListRow"];

const money = (value: string | null | undefined, currency: string) => (
  <span className="staff-num">{moneyFigure(value, currency) ?? NONE}</span>
);
/** Cancelled invoices keep their figures, but without the weight of a live amount. */
const cancelled = (row: Invoice) => invoiceState(row.state).label === "Cancelled";

/** Money on it that "Paid" and the total don't already say, whatever its status. */
const showsPaid = (row: Invoice) =>
  Number(row.paid_amount) > 0 &&
  (row.state !== "paid" || Number(row.paid_amount) !== Number(row.amount_after_notes));

/** What the list says when a status holds nothing. */
const NONE_IN_STATE = {
  owing: "No owing invoices.",
  paid: "No paid invoices.",
  cancelled: "No cancelled invoices.",
  design_not_printed: "No paid designs waiting.",
};

/** The campaign's Money tab with this invoice open in its pop-up. */
export const invoiceHref = (row: Pick<Invoice, "campaign_id" | "id">) =>
  `/admin/campaigns/${row.campaign_id}?tab=money&invoice=${row.id}`;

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
            <Link href={invoiceHref(row)} className="staff-row-link font-medium whitespace-nowrap">
              {row.invoice_number ?? "Invoice"}
            </Link>
          ),
        },
        {
          key: "campaign",
          header: "Campaign",
          cell: (row: Invoice) => (
            <CampaignCell
              name={row.campaign_name}
              company={company ? companyLine(row.campaign_name, row.organization_name) : undefined}
              newDesign={Boolean(row.design_change_id)}
            />
          ),
        },
        {
          key: "issued",
          header: "Issued",
          cell: (row) =>
            row.issued_at ? (
              <span className="staff-num">
                <span className="sm:hidden">Issued </span>
                {shortDay(row.issued_at)}
              </span>
            ) : (
              NONE
            ),
        },
        {
          key: "total",
          header: "Total",
          align: "end",
          cell: (row) => (
            <span className={cancelled(row) ? "text-muted font-normal" : undefined}>
              {/* A phone has no Paid column: any money on it that isn't the total is said here. */}
              {showsPaid(row) ? (
                <span className="sm:hidden">{money(row.paid_amount, row.currency)} of </span>
              ) : null}
              {/* The amount after credit and debit notes: the figure used everywhere. */}
              {money(row.amount_after_notes, row.currency)}
              {showsPaid(row) ? <span className="sm:hidden"> paid</span> : null}
            </span>
          ),
        },
        {
          key: "paid",
          header: "Paid",
          align: "end",
          cell: (row) => (
            <span className={`max-sm:hidden ${cancelled(row) ? "text-muted" : ""}`}>
              {money(row.paid_amount, row.currency)}
            </span>
          ),
        },
        {
          key: "state",
          header: "Status",
          // On a phone the status ends line one.
          phone: "amount",
          cell: (row) => {
            const state = invoiceState(row.state);
            return <Chip tone={state.tone}>{state.label}</Chip>;
          },
        },
      ]}
    />
  );
}

/** "Eko Rides for Zenith Foods", or the campaign alone when its name says the company. */
function invoiceFor(campaign: string, organization: string | null | undefined) {
  const company = companyLine(campaign, organization);
  return company ? `${campaign} for ${company}` : campaign;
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
  const state = toIssue
    ? undefined
    : oneOf(["owing", "paid", "cancelled", "design_not_printed"] as const, query.state);
  // Owed by advertisers counts naira only, so its link lists naira invoices only.
  const currency = toIssue ? undefined : oneOf(["NGN"] as const, query.currency);
  const q = toIssue ? undefined : searchOf(query.q);
  const offset = offsetOf(query.offset);
  const base = { tab: "invoices", show: toIssue ? "to-issue" : undefined, state, currency, q };
  const href = (next: number) => paymentsHref({ ...base, offset: next });
  const api = createApiClient(await getSessionToken());
  const [invoices, due] = await Promise.all([
    toIssue
      ? undefined
      : api
          .GET("/api/v1/admin/invoices", {
            params: { query: { state, currency, q, limit: PAGE, offset } },
          })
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
        // To issue has no search on the server, so it offers none.
        q={toIssue ? undefined : (q ?? "")}
        searchLabel="Invoice, company or campaign"
        // The box is too narrow on a phone for all three.
        placeholder="Invoice or company"
        autoApply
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
                    // The server holds void invoices here too: both read Cancelled.
                    { value: "cancelled", label: "Cancelled" },
                    // Money held for a new design its campaign ended without printing.
                    { value: "design_not_printed", label: "Paid designs not printed" },
                  ],
                },
                // Offered only while set, so the person sees the list is naira only and can undo it.
                ...(currency
                  ? [
                      {
                        name: "currency",
                        label: "Currency",
                        value: currency,
                        options: [
                          { value: "NGN", label: "Naira only" },
                          { value: "", label: "All" },
                        ],
                      },
                    ]
                  : []),
              ]),
        ]}
        clearHref={state || currency || q ? paymentsHref({ tab: "invoices" }) : undefined}
      />
      {due && due.issuing_available === false ? (
        <p className="staff-note mb-4" data-tone="gold">
          <PortalIcon name="alert" />
          <span>
            Invoices can&apos;t be issued yet: Terrax Media&apos;s invoice details are missing. Tell
            the developer.
          </span>
        </p>
      ) : null}
      <section className="staff-surface" aria-label={toIssue ? "Invoices to issue" : "Invoices"}>
        {!page ? (
          <Unavailable what="invoices" retryHref={href(offset)} />
        ) : due ? (
          <DataTable
            caption="Invoices to issue"
            stack="rows"
            rows={due.items}
            rowKey={(row) => row.commercial_terms_id ?? row.campaign_id}
            empty={<Empty>No invoices to issue.</Empty>}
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
                cell: (row) =>
                  companyLine(row.campaign_name, row.organization_name) ?? (
                    <span className="max-sm:hidden">{row.organization_name}</span>
                  ),
              },
              {
                key: "accepted",
                header: "Accepted",
                cell: (row) =>
                  row.since ? (
                    <span className="staff-num">
                      <span className="sm:hidden">Accepted </span>
                      {shortDay(row.since)}
                    </span>
                  ) : (
                    NONE
                  ),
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
                          label="Issue invoice"
                          className="staff-btn staff-btn-secondary staff-btn-small"
                          title={`Issue invoice for ${moneyFigure(row.amount, row.currency) ?? "this campaign"}?`}
                          description={invoiceFor(row.campaign_name, row.organization_name)}
                          confirmLabel="Issue invoice"
                          action={issueInvoiceAction}
                          hidden={{
                            campaign_id: row.campaign_id,
                            commercial_terms_id: row.commercial_terms_id ?? "",
                          }}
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
            empty={q ? noMatch(q) : state ? NONE_IN_STATE[state] : "No invoices."}
          />
        )}
        {page ? <ListFoot total={page.total} limit={PAGE} offset={offset} hrefFor={href} /> : null}
      </section>
    </>
  );
}
