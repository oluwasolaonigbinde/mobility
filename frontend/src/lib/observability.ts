import type { ErrorEvent, ExhaustiveDataCollection, StackFrame } from "@sentry/nextjs";

const SENSITIVE_KEY =
  /^(request|user)$|authorization|cookie|password|secret|token|bank|iban|account_number|latitude|longitude|gps|fraud|evidence|artifact|private_url|signed_url/i;
const PRIVATE_URL = /https?:\/\/[^\s"']+/gi;
const BEARER_OR_JWT = /(?:bearer\s+)?eyJ[A-Za-z0-9._-]+/gi;
const PRECISE_COORDINATE = /\b(?:lat(?:itude)?|lon(?:gitude)?|gps)\s*[=:]\s*-?\d+(?:\.\d+)?/gi;
// Relative URLs in navigation breadcrumbs keep query and fragment, e.g. an Apply link's token.
const URL_TOKEN = /([?#&][\w-]*token=)[^&#\s"']*/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// International numbers need a leading "+"; local ones are Nigerian mobile numbers (070-091...).
const INTERNATIONAL_PHONE = /\+\d(?:[\s().-]{0,2}\d){8,14}/g;
const LOCAL_PHONE = /\b0[789][01]\d(?:[\s-]?\d){7}\b/g;

function scrub(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      .replace(PRIVATE_URL, "[REDACTED_URL]")
      .replace(URL_TOKEN, "$1[REDACTED_TOKEN]")
      .replace(EMAIL, "[REDACTED_EMAIL]")
      .replace(INTERNATIONAL_PHONE, "[REDACTED_PHONE]")
      .replace(LOCAL_PHONE, "[REDACTED_PHONE]")
      .replace(BEARER_OR_JWT, "[REDACTED_TOKEN]")
      .replace(PRECISE_COORDINATE, "[REDACTED_GPS]");
  }
  if (Array.isArray(value)) {
    return value.map(scrub);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !SENSITIVE_KEY.test(key))
        .map(([key, item]) => [key, scrub(item)]),
    );
  }
  return value;
}

export function scrubSentryEvent<T>(event: T): T {
  return scrub(event) as T;
}

/** The SDK parts that catch and describe errors. Anything else, including later additions, stays off. */
const ERROR_INTEGRATIONS = new Set([
  "EventFilters",
  "FunctionToString",
  "LinkedErrors",
  "Dedupe",
  "ContextLines",
  // Browser
  "BrowserApiErrors",
  "GlobalHandlers",
  "NextjsClientStackFrameNormalization",
  // Server
  "OnUncaughtException",
  "OnUnhandledRejection",
  "DistDirRewriteFrames",
  // Only so that `isScanEvent` can recognise a QR scan; `errorReport` drops what it adds.
  "RequestData",
]);

/**
 * Shared by the server and browser SDKs. Sentry collects everything by default, so every category
 * of visitor data is switched off here; `satisfies` fails the build when an SDK update adds a new
 * one.
 */
export const PRIVATE_SENTRY_OPTIONS = {
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: false, response: false },
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    // Our own source lines around an error, not visitor data.
    frameContextLines: 5,
  } satisfies ExhaustiveDataCollection,
  integrations: <T extends { name: string }>(defaults: T[]): T[] =>
    defaults.filter(({ name }) => ERROR_INTEGRATIONS.has(name)),
  maxBreadcrumbs: 0,
  // A sampler, not `tracesSampleRate: 0` or nothing: a caller's `sentry-trace` header overrides the
  // rate, and without either the SDK reads SENTRY_TRACES_SAMPLE_RATE. Spans skip `beforeSend`.
  tracesSampler: () => 0,
  // No trace headers on our own requests.
  tracePropagationTargets: [],
  // Logs and metrics never pass through `beforeSend`.
  beforeSendLog: () => null,
  beforeSendMetric: () => null,
  // Counts of what was dropped, QR scans included.
  sendClientReports: false,
};

/** Inline scripts are named after the page they run on, whose path can hold a record's id. */
const PAGE_FILE = /^(?:app|https?):\/\/(?![^/?#]*\/_next\/)/;

/** Built up like the report: the SDK repeats the address in fields such as `module` and `abs_path`. */
function codeLine(frame: StackFrame): StackFrame {
  return {
    filename: PAGE_FILE.test(frame.filename ?? "")
      ? "[page]"
      : frame.filename?.replace(/[?#].*$/s, ""),
    function: frame.function,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
    pre_context: frame.pre_context,
    context_line: frame.context_line,
    post_context: frame.post_context,
  };
}

/**
 * The whole of what a report may say: the error, where in our code it happened and which release.
 * Built up from nothing, so the visitor's page, history, language and trace are left behind.
 */
export function errorReport(event: ErrorEvent): ErrorEvent {
  const route = event.contexts?.nextjs?.router_path;
  return scrubSentryEvent<ErrorEvent>({
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform,
    level: event.level,
    release: event.release,
    environment: event.environment,
    sdk: event.sdk,
    message: event.message,
    // The route's template, such as /drivers/[id], never the address that was asked for.
    ...(typeof route === "string" && { tags: { route } }),
    exception: {
      values: event.exception?.values?.map(({ type, value, mechanism, stacktrace }) => ({
        type,
        value,
        mechanism: mechanism && {
          type: mechanism.type,
          handled: mechanism.handled,
          // Which error caused which.
          exception_id: mechanism.exception_id,
          parent_id: mechanism.parent_id,
          is_exception_group: mechanism.is_exception_group,
        },
        stacktrace: stacktrace && {
          frames: stacktrace.frames?.map(codeLine),
        },
      })),
    },
  });
}
