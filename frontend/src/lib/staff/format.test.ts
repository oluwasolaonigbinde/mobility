import { describe, expect, it } from "vitest";
import {
  countFigure,
  dayRange,
  lagosDayBounds,
  moneyFigure,
  plural,
  receivedLine,
  shortDay,
  waitingFor,
} from "./format";
import { pinToday } from "@/test/pin-today";

pinToday();

describe("staff formats", () => {
  it("writes a short day in Nigeria time", () => {
    expect(shortDay("2026-11-21T23:30:00Z")).toBe("Sun 22 Nov");
    expect(shortDay(null)).toBeUndefined();
    expect(shortDay("not a date")).toBeUndefined();
  });

  it("says what a review is and the day it came, or only what it is", () => {
    expect(receivedLine("Car renewal", "2026-11-28T09:00:00Z")).toMatch(
      /^Car renewal, received Sat.28.Nov$/,
    );
    expect(receivedLine("Car renewal", undefined)).toBe("Car renewal");
    expect(receivedLine("Car renewal", "not a date")).toBe("Car renewal");
  });

  it("says how long something has waited in plain words", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    expect(waitingFor("2026-12-02T11:30:00Z", now)).toBe("Under an hour");
    expect(waitingFor("2026-12-02T11:00:00Z", now)).toBe("1 hour");
    expect(waitingFor("2026-12-02T07:00:00Z", now)).toBe("5 hours");
    expect(waitingFor("2026-12-01T12:00:00Z", now)).toBe("1 day");
    expect(waitingFor("2026-11-20T12:00:00Z", now)).toBe("12 days");
    expect(waitingFor("2026-12-03T12:00:00Z", now)).toBe("Under an hour");
    expect(waitingFor(undefined, now)).toBeUndefined();
    expect(waitingFor("soon", now)).toBeUndefined();
  });

  it("uses the app's money style, never dropping a trailing zero, and nothing for a bad figure", () => {
    expect(moneyFigure("1250000")).toBe("₦1,250,000.00");
    expect(moneyFigure("1974.20")).toBe("₦1,974.20");
    expect(moneyFigure("12.5", "USD")).toBe("US$12.50");
    expect(moneyFigure(null)).toBeUndefined();
    expect(moneyFigure("1e5")).toBeUndefined();
    expect(moneyFigure("")).toBeUndefined();
  });

  it("accepts only whole, non-negative counts", () => {
    expect(countFigure(0)).toBe(0);
    expect(countFigure(12)).toBe(12);
    expect(countFigure(-1)).toBeUndefined();
    expect(countFigure(1.5)).toBeUndefined();
    expect(countFigure(null)).toBeUndefined();
    expect(plural(1, "car", "cars")).toBe("1 car");
    expect(plural(3, "car", "cars")).toBe("3 cars");
  });

  it("turns a Nigeria day into its UTC bounds", () => {
    expect(lagosDayBounds("2026-12-02")).toEqual({
      start: "2026-12-01T23:00:00.000Z",
      end: "2026-12-02T22:59:59.999Z",
    });
    expect(lagosDayBounds("2026-02-30")).toBeUndefined();
    expect(lagosDayBounds("02/12/2026")).toBeUndefined();
    expect(lagosDayBounds(undefined)).toBeUndefined();
  });
});

it("writes two days with the year once, and only when it isn't this one", () => {
  const now = new Date("2026-12-27T09:00:00Z");
  expect(dayRange("2026-12-01T09:00:00Z", "2026-12-30T09:00:00Z", now)).toBe(
    "Tue 1 Dec – Wed 30 Dec",
  );
  expect(dayRange("2027-01-03T09:00:00Z", "2027-02-10T09:00:00Z", now)).toBe(
    "Sun 3 Jan – Wed 10 Feb 2027",
  );
  expect(dayRange("2026-12-28T09:00:00Z", "2027-02-10T09:00:00Z", now)).toBe(
    "Mon 28 Dec – Wed 10 Feb 2027",
  );
  expect(dayRange("2026-12-28T09:00:00Z", null, now)).toBeUndefined();
});
