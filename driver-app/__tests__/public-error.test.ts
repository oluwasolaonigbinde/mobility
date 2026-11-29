import { ApiError } from "@web/lib/api/errors";
import { DEFAULT_FALLBACK, publicErrorMessage } from "../src/api/public-error";
import { setLogSink, type LogFields } from "../src/log/logger";

describe("publicErrorMessage", () => {
  const logged: LogFields[] = [];
  beforeAll(() => setLogSink((_level, _event, fields) => logged.push(fields)));
  afterAll(() => setLogSink(null));

  const error = new ApiError(409, { code: "TRIP_ALREADY_ENDED", message: "backend text" });

  it("uses the per-call message for the error code", () => {
    expect(publicErrorMessage(error, { TRIP_ALREADY_ENDED: "This trip has already ended." })).toBe(
      "This trip has already ended.",
    );
  });

  it("falls back without leaking backend text", () => {
    expect(publicErrorMessage(error)).toBe(DEFAULT_FALLBACK);
    expect(publicErrorMessage(new Error("boom"), {}, "Custom.")).toBe("Custom.");
    expect(publicErrorMessage(error, { toString: "x" } as Record<string, string>)).toBe(DEFAULT_FALLBACK);
  });

  it("logs only the status", () => {
    logged.length = 0;
    publicErrorMessage(error);
    publicErrorMessage("text");
    expect(logged).toEqual([{ status: 409 }, { status: "unavailable" }]);
  });
});
