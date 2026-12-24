import type { ApiClient } from "@/lib/api/client-type";
import { readDriverApi } from "./driver-read";
import { presentEarningsDay } from "./daily-earnings";

/** One read: the server totals every day and the headline figures (REQ-208). */
export async function loadDailyEarnings(api: ApiClient) {
  const result = await readDriverApi(() => api.GET("/api/v1/driver/earnings/days"));
  if (result.state !== "ready") return result;
  const { days, ...rest } = result.data;
  return { state: "ready" as const, data: { ...rest, days: days.map(presentEarningsDay) } };
}
