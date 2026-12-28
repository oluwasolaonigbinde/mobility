import "server-only";
import { cache } from "react";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { readAdminBadgeSummary } from "@/lib/api/navigation";
import { getSessionToken } from "@/lib/auth/session";

/**
 * The badge summary, read once per request: the menu and the page share this one read
 * (React's request cache, so never across users or requests).
 */
export const readBadgeSummary = cache(async () =>
  readAdminBadgeSummary(createApiClient(await getSessionToken())),
);

/** The caller's waiting counts per work source, the same read as the menu; undefined if unreadable. */
export const readSourceCounts = cache(
  async (): Promise<Readonly<Record<string, number>> | undefined> => {
    try {
      const { data } = await readBadgeSummary();
      return data?.source_counts;
    } catch (error) {
      return adminValueFailure(error);
    }
  },
);

/** A filter choice with its waiting count, "Trips (3)", when the count is known. */
export const counted = (label: string, count: number | undefined) =>
  count === undefined ? label : `${label} (${count})`;

/** One source's count; undefined (shown as no number) unless it is a real count. */
export function sourceCount(
  counts: Readonly<Record<string, number>> | undefined,
  source: string,
): number | undefined {
  const value = counts?.[source];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
