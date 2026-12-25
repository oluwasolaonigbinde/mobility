import "server-only";
import { loadAdvertiserPageData } from "@/lib/advertiser/page-data";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";

export async function readFleet() {
  const api = createApiClient(await getSessionToken());
  return loadAdvertiserPageData(() => api.GET("/api/v1/fleet"));
}

export async function readFleetPay() {
  const api = createApiClient(await getSessionToken());
  return loadAdvertiserPageData(() => api.GET("/api/v1/fleet/pay"));
}
