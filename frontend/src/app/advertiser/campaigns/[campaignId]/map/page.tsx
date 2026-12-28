import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { readCampaignPerformance } from "@/lib/api/audit-batch2";
import { getSessionToken } from "@/lib/auth/session";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { loadCampaignAreas } from "@/lib/advertiser/campaign-visuals";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { PageHeader } from "@/components/ui/page-header";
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
  const page = `/advertiser/campaigns/${campaignId}/map`;
  const loaded = await loadAdvertiserPageData(() =>
    api.GET("/api/v1/advertiser/campaigns/{campaign_id}", {
      params: { path: { campaign_id: campaignId } },
    }),
  );
  if (!loaded.available) {
    if (loaded.reason === "missing") notFound();
    return (
      <>
        <PageHeader title="Map" />
        <DataUnavailable what="This campaign" reason={loaded.reason} retryHref={page} />
      </>
    );
  }
  const campaign = loaded.data;
  if (campaign.id !== campaignId) notFound();
  const { status } = campaign;
  const editable = ["draft", "rejected"].includes(status);
  const ended = ["finished", "cancelled"].includes(status);
  // Nothing has driven before a campaign runs, so there is nothing to read.
  const started = ["active", "paused"].includes(status) || ended;
  const [areas, results] = await Promise.all([
    loadCampaignAreas(api, campaignId, true),
    started ? loadAdvertiserPageData(() => readCampaignPerformance(api, campaignId)) : null,
  ]);
  if (
    (!areas.available && areas.reason === "missing") ||
    (results && !results.available && results.reason === "missing")
  )
    notFound();
  if (results?.available && results.data.campaign_id !== campaignId) notFound();
  // A campaign cancelled before it ran has no results to be without.
  const showResults =
    results && (status !== "cancelled" || !results.available || results.data.areas.length > 0);
  return (
    <div className="animate-rise">
      <h1 className="font-display mb-3 text-3xl font-semibold tracking-tight break-words">
        {campaign.name}
      </h1>
      {editable ? (
        <p className="text-muted max-w-2xl text-sm">
          Draw the areas where you want your advert seen. Mark any places cars should avoid.
        </p>
      ) : ended ? null : (
        <p className="text-muted text-sm">
          <Link href="/advertiser/help" className="underline">
            Contact Terrax Media
          </Link>{" "}
          if you need to change these areas.
        </p>
      )}
      <div className="mt-6">
        {areas.available ? (
          <ZonesEditor
            key={campaignId}
            campaignId={campaignId}
            zones={areas.data.items}
            editable={editable}
          />
        ) : (
          <DataUnavailable what="Your areas" reason={areas.reason} retryHref={page} />
        )}
      </div>
      {!showResults ? null : results.available ? (
        <PerformanceAreas
          areas={results.data.areas}
          note={["Full weeks only. Views are estimates.", results.data.completeness]
            .filter(Boolean)
            .join(" ")}
          none={ended ? "No results by area." : "No results by area yet."}
        />
      ) : (
        <DataUnavailable
          what="Results by area"
          reason={results.reason}
          retryHref={page}
          className="mt-6"
        />
      )}
    </div>
  );
}
