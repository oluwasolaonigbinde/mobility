import { expect, it } from "vitest";
import { earlyEndLines } from "./job-end";

type Job = Parameters<typeof earlyEndLines>[0];
const job = (over: Partial<Job> = {}) =>
  ({
    status: "active",
    ends_at: "2027-01-31T17:00:00Z",
    early_end: null,
    campaign: { end_at: "2027-02-28T17:00:00Z" },
    ...over,
  }) as Job;

it("says nothing for a job that runs to its campaign's end, or an offer", () => {
  expect(earlyEndLines(job({ ends_at: "2027-02-28T17:00:00Z" }))).toEqual([]);
  expect(earlyEndLines(job({ status: "offered" }))).toEqual([]);
  expect(earlyEndLines(job({ status: "cancelled" }))).toEqual([]);
});

it.each([
  ["stopped", "Stopped by driver"],
  ["booked_elsewhere", "Not carried on: booked elsewhere"],
  ["different_weekly_pay", "Not carried on: different weekly pay"],
  ["not_enough_driver_pay", "Not carried on: not enough driver pay"],
] as const)("gives the end and why: %s", (reason, words) => {
  expect(earlyEndLines(job({ early_end: reason }))).toEqual(["Ends Sun 31 Jan", words]);
});

it("gives the end alone when nothing keeps the job from going on", () => {
  expect(earlyEndLines(job({ status: "finished" }))).toEqual(["Ended Sun 31 Jan"]);
});
