import { expect, it } from "vitest";
import {
  DRIVER_STAGES,
  DRIVER_STAGE_TONES,
  DRIVER_STAGE_WORDS,
  driverStops,
} from "./driver-stages";

it("calls an approved driver who can't work now Can't take jobs, in a neutral tone", () => {
  expect(DRIVER_STAGE_WORDS.other).toBe("Can't take jobs");
  expect(DRIVER_STAGE_TONES.other).toBeUndefined();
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
