// @vitest-environment node
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as Sentry from "@sentry/nextjs";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Everything the real SDK would put on the wire, after its own serialization.
const sent = vi.hoisted(() => [] as string[]);
vi.mock("@sentry/nextjs", async (original) => {
  const real = await original<typeof import("@sentry/nextjs")>();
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

import { onRequestError, register } from "./instrumentation";

const PRIVATE =
  /a{32}|b{16}|baggage-secret|record-7f3a|cookie-secret|auth-secret|query-secret|body-secret|local-secret|ada@|ada-browser|example\.org|803 555|203\.0\.113/;
let server: Server;
let handled: Promise<void>;
/** Events as the SDK built them, before our own scrubber runs. */
const collected: string[] = [];

function headersOf(incoming: IncomingMessage) {
  return incoming.headers as Record<string, string>;
}

async function call(path: string) {
  await new Promise<void>((resolve, reject) => {
    const outgoing = request(
      {
        port: (server.address() as AddressInfo).port,
        path,
        method: "POST",
        headers: {
          cookie: "theme=cookie-secret",
          authorization: "Basic auth-secret",
          "x-forwarded-for": "203.0.113.7",
          "x-real-ip": "203.0.113.7",
          "user-agent": "ada-browser",
          "content-type": "application/json",
          // A caller asking for its request to be traced.
          "sentry-trace": `${"a".repeat(32)}-${"b".repeat(16)}-1`,
          baggage: `sentry-trace_id=${"a".repeat(32)},sentry-release=baggage-secret`,
        },
      },
      (response) => response.resume().on("end", resolve),
    );
    outgoing.on("error", reject).end(JSON.stringify({ note: "body-secret" }));
  });
  await handled;
  await Sentry.flush(2000);
}

beforeAll(async () => {
  vi.stubEnv("SENTRY_DSN", "");
  register();
  expect(Sentry.getClient()).toBeUndefined();

  vi.stubEnv("SENTRY_DSN", "https://public@sentry.invalid/1");
  vi.stubEnv("RELEASE_REVISION", "release-1");
  // The SDK would trace every request on this alone.
  vi.stubEnv("SENTRY_TRACES_SAMPLE_RATE", "1");
  register();
  Sentry.addEventProcessor((event) => {
    collected.push(
      JSON.stringify({ request: event.request, user: event.user, contexts: event.contexts }),
    );
    return event;
  });
  server = createServer((incoming, response) => {
    handled = (async () => {
      let body = "";
      for await (const chunk of incoming) body += chunk;
      Sentry.startSpan({ name: "traced-work" }, () => undefined);
      const path = incoming.url!;
      const local = `local-secret ${body.length}`;
      // The first path segment keeps messages distinct, or the SDK drops the second as a duplicate.
      const error = new Error(
        `${path.split("/")[1]} ${local.length}: ada@example.org, +234 803 555 0101`,
      );
      if (path.startsWith("/captured")) {
        Sentry.setUser({ email: "ada@example.org", ip_address: "203.0.113.7" });
        Sentry.captureException(error);
      } else if (path.startsWith("/q/captured")) Sentry.captureException(error);
      else
        await onRequestError(
          error,
          { path, method: "POST", headers: headersOf(incoming) },
          {
            routerKind: "App Router",
            routePath: "/drivers/[id]",
            routeType: "route",
          },
        );
      response.end();
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
beforeEach(() => {
  sent.length = 0;
  collected.length = 0;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await Sentry.close(2000);
  vi.unstubAllEnvs();
});

it.each(["/drivers/record-7f3a", "/captured/record-7f3a"])(
  "reports an error on %s without any visitor data",
  async (path) => {
    await call(`${path}?code=query-secret&email=ada@example.org`);

    expect(sent).toHaveLength(1);
    const [, item, payload] = sent[0]!.split("\n");
    expect(JSON.parse(item!)).toMatchObject({ type: "event" });
    const event = JSON.parse(payload!);
    expect(event.release).toBe("release-1");
    expect(event.exception.values[0].value).toBe(
      `${path.split("/")[1]} 15: [REDACTED_EMAIL], [REDACTED_PHONE]`,
    );
    // The route's template is reported, never the address that was asked for.
    expect(event.tags).toEqual(
      path.startsWith("/drivers") ? { route: "/drivers/[id]" } : undefined,
    );
    for (const absent of ["request", "user", "contexts", "breadcrumbs", "transaction", "extra"])
      expect(event).not.toHaveProperty(absent);
    expect(JSON.parse(sent[0]!.split("\n")[0]!)).not.toHaveProperty("trace");
    // Our own source lines are allowed; they contain this test's literals.
    for (const { stacktrace } of event.exception.values)
      for (const frame of stacktrace.frames) {
        expect(frame).not.toHaveProperty("vars");
        delete frame.pre_context;
        delete frame.context_line;
        delete frame.post_context;
      }
    expect(sent[0]!.split("\n")[0]).not.toMatch(PRIVATE);
    expect(JSON.stringify(event)).not.toMatch(PRIVATE);

    // The request data was not even collected; only the user set by hand needed the scrubber.
    expect(collected).toHaveLength(1);
    expect(collected[0]).not.toMatch(
      /cookie-secret|auth-secret|query-secret|body-secret|local-secret|ada-browser/,
    );
    if (path.startsWith("/drivers")) expect(collected[0]).not.toMatch(/ada@|203\.0\.113/);
  },
);

it.each(["/q/abc", "/q/captured"])("sends nothing at all for a QR scan on %s", async (path) => {
  await call(path);
  expect(sent).toEqual([]);
});

it.each([
  ["/drivers/record-7f3a?next=/_next/query-secret#auth-secret", "[page]"],
  ["/_next/server/app.js?code=query-secret#auth-secret", "app:///_next/server/app.js"],
])("reports a failure in %s as %s", async (file, filename) => {
  const error = new Error(`failed in ${filename}`);
  error.stack = `Error: failed\n    at run (app://${file}:1:2)`;
  Sentry.captureException(error);
  await Sentry.flush(2000);

  expect(sent).toHaveLength(1);
  const [frame] = JSON.parse(sent[0]!.split("\n")[2]!).exception.values[0].stacktrace.frames;
  expect(frame).toMatchObject({ filename, function: "run", lineno: 1, colno: 2 });
  expect(sent[0]).not.toMatch(PRIVATE);
});

it("keeps the link between an error and its cause", async () => {
  Sentry.captureException(new Error("outer", { cause: new Error("inner") }));
  await Sentry.flush(2000);

  const { values } = JSON.parse(sent[0]!.split("\n")[2]!).exception;
  expect(values.map((item: { value: string }) => item.value)).toEqual(["inner", "outer"]);
  expect(values[0].mechanism.parent_id).toBe(values[1].mechanism.exception_id);
});

it("sends no logs or metrics", async () => {
  Sentry.logger.info("ada@example.org");
  Sentry.metrics.count("scans", 1);
  await Sentry.flush(2000);
  expect(sent).toEqual([]);
});
