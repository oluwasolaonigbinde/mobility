import "server-only";

import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { loadCampaignJourney, type LoadedDriverCampaignJourney } from "./campaign-journey-loader";

export type { LoadedDriverCampaignJourney };

export async function loadDriverCampaignJourney(): Promise<LoadedDriverCampaignJourney> {
  return loadCampaignJourney(createApiClient(await getSessionToken()));
}
