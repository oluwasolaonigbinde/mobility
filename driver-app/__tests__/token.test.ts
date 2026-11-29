import {
  REFRESH_MIN_GAP_MS,
  REFRESH_WHEN_UNDER_MS,
  refreshDecision,
  tokenClaims,
  tokenTiming,
} from "../src/session/token";

const jwt = (payload: unknown) =>
  `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
const HOUR = 3_600;
const NOW = 1_800_000_000_000;

describe("token timing", () => {
  it("reads expiry and the 12-hour cap relative to when the token arrived", () => {
    const iat = 1_000_000;
    const token = jwt({ iat, exp: iat + HOUR, auth_time: iat - 2 * HOUR, name: "Ünïcode ✓" });
    expect(tokenClaims(token)).toEqual({ iat, exp: iat + HOUR, auth_time: iat - 2 * HOUR });
    // The phone's clock is far from the server's; only the offsets matter.
    expect(tokenTiming(token, HOUR, NOW)).toEqual({
      expiresAtMs: NOW + HOUR * 1000,
      capAtMs: NOW + 10 * HOUR * 1000,
    });
  });

  it("falls back to the API's expires_in and never claims a cap it can't know", () => {
    for (const token of ["", "a.b", "a.!!!.c", `a.${Buffer.from("[1]").toString("base64url")}.c`, jwt("text"), jwt({ exp: "soon" })]) {
      expect(tokenClaims(token)).toEqual({ exp: undefined, iat: undefined, auth_time: undefined });
      expect(tokenTiming(token, 600, NOW)).toEqual({ expiresAtMs: NOW + 600_000, capAtMs: NOW + 600_000 });
    }
    expect(tokenClaims(`a.${Buffer.from([0xff, 0xfe]).toString("base64url")}.c`)).toEqual({});
    expect(tokenTiming(jwt({}), -5, NOW).expiresAtMs).toBe(NOW);
  });
});

describe("refresh rule", () => {
  const timing = { expiresAtMs: NOW + 60 * 60_000, capAtMs: NOW + 5 * 60 * 60_000 };

  it("does nothing while 20 minutes or more remain", () => {
    expect(refreshDecision(timing, null, NOW)).toBe("fresh");
    expect(refreshDecision(timing, null, timing.expiresAtMs - REFRESH_WHEN_UNDER_MS)).toBe("fresh");
  });

  it("is due under 20 minutes, at most once per 5 minutes", () => {
    const at = timing.expiresAtMs - REFRESH_WHEN_UNDER_MS + 1;
    expect(refreshDecision(timing, null, at)).toBe("due");
    expect(refreshDecision(timing, at - 1_000, at)).toBe("throttled");
    expect(refreshDecision(timing, at - REFRESH_MIN_GAP_MS, at)).toBe("due");
    // A clock that jumped backwards never blocks the next attempt for long.
    expect(refreshDecision(timing, at + 60_000, at)).toBe("due");
    // Past expiry but inside the cap, the server is still asked: only it decides.
    expect(refreshDecision(timing, null, timing.expiresAtMs + 1)).toBe("due");
  });

  it("is skipped when the token already runs to the 12-hour cap", () => {
    const capped = { expiresAtMs: NOW + 10 * 60_000, capAtMs: NOW + 10 * 60_000 };
    expect(refreshDecision(capped, null, NOW)).toBe("capped");
  });

  it("reports the cap as passed", () => {
    expect(refreshDecision(timing, null, timing.capAtMs)).toBe("expired_cap");
  });
});
