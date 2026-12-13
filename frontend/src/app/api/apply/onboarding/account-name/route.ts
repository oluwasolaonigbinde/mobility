import { headers } from "next/headers";

import { bffResponse } from "@/lib/api/route-response";
import { loginClientIpHeader } from "@/lib/auth/client-ip";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const body = await request.json();
  // The bank check shares the per-visitor sign-up limit (D216).
  const clientIp = loginClientIpHeader(
    await headers(),
    env().LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER,
  );
  return bffResponse(
    (api) => api.POST("/api/v1/auth/driver-onboarding/account-name", { body }),
    clientIp,
  );
}
