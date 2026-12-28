import { expect, it } from "vitest";
import { jobLook, lastDrove } from "./job-states";

type Job = Parameters<typeof jobLook>[0];
const job = (over: Record<string, unknown> = {}) =>
  ({ status: "active", held_up_by: null, activity_flags: [], campaign: null, ...over }) as Job;
const due = "2026-12-28T13:05:00Z";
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
  [job({ status: "accepted", fitting: { fit_by: due, late: false } }), "To fit", "gold"],
  [job({ status: "accepted", fitting: { fit_by: due, late: true } }), "Late", "red"],
  // A new design on a car that already runs has no fitting time: the job's own state stands.
  [job({ fitting: { fit_by: null, late: false, new_design: true } }), "Running", "quiet"],
  [job({ status: "finished" }), "Ended", undefined],
  [job({ status: "made_up" }), "Unknown", undefined],
])("gives a job one state, led by what keeps it from running (%#)", (value, label, tone) => {
  expect(jobLook(value)).toEqual(tone ? { label, tone } : { label });
});

it("takes the campaign's status from the page when the job doesn't carry it", () => {
  expect(jobLook(job(), "paused").label).toBe("Campaign paused");
});

it("says when an idle car last drove, or that it never has", () => {
  const now = new Date("2026-12-27T12:00:00Z");
  const flag = { flag_type: "inactivity", status: "open" };
  const idle = (last_verified_activity_at: string | null) =>
    job({ activity_flags: [{ ...flag, last_verified_activity_at }] });
  expect(lastDrove(idle("2026-11-18T09:00:00Z"), now)).toBe("Last drove 39 days ago");
  expect(lastDrove(idle(null), now)).toBe("Not driven since the job started");
});
