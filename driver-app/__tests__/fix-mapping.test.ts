// The website's own mapping and miles formula: the reference the app is held to.
import { fixToPoint as webMapping, milesBetween as webMilesBetween } from "@web/lib/trips/fix-point";
import { batchPayloadHash } from "@web/lib/trips/trip-evidence";
import { isStaleFix, mapFixToPoint, milesBetween, type LocationFix } from "../src/engine/fix-mapping";

const fix = (coords: Partial<LocationFix["coords"]> = {}, timestamp = 1_795_766_400_123): LocationFix => ({
  timestamp,
  coords: { latitude: 6.4541, longitude: 3.3947, accuracy: 12.5, speed: 8.25, heading: 271.5, ...coords },
});

describe("fix → point", () => {
  it.each([
    ["a normal fix", {}],
    ["no speed or heading", { speed: null, heading: null }],
    ["heading not a number (stationary)", { heading: Number.NaN }],
    ["heading 360", { heading: 360 }],
    ["negative heading", { heading: -1 }],
    ["heading 0 and speed 0", { heading: 0, speed: 0 }],
    ["whole-number values", { latitude: 6, longitude: 3, accuracy: 10, speed: 5, heading: 90 }],
    ["negative zero", { latitude: -0, longitude: -0 }],
  ])("matches the website for %s", async (_name, coords) => {
    const input = fix(coords);
    const expected = webMapping(input);
    expect(mapFixToPoint(input)).toEqual(expected);
    // Same bytes on the wire and the same evidence hash as the web queue would produce.
    expect(JSON.stringify(mapFixToPoint(input))).toBe(JSON.stringify(expected));
    expect(await batchPayloadHash([{ ...mapFixToPoint(input)!, sequence_number: 0 }])).toBe(
      await batchPayloadHash([{ ...expected, sequence_number: 0 }]),
    );
  });

  it("keeps the fix time in exact milliseconds, truncating a fractional time as the web does", () => {
    expect(mapFixToPoint(fix({}, 1_795_766_400_123))!.recorded_at).toBe("2026-11-27T08:00:00.123Z");
    expect(mapFixToPoint(fix({}, 1_795_766_400_123.9))!.recorded_at).toBe(
      new Date(1_795_766_400_123.9).toISOString(),
    );
    expect(mapFixToPoint(fix({}, 1_795_766_400_000))!.recorded_at).toMatch(/\.000Z$/);
  });

  it("keeps floats as floats and missing values null", () => {
    const point = mapFixToPoint({ timestamp: 1_795_766_400_000, coords: { latitude: 6.5, longitude: 3.25 } })!;
    expect(point).toEqual({
      recorded_at: "2026-11-27T08:00:00.000Z",
      lat: 6.5,
      lon: 3.25,
      accuracy_m: null,
      speed_mps: null,
      heading_degrees: null,
    });
  });

  it("sends Android's 0 for an unknown accuracy as null, and keeps a real speed 0 and heading 0", () => {
    // expo-location passes Android's raw Location.getAccuracy(), which is 0 when the
    // fix has no accuracy estimate. As 0 it would be paid as a perfect fix.
    expect(mapFixToPoint(fix({ accuracy: 0, speed: 0, heading: 0 }))).toMatchObject({
      accuracy_m: null,
      speed_mps: 0,
      heading_degrees: 0,
    });
    expect(mapFixToPoint(fix({ accuracy: -0 }))!.accuracy_m).toBeNull();
    // The smallest real estimate is kept exactly.
    expect(mapFixToPoint(fix({ accuracy: 0.01 }))!.accuracy_m).toBe(0.01);
    expect(JSON.stringify(mapFixToPoint(fix({ accuracy: 0 })))).toContain('"accuracy_m":null');
  });

  it("turns values no browser would deliver into null instead of breaking the batch", () => {
    expect(mapFixToPoint(fix({ speed: -1, accuracy: Number.NaN, heading: Number.POSITIVE_INFINITY }))).toMatchObject({
      speed_mps: null,
      accuracy_m: null,
      heading_degrees: null,
    });
    expect(mapFixToPoint(fix({ speed: Number.POSITIVE_INFINITY, accuracy: -3 }))).toMatchObject({
      speed_mps: null,
      accuracy_m: null,
    });
  });

  it.each([
    ["no time", fix({}, Number.NaN)],
    ["a time out of range", fix({}, 9e15)],
    ["latitude out of range", fix({ latitude: 91 })],
    ["longitude out of range", fix({ longitude: -181 })],
    ["a position that is not a number", fix({ latitude: Number.NaN })],
    ["an infinite position", fix({ longitude: Number.POSITIVE_INFINITY })],
    ["a missing position", { timestamp: 1, coords: {} } as unknown as LocationFix],
    ["a time that is not a number", { timestamp: "now", coords: { latitude: 1, longitude: 1 } } as unknown as LocationFix],
  ])("drops a fix with %s", (_name, input) => {
    expect(mapFixToPoint(input)).toBeNull();
  });

  it("treats only a fix cached from before recording began as stale", () => {
    const since = 1_000_000;
    expect(isStaleFix(fix({}, since - 5_001), since)).toBe(true);
    expect(isStaleFix(fix({}, since - 5_000), since)).toBe(false);
    expect(isStaleFix(fix({}, since + 60_000), since)).toBe(false);
    expect(isStaleFix(fix({}, 1), null)).toBe(false);
  });

  it("measures miles as the web tracker does", () => {
    expect(milesBetween({ lat: 6.45, lon: 3.39 }, { lat: 6.45, lon: 3.39 })).toBe(0);
    expect(milesBetween({ lat: 6.45, lon: 3.39 }, { lat: 6.46, lon: 3.39 })).toBeCloseTo(0.691, 2);
    expect(milesBetween({ lat: 6.45, lon: 3.39 }, { lat: 6.47, lon: 3.41 })).toBe(
      webMilesBetween({ latitude: 6.45, longitude: 3.39 }, { latitude: 6.47, longitude: 3.41 }),
    );
  });
});
