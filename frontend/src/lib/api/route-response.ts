import { publicActionError } from "@/lib/api/public-action-error";
import "server-only";
import { unstable_rethrow } from "next/navigation";

import { createApiClient, createRelayedApiClient, type ApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";

/** `clientIp` relays the edge-created visitor address for per-visitor limits. */
export async function bffResponse<T>(
  call: (api: ApiClient) => Promise<{ data?: T }>,
  clientIp?: string,
): Promise<Response> {
  try {
    const token = await getSessionToken();
    const api = clientIp ? createRelayedApiClient(token, clientIp) : createApiClient(token);
    const { data } = await call(api);
    if (data === undefined) throw new Error("Backend returned an empty response");
    return Response.json(data, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) {
      return Response.json(
        {
          error: {
            code: error.code,
            message: publicActionError(error),
            details: {},
            request_id: error.requestId,
          },
        },
        { status: error.status, headers: { "cache-control": "no-store" } },
      );
    }
    return Response.json(
      {
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "That didn't work. Please try again.",
          details: {},
        },
      },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }
}
