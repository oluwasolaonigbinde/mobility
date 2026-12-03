import { adminReadFailure } from "@/lib/api/admin-read";
import { Facts } from "@/components/staff/review-layout";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { DailyRatePanel } from "../payouts/rules/daily-rate-panel";
import { QueueUnavailable } from "../queue-search";
import { readPayTerms } from "./pay-terms-read";

export default async function PayTermsSection({
  campaignId,
  editable = true,
}: {
  campaignId: string;
  editable?: boolean;
}) {
  const api = createApiClient(await getSessionToken());
  const terms = await readPayTerms(campaignId);
  if (!terms) return <QueueUnavailable />;
  // The same label and value style as the Invoice and Quotation cards beside it.
  const current = <Facts items={[{ label: "Current terms", value: terms.summary }]} />;
  if (!editable) return current;
  const rule = terms.rule;
  const revisions = rule
    ? await api
        .GET("/api/v1/admin/campaigns/{campaign_id}/payout-rules/{rule_id}/revisions", {
          params: { path: { campaign_id: campaignId, rule_id: rule.id }, query: { limit: 50 } },
        })
        .catch(adminReadFailure)
    : undefined;
  if (rule && !revisions?.data) return <QueueUnavailable />;
  return (
    <>
      {current}
      <details className="px-4 pb-4 sm:px-6">
        <summary className="text-cyan cursor-pointer">Change pay terms</summary>
        <div className="mt-4 space-y-5">
          <DailyRatePanel campaignId={campaignId} revisions={revisions?.data?.items ?? []} />
        </div>
      </details>
    </>
  );
}
