import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { InfoDialog } from "@/components/staff/info-dialog";
import { Facts } from "@/components/staff/review-layout";
import { Empty } from "@/components/staff/states";
import type { components } from "@/lib/api/schema";
import { invoiceBalance } from "@/lib/billing/invoice-balance";
import { InvoiceDocument } from "@/lib/billing/invoice-document";
import { vatRateToPercentage } from "@/lib/billing/vat-percentage";
import { campaignClosed } from "@/lib/campaigns/cancellation";
import { DESIGN_STEPS } from "@/lib/campaigns/design-change";
import { shortDay } from "@/lib/staff/format";
import { designPriceAction } from "./actions";
import {
  IssueInvoice,
  issuedAs,
  money,
  NotesMenu,
  NotesTable,
  priceFacts,
  RecordPayment,
  SectionHead,
} from "./parts";

type Campaign = components["schemas"]["AdminCampaignRead"];
type Change = components["schemas"]["AdminDesignChangeRead"];
type Invoice = components["schemas"]["InvoiceRead"];

/** A new design's own price, invoice and notes, apart from the campaign's money. */
export function DesignMoney({
  change,
  campaign,
  invoice,
  linked,
  several,
  issuingAvailable,
  can,
}: {
  change: Change;
  campaign: Campaign;
  invoice?: Invoice;
  /** A list linked to this invoice, so it opens at once. */
  linked: boolean;
  /** The campaign has more than one new design: each says which it is. */
  several: boolean;
  issuingAvailable: boolean;
  can: (capability: string) => boolean;
}) {
  const id = `money-design-${change.id}`;
  const closed = change.step === "closed";
  const ended = campaignClosed(campaign.status);
  const cancelled = campaign.status === "cancelled";
  const balance = invoice ? invoiceBalance(invoice) : undefined;
  const { quotation: price, commercial_terms_id: termsId } = change;
  const closing = invoice && beforeClosing(change, invoice, Boolean(ended));
  return (
    <section className="staff-surface" aria-labelledby={id}>
      <SectionHead
        id={id}
        title="New design"
        detail={several ? `Asked for ${shortDay(change.created_at)}` : undefined}
        chip={<Chip tone={DESIGN_STEPS[change.step].tone}>{DESIGN_STEPS[change.step].label}</Chip>}
      >
        {(change.step === "to_price" || change.step === "priced") &&
        !ended &&
        can("quotes.manage") ? (
          <DesignPriceDialog change={change} campaign={campaign} />
        ) : null}
        {invoice ? (
          <InfoDialog
            label="Open invoice"
            title={invoice.invoice_number ?? "Invoice"}
            print
            openParam={linked ? "invoice" : undefined}
          >
            <InvoiceDocument invoice={invoice} terms={null} campaignName={campaign.name} />
          </InfoDialog>
        ) : null}
        {price &&
        termsId &&
        !invoice &&
        !closed &&
        !cancelled &&
        issuingAvailable &&
        can("invoices.manage") ? (
          <IssueInvoice
            campaignId={campaign.id}
            termsId={termsId}
            price={price}
            variant="secondary"
          />
        ) : null}
        {invoice && can("invoices.manage") ? <NotesMenu invoice={invoice} closed={closed} /> : null}
        {invoice && !closed && balance && Number(balance) > 0 && can("receipts.manage") ? (
          <RecordPayment invoice={invoice} balance={balance} variant="secondary" />
        ) : null}
      </SectionHead>
      {price ? (
        <Facts
          items={[
            ...priceFacts(price),
            ...(invoice
              ? [
                  {
                    label: "Invoice",
                    value: <span className="staff-num">{issuedAs(invoice)}</span>,
                  },
                  // Its notes have changed what is asked for.
                  ...(Number(invoice.effective_obligation_amount) !== Number(price.gross_amount)
                    ? [
                        {
                          label: "Invoiced",
                          value: money(invoice.effective_obligation_amount, invoice.currency),
                        },
                      ]
                    : []),
                  { label: "Received", value: money(invoice.funded_amount, invoice.currency) },
                  { label: "Owing", value: money(balance, invoice.currency) },
                ]
              : []),
          ]}
        />
      ) : (
        <Empty>
          {ended
            ? `${ended} No price can be sent.`
            : "The design is approved. It has no price yet."}
        </Empty>
      )}
      {invoice ? <NotesTable invoice={invoice} /> : null}
      {closing ? <p className="staff-note">{closing}</p> : null}
      {termsId && !invoice && !closed ? (
        <Empty>
          {cancelled
            ? "This campaign was cancelled, so no invoice can be issued."
            : issuingAvailable
              ? ended
                ? "This design won't be printed. Issue its invoice, then add a credit note for all of it, so Operations can close the request."
                : "The advertiser accepted. The invoice isn't issued yet."
              : "Terrax's invoice details are missing."}
        </Empty>
      ) : null}
    </section>
  );
}

/** What Finance does, in the order the server accepts it, before Operations can close. */
function beforeClosing(change: Change, invoice: Invoice, ended: boolean): string | undefined {
  if (change.printing_started_at || change.step === "closed") return undefined;
  const credit =
    Number(invoice.effective_obligation_amount) > 0
      ? "add a credit note for all that is left on the invoice, "
      : "";
  if (change.close_block === "money_held")
    return `If the money for this design is returned to the advertiser: reverse the payment, ${credit}then Operations closes the request.`;
  return ended && change.close_block === "not_credited"
    ? "This design won't be printed. Add a credit note for all that is left on the invoice, then Operations closes the request."
    : undefined;
}

const TOTAL = "The total for all cars, not per car. Enter 0 if it's free.";

/** Printing, fitting and VAT, always paid in full first. */
function DesignPriceDialog({ change, campaign }: { change: Change; campaign: Campaign }) {
  const latest = change.quotation;
  const amount = (code: string) => {
    const line = latest?.line_items.find((item) => item.code === code);
    return line ? String(line.unit_amount ?? line.amount ?? "") : latest ? "0" : undefined;
  };
  return (
    <ActionDialog
      label={latest ? "Revise price" : "Write price"}
      variant="secondary"
      title={`New design for ${campaign.name}`}
      description={`The advertiser pays this in full before printing starts. Offers and cars on the old design now: ${change.jobs_left}.`}
      confirmLabel="Send price"
      action={designPriceAction}
      hidden={{
        campaign_id: campaign.id,
        quote_request_id: change.quote_request_id!,
        currency: latest?.currency ?? campaign.currency,
      }}
    >
      <DialogField label="Quotation reference">
        <input
          name="quote_reference"
          required
          maxLength={120}
          defaultValue={latest?.quote_reference ?? `TX-${change.id.slice(0, 8).toUpperCase()}`}
        />
      </DialogField>
      <DialogField label="Printing before VAT (₦)" hint={TOTAL}>
        <input name="printing" inputMode="decimal" required defaultValue={amount("PRINTING")} />
      </DialogField>
      <DialogField label="Fitting before VAT (₦)" hint={TOTAL}>
        <input name="fitting" inputMode="decimal" required defaultValue={amount("FITTING")} />
      </DialogField>
      <DialogField label="VAT (%)">
        <input
          name="tax_percentage"
          inputMode="decimal"
          required
          defaultValue={vatRateToPercentage(latest?.tax_rate ?? "0.075") ?? ""}
        />
      </DialogField>
    </ActionDialog>
  );
}
