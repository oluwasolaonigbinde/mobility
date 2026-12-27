import { expect, it } from "vitest";
import { carLook, carWords } from "./car-states";

const now = new Date("2026-12-27T12:00:00Z");
const past = "2026-12-01T00:00:00Z";
const later = "2027-03-27T00:00:00Z";
const car = (over: object) => ({
  status: "active" as const,
  approval_valid_until: later,
  work_block: null,
  ...over,
});

it.each([
  [car({}), undefined, "Active", "quiet"],
  [car({ approval_valid_until: past }), undefined, "Approval expired", "red"],
  // The expiry check moved it back to pending: still an ended approval, until new papers arrive.
  [car({ status: "pending", approval_valid_until: past }), false, "Approval expired", "red"],
  [car({ status: "pending", approval_valid_until: past }), true, "In review", "gold"],
  // Its papers were out of date before it was ever approved: no approval ended, and Cars >
  // Approval expired, which goes by the end date, doesn't list it.
  [
    car({
      status: "pending",
      approval_valid_until: null,
      work_block: "car_approval_expired" as const,
    }),
    false,
    "Waiting for documents",
    undefined,
  ],
  [
    car({ status: "pending", approval_valid_until: null }),
    false,
    "Waiting for documents",
    undefined,
  ],
  [car({ status: "pending", approval_valid_until: null }), undefined, "In review", "gold"],
  // A stopped car says so, not that its approval ended.
  [car({ status: "suspended", approval_valid_until: past }), undefined, "Suspended", "red"],
  [car({ status: "inactive" }), undefined, "Retired", undefined],
])("gives a car one state (%o, in review %s): %s", (value, inReview, label, tone) => {
  expect(carLook(value as Parameters<typeof carLook>[0], inReview, now)).toEqual({
    label,
    ...(tone ? { tone } : {}),
  });
});

it("words a car once, leaving out what isn't known", () => {
  expect(carWords({ make: "Toyota", model: "Corolla", year: 2019, color: "Black" })).toBe(
    "Toyota Corolla 2019, black",
  );
  expect(carWords({ make: "Kia", model: null, year: null, color: null })).toBe("Kia");
  expect(carWords({ make: null, model: null, year: null, color: "Black" })).toBe("Black");
  expect(carWords({})).toBeUndefined();
});
