import type { ReactNode } from "react";
import { requireRole } from "@/lib/auth/current-user";
import { BackLink } from "@/components/ui/back-link";
import { CampaignTabs } from "./campaign-tabs";

export default async function CampaignLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ campaignId: string }>;
}) {
  await requireRole("advertiser");
  const { campaignId } = await params;
  return (
    <div className="mx-auto max-w-6xl min-w-0">
      <BackLink href="/advertiser/campaigns">All campaigns</BackLink>
      <CampaignTabs campaignId={campaignId} />
      {children}
    </div>
  );
}
