import { cache } from "react";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";

/** A campaign's pay rules, read once per request for every part of the page that needs them. */
export const readPayoutRules = cache(async (campaignId: string) =>
  createApiClient(await getSessionToken()).GET(
    "/api/v1/admin/campaigns/{campaign_id}/payout-rules",
    { params: { path: { campaign_id: campaignId }, query: { limit: 100 } } },
  ),
);
