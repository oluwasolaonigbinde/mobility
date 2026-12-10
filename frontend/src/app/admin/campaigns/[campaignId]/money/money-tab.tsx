import Link from "next/link";
import type { ReactNode } from "react";
import {
  ActionDialog,
  DialogField,
  MoreMenu,
  type MoreItem,
} from "@/components/staff/action-dialog";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, type Column } from "@/components/staff/data-table";
import { FiguresBand } from "@/components/staff/figures-band";
import { InfoDialog } from "@/components/staff/info-dialog";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import type { ApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { invoiceBalance } from "@/lib/billing/invoice-balance";
import { InvoiceDocument, watCalendarDate } from "@/lib/billing/invoice-document";
import { vatRateToPercentage } from "@/lib/billing/vat-percentage";
import { formatMoney } from "@/lib/format";
import type { StaffAccess } from "@/lib/staff/access";
import { moneyFigure, plural, shortDay } from "@/lib/staff/format";
import { sumMoney } from "@/lib/staff/payouts";
import { moneyActions, type MoneyAction, type MoneyState } from "@/lib/staff/record-actions";
import {
  approveFundingAction,
  changePayTermsAction,
  creditSettlementAction,
  invoiceCorrectionAction,
  issueInvoiceAction,
  notReceivedAction,
  quotationAction,
  recordPaymentAction,
  recordRefundAction,
  reverseAction,
} from "./actions";
import { invoiceState, receiptState } from "../../../finance/payments/query";
import { RefundFields, type RefundPayment } from "./refund-fields";

type Campaign = components["schemas"]["AdminCampaignRead"];
type Commercial = components["schemas"]["AdminCampaignCommercialRead"];
type Invoice = components["schemas"]["InvoiceRead"];
type Revision = components["schemas"]["CampaignPayoutRuleRevisionRead"];
type Position = components["schemas"]["CampaignMoneyPositionRead"];
type RulesPage = components["schemas"]["CampaignPayoutRuleListResponse"];

/** A payment on the campaign; "unapplied" is an online payment that arrived too late. */
export type ReceiptRow = Pick<
  components["schemas"]["ReceiptListRow"],
  "id" | "observed_at" | "method" | "amount" | "currency"
> & { status: components["schemas"]["ReceiptListRow"]["status"] | "unapplied" };
type QueueRow = components["schemas"]["MoneyQueueRow"];

const paymentState = (status: ReceiptRow["status"]): { label: string; tone?: ChipTone } =>
  status === "unapplied" ? { label: "Not applied", tone: "gold" } : receiptState(status);
const PAYMENT_CLASS: Record<string, string> = {
  standard_prepaid: "Pay in advance",
  approved_corporate_credit: "Company credit",
};
const SEES = "The advertiser sees this.";

const money = (value: string | null | undefined, currency?: string) =>
  value === null || value === undefined ? undefined : (
    <span className="staff-num">{moneyFigure(String(value), currency) ?? "—"}</span>
  );
const plain = (value: string | null | undefined, currency?: string) =>
  formatMoney(value === null || value === undefined ? undefined : String(value), currency);
const reasonField = (hint?: string) => (
  <DialogField label="Reason" hint={hint}>
    <textarea name="reason" required maxLength={1000} />
  </DialogField>
);

/**
 * The cancellation's own list of payments a refund may come from; none when it is missing.
 * A payment split with another campaign is left out: refunding it here would take that
 * campaign's money off it too.
 */
function countedRefunds(position: Position | undefined) {
  return (position?.cancellation?.payments ?? []).filter(
    (item) => Number(item.refund_due) > 0 && !item.split,
  );
}

async function attempt<T>(read: () => Promise<{ data?: T }>): Promise<T | undefined> {
  try {
    return (await read()).data;
  } catch (error) {
    return adminValueFailure(error);
  }
}

/** The quotation's state from what the advertiser asked and Finance sent. */
export function quotationState(commercial: Commercial): MoneyState["quotation"] {
  if (commercial.terms) return "accepted";
  if (commercial.revisions.length) return "sent";
  return commercial.quote_request ? "requested" : "none";
}

/** The newest invoice staff may see: drafts are never shown. */
export function issuedInvoice(commercial: Commercial): Invoice | undefined {
  return commercial.invoices.filter((invoice) => invoice.status !== "draft").at(-1);
}

/**
 * The campaign Money tab: every advertiser money action, each only for a login with its
 * capability and only when the campaign is in the state it acts on. One main button.
 */
export async function MoneyTab({
  api,
  campaign,
  commercial,
  access,
  rules,
  invoiceId,
  paymentId,
}: {
  api: ApiClient;
  campaign: Campaign;
  commercial: Commercial | undefined;
  access: StaffAccess;
  /** An invoice a list linked to: it opens in its pop-up when it belongs to this campaign. */
  invoiceId?: string;
  /** A payment Received linked to: read by id, shown marked at the top of Payments. */
  paymentId?: string;
  /** The page's shared read of the pay rules, so the Money tab doesn't read them again. */
  rules?: () => Promise<{ data?: RulesPage }>;
}) {
  const here = `/admin/campaigns/${campaign.id}?tab=money`;
  const can = (capability: string) => access.can(capability);
  const cancelled = campaign.status === "cancelled";
  const closed = cancelled || campaign.status === "finished";
  const organization = campaign.organization.id;

  const [receipts, picked, change, toFund, dueBack, position, revisions] = await Promise.all([
    attempt(() =>
      api.GET("/api/v1/admin/receipts", {
        params: { query: { campaign_id: campaign.id, limit: 100 } },
      }),
    ),
    // The server returns it only when it is allocated to this campaign, even past the first 100.
    paymentId
      ? attempt(() =>
          api.GET("/api/v1/admin/receipts", {
            params: { query: { campaign_id: campaign.id, receipt_id: paymentId, limit: 1 } },
          }),
        )
      : undefined,
    attempt(() =>
      api.GET("/api/v1/admin/campaign-change-requests/pending", {
        params: { query: { campaign_id: campaign.id, status: "pending_funding", limit: 1 } },
      }),
    ),
    commercial?.terms && !closed && can("funding.approve")
      ? attempt(() =>
          api.GET("/api/v1/admin/money-queues", {
            params: { query: { queue: "to_fund", campaign_id: campaign.id, limit: 10 } },
          }),
        )
      : undefined,
    cancelled
      ? attempt(() =>
          api.GET("/api/v1/admin/money-queues", {
            params: { query: { queue: "refunds_due", campaign_id: campaign.id, limit: 10 } },
          }),
        )
      : undefined,
    closed
      ? attempt(() =>
          api.GET("/api/v1/admin/payout-batches/campaigns/{campaign_id}/position", {
            params: { path: { campaign_id: campaign.id }, query: { limit: 100 } },
          }),
        )
      : undefined,
    payTermsHistory(api, campaign.id, rules),
  ]);

  if (!commercial)
    return (
      <div className="grid gap-6">
        <Figures />
        <Unavailable retryHref={here} />
      </div>
    );

  const quotation = quotationState(commercial);
  const invoice = issuedInvoice(commercial);
  // Only an issued invoice of this campaign opens from a link; any other id is ignored.
  const linked = invoiceId
    ? commercial.invoices.find((item) => item.id === invoiceId && item.status !== "draft")
    : undefined;
  const balance = invoice ? invoiceBalance(invoice) : undefined;
  const waiting = change?.items[0];
  const terms = commercial.terms;
  const latest = commercial.revisions.at(-1);
  const credit = (terms?.payment_class ?? latest?.payment_class) === "approved_corporate_credit";
  const marked = picked?.items.find((row) => row.id === paymentId);
  const receiptRows: ReceiptRow[] = [
    // The payment a link named leads the list, marked; it is not listed twice.
    ...(marked ? [marked] : []),
    ...(receipts?.items ?? []).filter((row) => row.id !== marked?.id),
    ...commercial.unapplied_receipts
      .filter((item) => !receipts?.items.some((row) => row.id === item.receipt_id))
      .map((item) => ({
        id: item.receipt_id,
        observed_at: item.observed_at,
        method: "online" as const,
        amount: String(item.amount),
        currency: item.currency,
        status: item.status === "reversed" ? ("reversed" as const) : ("unapplied" as const),
      })),
  ];
  // Only the payments the server lists as counted with refund still due: never a guess.
  const refundPayments: RefundPayment[] = countedRefunds(position).map((item) => {
    const row = receiptRows.find((receipt) => receipt.id === item.receipt_id);
    return {
      receiptId: item.receipt_id,
      label: row
        ? `${shortDay(row.observed_at) ?? ""} ${plain(row.amount, row.currency)}`.trim()
        : plain(item.refund_due),
      due: String(item.refund_due),
      reversed: row?.status === "reversed",
    };
  });
  const owed = (kind: QueueRow["kind"]) =>
    dueBack?.items.find((row) => row.campaign_id === campaign.id && row.kind === kind);
  const settlementDue = owed("credit_settlement");
  const state: MoneyState = {
    status: campaign.status,
    quotation,
    invoiced: Boolean(invoice),
    issuingAvailable: commercial.issuing_available,
    balanceDue: Boolean(balance && Number(balance) > 0 && commercial.accepts_payments),
    fundingWaiting:
      !commercial.financial_authority ||
      Boolean(waiting) ||
      Boolean(toFund?.items.some((row) => row.campaign_id === campaign.id)),
    // Every invoice under the current terms reports the same confirmed, unreversed funding.
    fundingUsable:
      credit ||
      commercial.invoices.some(
        (item) =>
          item.status !== "draft" &&
          item.commercial_terms_id === terms?.id &&
          Number(item.funded_amount) > 0,
      ),
    creditSettlementDue: Boolean(settlementDue),
    // Company credit is settled, never refunded in cash.
    refundDue: Boolean(terms && !credit && refundPayments.length),
  };
  const { primary, applies } = moneyActions(can, state);
  const authority = commercial.financial_authority;

  type Look = "primary" | "secondary";
  const dialogs: Record<MoneyAction, (variant: Look) => ReactNode> = {
    write_quotation: (variant) => (
      <QuotationDialog
        campaign={campaign}
        commercial={commercial}
        label="Write quotation"
        variant={variant}
      />
    ),
    revise_quotation: (variant) => (
      <QuotationDialog
        campaign={campaign}
        commercial={commercial}
        label="Revise quotation"
        variant={variant}
      />
    ),
    issue_invoice: (variant) =>
      terms ? (
        <ActionDialog
          label="Issue invoice"
          variant={variant}
          title={`Issue invoice for ${plain(terms.gross_amount, terms.currency)}?`}
          description={
            <Facts
              items={[
                { label: "Before VAT", value: money(terms.net_amount, terms.currency) },
                {
                  label: `VAT ${vatRateToPercentage(terms.tax_rate) ?? ""}%`,
                  value: money(terms.tax_amount, terms.currency),
                },
                { label: "Total", value: money(terms.gross_amount, terms.currency) },
              ]}
            />
          }
          confirmLabel="Issue"
          action={issueInvoiceAction}
          hidden={{ campaign_id: campaign.id }}
        />
      ) : null,
    record_payment: (variant) =>
      invoice && terms && balance ? (
        <ActionDialog
          label="Record payment"
          variant={variant}
          title="Record payment"
          confirmLabel="Record"
          action={recordPaymentAction}
          hidden={{
            campaign_id: campaign.id,
            organization_id: organization,
            commercial_terms_id: terms.id,
            balance,
          }}
        >
          <DialogField label="Amount received (₦)">
            <input name="observed_amount" inputMode="decimal" required defaultValue={balance} />
          </DialogField>
          <label className="staff-check">
            <input type="checkbox" name="part" />
            Part payment
          </label>
          <DialogField label="Received on">
            <input
              name="received_on"
              type="date"
              required
              defaultValue={watCalendarDate(new Date().toISOString())}
            />
          </DialogField>
          <DialogField label="Payer name">
            <input name="payer_name" required maxLength={255} />
          </DialogField>
          <DialogField label="Bank reference">
            <input name="external_transaction_id" required maxLength={255} />
          </DialogField>
          <DialogField label="Receipt or bank advice number">
            <input name="evidence_reference" required maxLength={255} />
          </DialogField>
        </ActionDialog>
      ) : null,
    approve_funding: (variant) => (
      <ActionDialog
        label="Approve funding"
        variant={variant}
        title="Approve funding"
        description={
          invoice ? (
            <Facts
              items={[{ label: "Received", value: money(invoice.funded_amount, invoice.currency) }]}
            />
          ) : undefined
        }
        confirmLabel="Approve"
        action={approveFundingAction}
        hidden={{
          campaign_id: campaign.id,
          payment_class: credit ? "approved_corporate_credit" : "standard_prepaid",
        }}
      >
        <DialogField label="Driver pay limit (₦)">
          <input
            name="max_driver_liability"
            inputMode="decimal"
            required
            // The current limit (with what a waiting change adds), or empty: never 0.00.
            defaultValue={
              authority || waiting
                ? (sumMoney([
                    String(authority?.max_driver_liability ?? "0"),
                    String(waiting?.requested_liability_amount ?? "0"),
                  ]) ?? "")
                : ""
            }
          />
        </DialogField>
        {credit ? (
          <>
            <DialogField label="Credit amount (₦)">
              <input
                name="credit_limit"
                inputMode="decimal"
                required
                defaultValue={String(authority?.credit_limit ?? terms?.gross_amount ?? "")}
              />
            </DialogField>
            <DialogField label="Due on">
              <input
                name="due_on"
                type="date"
                required
                defaultValue={watCalendarDate(authority?.credit_due_at)}
              />
            </DialogField>
            <DialogField label="Credit terms">
              <textarea name="credit_terms" required maxLength={2000} />
            </DialogField>
          </>
        ) : null}
        {reasonField()}
      </ActionDialog>
    ),
    record_refund: (variant) =>
      terms ? (
        <ActionDialog
          label="Record refund"
          variant={variant}
          title="Record refund"
          confirmLabel="Record refund"
          action={recordRefundAction}
          hidden={{ campaign_id: campaign.id, commercial_terms_id: terms.id }}
        >
          <RefundFields payments={refundPayments} />
          <DialogField label="Bank reference">
            <input name="external_reference" required maxLength={255} />
          </DialogField>
          {reasonField(SEES)}
        </ActionDialog>
      ) : null,
    credit_settlement: (variant) =>
      terms ? (
        <ActionDialog
          label="Record credit payment"
          variant={variant}
          title="Record credit payment"
          confirmLabel="Record"
          action={creditSettlementAction}
          hidden={{ campaign_id: campaign.id, commercial_terms_id: terms.id }}
        >
          <DialogField label="Bank reference">
            <input name="external_reference" required maxLength={255} />
          </DialogField>
          {reasonField()}
        </ActionDialog>
      ) : null,
  };
  // The main step shows once, at the top; every other action sits in its own section.
  // Record refund belongs to Close-out, beside the refund due, so it never sits in the header.
  const headPrimary = primary === "record_refund" ? undefined : primary;
  const action = (name: MoneyAction) =>
    applies[name] && name !== primary ? dialogs[name]("secondary") : null;
  const refund = applies.record_refund
    ? dialogs.record_refund(primary === "record_refund" ? "primary" : "secondary")
    : null;

  return (
    <div className="grid gap-6">
      {headPrimary || campaign.pause?.kind === "budget" ? (
        <div className="staff-money-head">
          <p className="staff-head-line">
            {campaign.pause?.kind === "budget" && commercial.budget_check
              ? `Paused by budget: ${plain(commercial.budget_check.billing_spend_amount, commercial.budget_check.currency)} spent of ${plain(commercial.budget_check.campaign_budget_amount, commercial.budget_check.currency)}.`
              : campaign.pause?.kind === "budget"
                ? "Paused by budget."
                : null}
          </p>
          {headPrimary ? dialogs[headPrimary]("primary") : null}
        </div>
      ) : null}

      <Figures commercial={commercial} invoice={invoice} balance={balance} />

      {/* An ended or cancelled campaign: what is left to settle comes first. */}
      {closed ? (
        <CloseOut
          position={position}
          settlements={commercial.settlements}
          here={here}
          refund={refund}
        />
      ) : null}

      <section className="staff-surface" aria-labelledby="money-quotation">
        <SectionHead
          id="money-quotation"
          title="Quotation"
          chip={
            quotation !== "none" ? (
              <Chip tone={quotation === "accepted" ? "green" : "gold"}>
                {{ requested: "Requested", sent: "Sent", accepted: "Accepted" }[quotation]}
              </Chip>
            ) : undefined
          }
        >
          {action("write_quotation")}
          {action("revise_quotation")}
        </SectionHead>
        <QuotationFacts commercial={commercial} />
      </section>

      <section className="staff-surface" aria-labelledby="money-invoice">
        <SectionHead
          id="money-invoice"
          title="Invoice"
          chip={
            invoice ? (
              // The server's own state for the invoice, the one the Invoices list shows.
              <Chip tone={invoiceState(invoice.state).tone}>
                {invoiceState(invoice.state).label}
              </Chip>
            ) : undefined
          }
        >
          {invoice ? (
            <InfoDialog
              label="Open invoice"
              title={invoice.invoice_number ?? "Invoice"}
              print
              openParam={linked?.id === invoice.id ? "invoice" : undefined}
            >
              <InvoiceDocument
                invoice={invoice}
                terms={terms ?? null}
                campaignName={campaign.name}
              />
            </InfoDialog>
          ) : null}
          {/* An earlier invoice a list linked to (the campaign's terms changed since). */}
          {linked && linked.id !== invoice?.id ? (
            <InfoDialog
              label={`Open ${linked.invoice_number ?? "earlier invoice"}`}
              title={linked.invoice_number ?? "Invoice"}
              print
              openParam="invoice"
            >
              <InvoiceDocument
                invoice={linked}
                terms={linked.commercial_terms_id === terms?.id ? terms : null}
                campaignName={campaign.name}
              />
            </InfoDialog>
          ) : null}
          {action("issue_invoice")}
          {invoice && invoice.status === "issued" && can("invoices.manage") ? (
            <MoreMenu
              label="More invoice actions"
              items={(["credit_note", "debit_note"] as const).map((kind) =>
                noteItem(campaign.id, invoice.id, kind),
              )}
            />
          ) : null}
        </SectionHead>
        {invoice ? (
          <>
            {/* Total, received and owing are in the band above; not said twice. */}
            <Facts
              items={[
                {
                  label: "Number",
                  value: <span className="whitespace-nowrap">{invoice.invoice_number}</span>,
                },
                { label: "Issued", value: shortDay(invoice.issued_at) },
              ]}
            />
            {invoice.corrections?.length ? (
              <DataTable
                caption="Credit and debit notes"
                rows={invoice.corrections}
                rowKey={(row) => row.id}
                empty={null}
                columns={[
                  {
                    key: "date",
                    header: "Date",
                    cell: (row) => <span className="staff-num">{shortDay(row.created_at)}</span>,
                  },
                  {
                    key: "kind",
                    header: "Kind",
                    cell: (row) =>
                      row.correction_type === "credit_note" ? "Credit note" : "Debit note",
                  },
                  {
                    key: "reason",
                    header: "Reason",
                    cell: (row) => <span className="staff-clip">{row.reason}</span>,
                  },
                  {
                    key: "amount",
                    header: "Amount",
                    align: "end",
                    cell: (row) => money(row.gross_amount, row.currency),
                  },
                ]}
              />
            ) : null}
          </>
        ) : terms && !commercial.issuing_available && !cancelled ? (
          <Empty>Terrax&apos;s invoice details are missing.</Empty>
        ) : (
          <Empty>No invoice yet.</Empty>
        )}
      </section>

      <section className="staff-surface" aria-labelledby="money-payments">
        <SectionHead id="money-payments" title="Payments">
          {action("record_payment")}
        </SectionHead>
        {receipts === undefined ? (
          <Unavailable retryHref={here} />
        ) : (
          <DataTable
            caption="Payments"
            rows={receiptRows}
            rowKey={(row) => row.id}
            empty={<Empty>No payments.</Empty>}
            marked={(row) => row.id === marked?.id}
            columns={paymentColumns({
              campaignId: campaign.id,
              can,
              markedId: marked?.id,
            })}
          />
        )}
      </section>

      {/* An ended or cancelled campaign without funding has nothing to say here. */}
      {terms && !(closed && !authority && !waiting) ? (
        <section className="staff-surface" aria-labelledby="money-funding">
          <SectionHead id="money-funding" title="Funding">
            {action("approve_funding")}
            {action("credit_settlement")}
          </SectionHead>
          {waiting ? (
            <p className="staff-note">
              A change needs {plain(String(waiting.requested_liability_amount), terms.currency)}{" "}
              more driver pay limit.{" "}
              <Link href={`/admin/campaigns/${campaign.id}?tab=changes`} className="staff-link">
                See change
              </Link>
            </p>
          ) : null}
          {authority ? (
            <Facts
              items={[
                {
                  label: "Funding",
                  value:
                    authority.authority_type === "approved_credit"
                      ? "Company credit"
                      : "Pay in advance",
                },
                // The driver pay limit is in the band above.
                ...(authority.authority_type === "approved_credit"
                  ? [{ label: "Credit due", value: shortDay(authority.credit_due_at) }]
                  : []),
              ]}
            />
          ) : (
            <Empty>No funding approved yet.</Empty>
          )}
        </section>
      ) : null}

      {closed && revisions?.length === 0 ? null : (
        <PayTerms
          campaignId={campaign.id}
          history={revisions}
          editable={!closed && can("pay_terms.manage")}
          here={here}
        />
      )}
    </div>
  );
}

/** A section's heading, its state chip, and its own actions on the right. */
function SectionHead({
  id,
  title,
  chip,
  children,
}: {
  id: string;
  title: string;
  chip?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="staff-panel-head staff-panel-head-center">
      <div className="staff-section-name">
        <h2 id={id}>{title}</h2>
        {chip}
      </div>
      <div className="staff-section-actions">{children}</div>
    </div>
  );
}

function Figures({
  commercial,
  invoice,
  balance,
}: {
  commercial?: Commercial;
  invoice?: Invoice;
  balance?: string;
}) {
  const quoted = commercial?.terms ?? commercial?.revisions.at(-1);
  const dash = commercial ? "—" : undefined;
  return (
    <FiguresBand
      label="Campaign money"
      phone="list"
      figures={[
        { label: "Quoted", value: quoted ? money(quoted.gross_amount, quoted.currency) : dash },
        {
          label: "Invoiced",
          value: invoice ? money(invoice.effective_obligation_amount, invoice.currency) : dash,
        },
        {
          label: "Received",
          value: invoice ? money(invoice.funded_amount, invoice.currency) : dash,
        },
        { label: "Owing", value: invoice && balance ? money(balance, invoice.currency) : dash },
        {
          label: "Driver pay limit",
          value: commercial?.financial_authority
            ? money(
                commercial.financial_authority.max_driver_liability,
                commercial.financial_authority.currency,
              )
            : dash,
          note: commercial?.financial_authority ? "Most that drivers can be owed" : undefined,
        },
      ]}
    />
  );
}

function QuotationFacts({ commercial }: { commercial: Commercial }) {
  const quote = commercial.terms ?? commercial.revisions.at(-1);
  const note = commercial.quote_request?.request_details?.notes;
  const asked = typeof note === "string" && note.trim() ? note.trim() : undefined;
  if (!quote && !asked)
    return (
      <Empty>
        {commercial.quote_request
          ? "The advertiser asked for a quotation."
          : "No quotation asked for."}
      </Empty>
    );
  return (
    <Facts
      items={[
        ...(asked
          ? [
              {
                label: "Advertiser's note",
                value: <span className="whitespace-pre-line">{asked}</span>,
              },
            ]
          : []),
        ...(quote
          ? [
              ...quote.line_items.map((line, index) => ({
                label:
                  String(
                    line.description ?? (line.kind === "production" ? "Production" : "Campaign"),
                  ) || `Line ${index + 1}`,
                value: (
                  <span className="staff-num">
                    {Number(line.quantity ?? 1) > 1 ? `${Number(line.quantity)} × ` : ""}
                    {plain(String(line.unit_amount ?? line.amount ?? ""), quote.currency)}
                  </span>
                ),
              })),
              {
                label: `VAT ${vatRateToPercentage(quote.tax_rate) ?? ""}%`,
                value: money(quote.tax_amount, quote.currency),
              },
              { label: "Total", value: money(quote.gross_amount, quote.currency) },
              { label: "Payment", value: PAYMENT_CLASS[quote.payment_class] ?? "—" },
            ]
          : []),
      ]}
    />
  );
}

function QuotationDialog({
  campaign,
  commercial,
  label,
  variant,
}: {
  campaign: Campaign;
  commercial: Commercial;
  label: string;
  variant: "primary" | "secondary";
}) {
  const latest = commercial.revisions.at(-1);
  const request = commercial.quote_request;
  if (!request) return null;
  const lines: Record<string, unknown>[] = latest?.line_items.length
    ? [...latest.line_items]
    : [{ code: "MEDIA", kind: "media", description: "", quantity: 1, unit_amount: "" }];
  if (!lines.some((line) => line.kind === "production"))
    lines.push({
      code: "PRINT",
      kind: "production",
      description: "Printing and fitting",
      quantity: 1,
      unit_amount: "",
    });
  const scope = latest?.production_scope ?? {};
  return (
    <ActionDialog
      label={label}
      variant={variant}
      title={`Quotation for ${campaign.name}`}
      confirmLabel="Send quotation"
      action={quotationAction}
      hidden={{
        campaign_id: campaign.id,
        quote_request_id: request.id,
        currency: latest?.currency ?? campaign.currency,
        previous_production_scope: JSON.stringify(scope),
        previous_payment_terms: JSON.stringify(latest?.payment_terms ?? {}),
      }}
    >
      <DialogField label="Quote reference">
        <input
          name="quote_reference"
          required
          maxLength={120}
          defaultValue={latest?.quote_reference ?? `TX-${campaign.id.slice(0, 8).toUpperCase()}`}
        />
      </DialogField>
      {lines.map((line, index) => {
        const production = line.kind === "production";
        return (
          <fieldset key={index} className="staff-fieldset">
            <legend>{production ? "Printing and fitting (optional)" : "Campaign"}</legend>
            <input
              type="hidden"
              name="line_code"
              value={String(line.code ?? (production ? "PRINT" : "MEDIA"))}
            />
            <input type="hidden" name="line_kind" value={String(line.kind ?? "media")} />
            <input type="hidden" name="line_metadata" value={JSON.stringify(line.metadata ?? {})} />
            <DialogField label={production ? "What is made" : "Service"}>
              <input
                name="description"
                required={!production}
                maxLength={500}
                defaultValue={String(line.description ?? "")}
              />
            </DialogField>
            {production ? (
              <input type="hidden" name="quantity" value="1" />
            ) : (
              <DialogField label="Number of campaigns">
                <input
                  name="quantity"
                  type="number"
                  min={1}
                  required
                  defaultValue={String(line.quantity ?? 1)}
                />
              </DialogField>
            )}
            <DialogField label={production ? "Price before VAT (₦)" : "Price each before VAT (₦)"}>
              <input
                name="unit_amount"
                inputMode="decimal"
                required={!production}
                defaultValue={String(line.unit_amount ?? line.amount ?? "")}
              />
            </DialogField>
          </fieldset>
        );
      })}
      <DialogField label="VAT (%)">
        <input
          name="tax_percentage"
          inputMode="decimal"
          required
          defaultValue={vatRateToPercentage(latest?.tax_rate ?? "0.075") ?? ""}
        />
      </DialogField>
      <DialogField label="Starts">
        <input
          name="campaign_start_date"
          type="date"
          required
          defaultValue={String(scope.campaign_start_date ?? watCalendarDate(campaign.start_at))}
        />
      </DialogField>
      <DialogField label="Ends">
        <input
          name="campaign_end_date"
          type="date"
          required
          defaultValue={String(scope.campaign_end_date ?? watCalendarDate(campaign.end_at))}
        />
      </DialogField>
      <DialogField label="Cars">
        <input
          name="vehicle_count"
          type="number"
          min={1}
          required
          defaultValue={scope.vehicle_count ? String(scope.vehicle_count) : undefined}
        />
      </DialogField>
      <DialogField label="How the advertiser pays">
        <select
          name="payment_class"
          required
          defaultValue={latest?.payment_class ?? "standard_prepaid"}
        >
          <option value="standard_prepaid">Pay in advance</option>
          <option value="approved_corporate_credit">Company credit</option>
        </select>
      </DialogField>
      <DialogField label="Payment terms">
        <textarea
          name="payment_terms"
          required
          maxLength={2000}
          defaultValue={latest ? String(latest.payment_terms.notes ?? "") : undefined}
        />
      </DialogField>
    </ActionDialog>
  );
}

function noteItem(
  campaignId: string,
  invoiceId: string,
  kind: "credit_note" | "debit_note",
): MoreItem {
  const name = kind === "credit_note" ? "Credit note" : "Debit note";
  return {
    kind: "dialog",
    label: `Add ${name.toLowerCase()}`,
    title: name,
    confirmLabel: "Add",
    action: invoiceCorrectionAction,
    hidden: {
      campaign_id: campaignId,
      invoice_id: invoiceId,
      correction_type: kind,
      correction_reference: crypto.randomUUID(),
    },
    children: (
      <>
        <DialogField label="Amount before VAT (₦)" hint="VAT is added at the invoice's rate.">
          <input name="net_amount" inputMode="decimal" required />
        </DialogField>
        {reasonField(SEES)}
      </>
    ),
  };
}

function paymentColumns({
  campaignId,
  can,
  markedId,
}: {
  campaignId: string;
  can: (capability: string) => boolean;
  markedId?: string;
}): Column<ReceiptRow>[] {
  const items = (row: ReceiptRow): MoreItem[] => {
    const list: MoreItem[] = [];
    const receipt = { campaign_id: campaignId, receipt_id: row.id };
    if (["received", "unapplied"].includes(row.status) && can("receipts.manage"))
      list.push({
        kind: "dialog",
        label: "Reverse",
        title:
          `Reverse ${plain(row.amount, row.currency)} received ${shortDay(row.observed_at) ?? ""}?`.replace(
            " ?",
            "?",
          ),
        confirmLabel: "Reverse",
        tone: "danger",
        action: reverseAction,
        hidden: receipt,
        children: (
          <>
            <fieldset className="staff-fieldset">
              <legend>Why</legend>
              <label className="staff-check">
                <input type="radio" name="kind" value="refund" required />
                Returned to the advertiser
              </label>
              <label className="staff-check">
                <input type="radio" name="kind" value="not_received" required />
                Never arrived
              </label>
            </fieldset>
            {reasonField(SEES)}
          </>
        ),
      });
    if (row.status === "reversed" && can("receipts.manage"))
      list.push({
        kind: "dialog",
        label: "Not received",
        title: "Mark as not received?",
        confirmLabel: "Mark as not received",
        tone: "danger",
        action: notReceivedAction,
        hidden: receipt,
        children: reasonField(SEES),
      });
    return list;
  };
  return [
    {
      key: "date",
      header: "Date",
      cell: (row) => (
        <span className="staff-num">
          {row.id === markedId ? <span className="sr-only">The payment you opened: </span> : null}
          {shortDay(row.observed_at) ?? "—"}
        </span>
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
      cell: (row) => (
        <Chip tone={paymentState(row.status).tone}>{paymentState(row.status).label}</Chip>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "end",
      cell: (row) => money(row.amount, row.currency),
    },
    {
      key: "actions",
      header: "Action",
      align: "end",
      cell: (row) => (
        <MoreMenu
          label={`More actions for the ${shortDay(row.observed_at) ?? ""} payment`}
          items={items(row)}
        />
      ),
    },
  ];
}

async function payTermsHistory(
  api: ApiClient,
  campaignId: string,
  shared?: () => Promise<{ data?: RulesPage }>,
): Promise<Revision[] | undefined> {
  // The page's own read of the rules when it has one, so the list is read once.
  const rules = await attempt(
    () =>
      shared?.() ??
      api.GET("/api/v1/admin/campaigns/{campaign_id}/payout-rules", {
        params: { path: { campaign_id: campaignId }, query: { limit: 100 } },
      }),
  );
  if (!rules) return undefined;
  const rule = rules.items.find((item) => item.status === "active");
  if (!rule) return [];
  const page = await attempt(() =>
    api.GET("/api/v1/admin/campaigns/{campaign_id}/payout-rules/{rule_id}/revisions", {
      params: { path: { campaign_id: campaignId, rule_id: rule.id }, query: { limit: 50 } },
    }),
  );
  return page?.items.filter((revision) => revision.formula_version === "payout_v4");
}

/** The pay in effect now: the newest revision that has started. */
export function currentPay(history: Revision[], now = Date.now()) {
  return history
    .filter((revision) => Date.parse(revision.effective_from) <= now)
    .sort((a, b) => Date.parse(b.effective_from) - Date.parse(a.effective_from))[0];
}

function PayTerms({
  campaignId,
  history,
  editable,
  here,
}: {
  campaignId: string;
  history: Revision[] | undefined;
  editable: boolean;
  here: string;
}) {
  const now = history ? currentPay(history) : undefined;
  return (
    <section className="staff-surface" aria-labelledby="money-pay-terms">
      <SectionHead id="money-pay-terms" title="Pay terms">
        {editable && history ? (
          <ActionDialog
            variant="secondary"
            label={now ? "Change pay terms" : "Set pay terms"}
            title={now ? "Change pay terms" : "Set pay terms"}
            description="Drivers keep the pay they accepted."
            confirmLabel="Publish"
            action={changePayTermsAction}
            hidden={{ campaign_id: campaignId }}
          >
            <DialogField label="Day rate (₦)">
              <input name="daily_rate_naira" inputMode="decimal" required />
            </DialogField>
            <DialogField label="Miles for a full day">
              <input name="daily_target_miles" inputMode="decimal" required />
            </DialogField>
            <DialogField label="Starts">
              <input name="effective_from" type="datetime-local" required />
            </DialogField>
            {reasonField()}
          </ActionDialog>
        ) : null}
      </SectionHead>
      {history === undefined ? (
        <Unavailable retryHref={here} />
      ) : (
        <>
          {now ? (
            <p className="staff-head-line staff-section-pad">
              {plain(String(now.daily_rate_naira), now.currency)} a day for{" "}
              {Number(now.daily_target_miles)} miles.
            </p>
          ) : null}
          <DataTable
            caption="Pay history"
            rows={history}
            rowKey={(row) => row.id}
            empty={<Empty>No pay terms yet.</Empty>}
            columns={[
              {
                key: "from",
                header: "From",
                cell: (row) => <span className="staff-num">{shortDay(row.effective_from)}</span>,
              },
              {
                key: "rate",
                header: "Day rate",
                align: "end",
                cell: (row) => money(String(row.daily_rate_naira), row.currency),
              },
              {
                key: "miles",
                header: "Miles",
                align: "end",
                cell: (row) => <span className="staff-num">{Number(row.daily_target_miles)}</span>,
              },
              {
                key: "reason",
                header: "Reason",
                cell: (row) => <span className="staff-clip">{row.reason}</span>,
              },
            ]}
          />
        </>
      )}
    </section>
  );
}

function CloseOut({
  position,
  settlements,
  here,
  refund,
}: {
  position: Position | undefined;
  settlements: Commercial["settlements"];
  here: string;
  /** Record refund, when it applies: beside the refund due. */
  refund?: ReactNode;
}) {
  const cancellation = position?.cancellation;
  // Campaign money is in one currency; the campaign total uses the rows' own.
  const currency = position?.items[0]?.currency ?? cancellation?.currency;
  return (
    <section className="staff-surface" aria-labelledby="money-close-out">
      <SectionHead id="money-close-out" title="Close-out">
        {refund}
      </SectionHead>
      {!position ? (
        <Unavailable retryHref={here} />
      ) : (
        <>
          <Facts
            items={[
              // Every driver's, not only the rows shown: the server's own figure.
              { label: "Driver pay not yet paid", value: money(position.unpaid_amount, currency) },
              ...(cancellation
                ? [
                    {
                      label: "Refund due",
                      value:
                        cancellation.refund_still_due === null
                          ? undefined
                          : money(String(cancellation.refund_still_due), cancellation.currency),
                    },
                    ...(cancellation.owed_back !== null && Number(cancellation.owed_back) > 0
                      ? [
                          {
                            // Refunds paid on payments that never arrived: the advertiser repays them.
                            label: "Owed back by the advertiser",
                            value: money(String(cancellation.owed_back), cancellation.currency),
                          },
                        ]
                      : []),
                  ]
                : []),
            ]}
          />
          {(cancellation?.payments ?? []).some(
            (item) => item.split && Number(item.refund_due) > 0,
          ) ? (
            <p className="staff-note">
              A payment that also paid for another campaign can&apos;t be refunded here.
            </p>
          ) : null}
          <DataTable
            caption="Driver pay on this campaign"
            rows={position.items}
            rowKey={(row) => `${row.driver_profile_id}:${row.currency}`}
            empty={<Empty>No driver pay on this campaign.</Empty>}
            columns={[
              {
                key: "driver",
                header: "Driver",
                cell: (row) => (
                  <Link href={`/admin/drivers/${row.driver_profile_id}`} className="staff-row-link">
                    {row.driver_name}
                  </Link>
                ),
              },
              {
                key: "earned",
                header: "Earned",
                align: "end",
                cell: (row) => money(String(row.earned_net), row.currency),
              },
              {
                key: "paid",
                header: "Paid",
                align: "end",
                cell: (row) => money(String(row.cash_paid), row.currency),
              },
              {
                key: "unpaid",
                header: "Not yet paid",
                align: "end",
                // The server's figure: earned less cash paid and recovery offsets, never below zero.
                cell: (row) => money(row.unpaid_amount, row.currency),
              },
            ]}
          />
          {position.total > position.items.length ? (
            <p className="staff-head-line staff-section-pad">
              Showing {position.items.length} of {plural(position.total, "driver", "drivers")}.
            </p>
          ) : null}
          {settlements.length ? (
            <>
              <h3 className="staff-panel-head text-[0.9375rem] font-semibold">Refunds</h3>
              <DataTable
                caption="Refunds"
                rows={settlements}
                rowKey={(row) => row.id}
                empty={null}
                columns={[
                  {
                    key: "date",
                    header: "Date",
                    cell: (row) => <span className="staff-num">{shortDay(row.recorded_at)}</span>,
                  },
                  {
                    key: "kind",
                    header: "Kind",
                    cell: (row) =>
                      row.disposition === "credit_settlement_recorded"
                        ? "Credit payment"
                        : "Refund",
                  },
                  {
                    key: "reference",
                    header: "Bank reference",
                    cell: (row) => row.external_reference,
                  },
                  {
                    key: "amount",
                    header: "Amount",
                    align: "end",
                    cell: (row) => money(String(row.amount), row.currency),
                  },
                ]}
              />
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
