import type { ReactNode } from "react";
import { ActionDialog, DialogField, type MoreItem } from "@/components/staff/action-dialog";
import { DataTable } from "@/components/staff/data-table";
import { Facts } from "@/components/staff/review-layout";
import type { components } from "@/lib/api/schema";
import { watCalendarDate } from "@/lib/billing/invoice-document";
import { vatRateToPercentage } from "@/lib/billing/vat-percentage";
import { formatMoney } from "@/lib/format";
import { moneyFigure, shortDay } from "@/lib/staff/format";
import { NamedActions } from "@/lib/staff/named-actions";
import { chargedFor } from "../../../finance/payments/query";
import { invoiceCorrectionAction, issueInvoiceAction, recordPaymentAction } from "./actions";

type Invoice = components["schemas"]["InvoiceRead"];
type Price = Pick<
  components["schemas"]["CommercialTermsRead"],
  "line_items" | "currency" | "net_amount" | "tax_rate" | "tax_amount" | "gross_amount"
>;
type Look = "primary" | "secondary";

export const SEES = "The advertiser sees this.";

export const money = (value: string | null | undefined, currency?: string) =>
  value === null || value === undefined ? undefined : (
    <span className="staff-num">{moneyFigure(String(value), currency) ?? "—"}</span>
  );
export const plain = (value: string | null | undefined, currency?: string) =>
  formatMoney(value === null || value === undefined ? undefined : String(value), currency);
export const reasonField = (hint?: string) => (
  <DialogField label="Reason" hint={hint}>
    <textarea name="reason" required maxLength={1000} />
  </DialogField>
);

/** "TXM-2026-000025, issued Sun 27 Dec" */
export const issuedAs = (invoice: Pick<Invoice, "invoice_number" | "issued_at">) =>
  [invoice.invoice_number, invoice.issued_at && `issued ${shortDay(invoice.issued_at)}`]
    .filter(Boolean)
    .join(", ");

/** A section's heading with its state chip, a few words on it, and its own actions on the right. */
export function SectionHead({
  id,
  title,
  detail,
  chip,
  children,
}: {
  id: string;
  title: string;
  /** The one or two facts that would otherwise be the section's whole body. */
  detail?: ReactNode;
  chip?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="staff-panel-head staff-panel-head-center">
      <div className="staff-section-name">
        <h2 id={id}>{title}</h2>
        {chip}
        {detail ? <span className="staff-panel-meta">{detail}</span> : null}
      </div>
      <div className="staff-section-actions">{children}</div>
    </div>
  );
}

/** A price's lines, its VAT and its total. */
export function priceFacts(price: Price) {
  return [
    ...price.line_items.map((line, index) => ({
      label:
        String(line.description ?? (line.kind === "production" ? "Production" : "Campaign")) ||
        `Line ${index + 1}`,
      value: (
        <span className="staff-num">
          {Number(line.quantity ?? 1) > 1 ? `${Number(line.quantity)} × ` : ""}
          {plain(String(line.unit_amount ?? line.amount ?? ""), price.currency)}
        </span>
      ),
    })),
    {
      label: `VAT ${vatRateToPercentage(price.tax_rate) ?? ""}%`,
      value: money(price.tax_amount, price.currency),
    },
    { label: "Total", value: money(price.gross_amount, price.currency) },
  ];
}

/** The invoice of one accepted price: the campaign's, or a new design's. */
export function IssueInvoice({
  campaignId,
  termsId,
  price,
  variant,
}: {
  campaignId: string;
  termsId: string;
  price: Price;
  variant: Look;
}) {
  return (
    <ActionDialog
      label="Issue invoice"
      variant={variant}
      title={`Issue invoice for ${plain(price.gross_amount, price.currency)}?`}
      description={
        <Facts
          items={[
            { label: "Before VAT", value: money(price.net_amount, price.currency) },
            {
              label: `VAT ${vatRateToPercentage(price.tax_rate) ?? ""}%`,
              value: money(price.tax_amount, price.currency),
            },
            { label: "Total", value: money(price.gross_amount, price.currency) },
          ]}
        />
      }
      confirmLabel="Issue invoice"
      action={issueInvoiceAction}
      hidden={{ campaign_id: campaignId, commercial_terms_id: termsId }}
    />
  );
}

/** A bank transfer paid towards this invoice, and no other. */
export function RecordPayment({
  invoice,
  balance,
  variant,
}: {
  invoice: Invoice;
  balance: string;
  variant: Look;
}) {
  return (
    <ActionDialog
      label="Record payment"
      variant={variant}
      title="Record payment"
      description={`For invoice ${invoice.invoice_number}: ${chargedFor(invoice).toLowerCase()}.`}
      confirmLabel="Record payment"
      action={recordPaymentAction}
      hidden={{
        campaign_id: invoice.campaign_id,
        organization_id: invoice.organization_id,
        commercial_terms_id: invoice.commercial_terms_id,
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
  );
}

/** Credit and debit notes; a closed new design's invoice can only go down. */
export function NotesMenu({ invoice, closed = false }: { invoice: Invoice; closed?: boolean }) {
  if (invoice.status !== "issued") return null;
  return (
    <NamedActions
      links
      items={(closed ? (["credit_note"] as const) : (["credit_note", "debit_note"] as const)).map(
        (kind) => noteItem(invoice.campaign_id, invoice.id, kind),
      )}
    />
  );
}

export function NotesTable({ invoice }: { invoice: Invoice }) {
  if (!invoice.corrections?.length) return null;
  return (
    <DataTable
      caption="Credit and debit notes"
      rows={invoice.corrections}
      rowKey={(row) => row.id}
      empty={null}
      stack="rows"
      columns={[
        {
          key: "date",
          header: "Date",
          cell: (row) => <span className="staff-num">{shortDay(row.created_at)}</span>,
        },
        {
          key: "kind",
          header: "Kind",
          cell: (row) => (row.correction_type === "credit_note" ? "Credit note" : "Debit note"),
        },
        {
          key: "reason",
          header: "Reason",
          cell: (row) => row.reason,
        },
        {
          key: "amount",
          header: "Amount",
          align: "end",
          cell: (row) => money(row.gross_amount, row.currency),
        },
      ]}
    />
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
    confirmLabel: `Add ${name.toLowerCase()}`,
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
