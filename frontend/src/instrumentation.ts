import * as Sentry from "@sentry/nextjs";
import { PRIVATE_SENTRY_OPTIONS, scrubSentryEvent, withoutSessions } from "@/lib/observability";
import { isPublicScanPath, isScanEvent } from "@/lib/qr/privacy";

export function register() {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) {
    return;
  }

  Sentry.init({
    dsn,
    release: process.env.RELEASE_REVISION?.trim() || undefined,
    ...PRIVATE_SENTRY_OPTIONS,
    includeLocalVariables: false,
    integrations: (defaults) => [
      ...withoutSessions(defaults),
      // The Next SDK's own default, minus request bodies and session counts. Next also compiles this
      // file for the edge runtime, where the integration does not exist.
      ...(process.env.NEXT_RUNTIME === "edge"
        ? []
        : [
            Sentry.httpIntegration({
              disableIncomingRequestSpans: true,
              maxRequestBodySize: "none",
              sessions: false,
            }),
          ]),
    ],
    beforeSend: (event) => (isScanEvent(event) ? null : scrubSentryEvent(event)),
  });
}

export const onRequestError: typeof Sentry.captureRequestError = (...args) => {
  if (isPublicScanPath(args[1].path)) return;
  return Sentry.captureRequestError(...args);
};
