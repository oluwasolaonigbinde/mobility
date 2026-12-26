import Link from "next/link";
import type { components } from "@/lib/api/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { Panel } from "@/components/ui/panel";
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

const settlementLabel: Record<string, string> = {
  refund_recorded: "Refund",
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

function words(value: string) {
  return (
    (
      {
        issued: "Issued",
        credit_note: "Credit note",
        debit_note: "Extra charge",
        refund_recorded: "Refund",
      } as Record<string, string>
    )[value] ?? "Other"
  );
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
  return paymentLabel[invoice.payment_status] ?? words(invoice.payment_status);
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
    <p className="mt-2 text-sm">
      This campaign has ended, so this design won&apos;t be printed. Contact Terrax Media before you
      pay.
    </p>
  ) : null;
}

/** Paystack checkout for an outstanding NGN invoice; other invoices offer no online payment. */
export function InvoicePayForm({
  invoice,
  showNote = true,
}: {
  invoice: Invoice;
  showNote?: boolean;
}) {
  if (invoice.design_wont_print) return <DesignWontPrintNote invoice={invoice} />;
  if (!isOutstandingInvoice(invoice) || invoice.currency !== "NGN") return null;
  if (!invoice.online_payment_available)
    return showNote ? (
      <p className="text-muted mt-2 text-sm">
        Pay by bank transfer using the details on your invoice.
      </p>
    ) : null;
  return (
    <form action={startInvoicePayment} className="mt-4">
      <input type="hidden" name="invoiceId" value={invoice.id} />
      <button
        type="submit"
        className="bg-amber text-ink rounded-lg px-4 py-2 text-sm font-semibold"
      >
        Pay invoice online
      </button>
      {showNote ? <p className="text-muted mt-2 text-sm">Pay by card or bank transfer.</p> : null}
    </form>
  );
}

function InvoiceAmounts({ invoice }: { invoice: Invoice }) {
  const corrected = invoice.effective_obligation_amount !== invoice.gross_amount;
  return (
    <p className="micro text-muted mt-1">
      {formatMoney(invoice.effective_obligation_amount, invoice.currency)} total
      {corrected
        ? ` (was ${formatMoney(invoice.gross_amount, invoice.currency)} before corrections)`
        : ""}{" "}
      · {formatMoney(invoice.funded_amount, invoice.currency)} paid
      {invoice.payment_status === "partially_paid"
        ? ` · ${formatMoney(invoiceAmountLeftToPay(invoice), invoice.currency)} left to pay`
        : ""}
    </p>
  );
}

/**
 * A campaign's invoices, with corrections and refunds shown as plain lines.
 * On the billing page payment happens in "To pay", so `showPayment` is off there.
 */
export function CommercialHistory({
  invoices,
  settlements,
  campaign,
  refund = "",
  showPayment = false,
}: {
  invoices: Invoice[];
  settlements: Settlement[];
  campaign?: { id: string; name: string };
  /** `refundWords` for a cancelled campaign. */
  refund?: string;
  showPayment?: boolean;
}) {
  if (!invoices.length && !settlements.length) return null;

  return (
    <Panel
      id={campaign ? `campaign-${campaign.id}` : undefined}
      className={campaign ? "mt-4 scroll-mt-24 overflow-hidden" : "mt-6 overflow-hidden"}
    >
      <div className="border-edge flex flex-wrap items-start justify-between gap-3 border-b px-6 py-4">
        {campaign ? (
          <Link
            href={`/advertiser/campaigns/${campaign.id}`}
            className="hover:text-amber font-medium"
          >
            {campaign.name}
          </Link>
        ) : (
          <h3 className="font-display text-lg font-semibold">Invoice history</h3>
        )}
        {refund ? <p className="w-full text-sm">{refund}</p> : null}
      </div>

      {invoices.length ? (
        <ul className="divide-edge/60 divide-y">
          {invoices.map((invoice) => (
            <li key={invoice.id} className="px-6 py-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-sm">
                    {invoice.invoice_number ?? "Draft — number assigned on issue"}
                    {invoice.design_change_id ? " · New design" : null}
                  </p>
                  <InvoiceAmounts invoice={invoice} />
                  <Link
                    href={`/advertiser/billing/${invoice.campaign_id}/invoices/${invoice.id}`}
                    className="micro text-amber mt-1 inline-block hover:underline"
                  >
                    View invoice
                  </Link>
                </div>
                <StatusChip tone={invoiceStatusTone(invoice)}>
                  {invoiceStatusLabel(invoice)}
                </StatusChip>
              </div>

              {invoice.corrections?.length ? (
                <ul className="border-edge mt-4 space-y-2 border-l pl-4">
                  {invoice.corrections.map((correction) => (
                    <li key={correction.id} className="text-sm">
                      {correctionLabel[correction.correction_type] ??
                        words(correction.correction_type)}{" "}
                      {correction.correction_number}:{" "}
                      {formatMoney(correction.gross_amount, correction.currency)} including VAT ·{" "}
                      {correction.reason} · {formatDate(correction.created_at)}
                    </li>
                  ))}
                </ul>
              ) : null}
              {showPayment ? <InvoicePayForm invoice={invoice} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted px-6 py-5 text-sm">No invoice yet.</p>
      )}

      {settlements.length ? (
        <ul className="divide-edge/60 border-edge divide-y border-t">
          {settlements.map((settlement) => (
            <li key={settlement.id} className="px-6 py-4 text-sm">
              {settlementLabel[settlement.disposition] ?? words(settlement.disposition)}:{" "}
              {formatMoney(settlement.amount, settlement.currency)} · {settlement.reason} ·{" "}
              {formatDate(settlement.recorded_at)} · reference {settlement.external_reference}
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}
