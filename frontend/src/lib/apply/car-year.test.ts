import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acceptedCarYear, CAR_YEAR_MESSAGE } from "./car-year";

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-24T12:00:00Z") }));
afterEach(() => vi.useRealTimers());

it.each([
  ["2010", 2010],
  [" 2019 ", 2019],
  ["2027", 2027],
])("accepts %s", (typed, year) => {
  expect(acceptedCarYear(typed)).toBe(year);
});

it.each(["", "   ", "2009", "1980", "2028", "10", "02015", "2015.5", "2e3", "twenty"])(
  "refuses %j",
  (typed) => {
    expect(acceptedCarYear(typed)).toBeNull();
  },
);

it("says which cars are accepted", () => {
  expect(CAR_YEAR_MESSAGE).toBe("Cardvert accepts cars from 2010 or newer.");
});
