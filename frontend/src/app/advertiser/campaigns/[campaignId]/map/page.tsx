import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { readCampaignPerformance } from "@/lib/api/audit-batch2";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { loadCampaignAreas } from "@/lib/advertiser/campaign-visuals";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { PerformanceAreas } from "../report/performance-areas";
import { ZonesEditor } from "./zones-editor";

export const metadata: Metadata = { title: "Map" };

export default async function CampaignMapPage({
  params,
}: {
  params: Promise<{ campaignId: string }>;
}) {
  const { campaignId } = await params;
  const api = createApiClient(await getSessionToken());
  let campaign;
  try {
    ({ data: campaign } = await api.GET("/api/v1/advertiser/campaigns/{campaign_id}", {
      params: { path: { campaign_id: campaignId } },
    }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  if (!campaign || campaign.id !== campaignId) notFound();
  const [areas, result] = await Promise.all([
    loadCampaignAreas(api, campaignId, true),
    loadAdvertiserPageData(() => readCampaignPerformance(api, campaignId)),
  ]);
  if (
    (!areas.available && areas.reason === "missing") ||
    (!result.available && result.reason === "missing")
  )
    notFound();
  if (result.available && result.data.campaign_id !== campaignId) notFound();
  const editable = ["draft", "rejected"].includes(campaign.status);
  return (
    <div className="animate-rise">
      <h1 className="font-display text-3xl font-semibold tracking-tight">Map</h1>
      <p className="text-muted mt-3 mb-6 max-w-2xl text-sm">
        {editable
          ? "Draw the areas where you want your advert seen. Mark any places cars should avoid."
          : "These are the areas for your advert and the places cars should avoid."}
      </p>
      {areas.available ? (
        <ZonesEditor
          key={campaignId}
          campaignId={campaignId}
          zones={areas.data.items}
          editable={editable}
        />
      ) : (
        <DataUnavailable
          title="Areas unavailable"
          reason={areas.reason}
          retryHref={`/advertiser/campaigns/${campaignId}/map`}
        />
      )}
      {result.available ? (
        <>
          <PerformanceAreas areas={result.data.areas} />
          <p className="text-muted mt-4 text-sm">Full weeks only.</p>
          {result.data.completeness ? (
            <p className="text-muted mt-2 text-sm">{result.data.completeness}</p>
          ) : null}
          <p className="text-muted mt-2 text-sm">Views are estimates.</p>
        </>
      ) : (
        <DataUnavailable
          title="Area results unavailable"
          reason={result.reason}
          retryHref={`/advertiser/campaigns/${campaignId}/map`}
        />
      )}
    </div>
  );
}
