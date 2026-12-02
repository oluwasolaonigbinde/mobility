import "server-only";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";

/** `GET /admin/overview-summary`: a null figure or pipeline could not be read. */
export type OverviewSummary = components["schemas"]["OverviewSummaryRead"];

/** undefined when the summary cannot be read; the page then shows "Unavailable". */
export async function readOverviewSummary(): Promise<OverviewSummary | undefined> {
  try {
    const { data } = await createApiClient(await getSessionToken()).GET(
      "/api/v1/admin/overview-summary",
    );
    return data;
  } catch (error) {
    return adminValueFailure(error);
  }
}
