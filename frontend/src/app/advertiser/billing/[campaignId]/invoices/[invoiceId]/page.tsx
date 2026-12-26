import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { requireRole } from "@/lib/auth/current-user";
import { getSessionToken } from "@/lib/auth/session";
import { DesignWontPrintNote, refundWords } from "@/lib/billing/commercial-history";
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
  let campaign, commercial;
  try {
    [{ data: campaign }, { data: commercial }] = await Promise.all([
      api.GET("/api/v1/advertiser/campaigns/{campaign_id}", {
        params: { path: { campaign_id: campaignId } },
      }),
      api.GET("/api/v1/advertiser/campaigns/{campaign_id}/commercial", {
        params: { path: { campaign_id: campaignId } },
      }),
    ]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const invoice = commercial?.invoices.find((candidate) => candidate.id === invoiceId);
  if (!campaign || !commercial || !invoice) notFound();

  const refund = refundWords(commercial.refund, invoice.currency);
  return (
    <div className="animate-rise mx-auto max-w-5xl">
      <nav className="micro text-muted mb-4">
        <Link href="/advertiser/billing">Billing</Link> /{" "}
        <Link href={`/advertiser/campaigns/${campaignId}`}>{campaign.name}</Link> / Invoice
      </nav>
      <DesignWontPrintNote invoice={invoice} />
      {refund ? <p className="mb-4 text-sm">{refund}</p> : null}
      <PrintInvoiceButton />
      <InvoiceDocument
        invoice={invoice}
        terms={invoice.commercial_terms_id === commercial.terms?.id ? commercial.terms : null}
        campaignName={campaign.name}
      />
    </div>
  );
}
