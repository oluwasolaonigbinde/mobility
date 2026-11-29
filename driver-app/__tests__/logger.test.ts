import { log, redactFields, setLogSink, type LogFields } from "../src/log/logger";

describe("logger", () => {
  const entries: { level: string; event: string; fields: LogFields }[] = [];
  beforeEach(() => {
    entries.length = 0;
    setLogSink((level, event, fields) => entries.push({ level, event, fields }));
  });
  afterAll(() => setLogSink(null));

  it("keeps only allowlisted scalar fields", () => {
    log.warn("api_error", {
      status: 500,
      code: "TRY_AGAIN_SOON",
      route: "/api/v1/driver/trips/{trip_id}",
      token: "eyJhbGciOi.secret",
      lat: 6.4512345,
      body: "anything",
    });
    expect(entries).toEqual([
      {
        level: "warn",
        event: "api_error",
        fields: { status: 500, code: "TRY_AGAIN_SOON", route: "/api/v1/driver/trips/{trip_id}" },
      },
    ]);
  });

  it("drops tokens, coordinates, URLs and long text even in allowed fields", () => {
    expect(
      redactFields({
        reason: "Bearer abc",
        code: "eyJabc.def.ghi",
        route: "https://host/api/v1/me",
        count: 6.4512,
        method: "x".repeat(65),
        attempt: 2,
        status: "6.451234",
      }),
    ).toEqual({ attempt: 2 });
  });

  it("replaces an unsafe event name", () => {
    log.error("lat 6.45 token", { status: 1 });
    expect(entries[0]?.event).toBe("event");
  });

  it("writes to the console by default", () => {
    setLogSink(null);
    const spy = jest.spyOn(console, "info").mockImplementation(() => undefined);
    log.info("ready", { count: 1, secret: "x" });
    expect(spy).toHaveBeenCalledWith("Cardvert ready", { count: 1 });
    spy.mockRestore();
  });
});
