import { expect, it } from "vitest";
import {
  DRIVER_STAGES,
  DRIVER_STAGE_TONES,
  DRIVER_STAGE_WORDS,
  driverStops,
  workBlockLines,
} from "./driver-stages";

it("calls an approved driver whose login is off Can't take jobs, in a neutral tone", () => {
  expect(DRIVER_STAGE_WORDS.other).toBe("Can't take jobs");
  expect(DRIVER_STAGE_TONES.other).toBeUndefined();
});

it("calls a lapsed approved driver Needs renewal and counts them as approved (D221)", () => {
  expect(DRIVER_STAGE_WORDS.needs_renewal).toBe("Needs renewal");
  expect(DRIVER_STAGE_TONES.needs_renewal).toBeUndefined();
  const stops = driverStops("needs_renewal", true);
  expect(stops.map((stop) => stop.state)).toEqual(["done", "done", "done", "current", "later"]);
});

it("words a driver's reasons once", () => {
  expect(workBlockLines(["licence_expired", "car_in_review"])).toEqual([
    "Licence expired",
    "Car waiting for review",
  ]);
  expect(workBlockLines([])).toEqual([]);
  expect(workBlockLines(["documents_not_approved"])).toEqual(["Checks incomplete"]);
});

it("names the stages the client approved", () => {
  expect(DRIVER_STAGES).toEqual(["Applied", "Bank check", "Approved", "Available", "On a job"]);
});

it.each([
  ["applied", false, "Bank check"],
  ["applied", true, "Approved"],
  ["approved", true, "Available"],
  ["available", true, "On a job"],
])("puts a %s driver (bank checked %s) at %s", (stage, bank, current) => {
  const stops = driverStops(stage, bank);
  expect(stops.find((stop) => stop.state === "current")?.name).toBe(current);
});

it("dates the Applied stop when given", () => {
  expect(driverStops("applied", false, "Mon 2 Nov")[0]).toMatchObject({ note: "Mon 2 Nov" });
});

it("keeps a driver who has sent no details at Applied", () => {
  const stops = driverStops("applied", false, undefined, false);
  expect(stops.find((stop) => stop.state === "current")?.name).toBe("Applied");
});

it("has no bank step for a driver whose fleet is paid", () => {
  const stops = driverStops("applied", null);
  expect(stops.map((stop) => stop.name)).not.toContain("Bank check");
  expect(stops.find((stop) => stop.state === "current")?.name).toBe("Approved");
});
