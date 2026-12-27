import { notFound } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/current-user";
import { Reports } from "../../../reports/report-list";
import { startedCampaigns } from "../../../reports/started";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { offsetOf } from "@/lib/staff/query";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { PageHeader } from "@/components/ui/page-header";

export const metadata = { title: "Campaign reports" };

export default async function CampaignReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ campaignId: string }>;
  searchParams: Promise<{ offset?: string }>;
}) {
  const { campaignId } = await params;
  const me = await requireRole("advertiser");
  const sessionScope = `${me.user.id}:${me.advertiser_organization?.id}`;
  const api = createApiClient(await getSessionToken());
  const result = await loadAdvertiserPageData(() =>
    api.GET("/api/v1/advertiser/campaigns/{campaign_id}", {
      params: { path: { campaign_id: campaignId } },
    }),
  );
  if (!result.available) {
    if (result.reason === "missing") notFound();
    return (
      <>
        <PageHeader title="Reports" />
        <DataUnavailable
          what="Your reports"
          reason={result.reason}
          retryHref={`/advertiser/campaigns/${campaignId}/report`}
        />
      </>
    );
  }
  const data = result.data;
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(now);
  return (
    <Reports
      key={sessionScope}
      title={data.name}
      sessionScope={sessionScope}
      campaigns={startedCampaigns([data], now)}
      today={today}
      offset={offsetOf((await searchParams).offset)}
      campaignId={campaignId}
      noCampaigns={
        data.status === "cancelled"
          ? "This campaign was cancelled before it started, so it has no reports."
          : "Reports are available once your campaign starts."
      }
    />
  );
}
