import { createRequire } from "node:module";
import type * as SentrySdk from "@sentry/nextjs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// Everything the real browser SDK would put on the wire, after its own serialization.
const sent = vi.hoisted(() => [] as string[]);
vi.mock("@sentry/nextjs", () => {
  // Node resolves the package to its server build, so load the browser build by path.
  const real = createRequire(import.meta.url)(
    "../../node_modules/@sentry/nextjs/build/cjs/index.client.js",
  ) as typeof SentrySdk;
  return {
    ...real,
    init: (options: Parameters<typeof real.init>[0]) =>
      real.init({
        ...options,
        transport: (transportOptions: Parameters<typeof real.createTransport>[0]) =>
          real.createTransport(transportOptions, async ({ body }) => {
            sent.push(typeof body === "string" ? body : new TextDecoder().decode(body));
            return {};
          }),
      }),
  };
});

const PRIVATE =
  /record-7f3a|cookie-secret|auth-secret|query-secret|body-secret|ada@|ada-browser|example\.org|803 555|203\.0\.113/;
let sentry: typeof SentrySdk;
const requests: unknown[] = [];
/** Events as the SDK built them, before our own scrubber runs. */
const collected: string[] = [];

beforeAll(async () => {
  document.cookie = "theme=cookie-secret";
  window.history.replaceState(null, "", "/apply?code=query-secret#auth-secret");
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("ada-browser");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (...args: Parameters<typeof fetch>) => {
      requests.push(args.map((arg) => (arg instanceof Request ? [...arg.headers] : arg)));
      return new Response("body-secret", { status: 500 });
    }),
  );
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://public@sentry.invalid/1");
  vi.stubEnv("NEXT_PUBLIC_RELEASE_REVISION", "release-1");
  const { initializeClientMonitoring } = await import("./client-monitoring");
  sentry = (await initializeClientMonitoring())!;
  sentry.addEventProcessor((event) => {
    collected.push(JSON.stringify({ request: event.request, user: event.user }));
    return event;
  });
});
afterAll(async () => {
  await sentry.close(2000);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("starts without sending a session or a page-load trace", async () => {
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await sentry.flush(2000);
  expect(sent).toEqual([]);
});

it("reports an error without any visitor data", async () => {
  window.history.pushState(null, "", "/drivers/record-7f3a");
  await fetch("/api/drivers/record-7f3a?code=query-secret&email=ada@example.org", {
    method: "POST",
    headers: { authorization: "Basic auth-secret" },
    body: "body-secret",
  });
  sentry.setUser({ email: "ada@example.org", ip_address: "203.0.113.7" });
  const { captureClientError } = await import("./client-monitoring");
  await captureClientError(new Error("Failed for ada@example.org, +234 803 555 0101"));
  await sentry.flush(2000);

  expect(sent).toHaveLength(1);
  const [header, item, payload] = sent[0]!.split("\n");
  expect(JSON.parse(item!)).toMatchObject({ type: "event" });
  const event = JSON.parse(payload!);
  expect(event.release).toBe("release-1");
  expect(event.exception.values[0].value).toBe("Failed for [REDACTED_EMAIL], [REDACTED_PHONE]");
  // Our own request was not given a trace to carry either.
  expect(JSON.stringify(requests)).not.toMatch(/sentry-trace|baggage/);
  expect(event).not.toHaveProperty("request");
  expect(event).not.toHaveProperty("user");
  // Tells Sentry not to fill in the address the report came from.
  expect(event.sdk.settings.infer_ip).toBe("never");
  // No page, history, language, time zone or trace.
  for (const absent of ["contexts", "breadcrumbs", "transaction", "extra", "tags"])
    expect(event).not.toHaveProperty(absent);
  expect(JSON.parse(header!)).not.toHaveProperty("trace");
  expect(header).not.toMatch(PRIVATE);
  expect(payload).not.toMatch(PRIVATE);

  expect(collected).toHaveLength(1);
  expect(collected[0]).not.toMatch(/cookie-secret|auth-secret|query-secret|ada-browser/);
});

it.each([
  ["/drivers/record-7f3a", "[page]"],
  ["/drivers/record-7f3a?next=/_next/query-secret#auth-secret", "[page]"],
  [
    "/_next/static/chunks/app.js?code=query-secret#auth-secret",
    "app:///_next/static/chunks/app.js",
  ],
])("reports a failure in %s as %s", async (file, filename) => {
  sent.length = 0;
  const error = new Error(`failed in ${filename}`);
  error.stack = `Error: failed\n    at run (${window.location.origin}${file}:1:2)`;
  sentry.captureException(error);
  await sentry.flush(2000);

  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]!.split("\n")[2]!).exception.values[0].stacktrace.frames).toEqual([
    expect.objectContaining({ filename, function: "run" }),
  ]);
  expect(sent[0]).not.toMatch(PRIVATE);
});

it("sends no logs or metrics", async () => {
  sent.length = 0;
  sentry.logger.info("ada@example.org");
  sentry.metrics.count("page", 1);
  await sentry.flush(2000);
  expect(sent).toEqual([]);
});
