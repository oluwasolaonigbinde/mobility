import { minorDecimal, moneyMinor } from "@/lib/advertiser/budget-display";
import type { components } from "@/lib/api/schema";

type Invoice = components["schemas"]["InvoiceRead"];

/** The campaign's own newest invoice staff may see: never a draft, nor a new design's. */
export function issuedInvoice({ invoices }: { invoices: Invoice[] }): Invoice | undefined {
  return invoices
    .filter((invoice) => invoice.status !== "draft" && !invoice.design_change_id)
    .at(-1);
}

/** What an issued invoice still owes; undefined before it is issued or if a figure is unreadable. */
export function invoiceBalance(
  invoice:
    | Pick<Invoice, "status" | "effective_obligation_amount" | "funded_amount" | "payment_status">
    | undefined,
): string | undefined {
  if (invoice?.status !== "issued") return undefined;
  const total = moneyMinor(invoice.effective_obligation_amount);
  const funded = moneyMinor(invoice.funded_amount);
  if (total === null || funded === null) return undefined;
  const owed = invoice.payment_status !== "cancelled" && total > funded;
  return minorDecimal(owed ? total - funded : BigInt(0));
}
