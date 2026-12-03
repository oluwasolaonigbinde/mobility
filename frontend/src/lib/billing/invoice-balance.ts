import { minorDecimal, moneyMinor } from "@/lib/advertiser/budget-display";
import type { components } from "@/lib/api/schema";

/** What an issued invoice still owes; undefined before it is issued or if a figure is unreadable. */
export function invoiceBalance(
  invoice: Pick<
    components["schemas"]["InvoiceRead"],
    "status" | "effective_obligation_amount" | "funded_amount" | "payment_status"
  >,
): string | undefined {
  if (invoice.status !== "issued") return undefined;
  const total = moneyMinor(invoice.effective_obligation_amount);
  const funded = moneyMinor(invoice.funded_amount);
  if (total === null || funded === null) return undefined;
  const owed = invoice.payment_status !== "cancelled" && total > funded;
  return minorDecimal(owed ? total - funded : BigInt(0));
}
