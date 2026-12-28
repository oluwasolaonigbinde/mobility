import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { components } from "@/lib/api/schema";
import {
  DesignWontPrintNote,
  InvoicePayForm,
  invoiceRows,
  refundWords,
} from "./commercial-history";

type Invoice = components["schemas"]["InvoiceRead"];
type Settlement = components["schemas"]["SettlementRead"];

const invoice: Invoice = {
  id: "00000000-0000-0000-0000-000000000001",
  campaign_id: "00000000-0000-0000-0000-000000000002",
  commercial_terms_id: "00000000-0000-0000-0000-000000000003",
  organization_id: "00000000-0000-0000-0000-000000000004",
  invoice_number: "INV-2026-0001",
  status: "issued",
  design_wont_print: false,
  payment_status: "partially_paid",
  state: "part_paid",
  online_payment_available: true,
  currency: "NGN",
  net_amount: "100.00",
  tax_rate: "0.0750",
  tax_amount: "7.50",
  gross_amount: "107.50",
  effective_obligation_amount: "96.75",
  funded_amount: "50.00",
  line_items: [],
  customer_snapshot: {},
  issuer_profile_id: "00000000-0000-0000-0000-000000000005",
  issuer_snapshot: {},
  issued_at: "2026-08-24T10:00:00Z",
  created_at: "2026-08-24T09:00:00Z",
  corrections: [
    {
      id: "00000000-0000-0000-0000-000000000006",
      invoice_id: "00000000-0000-0000-0000-000000000001",
      correction_number: "CN-2026-0001",
      correction_reference: "test-correction-reference",
      sequence_number: 1,
      correction_type: "credit_note",
      currency: "NGN",
      net_amount: "10.00",
      tax_amount: "0.75",
      gross_amount: "10.75",
      reason: "Reduced vehicle count",
      created_at: "2026-08-24T11:00:00Z",
    },
  ],
};

const settlement: Settlement = {
  id: "00000000-0000-0000-0000-000000000007",
  campaign_id: "00000000-0000-0000-0000-000000000002",
  commercial_terms_id: "00000000-0000-0000-0000-000000000003",
  receipt_id: "00000000-0000-0000-0000-000000000008",
  cancellation_id: null,
  disposition: "refunded",
  amount: "20.00",
  currency: "NGN",
  settlement_provider: "manual_bank",
  external_reference: "REF-100",
  reason: "Reversal settlement",
  funding_authorized_at: "2026-08-24T10:00:00Z",
  eligibility_ends_at: "2026-08-25T10:00:00Z",
  eligibility_evaluated_at: null,
  recorded_at: "2026-08-24T12:00:00Z",
};

const campaign = { id: "campaign-9", name: "Lunch Routes" };
const rows = (change: Partial<Parameters<typeof invoiceRows>[0]> = {}) =>
  render(
    <ul>
      {invoiceRows({ campaign, invoices: [invoice], settlements: [], refund: "", ...change })}
    </ul>,
  );

describe("InvoicePayForm", () => {
  it("offers online payment only where it is available", () => {
    const { container, rerender } = render(<InvoicePayForm invoice={invoice} />);
    expect(screen.getByRole("button", { name: "Pay online" })).toBeInTheDocument();
    rerender(<InvoicePayForm invoice={{ ...invoice, online_payment_available: false }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<InvoicePayForm invoice={{ ...invoice, currency: "USD" }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each(["NGN", "USD"])("says a design won't be printed on an unpaid %s invoice", (currency) => {
    const wontPrint = { ...invoice, currency, design_wont_print: true };
    const both = (shown: Invoice) => (
      <>
        <DesignWontPrintNote invoice={shown} />
        <InvoicePayForm invoice={shown} />
      </>
    );
    const { container, rerender } = render(both(wontPrint));
    expect(container).toHaveTextContent(
      "This campaign has ended, so this design won't be printed. Contact Terrax Media before you pay.",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    rerender(both({ ...wontPrint, funded_amount: "96.75" }));
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    ["cancelled", { payment_status: "cancelled", funded_amount: "0.00" }],
    ["free", { payment_status: "no_price", effective_obligation_amount: "0.00" }],
    ["fully funded", { funded_amount: "96.75" }],
    ["over funded", { funded_amount: "100.00" }],
    ["unreadable", { effective_obligation_amount: "bad" }],
  ])("offers no payment for an issued invoice that is %s", (_name, change) => {
    const { container } = render(<InvoicePayForm invoice={{ ...invoice, ...change }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("invoiceRows", () => {
  it("shows an invoice, its corrections and the campaign's refunds with every fact", () => {
    const { container } = rows({
      settlements: [{ ...settlement, disposition: "refund_recorded" }],
    });

    expect(
      screen.getByRole("link", { name: "Lunch Routes Invoice INV-2026-0001" }),
    ).toHaveAttribute(
      "href",
      "/advertiser/billing/00000000-0000-0000-0000-000000000002/invoices/00000000-0000-0000-0000-000000000001",
    );
    for (const words of [
      "Invoice INV-2026-0001",
      "Part paid",
      "₦96.75",
      "₦50.00 paid, ₦46.75 left to pay",
      "₦107.50 before corrections",
      "Credit note",
      "₦10.75 including VAT",
      "Reduced vehicle count",
      "Reference CN-2026-0001",
      "Refund",
      "₦20.00",
      "Reversal settlement",
      "Reference REF-100",
    ])
      expect(screen.getByText(words)).toBeInTheDocument();
    expect(container.querySelector("li")).toHaveAttribute("id", "campaign-campaign-9");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Persisted|lineage|_|·/);
  });

  it("names an invoice for a new design, and gives the campaign's address to one row only", () => {
    const { container } = rows({
      invoices: [invoice, { ...invoice, id: "second", design_change_id: "design-1" }],
    });
    expect(screen.getByRole("link", { name: /^New design for Lunch Routes/ })).toBeInTheDocument();
    expect(container.querySelectorAll("#campaign-campaign-9")).toHaveLength(1);
  });

  it("says that a cancelled campaign's money is coming back, beside its paid invoice", () => {
    rows({
      invoices: [{ ...invoice, payment_status: "paid" }],
      refund: refundWords({ still_due: "96.75", returned: "0.00" }, "NGN"),
    });
    expect(screen.getByText("Terrax Media will return ₦96.75 to you.")).toBeInTheDocument();
    expect(screen.queryByText("Paid")).not.toBeInTheDocument();
    expect(refundWords(null, "NGN")).toBe("");
  });

  it("keeps a refund for a campaign that has no invoice, and leaves out one with neither", () => {
    rows({ invoices: [], refund: "Terrax Media will return ₦5.00 to you." });
    expect(screen.getByText("No invoice yet.")).toBeInTheDocument();
    expect(invoiceRows({ campaign, invoices: [], settlements: [], refund: "" })).toEqual([]);
  });

  it.each([
    ["cancelled", "Cancelled – nothing to pay"],
    ["no_price", "Nothing to pay"],
  ])("shows a %s invoice as closed", (payment_status, words) => {
    rows({ invoices: [{ ...invoice, payment_status, funded_amount: "0.00" }] });
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(screen.queryByText("Not paid")).not.toBeInTheDocument();
  });
});
