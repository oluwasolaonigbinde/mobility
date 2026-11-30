import { loadDailyEarnings } from "@web/lib/driver/daily-earnings-loader";
import { readDriverApi } from "@web/lib/driver/driver-read";
import {
  DISPUTE_FALLBACK_ERROR,
  DISPUTE_SUBMITTED,
  disputeErrorMessage,
  disputeSchema,
  PAID_TRIPS_QUERY,
} from "@web/lib/driver/earnings-views";
import { loadTripEarnings } from "@web/lib/driver/trip-earnings-loader";
import type { ApiClient } from "../api/client";
import { publicErrorMessage } from "../api/public-error";

/**
 * The website's money pages' reads and the dispute action, for the app's Earnings,
 * Trip earnings and Profile screens. The loaders and every rule are the website's own
 * (`frontend/src/lib/driver`). `/me` goes first, as on Home: like the website's
 * FreshDriverAuthority when offline, amounts are hidden unless the server answered
 * just now. A refused token is handled by the session itself.
 */

async function confirmOnline(api: ApiClient) {
  const { data } = await api.GET("/api/v1/me");
  if (!data) throw new Error("No answer from Cardvert");
}

/** Throws when offline; otherwise the website Earnings page's own read. */
export async function loadEarnings(api: ApiClient) {
  await confirmOnline(api);
  return loadDailyEarnings(api);
}

/** Throws when offline; otherwise the website trip page's reads (breakdown, then holds). */
export async function loadTrip(api: ApiClient, tripId: string) {
  await confirmOnline(api);
  return loadTripEarnings(api, tripId);
}

export interface DisputeResult {
  error?: string;
  done?: string;
}

/**
 * The website's `submitFraudDisputeAction`: the same schema (ids and a trimmed message
 * of 1 to 2000 characters), the same call and the same wording for every outcome.
 */
export async function submitDispute(
  api: ApiClient,
  input: { flagId: string; tripId: string; message: string },
): Promise<DisputeResult> {
  const parsed = disputeSchema.safeParse({
    flag_id: input.flagId,
    trip_id: input.tripId,
    message: input.message,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? DISPUTE_FALLBACK_ERROR };
  try {
    await api.POST("/api/v1/driver/fraud-holds/{flag_id}/disputes", {
      params: { path: { flag_id: parsed.data.flag_id } },
      body: { message: parsed.data.message },
    });
  } catch (error) {
    return { error: disputeErrorMessage(error, (apiError) => publicErrorMessage(apiError)) };
  }
  return { done: DISPUTE_SUBMITTED };
}

/**
 * The website Profile page's history reads: its server totals come from one-row
 * pages, never from counting a page, and the first 20 cars for "Your cars". The
 * cars list failing hides the profile, as on the website; the job or paid-trip count
 * failing shows a dash; the lifetime summary failing hides its line.
 */
export async function loadProfileHistory(api: ApiClient) {
  const [vehicles, assignments, ledger, summary] = await Promise.all([
    readDriverApi(() => api.GET("/api/v1/driver/vehicles", { params: { query: { limit: 20 } } })),
    readDriverApi(() => api.GET("/api/v1/driver/campaign-assignments", { params: { query: { limit: 1 } } })),
    readDriverApi(() => api.GET("/api/v1/driver/earnings/ledger", { params: { query: PAID_TRIPS_QUERY } })),
    readDriverApi(() => api.GET("/api/v1/driver/earnings/summary")),
  ]);
  if (vehicles.state !== "ready") throw new Error("Cars unavailable");
  return {
    vehicles: vehicles.data.items,
    cars: vehicles.data.total,
    jobs: assignments.state === "ready" ? assignments.data.total : null,
    paidTrips: ledger.state === "ready" ? ledger.data.total : null,
    lifetime: summary.state === "ready" ? (summary.data.totals_by_currency ?? []) : [],
  };
}
