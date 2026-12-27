import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/current-user";
import { Reports } from "./report-list";
import { startedCampaigns } from "./started";
import { loadAllAdvertiserPages } from "@/lib/advertiser/page-data";
import { offsetOf } from "@/lib/staff/query";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { PageHeader } from "@/components/ui/page-header";

export const metadata = { title: "Reports" };

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ offset?: string }>;
}) {
  const me = await requireRole("advertiser");
  const sessionScope = `${me.user.id}:${me.advertiser_organization?.id}`;
  const api = createApiClient(await getSessionToken());
  const result = await loadAllAdvertiserPages((offset) =>
    api.GET("/api/v1/advertiser/campaigns", {
      params: { query: { limit: 100, offset } },
    }),
  );
  if (!result.available)
    return (
      <>
        <PageHeader title="Reports" />
        <DataUnavailable
          what="Your reports"
          reason={result.reason}
          retryHref="/advertiser/reports"
        />
      </>
    );
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(now);
  return (
    <Reports
      key={sessionScope}
      title="Reports"
      sessionScope={sessionScope}
      campaigns={startedCampaigns(result.data, now)}
      today={today}
      offset={offsetOf((await searchParams).offset)}
      noCampaigns="You can create a report once a campaign has started."
    />
  );
}
