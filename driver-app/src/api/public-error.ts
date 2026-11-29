import { ApiError } from "@web/lib/api/errors";
import { publicActionMessage } from "@web/lib/api/public-action-message";
import { log } from "../log/logger";

/**
 * Error → plain message, the same wording the website shows: the pure part of the
 * web's `publicActionError` (`frontend/src/lib/api/public-action-message.ts`) is
 * imported directly, so approved copy for a known error code and the shared messages
 * can never drift from the website.
 */
export type PublicErrorMessage = (
  error: unknown,
  messages?: Readonly<Record<string, string>>,
  fallback?: string,
) => string;

export const DEFAULT_FALLBACK = "That didn't work. Please try again.";

/** Logs only the status (as the web does) and returns the plain message. */
export const publicErrorMessage: PublicErrorMessage = (error, messages, fallback) => {
  log.warn("action_failed", { status: error instanceof ApiError ? error.status : "unavailable" });
  return publicActionMessage(error, messages, fallback);
};
