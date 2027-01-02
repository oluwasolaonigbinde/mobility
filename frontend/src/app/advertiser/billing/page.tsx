import type { Metadata } from "next";
import Link from "next/link";
import type { components } from "@/lib/api/schema";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/format";
import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import {
  DesignWontPrintNote,
  InvoicePayForm,
  invoiceRows,
  invoiceTitle,
  isOutstandingInvoice,
  refundWords,
} from "@/lib/billing/commercial-history";
import { invoiceAmountLeftToPay, paidTowards } from "@/lib/billing/history";
import { cx } from "@/lib/cx";
import { requireRole } from "@/lib/auth/current-user";
import {
  loadAdvertiserPageData,
  loadAllAdvertiserPages,
  type UnavailableReason,
} from "@/lib/advertiser/page-data";
import { moneyMinor } from "@/lib/advertiser/budget-display";
import { buttonClass } from "@/components/ui/button";
import { FirstRows } from "@/components/ui/first-rows";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { RefreshSoon } from "./refresh-soon";

export const metadata: Metadata = { title: "Billing" };

type Payment = components["schemas"]["BillingHistoryEntry"];

/** What came back from the online payment page; only known words are ever shown. */
function paymentNotice(payment: string, code: string | undefined) {
  if (payment === "confirmed")
    return {
      title: "Payment confirmed",
      body: "We're adding your payment to the invoice.",
      edge: "border-l-green border-l-4",
    };
  if (payment === "failed")
    return {
      title: "Your payment didn't go through",
      body: "You can try again below.",
      edge: "border-l-coral border-l-4",
    };
  if (payment === "pending")
    return {
      title: "We're waiting for your payment to be confirmed",
      body:
        code === "in_progress"
          ? "A payment for this invoice is still in progress. Try again in a few minutes."
          : "It can take a few minutes. If you didn't finish paying, press Pay online again.",
    };
  if (code === "payment_not_found")
    return { title: "We couldn't find this payment", body: "Check your invoices." };
  if (code === "payment_unconfirmed")
    return { title: "We couldn't confirm your payment yet", body: "Check back shortly." };
  return {
    title: "Online payment couldn't be opened",
    body:
      code === "invalid_invoice"
        ? "This invoice can't be paid online. Choose one below."
        : "Check below whether your payment has arrived before trying again.",
  };
}

/** Said only when a payment isn't simply confirmed. */
function PaymentChip({ entry }: { entry: Payment }) {
  if (entry.not_received) return <StatusChip tone="coral">Payment not received</StatusChip>;
  const status = entry.current_status ?? "recorded";
  if (status === "confirmed") return null;
  if (status === "reversed") return <StatusChip tone="coral">Reversed</StatusChip>;
  return <StatusChip tone="amber">{status === "recorded" ? "Being checked" : "Other"}</StatusChip>;
}

function PaymentRow({
  entry,
  paidFor,
  company,
}: {
  entry: Payment;
  paidFor: ReadonlyMap<string, string>;
  company: string | undefined;
}) {
  const { receipt } = entry;
  const counts = !entry.not_received && entry.current_status !== "reversed";
  const lines = counts ? paidTowards(entry, paidFor) : [];
  // The amount beside each name only where it isn't simply the whole payment.
  const split =
    lines.length > 1 || lines.some((line) => Number(line.amount) !== Number(receipt.amount));
  return (
    <li className="px-6 py-4">
      <div className="flex flex-col gap-x-4 gap-y-1 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="font-medium">
            {lines.length > 1
              ? `${lines.length} invoices`
              : lines.length
                ? (lines[0]?.paidFor ?? "A campaign's accepted quotation")
                : "Payment"}
          </p>
          <p className="text-muted text-sm">{formatDate(receipt.observed_at)}</p>
          {receipt.payer_name.trim().toLowerCase() === company?.trim().toLowerCase() ? null : (
            <p className="text-muted text-sm">Paid by {receipt.payer_name}</p>
          )}
          <p className="text-muted text-xs break-all">
            Reference {receipt.external_transaction_id}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <PaymentChip entry={entry} />
          <span className="text-sm font-medium tabular-nums">
            {formatMoney(receipt.amount, receipt.currency)}
          </span>
        </div>
      </div>
      {entry.not_received ? (
        <div className="mt-2 space-y-1 text-sm">
          <p>{entry.not_received_reason}</p>
          {Number(entry.owed_back_amount) > 0 ? (
            <p>
              This payment didn&apos;t reach us, but a refund was already sent. You owe back{" "}
              {formatMoney(entry.owed_back_amount, receipt.currency)}.
            </p>
          ) : null}
        </div>
      ) : !counts ? (
        <p className="mt-2 text-sm">This payment no longer counts towards any campaign.</p>
      ) : !lines.length ? (
        <p className="text-muted mt-2 text-sm">Not yet added to a campaign.</p>
      ) : split ? (
        <ul className="mt-2 space-y-1 text-sm">
          {lines.map((line) => (
            <li key={line.id}>
              {formatMoney(line.amount, line.currency)} towards{" "}
              {line.paidFor ?? "a campaign's accepted quotation"}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function SectionHeading({ id, title }: { id: string; title: string }) {
  return (
    <h2 id={id} className="font-display mb-3 text-xl font-semibold">
      {title}
    </h2>
  );
}

export default async function AdvertiserBillingPage({
  searchParams,
}: {
  searchParams?: Promise<{ payment?: string; code?: string }>;
}) {
  const paymentResult = (await searchParams) ?? {};
  const me = await requireRole("advertiser");
  const api = createApiClient(await getSessionToken());
  const [historyResult, campaignResult] = await Promise.all([
    loadAdvertiserPageData(() => api.GET("/api/v1/advertiser/billing")),
    loadAllAdvertiserPages((next) =>
      api.GET("/api/v1/advertiser/campaigns", {
        params: { query: { limit: 100, offset: next } },
      }),
    ),
  ]);
  const unavailable = (reason: UnavailableReason = "protocol") => (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Billing" />
      <DataUnavailable what="Your invoices" reason={reason} retryHref="/advertiser/billing" />
    </div>
  );
  if (!historyResult.available) return unavailable(historyResult.reason);
  if (!campaignResult.available) return unavailable(campaignResult.reason);
  const receipts = historyResult.data;
  const campaigns = campaignResult.data;
  const commercialHistory: Array<{
    campaign: (typeof campaigns)[number];
    commercial: components["schemas"]["AdvertiserCampaignCommercialRead"];
  }> = [];
  for (let offset = 0; offset < campaigns.length; offset += 4) {
    const group = await Promise.all(
      campaigns.slice(offset, offset + 4).map(async (campaign) => {
        const result = await loadAdvertiserPageData(() =>
          api.GET("/api/v1/advertiser/campaigns/{campaign_id}/commercial", {
            params: { path: { campaign_id: campaign.id } },
          }),
        );
        return result.available &&
          campaign.status &&
          result.data.invoices.every((invoice) => invoice.campaign_id === campaign.id)
          ? { campaign, commercial: result.data }
          : null;
      }),
    );
    if (group.some((item) => item === null)) return unavailable();
    commercialHistory.push(...group.filter((item) => item !== null));
  }
  // Payments are put towards a campaign's accepted terms; name the campaign behind each.
  const paidForByTerms = new Map<string, string>();
  for (const { campaign, commercial } of commercialHistory) {
    if (commercial?.terms) paidForByTerms.set(commercial.terms.id, campaign.name);
    for (const invoice of commercial?.invoices ?? []) {
      paidForByTerms.set(invoice.commercial_terms_id, invoiceTitle(invoice, campaign.name));
    }
  }
  const payable = commercialHistory.flatMap(({ campaign, commercial }) =>
    commercial.accepts_payments
      ? commercial.invoices.map((invoice) => ({ campaign, invoice }))
      : [],
  );
  // An unpaid invoice with unreadable amounts is unknown, never "Nothing to pay".
  if (
    payable.some(
      ({ invoice }) =>
        invoice.status === "issued" &&
        invoice.payment_status !== "paid" &&
        (moneyMinor(invoice.effective_obligation_amount) === null ||
          moneyMinor(invoice.funded_amount) === null),
    )
  )
    return unavailable();
  const outstanding = payable.filter(({ invoice }) => isOutstandingInvoice(invoice));
  const readyToPay = outstanding.filter(({ invoice }) => !invoice.design_wont_print);
  const history = commercialHistory.flatMap(({ campaign, commercial }) =>
    invoiceRows({
      campaign,
      invoices: commercial.invoices,
      settlements: commercial.settlements,
      refund: refundWords(commercial.refund, campaign.currency),
    }),
  );
  const notice = paymentResult.payment && paymentNotice(paymentResult.payment, paymentResult.code);

  return (
    <div className="animate-rise mx-auto max-w-6xl">
      <PageHeader
        title="Billing"
        actions={
          <Link href="/advertiser/account#company" className={buttonClass("ghost")}>
            Company details
          </Link>
        }
      />
      {notice ? (
        <Panel className={cx("mb-6 px-6 py-4", notice.edge)} role="status">
          {paymentResult.payment === "confirmed" ? <RefreshSoon /> : null}
          <p className="text-sm font-semibold">{notice.title}</p>
          <p className="text-muted mt-1 text-sm">{notice.body}</p>
        </Panel>
      ) : null}

      <section aria-labelledby="to-pay-heading">
        <SectionHeading id="to-pay-heading" title="To pay" />
        {readyToPay.some(
          ({ invoice }) => invoice.currency === "NGN" && invoice.online_payment_available,
        ) ? (
          <p className="text-muted mb-3 text-sm">Pay by card or bank transfer.</p>
        ) : null}
        {readyToPay.some(
          ({ invoice }) => invoice.currency === "NGN" && !invoice.online_payment_available,
        ) ? (
          <p className="text-muted mb-3 text-sm">
            Pay by bank transfer using the details on your invoice.
          </p>
        ) : null}
        <Panel className="overflow-hidden">
          {outstanding.length ? (
            <ul className="divide-edge/60 divide-y">
              {outstanding.map(({ campaign, invoice }) => (
                <li key={invoice.id} className="space-y-4 px-6 py-5">
                  <div className="flex flex-col gap-x-4 gap-y-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-semibold">{invoiceTitle(invoice, campaign.name)}</p>
                      <p className="text-muted text-sm">Invoice {invoice.invoice_number}</p>
                    </div>
                    <div className="sm:text-right">
                      <p className="font-display text-xl font-semibold">
                        {formatMoney(invoiceAmountLeftToPay(invoice), invoice.currency)} left to pay
                      </p>
                      {invoice.payment_status === "partially_paid" ? (
                        <p className="text-muted text-sm">
                          of {formatMoney(invoice.effective_obligation_amount, invoice.currency)}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <DesignWontPrintNote invoice={invoice} />
                  <div className="flex flex-wrap gap-3">
                    <InvoicePayForm invoice={invoice} />
                    <Link
                      href={`/advertiser/billing/${invoice.campaign_id}/invoices/${invoice.id}`}
                      className={buttonClass("ghost")}
                    >
                      View invoice
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted px-6 py-5 text-sm">Nothing to pay right now.</p>
          )}
        </Panel>
      </section>

      {receipts.length || history.length ? (
        <>
          <section aria-labelledby="payments-heading" className="mt-10">
            <SectionHeading id="payments-heading" title="Payments" />
            <Panel className="overflow-hidden">
              {receipts.length ? (
                <FirstRows
                  shown={5}
                  rows={receipts.map((entry) => (
                    <PaymentRow
                      key={entry.receipt.id}
                      entry={entry}
                      paidFor={paidForByTerms}
                      company={me.advertiser_organization?.name}
                    />
                  ))}
                />
              ) : (
                <p className="text-muted px-6 py-5 text-sm">No payments have been recorded yet.</p>
              )}
            </Panel>
          </section>

          <section aria-labelledby="invoice-history-heading" className="mt-10">
            <SectionHeading id="invoice-history-heading" title="Invoice history" />
            <Panel className="overflow-hidden">
              {history.length ? (
                <FirstRows
                  shown={5}
                  rows={history}
                  anchors={campaigns.map((campaign) => `campaign-${campaign.id}`)}
                />
              ) : (
                <p className="text-muted px-6 py-5 text-sm">No invoices yet.</p>
              )}
            </Panel>
          </section>
        </>
      ) : null}
    </div>
  );
}
