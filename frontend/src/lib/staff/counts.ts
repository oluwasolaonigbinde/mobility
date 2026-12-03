import "server-only";
import { cache } from "react";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { readAdminBadgeSummary } from "@/lib/api/navigation";
import { getSessionToken } from "@/lib/auth/session";

/** The caller's waiting counts per work source, the same read as the menu; undefined if unreadable. */
export const readSourceCounts = cache(
  async (): Promise<Readonly<Record<string, number>> | undefined> => {
    try {
      const { data } = await readAdminBadgeSummary(createApiClient(await getSessionToken()));
      return data?.source_counts;
    } catch (error) {
      return adminValueFailure(error);
    }
  },
);

/** One source's count; undefined (shown as no number) unless it is a real count. */
export function sourceCount(
  counts: Readonly<Record<string, number>> | undefined,
  source: string,
): number | undefined {
  const value = counts?.[source];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
