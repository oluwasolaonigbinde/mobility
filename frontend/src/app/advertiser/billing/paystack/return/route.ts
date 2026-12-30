import type { NextRequest } from "next/server";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";

const REFERENCE = /^[A-Za-z0-9.=-]{1,100}$/;

/** A path only: behind the proxy, `request.url` holds the server's own address, not the site's. */
const toBilling = (result: Record<string, string>) =>
  new Response(null, {
    status: 307,
    headers: { location: `/advertiser/billing?${new URLSearchParams(result)}` },
  });

export async function GET(request: NextRequest) {
  const reference = request.nextUrl.searchParams.get("reference")?.trim() ?? "";
  const transactionReference = request.nextUrl.searchParams.get("trxref")?.trim() ?? "";
  if (
    !REFERENCE.test(reference) ||
    (transactionReference !== "" && transactionReference !== reference)
  )
    return toBilling({ payment: "error", code: "payment_not_found" });
  try {
    const api = createApiClient(await getSessionToken());
    const { data } = await api.POST("/api/v1/advertiser/payment-checkouts/{reference}/verify", {
      params: { path: { reference } },
    });
    const settled = data?.status === "confirmed" || data?.status === "failed";
    return toBilling({ payment: settled ? data.status : "pending" });
  } catch (caught) {
    return caught instanceof ApiError && caught.code === "PAYMENT_NOT_FINAL"
      ? toBilling({ payment: "pending" })
      : toBilling({ payment: "error", code: "payment_unconfirmed" });
  }
}
