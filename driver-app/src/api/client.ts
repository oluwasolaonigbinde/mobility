import createClient, { type Middleware } from "openapi-fetch";
import type { ApiClient } from "@web/lib/api/client-type";
import type { paths } from "@web/lib/api/schema";
import { ApiError, toApiError } from "@web/lib/api/errors";
import { assertUuidPathParams } from "./path-params";
import { log } from "../log/logger";

/**
 * Typed client for the Cardvert API, using the website's generated `schema.d.ts`
 * directly (never a second copy). It adds the bearer token from an injected provider,
 * refuses non-UUID path ids before building a URL, throws the web's `ApiError` for
 * every non-OK response, and logs only method, path template and status. A request
 * can be put under a guard (`guardedBy`) that is asked again as the request leaves.
 */

export type TokenProvider = () => Promise<string | null> | string | null;
export type { ApiClient };

export interface ApiClientOptions {
  baseUrl: string;
  getToken?: TokenProvider;
  fetch?: typeof globalThis.fetch;
}

export { ApiError };

/**
 * A last check on one request, made in the same step as the real `fetch`: after the
 * token has been read and everything else this client waits for. A request whose
 * guard says no then is never sent.
 */
export type SendGuard = () => boolean;

/** Thrown, with nothing sent, when a request's guard said no at the moment of sending. */
export class NotSentError extends Error {
  constructor() {
    super("The request was held back before it was sent");
    this.name = "NotSentError";
  }
}

const guards = new WeakMap<Request, SendGuard>();

/** The per-request `middleware` option that puts a request under `guard`. */
export function guardedBy(guard: SendGuard | undefined): Middleware[] {
  // Request middleware runs after the client's own, so this sees the final request.
  return guard ? [{ onRequest: ({ request }) => void guards.set(request, guard) }] : [];
}

function checkedBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("The API base URL must be https");
  return url.origin;
}

export function createApiClient({ baseUrl, getToken, fetch }: ApiClientOptions): ApiClient {
  const dispatch = fetch ?? globalThis.fetch;
  const client = createClient<paths>({
    baseUrl: checkedBaseUrl(baseUrl),
    // Not async: nothing is awaited between the guard's answer and the request leaving.
    fetch: (request: Request, init?: RequestInit) => {
      if (guards.get(request)?.() === false) throw new NotSentError();
      return dispatch(request, init);
    },
  });
  const middleware: Middleware = {
    async onRequest({ request, params }) {
      assertUuidPathParams(params.path as Record<string, unknown> | undefined);
      const token = getToken ? await getToken() : null;
      if (token) request.headers.set("Authorization", `Bearer ${token}`);
      return request;
    },
    async onResponse({ request, response, schemaPath }) {
      // Return nothing to keep the reply as it is. On the phone `fetch` is `expo/fetch`,
      // whose replies are not instances of the global `Response`, and openapi-fetch
      // throws on any returned value that is not.
      if (response.ok) return undefined;
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => undefined);
      const error = toApiError(response.status, body);
      log.warn("api_error", {
        method: request.method,
        route: schemaPath,
        status: response.status,
        code: error.code,
      });
      throw error;
    },
  };
  client.use(middleware);
  return client;
}

export type LogoutResult = { globalRevocationConfirmed: boolean; globalRevocationFailed: boolean };

/**
 * `POST /api/v1/auth/logout` is not in the schema (`include_in_schema=False`), so it
 * is typed by hand, with the web's exact rules (frontend/src/lib/auth/actions.ts):
 * only 204 confirms every session was revoked; 401/403 mean the token is already
 * dead; anything else, including a transport failure, is a failure and the caller
 * keeps its local session.
 */
export async function logout(
  { baseUrl, fetch: fetchImpl = globalThis.fetch }: Pick<ApiClientOptions, "baseUrl" | "fetch">,
  token: string | null,
): Promise<LogoutResult> {
  if (!token) return { globalRevocationConfirmed: false, globalRevocationFailed: false };
  try {
    const response = await fetchImpl(`${checkedBaseUrl(baseUrl)}/api/v1/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.status === 204) return { globalRevocationConfirmed: true, globalRevocationFailed: false };
    if (response.status === 401 || response.status === 403)
      return { globalRevocationConfirmed: false, globalRevocationFailed: false };
    log.warn("logout_failed", { status: response.status });
  } catch {
    log.warn("logout_failed", { status: "unavailable" });
  }
  return { globalRevocationConfirmed: false, globalRevocationFailed: true };
}
