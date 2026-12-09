import { ApiError, NotSentError, createApiClient, guardedBy, logout } from "../src/api/client";
import { InvalidPathParamError } from "../src/api/path-params";
import { setLogSink, type LogFields } from "../src/log/logger";

const BASE = "https://cardvert.example";
const TRIP_ID = "7d3f7a52-4b8e-4f43-9d1a-2f0c6f1b9a10";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.payload.signature";

type Call = { url: string; method: string; headers: Headers; body: string };

function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const call = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
    };
    calls.push(call);
    return respond(call);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("API client", () => {
  const logged: { event: string; fields: LogFields }[] = [];
  beforeEach(() => {
    logged.length = 0;
    setLogSink((_level, event, fields) => logged.push({ event, fields }));
  });
  afterAll(() => setLogSink(null));

  it("sends the bearer from the token provider on typed schema paths", async () => {
    const { fetch, calls } = fakeFetch(() => json(200, { id: TRIP_ID }));
    const api = createApiClient({ baseUrl: BASE, getToken: async () => TOKEN, fetch });
    const { data } = await api.GET("/api/v1/driver/trips/{trip_id}", {
      params: { path: { trip_id: TRIP_ID } },
    });
    expect(data).toEqual({ id: TRIP_ID });
    expect(calls[0]?.url).toBe(`${BASE}/api/v1/driver/trips/${TRIP_ID}`);
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("sends no Authorization header without a token", async () => {
    const { fetch, calls } = fakeFetch(() => json(200, {}));
    const api = createApiClient({ baseUrl: BASE, getToken: () => null, fetch });
    await api.POST("/api/v1/auth/password-reset/request", { body: { email: "a@example.com" } });
    expect(calls[0]?.headers.has("authorization")).toBe(false);
  });

  it.each(["../admin", "not-a-uuid", `${TRIP_ID}/end`, "", "00000000-0000-0000-0000-00000000000g"])(
    "refuses the path id %p before any request",
    async (bad) => {
      const { fetch } = fakeFetch(() => json(200, {}));
      const api = createApiClient({ baseUrl: BASE, getToken: () => TOKEN, fetch });
      await expect(
        api.GET("/api/v1/driver/trips/{trip_id}", { params: { path: { trip_id: bad } } }),
      ).rejects.toBeInstanceOf(InvalidPathParamError);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("throws the web ApiError and logs only method, route template, status and code", async () => {
    const { fetch } = fakeFetch(() =>
      json(409, {
        error: { code: "TRIP_ALREADY_ENDED", message: "lat 6.45123 secret", details: { lat: 6.45 } },
      }),
    );
    const api = createApiClient({ baseUrl: BASE, getToken: () => TOKEN, fetch });
    const failure = await api
      .POST("/api/v1/driver/trips/{trip_id}/end", {
        params: { path: { trip_id: TRIP_ID } },
        body: {} as never,
      })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("TRIP_ALREADY_ENDED");
    expect(logged).toEqual([
      {
        event: "api_error",
        fields: { method: "POST", route: "/api/v1/driver/trips/{trip_id}/end", status: 409, code: "TRIP_ALREADY_ENDED" },
      },
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/6\.45|secret|eyJ/);
  });

  it("normalises a non-JSON failure", async () => {
    const { fetch } = fakeFetch(() => new Response("<html>", { status: 502 }));
    const api = createApiClient({ baseUrl: BASE, fetch });
    await expect(api.GET("/api/v1/me")).rejects.toMatchObject({ status: 502, code: "UNEXPECTED_ERROR" });
  });

  it("asks a request's guard as the request leaves, after the token is read, and sends nothing on a no", async () => {
    const { fetch, calls } = fakeFetch(() => json(200, { status: "sealed" }));
    let allowed = true;
    const asked: boolean[] = [];
    const guard = () => {
      asked.push(allowed);
      return allowed;
    };
    const reconcile = (getToken: () => Promise<string>) =>
      createApiClient({ baseUrl: BASE, getToken, fetch }).POST(
        "/api/v1/driver/trips/{trip_id}/evidence/reconcile",
        { params: { path: { trip_id: TRIP_ID } }, middleware: guardedBy(guard) },
      );
    // The answer changes to no while the client is still reading the token.
    await expect(
      reconcile(async () => {
        allowed = false;
        return TOKEN;
      }),
    ).rejects.toBeInstanceOf(NotSentError);
    expect(asked).toEqual([false]);
    expect(fetch).not.toHaveBeenCalled();
    // On a yes the request goes out, with its bearer; a request with no guard always does.
    allowed = true;
    await expect(reconcile(async () => TOKEN)).resolves.toMatchObject({ data: { status: "sealed" } });
    expect(asked).toEqual([false, true]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(guardedBy(undefined)).toEqual([]);
  });

  describe("with replies that are not the global Response, as from expo/fetch", () => {
    /** Like expo/fetch's FetchResponse: the Response API, but another class. */
    class ForeignResponse {
      constructor(private readonly inner: Response) {}
      get ok() {
        return this.inner.ok;
      }
      get status() {
        return this.inner.status;
      }
      get headers() {
        return this.inner.headers;
      }
      text() {
        return this.inner.text();
      }
      json() {
        return this.inner.json();
      }
      clone() {
        return new ForeignResponse(this.inner.clone());
      }
    }
    const foreign = (status: number, body: unknown) => {
      const reply = new ForeignResponse(json(status, body));
      expect(reply).not.toBeInstanceOf(Response);
      return reply as unknown as Response;
    };

    it("reads a successful reply", async () => {
      const { fetch } = fakeFetch(() => foreign(200, { id: TRIP_ID }));
      const api = createApiClient({ baseUrl: BASE, getToken: () => TOKEN, fetch });
      const { data } = await api.GET("/api/v1/driver/trips/{trip_id}", {
        params: { path: { trip_id: TRIP_ID } },
      });
      expect(data).toEqual({ id: TRIP_ID });
    });

    it("still turns a refusal into an ApiError", async () => {
      const { fetch } = fakeFetch(() =>
        foreign(401, { error: { code: "INVALID_CREDENTIALS", message: "No." } }),
      );
      const api = createApiClient({ baseUrl: BASE, getToken: () => null, fetch });
      const failure = await api
        .POST("/api/v1/auth/login", { body: { email: "a@example.com", password: "x" } })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiError);
      expect(failure).toMatchObject({ status: 401, code: "INVALID_CREDENTIALS" });
    });
  });

  it("refuses a non-https base URL", () => {
    expect(() => createApiClient({ baseUrl: "http://cardvert.example" })).toThrow(/https/);
    expect(() => createApiClient({ baseUrl: "https://user:pw@cardvert.example" })).toThrow(/https/);
  });
});

describe("logout (hand-typed, web rules)", () => {
  it.each([
    [204, { globalRevocationConfirmed: true, globalRevocationFailed: false }],
    [401, { globalRevocationConfirmed: false, globalRevocationFailed: false }],
    [403, { globalRevocationConfirmed: false, globalRevocationFailed: false }],
    [500, { globalRevocationConfirmed: false, globalRevocationFailed: true }],
  ])("status %i", async (status, expected) => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status }));
    await expect(logout({ baseUrl: BASE, fetch }, TOKEN)).resolves.toEqual(expected);
    expect(calls[0]).toMatchObject({ url: `${BASE}/api/v1/auth/logout`, method: "POST" });
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("treats a transport failure as not signed out", async () => {
    const fetch = jest.fn(async () => {
      throw new TypeError("Network request failed");
    }) as unknown as typeof globalThis.fetch;
    await expect(logout({ baseUrl: BASE, fetch }, TOKEN)).resolves.toEqual({
      globalRevocationConfirmed: false,
      globalRevocationFailed: true,
    });
  });

  it("does nothing without a token", async () => {
    const fetch = jest.fn() as unknown as typeof globalThis.fetch;
    await expect(logout({ baseUrl: BASE, fetch }, null)).resolves.toEqual({
      globalRevocationConfirmed: false,
      globalRevocationFailed: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
