import Link from "next/link";
import { Chip } from "@/components/staff/chips";
import { Facts, Panel } from "@/components/staff/review-layout";
import { Empty } from "@/components/staff/states";
import type { components } from "@/lib/api/schema";
import { invoiceBalance } from "@/lib/billing/invoice-balance";
import { moneyFigure } from "@/lib/staff/format";
import { adminStatus } from "@/lib/status/admin";

type Commercial = components["schemas"]["AdminCampaignCommercialRead"];

/** A campaign's money for staff who don't act on it: the same figures, no forms. */
export function MoneyFigures({
  commercial,
  campaignId,
}: {
  commercial: Commercial;
  campaignId: string;
}) {
  const quote = commercial.revisions.at(-1);
  const invoice = commercial.invoices.at(-1);
  const balance = invoice && invoiceBalance(invoice);
  const money = (value: string | null | undefined, currency?: string) =>
    value ? (
      <span className="staff-num">{moneyFigure(value, currency) ?? "Unavailable"}</span>
    ) : null;
  return (
    <div className="staff-cols">
      <Panel
        title="Invoice"
        action={
          invoice ? (
            <Chip tone={invoice.payment_status === "paid" ? "green" : "gold"}>
              {adminStatus(
                invoice.status === "issued" ? invoice.payment_status : invoice.status,
                "invoice",
              )}
            </Chip>
          ) : undefined
        }
      >
        {invoice ? (
          <Facts
            items={[
              {
                label: "Number",
                value: invoice.invoice_number ? (
                  <Link
                    href={`/admin/campaigns/${campaignId}?tab=money&drawer=invoice&invoice=${invoice.id}`}
                    className="staff-link"
                  >
                    {invoice.invoice_number}
                  </Link>
                ) : undefined,
              },
              {
                label: "Total",
                value: money(invoice.effective_obligation_amount, invoice.currency),
              },
              { label: "Paid", value: money(invoice.funded_amount, invoice.currency) },
              { label: "Balance due", value: money(balance, invoice.currency) },
            ]}
          />
        ) : (
          <Empty>No invoice yet.</Empty>
        )}
      </Panel>
      <Panel title="Quotation">
        {quote ? (
          <Facts
            stack
            items={[
              { label: "Reference", value: quote.quote_reference },
              { label: "Total", value: money(quote.gross_amount, quote.currency) },
              { label: "Payment", value: adminStatus(quote.payment_class, "payment_class") },
              { label: "Status", value: commercial.terms ? "Accepted" : "Sent" },
            ]}
          />
        ) : (
          <Empty>No quotation yet.</Empty>
        )}
      </Panel>
    </div>
  );
}
