import Link from "next/link";
import type { components } from "@/lib/api/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { buttonClass } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { startInvoicePayment } from "@/app/advertiser/billing/actions";
import { moneyMinor } from "@/lib/advertiser/budget-display";
import { invoiceAmountLeftToPay } from "@/lib/billing/history";
import { CANCELLED_INVOICE_LABEL, NO_PRICE_INVOICE_LABEL } from "@/lib/billing/invoice-document";

type Invoice = components["schemas"]["InvoiceRead"];
type Settlement = components["schemas"]["SettlementRead"];

const paymentLabel: Record<string, string> = {
  unpaid: "Not paid",
  partially_paid: "Part paid",
  paid: "Paid",
  no_price: NO_PRICE_INVOICE_LABEL,
  cancelled: CANCELLED_INVOICE_LABEL,
};

const correctionLabel: Record<string, string> = {
  credit_note: "Credit note",
  debit_note: "Extra charge",
};

/** What a cancelled campaign's advertiser gets back, or got; "" when nothing goes back. */
export function refundWords(
  refund: components["schemas"]["CancellationRefundRead"] | null | undefined,
  currency: string,
) {
  const due = Number(refund?.still_due ?? 0);
  const returned = Number(refund?.returned ?? 0);
  return [
    returned > 0 && `Terrax Media has returned ${formatMoney(returned, currency)} to you.`,
    due > 0 &&
      `Terrax Media will return ${returned > 0 ? "the other " : ""}${formatMoney(due, currency)}${returned > 0 ? "" : " to you"}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** An issued invoice that still has money owing on it. */
export function isOutstandingInvoice(invoice: Invoice) {
  const obligation = moneyMinor(invoice.effective_obligation_amount);
  const funded = moneyMinor(invoice.funded_amount);
  return (
    invoice.status === "issued" &&
    invoice.payment_status !== "paid" &&
    invoice.payment_status !== "cancelled" &&
    obligation !== null &&
    funded !== null &&
    obligation > funded
  );
}

export function invoiceStatusLabel(invoice: Invoice) {
  if (invoice.status === "draft") return "Draft";
  if (invoice.status === "void") return "Cancelled";
  return paymentLabel[invoice.payment_status] ?? "Other";
}

export function invoiceStatusTone(invoice: Invoice) {
  if (invoice.status !== "issued" || ["cancelled", "no_price"].includes(invoice.payment_status))
    return "default" as const;
  return invoice.payment_status === "paid"
    ? ("green" as const)
    : invoice.payment_status === "partially_paid"
      ? ("amber" as const)
      : ("coral" as const);
}

/** Shown in place of any way to pay for a design whose campaign ended before it was printed. */
export function DesignWontPrintNote({ invoice }: { invoice: Invoice }) {
  return invoice.design_wont_print && isOutstandingInvoice(invoice) ? (
    <p className="text-sm">
      This campaign has ended, so this design won&apos;t be printed. Contact Terrax Media before you
      pay.
    </p>
  ) : null;
}

/** Paystack checkout for an outstanding NGN invoice; nothing where it can't be paid online. */
export function InvoicePayForm({ invoice }: { invoice: Invoice }) {
  if (
    invoice.design_wont_print ||
    !invoice.online_payment_available ||
    invoice.currency !== "NGN" ||
    !isOutstandingInvoice(invoice)
  )
    return null;
  return (
    <form action={startInvoicePayment}>
      <input type="hidden" name="invoiceId" value={invoice.id} />
      <button type="submit" className={buttonClass()}>
        Pay online
      </button>
    </form>
  );
}

/** What an invoice or payment is for, as a title. */
export const invoiceTitle = (invoice: Pick<Invoice, "design_change_id">, campaignName: string) =>
  invoice.design_change_id ? `New design for ${campaignName}` : campaignName;

/** A correction or a refund: what and how much, then why, when and its reference. */
function Entry({
  label,
  amount,
  reason,
  date,
  reference,
}: {
  label: string;
  amount: string;
  reason: string;
  date: string;
  reference: string | null;
}) {
  return (
    <li className="text-sm">
      <p className="flex flex-wrap justify-between gap-x-4">
        <span className="font-medium">{label}</span>
        <span>{amount}</span>
      </p>
      <p>{reason}</p>
      <p className="text-muted flex flex-wrap gap-x-4 text-xs">
        <span>{formatDate(date)}</span>
        {reference ? <span>Reference {reference}</span> : null}
      </p>
    </li>
  );
}

/**
 * One campaign's rows in Invoice history: a row for each invoice that opens it, with its
 * corrections, and the campaign's refunds under the first. Paying happens in "To pay".
 */
export function invoiceRows({
  campaign,
  invoices,
  settlements,
  refund,
}: {
  campaign: { id: string; name: string };
  invoices: Invoice[];
  settlements: Settlement[];
  /** `refundWords` for a cancelled campaign. */
  refund: string;
}) {
  const refunds =
    refund || settlements.length ? (
      <ul className="mt-3 space-y-3">
        {refund ? <li className="text-sm">{refund}</li> : null}
        {settlements.map((settlement) => (
          <Entry
            key={settlement.id}
            label={settlement.disposition === "refund_recorded" ? "Refund" : "Other"}
            amount={formatMoney(settlement.amount, settlement.currency)}
            reason={settlement.reason}
            date={settlement.recorded_at}
            reference={settlement.external_reference}
          />
        ))}
      </ul>
    ) : null;
  const anchor = { id: `campaign-${campaign.id}`, className: "scroll-mt-24 px-6 py-4" };
  if (!invoices.length)
    return refunds
      ? [
          <li key={campaign.id} {...anchor}>
            <p className="font-medium">{campaign.name}</p>
            <p className="text-muted text-sm">No invoice yet.</p>
            {refunds}
          </li>,
        ]
      : [];
  return invoices.map((invoice, index) => (
    <li key={invoice.id} {...anchor} id={index ? undefined : anchor.id}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <Link
            data-row-link
            href={`/advertiser/billing/${invoice.campaign_id}/invoices/${invoice.id}`}
            className="group block"
          >
            <span className="block font-medium">{invoiceTitle(invoice, campaign.name)}</span>{" "}
            <span className="text-green block text-sm font-semibold group-hover:underline">
              {invoice.invoice_number ? `Invoice ${invoice.invoice_number}` : "Draft invoice"}
            </span>
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {invoiceStatusLabel(invoice) === "Paid" ? null : (
            <StatusChip tone={invoiceStatusTone(invoice)}>{invoiceStatusLabel(invoice)}</StatusChip>
          )}
          <span className="text-sm font-medium tabular-nums">
            {formatMoney(invoice.effective_obligation_amount, invoice.currency)}
          </span>
        </div>
      </div>
      {invoice.payment_status === "partially_paid" ? (
        <p className="text-muted mt-1 text-sm">
          {formatMoney(invoice.funded_amount, invoice.currency)} paid,{" "}
          {formatMoney(invoiceAmountLeftToPay(invoice), invoice.currency)} left to pay
        </p>
      ) : null}
      {invoice.corrections?.length ? (
        <div className="mt-3">
          <p className="text-muted text-sm">
            {formatMoney(invoice.gross_amount, invoice.currency)} before corrections
          </p>
          <ul className="mt-2 space-y-3">
            {invoice.corrections.map((correction) => (
              <Entry
                key={correction.id}
                label={correctionLabel[correction.correction_type] ?? "Other"}
                amount={`${formatMoney(correction.gross_amount, correction.currency)} including VAT`}
                reason={correction.reason}
                date={correction.created_at}
                reference={correction.correction_number}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {index ? null : refunds}
    </li>
  ));
}
