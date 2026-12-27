import { expect, it } from "vitest";
import {
  DRIVER_STAGES,
  DRIVER_STAGE_TONES,
  DRIVER_STAGE_WORDS,
  driverStops,
  shownStage,
  stageLines,
  workBlockLines,
} from "./driver-stages";

it("calls an approved driver whose login is off Can't take jobs, in a neutral tone", () => {
  expect(DRIVER_STAGE_WORDS.other).toBe("Can't take jobs");
  expect(DRIVER_STAGE_TONES.other).toBeUndefined();
});

it("calls a lapsed approved driver Needs renewal (D221)", () => {
  expect(DRIVER_STAGE_WORDS.needs_renewal).toBe("Needs renewal");
  expect(DRIVER_STAGE_TONES.needs_renewal).toBeUndefined();
});

const driver = {
  stage: "available",
  onboarding_status: "active",
  login_status: "active",
  work_blocks: [],
} as Parameters<typeof shownStage>[0];

it("shows the stronger state of someone stopped while their application is open", () => {
  const applied = { ...driver, stage: "applied" as const };
  expect(shownStage(applied)).toBe("applied");
  expect(stageLines(applied)).toEqual([]);
  expect(shownStage({ ...applied, onboarding_status: "suspended" })).toBe("suspended");
  expect(shownStage({ ...applied, onboarding_status: "rejected" })).toBe("not_approved");
  expect(stageLines({ ...applied, onboarding_status: "suspended" })).toEqual([
    "Application still open",
  ]);
});

it("says why an approved driver can't work: the login first, else each reason", () => {
  expect(stageLines(driver)).toEqual([]);
  expect(stageLines({ ...driver, stage: "other", login_status: "suspended" })).toEqual([
    "Login turned off",
  ]);
  expect(stageLines({ ...driver, stage: "other", work_blocks: ["fleet_not_active"] })).toEqual([
    "Fleet not active",
  ]);
  expect(
    stageLines({
      ...driver,
      stage: "needs_renewal",
      work_blocks: ["licence_expired", "car_in_review"],
    }),
  ).toEqual(["Licence expired", "Car waiting for review"]);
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
])("puts a %s driver (bank checked %s) before %s, marked Not yet", (stage, bank, current) => {
  const stops = driverStops(stage, bank);
  expect(stops.find((stop) => stop.state === "current")).toMatchObject({
    name: current,
    note: "Not yet",
  });
  expect(stops.filter((stop) => stop.note)).toHaveLength(1);
});

it("dates the Applied stop when given", () => {
  expect(driverStops("applied", false, "Mon 2 Nov")[0]).toMatchObject({ note: "Mon 2 Nov" });
});

it("keeps a driver who has sent no details at Applied", () => {
  const stops = driverStops("applied", false, undefined, false);
  const at = stops.find((stop) => stop.state === "current");
  expect(at?.name).toBe("Applied");
  expect(at?.note).toBeUndefined();
});

it("has no bank step for a driver whose fleet is paid", () => {
  const stops = driverStops("applied", null);
  expect(stops.map((stop) => stop.name)).not.toContain("Bank check");
  expect(stops.find((stop) => stop.state === "current")?.name).toBe("Approved");
});
