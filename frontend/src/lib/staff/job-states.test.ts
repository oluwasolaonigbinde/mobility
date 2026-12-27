import { expect, it } from "vitest";
import { jobLook } from "./job-states";

type Job = Parameters<typeof jobLook>[0];
const job = (over: Record<string, unknown> = {}) =>
  ({ status: "active", held_up_by: null, activity_flags: [], campaign: null, ...over }) as Job;
const quiet = { activity_flags: [{ flag_type: "inactivity", status: "open" }] };

it.each([
  [job(), "Running", "quiet"],
  [job(quiet), "Not driving 7+ days", "red"],
  [job({ ...quiet, held_up_by: "payment" }), "New trips stopped", "red"],
  [
    job({ ...quiet, held_up_by: "paused", campaign: { status: "paused" } }),
    "Campaign paused",
    "gold",
  ],
  [job({ status: "offered" }), "Offer sent", "gold"],
  [job({ status: "accepted", held_up_by: "payment" }), "Accepted", "gold"],
  [job({ status: "finished" }), "Ended", undefined],
  [job({ status: "made_up" }), "Unknown", undefined],
])("gives a job one state, led by what keeps it from running (%#)", (value, label, tone) => {
  expect(jobLook(value)).toEqual(tone ? { label, tone } : { label });
});

it("takes the campaign's status from the page when the job doesn't carry it", () => {
  expect(jobLook(job(), "paused").label).toBe("Campaign paused");
});
