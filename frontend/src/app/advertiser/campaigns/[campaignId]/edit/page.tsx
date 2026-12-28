import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { requireRole } from "@/lib/auth/current-user";
import { getSessionToken } from "@/lib/auth/session";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { toLagosDatetimeLocal } from "@/lib/campaigns/schema";
import { statusLabel } from "@/lib/campaigns/status";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import { CampaignEditForm } from "./campaign-edit-form";

/** A whole amount without its ".00", which is easier to change. */
const withoutKobo = (amount: string | null | undefined) => amount?.replace(/\.00$/, "") ?? "";

export const metadata: Metadata = { title: "Edit campaign" };

export default async function EditCampaignPage({
  params,
}: {
  params: Promise<{ campaignId: string }>;
}) {
  const { campaignId } = await params;
  await requireRole("advertiser");
  const api = createApiClient(await getSessionToken());
  const campaignHref = `/advertiser/campaigns/${campaignId}`;
  const result = await loadAdvertiserPageData(() =>
    api.GET("/api/v1/advertiser/campaigns/{campaign_id}", {
      params: { path: { campaign_id: campaignId } },
    }),
  );
  if (!result.available) {
    if (result.reason === "missing") notFound();
    return (
      <>
        <PageHeader title="Edit details" />
        <DataUnavailable
          what="This campaign"
          reason={result.reason}
          retryHref={`${campaignHref}/edit`}
        />
      </>
    );
  }
  const campaign = result.data;
  const editable = campaign.status === "draft" || campaign.status === "rejected";

  return (
    <div className="animate-rise mx-auto max-w-3xl">
      <PageHeader title={`Edit ${campaign.name}`} />
      <Panel className="p-6">
        {editable ? (
          <CampaignEditForm
            campaignId={campaign.id}
            currency={campaign.currency}
            defaults={{
              name: campaign.name,
              description: campaign.description ?? "",
              start_at: toLagosDatetimeLocal(campaign.start_at),
              end_at: toLagosDatetimeLocal(campaign.end_at),
              budget_amount: withoutKobo(campaign.budget_amount),
              daily_budget_amount: withoutKobo(campaign.daily_budget_amount),
              cars_wanted: campaign.cars_wanted?.toString() ?? "",
              guarantee_wanted: campaign.guarantee_wanted ? "on" : "",
            }}
          />
        ) : (
          <p className="text-sm">
            This campaign is {statusLabel[campaign.status].toLowerCase()}, so its details can&apos;t
            be edited
            {["approved", "active", "paused"].includes(campaign.status) ? (
              <>
                {" "}
                here. Open{" "}
                <Link
                  href={`${campaignHref}?manage=review#manage`}
                  className="text-green font-semibold underline"
                >
                  Change or cancel
                </Link>{" "}
                on its page to ask for a budget or date change.
              </>
            ) : (
              "."
            )}
          </p>
        )}
      </Panel>
    </div>
  );
}
