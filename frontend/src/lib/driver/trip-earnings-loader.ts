import type { ApiClient } from "@/lib/api/client-type";
import { readDriverApi } from "./driver-read";

/**
 * The trip earnings page's reads, shared by the website and the driver app: the
 * breakdown first, and the trip's holds only once it exists. A pay figure is never
 * shown without the current hold authority, so either failure withholds the page.
 */
export async function loadTripEarnings(api: ApiClient, tripId: string) {
  const breakdown = await readDriverApi(
    () =>
      api.GET("/api/v1/driver/trips/{trip_id}/earnings-breakdown", {
        params: { path: { trip_id: tripId } },
      }),
    { notFoundIsMissing: true },
  );
  if (breakdown.state === "auth" || breakdown.state === "missing") return breakdown;
  if (breakdown.state !== "ready") return { state: "breakdown_unavailable" as const };
  const holds = await readDriverApi(() =>
    api.GET("/api/v1/driver/fraud-holds", {
      params: { query: { trip_session_id: tripId } },
    }),
  );
  if (holds.state === "auth") return holds;
  if (holds.state !== "ready") return { state: "holds_unavailable" as const };
  return {
    state: "ready" as const,
    breakdown: breakdown.data,
    holds: holds.data.items ?? [],
  };
}
