import { createApiClient } from "../src/api/client";
import { ARTWORK_TIMEOUT_MS, artworkTarget, downloadJobArtwork, type ArtworkReply } from "../src/jobs/artwork";
import { setLogSink, type LogFields } from "../src/log/logger";

/**
 * The phone's artwork fetch (contract P14, §11 item 12): https only, no credentials
 * in the URL, no redirects, a time limit, PNG/JPEG/WebP/PDF only, and a 25 MB cap
 * that holds while streaming even when `Content-Length` is missing or wrong.
 */

const BASE = "https://api.cardvert.example";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.payload.signature";
const ASSIGNMENT_ID = "3f2b8c1e-5d47-4a9b-8e21-7c6d5b4a3f10";
const CREATIVE_ID = "8d2b8c1e-5d47-4a9b-8e21-7c6d5b4a3f11";
const JOB = [ASSIGNMENT_ID, CREATIVE_ID] as const;
const SIGNED = "https://objects.cardvert.example/artwork.png?X-Amz-Signature=secret";
const MB = 1024 * 1024;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function api(reply: Response | Error = json(200, { url: SIGNED, expires_in_seconds: 60 })) {
  const calls: Request[] = [];
  const fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    calls.push(request);
    if (reply instanceof Error) throw reply;
    return reply.clone();
  });
  return { api: createApiClient({ baseUrl: BASE, getToken: () => TOKEN, fetch: fetch as never }), calls };
}

/** A streaming reply made of these chunks, with these headers. */
function reply(
  chunks: Uint8Array[],
  headers: Record<string, string>,
  patch: Partial<Pick<ArtworkReply, "ok" | "status" | "redirected">> = {},
) {
  let index = 0;
  const reader = {
    read: jest.fn(async () =>
      index < chunks.length ? { done: false as const, value: chunks[index++]! } : { done: true as const },
    ),
    cancel: jest.fn(async () => undefined),
  };
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  const body = { getReader: () => reader, cancel: jest.fn(async () => undefined) };
  const response: ArtworkReply = {
    ok: true,
    status: 200,
    redirected: false,
    headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
    body,
    ...patch,
  };
  return { response, reader, body };
}

const logged: { event: string; fields: LogFields }[] = [];
beforeEach(() => {
  logged.length = 0;
  setLogSink((_level, event, fields) => logged.push({ event, fields }));
});
afterAll(() => setLogSink(null));

it("asks the API for the link with the bearer, then fetches it with no credentials and no redirects", async () => {
  const { api: client, calls } = api();
  const stored = reply([new Uint8Array([1, 2]), new Uint8Array([3])], { "content-type": "image/png" });
  const fetchArtwork = jest.fn(async () => stored.response);

  const artwork = await downloadJobArtwork(client, ...JOB, fetchArtwork);

  expect(artwork).toEqual({ mime: "image/png", bytes: new Uint8Array([1, 2, 3]) });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.method).toBe("POST");
  const { pathname, search } = new URL(calls[0]!.url);
  expect(pathname + search).toBe(
    `/api/v1/driver/campaign-assignments/${ASSIGNMENT_ID}/artwork/download?creative_id=${CREATIVE_ID}`,
  );
  expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  expect(fetchArtwork).toHaveBeenCalledWith(SIGNED, {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    signal: expect.any(AbortSignal),
  });
  // Neither the signed link nor the bearer reaches the log.
  expect(JSON.stringify(logged)).not.toMatch(/secret|objects\.cardvert|eyJ/);
});

it.each([
  ["image/jpeg", "image/jpeg"],
  ["image/webp; charset=binary", "image/webp"],
  ["application/pdf", "application/pdf"],
])("accepts %s", async (contentType, mime) => {
  const stored = reply([new Uint8Array([7])], { "content-type": contentType });
  await expect(downloadJobArtwork(api().api, ...JOB, async () => stored.response)).resolves.toEqual({
    mime,
    bytes: new Uint8Array([7]),
  });
});

it.each(["text/html", "image/svg+xml", "application/javascript", "video/mp4", ""])(
  "refuses %p unread",
  async (contentType) => {
    const stored = reply([new Uint8Array([1])], contentType ? { "content-type": contentType } : {});
    await expect(downloadJobArtwork(api().api, ...JOB, async () => stored.response)).resolves.toBeNull();
    expect(stored.reader.read).not.toHaveBeenCalled();
    expect(stored.body.cancel).toHaveBeenCalled();
  },
);

it.each([
  ["http://objects.cardvert.example/artwork.png"],
  ["https://user:secret@objects.cardvert.example/artwork.png"],
  ["https://:secret@objects.cardvert.example/artwork.png"],
  ["javascript:alert(1)"],
  ["not a url"],
])("never fetches the link %s", async (url) => {
  const fetchArtwork = jest.fn();
  await expect(
    downloadJobArtwork(api(json(200, { url, expires_in_seconds: 60 })).api, ...JOB, fetchArtwork),
  ).resolves.toBeNull();
  expect(fetchArtwork).not.toHaveBeenCalled();
});

it.each([0, -1, null, "60"])("refuses a link with no time left (%p) before any storage call", async (expiry) => {
  const fetchArtwork = jest.fn();
  await expect(
    downloadJobArtwork(api(json(200, { url: SIGNED, expires_in_seconds: expiry })).api, ...JOB, fetchArtwork),
  ).resolves.toBeNull();
  expect(fetchArtwork).not.toHaveBeenCalled();
});

it.each([401, 403, 404, 409, 503])("shows nothing when the API refuses the link (%i)", async (status) => {
  const fetchArtwork = jest.fn();
  const refusal = json(status, { error: { code: "ARTWORK_UNAVAILABLE", message: "private detail" } });
  await expect(downloadJobArtwork(api(refusal).api, ...JOB, fetchArtwork)).resolves.toBeNull();
  expect(fetchArtwork).not.toHaveBeenCalled();
  expect(JSON.stringify(logged)).not.toContain("private detail");
});

it("refuses a redirect, whether or not the fetch followed it", async () => {
  for (const patch of [{ redirected: true }, { status: 302, ok: false }, { status: 307, ok: false }]) {
    const stored = reply([new Uint8Array([1])], { "content-type": "image/png", location: "https://evil.example" }, patch);
    await expect(downloadJobArtwork(api().api, ...JOB, async () => stored.response)).resolves.toBeNull();
    expect(stored.reader.read).not.toHaveBeenCalled();
  }
  // `redirect: "error"` makes the fetch itself fail on a redirect.
  await expect(
    downloadJobArtwork(api().api, ...JOB, async () => {
      throw new TypeError("Redirect was blocked");
    }),
  ).resolves.toBeNull();
});

it("refuses a declared size over 25 MB before reading", async () => {
  const stored = reply([new Uint8Array(1)], { "content-type": "image/png", "content-length": String(25 * MB + 1) });
  await expect(downloadJobArtwork(api().api, ...JOB, async () => stored.response)).resolves.toBeNull();
  expect(stored.reader.read).not.toHaveBeenCalled();
});

it.each([
  ["missing", {}],
  ["wrong", { "content-length": "10" }],
  ["not a number", { "content-length": "lots" }],
])("stops reading past 25 MB when Content-Length is %s", async (_label, length) => {
  const chunk = new Uint8Array(5 * MB);
  const stored = reply([chunk, chunk, chunk, chunk, chunk, new Uint8Array(1), chunk], {
    "content-type": "image/png",
    ...length,
  });
  await expect(downloadJobArtwork(api().api, ...JOB, async () => stored.response)).resolves.toBeNull();
  expect(stored.reader.read).toHaveBeenCalledTimes(6);
  expect(stored.reader.cancel).toHaveBeenCalled();
});

it("keeps an artwork of exactly 25 MB", async () => {
  const chunk = new Uint8Array(5 * MB);
  const stored = reply([chunk, chunk, chunk, chunk, chunk], { "content-type": "image/png" });
  const artwork = await downloadJobArtwork(api().api, ...JOB, async () => stored.response);
  expect(artwork?.bytes.length).toBe(25 * MB);
});

it("refuses a failed reply or one with no body", async () => {
  const failed = reply([new Uint8Array([1])], { "content-type": "image/png" }, { ok: false, status: 403 });
  await expect(downloadJobArtwork(api().api, ...JOB, async () => failed.response)).resolves.toBeNull();
  const empty = reply([], { "content-type": "image/png" });
  await expect(
    downloadJobArtwork(api().api, ...JOB, async () => ({ ...empty.response, body: null })),
  ).resolves.toBeNull();
});

it("gives up when storage doesn't answer in time", async () => {
  jest.useFakeTimers();
  try {
    let signal: AbortSignal | undefined;
    const fetchArtwork = jest.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise<ArtworkReply>((_resolve, reject) => {
          signal = init.signal;
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const download = downloadJobArtwork(api().api, ...JOB, fetchArtwork);
    await jest.advanceTimersByTimeAsync(ARTWORK_TIMEOUT_MS);
    await expect(download).resolves.toBeNull();
    expect(signal?.aborted).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

it("never asks for artwork with a malformed assignment id", async () => {
  const { api: client, calls } = api();
  const fetchArtwork = jest.fn();
  await expect(downloadJobArtwork(client, "../../admin", CREATIVE_ID, fetchArtwork)).resolves.toBeNull();
  expect(calls).toHaveLength(0);
  expect(artworkTarget(42)).toBeNull();
});
