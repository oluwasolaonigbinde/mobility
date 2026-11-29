import { describe, expect, it } from "vitest";
import { fixToPoint, milesBetween, type PositionFix } from "./fix-point";

const fix = (coords: Partial<PositionFix["coords"]>, timestamp = 1_795_000_000_123): PositionFix => ({
  timestamp,
  coords: { latitude: 6.5244, longitude: 3.3792, accuracy: 12.5, speed: 8.25, heading: 181.5, ...coords },
});

describe("fixToPoint", () => {
  it("keeps the fix's own time in exact milliseconds and floats as floats", () => {
    expect(fixToPoint(fix({}))).toEqual({
      recorded_at: new Date(1_795_000_000_123).toISOString(),
      lat: 6.5244,
      lon: 3.3792,
      accuracy_m: 12.5,
      speed_mps: 8.25,
      heading_degrees: 181.5,
    });
    expect(fixToPoint(fix({}, 1_795_000_000_123.9)).recorded_at).toBe(
      new Date(1_795_000_000_123).toISOString(),
    );
  });

  it("sends missing values as null and keeps a real zero", () => {
    expect(fixToPoint(fix({ accuracy: null, speed: null, heading: null }))).toMatchObject({
      accuracy_m: null,
      speed_mps: null,
      heading_degrees: null,
    });
    expect(
      fixToPoint(fix({ accuracy: undefined, speed: undefined, heading: undefined })),
    ).toMatchObject({ accuracy_m: null, speed_mps: null, heading_degrees: null });
    expect(fixToPoint(fix({ accuracy: 0, speed: 0, heading: 0 }))).toMatchObject({
      accuracy_m: 0,
      speed_mps: 0,
      heading_degrees: 0,
    });
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 360, 400])(
    "drops a heading that is not an angle from 0 up to 360 (%s)",
    (heading) => {
      expect(fixToPoint(fix({ heading })).heading_degrees).toBeNull();
    },
  );

  it("keeps a heading just under 360", () => {
    expect(fixToPoint(fix({ heading: 359.99 })).heading_degrees).toBe(359.99);
  });
});

describe("milesBetween", () => {
  it("is zero for the same position", () => {
    expect(milesBetween({ latitude: 6.5, longitude: 3.4 }, { latitude: 6.5, longitude: 3.4 })).toBe(0);
  });

  it("measures the great-circle distance in miles", () => {
    // One degree of latitude is about 69.09 miles on the 6,371 km sphere used here.
    expect(milesBetween({ latitude: 6, longitude: 3.4 }, { latitude: 7, longitude: 3.4 })).toBeCloseTo(
      69.09,
      2,
    );
    expect(milesBetween({ latitude: 6.5, longitude: 3 }, { latitude: 6.5, longitude: 4 })).toBeCloseTo(
      68.65,
      2,
    );
  });
});
