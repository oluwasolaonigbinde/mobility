import { ApiError } from "./errors";

const sharedMessages: Readonly<Record<string, string>> = {
  EMAIL_NOT_CONFIGURED: "Emails aren't connected yet, so this invite can't be sent.",
  TRY_AGAIN_SOON: "This page is busy. Try again in a moment.",
};

/**
 * The plain message for a failed action: approved copy for a known error code,
 * otherwise the fallback. Backend text never reaches the person. No framework
 * imports, so the website and the driver app share it.
 */
export function publicActionMessage(
  error: unknown,
  messages: Readonly<Record<string, string>> = {},
  fallback = "That didn't work. Please try again.",
): string {
  // Never log backend text/details, submitted values, URLs or arbitrary error objects.
  console.warn("Cardvert action failed", {
    status: error instanceof ApiError ? error.status : "unavailable",
  });
  if (!(error instanceof ApiError)) return fallback;
  const message = Object.hasOwn(messages, error.code) ? messages[error.code] : undefined;
  const shared = Object.hasOwn(sharedMessages, error.code) ? sharedMessages[error.code] : undefined;
  return typeof message === "string" ? message : (shared ?? fallback);
}
