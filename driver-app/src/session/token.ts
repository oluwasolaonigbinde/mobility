/**
 * Session timing, read from the access token the API issued. The server issues
 * 60-minute tokens and never extends a session past 12 hours from the original
 * sign-in (`auth_time`), so the app can tell locally when a refresh is worth sending
 * and when the 12-hour cap has passed. Times are kept relative to the moment the
 * token arrived, so a phone clock that is simply wrong does not shift them.
 */

/** Mirrors the API's fixed session cap (`session_absolute_lifetime_minutes`). */
export const SESSION_CAP_SECONDS = 12 * 60 * 60;
export const REFRESH_WHEN_UNDER_MS = 20 * 60_000;
export const REFRESH_MIN_GAP_MS = 5 * 60_000;

export interface TokenTiming {
  /** Device time at which the token stops working. */
  expiresAtMs: number;
  /** Device time at which the 12-hour cap is reached. */
  capAtMs: number;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Hermes has no dependable `atob`, so the token's middle part is decoded here. */
function decodeBase64Url(value: string): string | null {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  let bits = 0;
  let buffer = 0;
  const bytes: number[] = [];
  for (const character of normalized) {
    const index = BASE64.indexOf(character);
    if (index < 0) return null;
    buffer = (buffer << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  try {
    return decodeURIComponent(bytes.map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join(""));
  } catch {
    return null;
  }
}

interface TokenClaims {
  exp?: number;
  iat?: number;
  auth_time?: number;
}

export function tokenClaims(token: string): TokenClaims {
  const part = token.split(".")[1];
  const decoded = part ? decodeBase64Url(part) : null;
  if (!decoded) return {};
  try {
    const payload = JSON.parse(decoded) as unknown;
    if (typeof payload !== "object" || payload === null) return {};
    const claims = payload as Record<string, unknown>;
    const seconds = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) ? value : undefined;
    return {
      exp: seconds(claims.exp),
      iat: seconds(claims.iat),
      auth_time: seconds(claims.auth_time),
    };
  } catch {
    return {};
  }
}

/**
 * Timing for a token that has just arrived. `expiresInSeconds` is the API's own
 * `expires_in`; the claims add when the session was first authenticated.
 */
export function tokenTiming(token: string, expiresInSeconds: number, obtainedAtMs: number): TokenTiming {
  const { exp, iat, auth_time: authTime } = tokenClaims(token);
  const lifetimeSeconds =
    exp !== undefined && iat !== undefined && exp > iat ? exp - iat : Math.max(0, expiresInSeconds);
  const expiresAtMs = obtainedAtMs + lifetimeSeconds * 1000;
  const capAtMs =
    iat !== undefined && authTime !== undefined && authTime <= iat
      ? obtainedAtMs + (authTime + SESSION_CAP_SECONDS - iat) * 1000
      : // Unknown sign-in time: never claim more than this token's own life.
        expiresAtMs;
  return { expiresAtMs, capAtMs: Math.max(capAtMs, expiresAtMs) };
}

export type RefreshDecision = "fresh" | "capped" | "expired_cap" | "throttled" | "due";

/** The refresh rule in one place (contract §11 item 5). */
export function refreshDecision(
  timing: TokenTiming,
  lastAttemptMs: number | null,
  nowMs: number,
): RefreshDecision {
  if (nowMs >= timing.capAtMs) return "expired_cap";
  if (timing.expiresAtMs - nowMs >= REFRESH_WHEN_UNDER_MS) return "fresh";
  // The token already runs to the 12-hour cap: a refresh could not add a second.
  if (timing.capAtMs - timing.expiresAtMs < 1000) return "capped";
  if (lastAttemptMs !== null && nowMs - lastAttemptMs < REFRESH_MIN_GAP_MS && nowMs >= lastAttemptMs)
    return "throttled";
  return "due";
}
