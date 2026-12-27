import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/ui/back-link";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { createApiClient } from "@/lib/api/client";
import { requireRole } from "@/lib/auth/current-user";
import { getSessionToken } from "@/lib/auth/session";
import {
  DesignWontPrintNote,
  InvoicePayForm,
  isOutstandingInvoice,
  refundWords,
} from "@/lib/billing/commercial-history";
import { PrintInvoiceButton } from "@/lib/billing/print-invoice-button";
import { InvoiceDocument } from "@/lib/billing/invoice-document";

export const metadata: Metadata = { title: "Invoice" };

export default async function AdvertiserInvoicePage({
  params,
}: {
  params: Promise<{ campaignId: string; invoiceId: string }>;
}) {
  const { campaignId, invoiceId } = await params;
  await requireRole("advertiser");
  const api = createApiClient(await getSessionToken());
  const [campaignResult, commercialResult] = await Promise.all([
    loadAdvertiserPageData(() =>
      api.GET("/api/v1/advertiser/campaigns/{campaign_id}", {
        params: { path: { campaign_id: campaignId } },
      }),
    ),
    loadAdvertiserPageData(() =>
      api.GET("/api/v1/advertiser/campaigns/{campaign_id}/commercial", {
        params: { path: { campaign_id: campaignId } },
      }),
    ),
  ]);
  const failed = [campaignResult, commercialResult].flatMap((result) =>
    result.available ? [] : [result.reason],
  );
  if (failed.includes("missing")) notFound();
  if (!campaignResult.available || !commercialResult.available)
    return (
      <div className="mx-auto max-w-4xl">
        <BackLink href="/advertiser/billing">Billing</BackLink>
        <DataUnavailable
          what="This invoice"
          reason={failed[0] ?? "operational"}
          retryHref={`/advertiser/billing/${campaignId}/invoices/${invoiceId}`}
        />
      </div>
    );
  const campaign = campaignResult.data;
  const commercial = commercialResult.data;
  const invoice = commercial.invoices.find((candidate) => candidate.id === invoiceId);
  if (!invoice) notFound();

  const refund = refundWords(commercial.refund, invoice.currency);
  const byTransfer =
    commercial.accepts_payments &&
    isOutstandingInvoice(invoice) &&
    !invoice.design_wont_print &&
    invoice.currency === "NGN" &&
    !invoice.online_payment_available;
  return (
    <div className="animate-rise mx-auto max-w-4xl">
      <BackLink href="/advertiser/billing">Billing</BackLink>
      <div className="mb-6 space-y-3">
        <DesignWontPrintNote invoice={invoice} />
        {refund ? <p className="text-sm">{refund}</p> : null}
        {byTransfer ? (
          <p className="text-muted text-sm">
            Pay by bank transfer using the details on this invoice.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          {commercial.accepts_payments ? <InvoicePayForm invoice={invoice} /> : null}
          <PrintInvoiceButton />
        </div>
      </div>
      <InvoiceDocument
        invoice={invoice}
        terms={invoice.commercial_terms_id === commercial.terms?.id ? commercial.terms : null}
        campaignName={campaign.name}
      />
    </div>
  );
}
