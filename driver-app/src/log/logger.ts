/**
 * The app's only logger. It never receives free text from requests or responses:
 * each entry is a fixed event name plus allowlisted scalar fields, so tokens,
 * coordinates, bodies, URLs and personal details cannot reach the device log.
 */

const ALLOWED_FIELDS = new Set(["status", "code", "method", "route", "attempt", "count", "reason"]);
// Anything that looks like a bearer/JWT, a coordinate or a URL is dropped even in an allowed field.
const UNSAFE_VALUE = /(bearer\s|eyJ[\w-]+\.|https?:\/\/|-?\d{1,3}\.\d{3,})/i;

export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;
export type LogSink = (level: "info" | "warn" | "error", event: string, fields: LogFields) => void;

function consoleSink(level: "info" | "warn" | "error", event: string, fields: LogFields): void {
  // eslint-disable-next-line no-console -- this is the single sanctioned console call
  console[level](`Cardvert ${event}`, fields);
}

let sink: LogSink = consoleSink;

/** Tests swap the sink to inspect exactly what would be written. */
export function setLogSink(next: LogSink | null): void {
  sink = next ?? consoleSink;
}

export function redactFields(fields: LogFields = {}): Record<string, string | number | boolean | null> {
  const safe: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED_FIELDS.has(key) || value === undefined) continue;
    if (typeof value === "number" && !Number.isInteger(value)) continue;
    if (typeof value === "string" && (value.length > 64 || UNSAFE_VALUE.test(value))) continue;
    safe[key] = value;
  }
  return safe;
}

function write(level: "info" | "warn" | "error", event: string, fields?: LogFields): void {
  const name = /^[a-z][a-z0-9_.-]{0,63}$/i.test(event) ? event : "event";
  sink(level, name, redactFields(fields));
}

export const log = {
  info: (event: string, fields?: LogFields) => write("info", event, fields),
  warn: (event: string, fields?: LogFields) => write("warn", event, fields),
  error: (event: string, fields?: LogFields) => write("error", event, fields),
};
