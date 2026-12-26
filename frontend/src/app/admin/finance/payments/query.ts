import type { ChipTone } from "@/components/staff/chips";
import { NO_PRICE_INVOICE_LABEL } from "@/lib/billing/invoice-document";
import { hrefWith } from "@/lib/staff/query";
import { FUNDING_SOURCES } from "@/lib/staff/workspaces";

/** Advertiser payments' tabs, each counting the sources it lists (Received is a plain list). */
export const PAYMENT_TABS = [
  { id: "quotations", label: "Quotations", sources: ["quotes"] },
  { id: "invoices", label: "Invoices", sources: ["to_invoice", "designs_not_printed"] },
  { id: "funding", label: "Funding", sources: FUNDING_SOURCES },
  { id: "received", label: "Received", sources: [] },
  { id: "refunds", label: "Refunds", sources: ["refunds_due"] },
] as const;

/** The Funding tab's three kinds, each a view of its own, in the address as `show=`. */
export const FUNDING_VIEWS = [
  { value: "to-fund", source: "to_fund" },
  { value: "budget-paused", source: "budget_paused" },
  { value: "changes-funding", source: "changes_funding" },
] as const;
export type PaymentTab = (typeof PAYMENT_TABS)[number]["id"];

/** Every value comes from the address bar, so each is checked before use. */
export type PaymentQuery = {
  tab?: string;
  q?: string;
  show?: string;
  state?: string;
  /** Invoices: `NGN` lists naira invoices only, as Owed by advertisers counts them. */
  currency?: string;
  month?: string;
  offset?: string;
};

export const paymentsHref = (values: Record<string, string | number | undefined>) =>
  hrefWith("/admin/finance/payments", values);

const INVOICE_STATES: Record<string, { label: string; tone?: ChipTone }> = {
  owing: { label: "Owing", tone: "gold" },
  part_paid: { label: "Part paid", tone: "gold" },
  paid: { label: "Paid", tone: "green" },
  no_price: { label: NO_PRICE_INVOICE_LABEL },
  cancelled: { label: "Cancelled" },
  // Void and cancelled are one thing to staff.
  void: { label: "Cancelled" },
};
/** An invoice's state in staff words; one the screen doesn't know yet reads "Other". */
export function invoiceState(state: string): { label: string; tone?: ChipTone } {
  return INVOICE_STATES[state] ?? { label: "Other" };
}

/** What a price or an invoice is for. */
export const chargedFor = (row: { design_change_id?: string | null }) =>
  row.design_change_id ? "New design" : "Campaign";

const RECEIPT_STATES: Record<string, { label: string; tone?: ChipTone }> = {
  received: { label: "Received", tone: "green" },
  reversed: { label: "Reversed", tone: "gold" },
  not_received: { label: "Not received", tone: "red" },
  recorded: { label: "Being checked" },
};
export function receiptState(state: string): { label: string; tone?: ChipTone } {
  return RECEIPT_STATES[state] ?? { label: "Other" };
}
