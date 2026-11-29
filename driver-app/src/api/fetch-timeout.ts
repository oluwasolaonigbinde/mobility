/**
 * The phone's `fetch` has no time limit of its own. A request that never answers
 * would hold the engine's lane, and every step waiting behind it, forever, so every
 * API call is given one. A timed-out upload is retried later with the same key and
 * bytes, so nothing is counted twice.
 *
 * React Native's `fetch` resolves only once the whole reply has arrived, so on the
 * phone the limit covers reading the body as well as waiting for the headers.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

export function fetchWithTimeout(
  fetchImpl: typeof globalThis.fetch,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): typeof globalThis.fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // openapi-fetch passes a ready Request; wrapping it attaches the abort signal.
      return await fetchImpl(new Request(input, { ...init, signal: controller.signal }));
    } finally {
      clearTimeout(timer);
    }
  };
}
