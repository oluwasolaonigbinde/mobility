import "server-only";
import type { ApiClient } from "@/lib/api/client";

/** Trips not reporting, as the tracking alert counts them; undefined when the read fails. */
export async function readQuietTrips(api: ApiClient, limit: number, offset: number) {
  const { data } = await api.GET("/api/v1/admin/trips", {
    params: { query: { attention: "not_reporting", limit, offset } },
  });
  if (!data || !Array.isArray(data.items) || !Number.isSafeInteger(data.total)) return undefined;
  return data;
}
