import { expect, it } from "vitest";
import { canLeaveJob, jobCardState, jobDatesLine, jobExtension } from "./assignments";

type Input = Parameters<typeof jobCardState>[0];

const card = (status: string, evidence?: string, over: Partial<Input> = {}) =>
  jobCardState({
    a: { id: "job", status } as Input["a"],
    policy: { required_views: ["front", "back"] } as unknown as Input["policy"],
    evidence: evidence ? ({ status: evidence } as Input["evidence"]) : undefined,
    now: 0,
    ...over,
  });

it.each([
  ["offered", undefined, "A new job for you. Take a look and decide."],
  ["accepted", undefined, "Next, send 2 photos of the advert on your car."],
  ["accepted", "pending_review", "Terrax Media is checking your photos."],
  [
    "accepted",
    "rejected",
    "Your photos weren’t approved. Send clear new photos of the advert on your car.",
  ],
  ["accepted", "approved", "Your photos are approved. Terrax Media will confirm when to start."],
  ["completed", undefined, "Open Home to check your next step."],
])("tells the driver what comes next on a job: %s, photos %s", (status, evidence, sentence) => {
  expect(card(status, evidence)).toEqual({ sentence, readyToDrive: false });
});

const fitting = (state: string, fit_by: string | null = null, evidence?: string) =>
  card("accepted", evidence, {
    a: { id: "job", status: "accepted", fitting: { state, fit_by } } as Input["a"],
  }).sentence;

it("says when the wrap will be fitted, then asks for the photos", () => {
  expect(fitting("waiting", "2026-12-28T13:05:00Z")).toBe(
    "Your wrap will be fitted by Mon 28 Dec, 14:05. We’ll contact you to arrange it. After the fitting, send 2 photos of the advert on your car.",
  );
  expect(fitting("late")).toBe(
    "Your fitting is late. We’ll contact you. After the fitting, send 2 photos of the advert on your car.",
  );
});

it("gives no time and no reason about the advertiser while the campaign isn't ready", () => {
  expect(fitting("not_ready")).toBe(
    "We’ll fit your wrap once the campaign is ready. After the fitting, send 2 photos of the advert on your car.",
  );
});

it("keeps the photo decision first when photos were not approved", () => {
  expect(fitting("waiting", "2026-12-28T13:05:00Z", "rejected")).toBe(
    "Your photos weren’t approved. Send clear new photos of the advert on your car.",
  );
});

it("sends the driver to Home once the running job may be driven", () => {
  expect(card("active", "approved", { activeId: "job", photoStatus: "ready" })).toEqual({
    sentence: "You’re ready to drive. Start your trip on the Home tab.",
    readyToDrive: true,
  });
});

const running = {
  id: "job",
  status: "active",
  campaign: { end_at: "2027-02-28T17:00:00Z" },
  ends_at: "2027-02-28T17:00:00Z",
  stopped: false,
  stop_option: null,
} as unknown as Parameters<typeof jobExtension>[0];
const option = { stops_at: "2027-01-31T17:00:00Z", until: "2027-01-15T08:00:00Z" };

it("says nothing about a job that was never carried on, or one that is over", () => {
  expect(jobExtension(running)).toBeNull();
  expect(jobExtension({ ...running, stop_option: option, status: "finished" })).toBeNull();
  expect(jobExtension({ ...running, stop_option: option, status: "offered" })).toBeNull();
});

it("gives the new end, and the day the driver can still stop on, in Nigeria time", () => {
  expect(jobExtension({ ...running, stop_option: option })).toEqual({
    jobId: "job",
    message:
      "This campaign now runs to 28 February, so your job does too, at the same weekly pay. You can stop on 31 January instead.",
    stop: {
      label: "Stop on 31 January",
      until: "You can choose this until Fri 15 Jan, 09:00.",
      confirm: "Your job will end on 31 January. You can't undo this.",
      stopsAt: option.stops_at,
    },
  });
});

it("offers Stop now once the agreed date has passed", () => {
  const view = jobExtension({ ...running, stop_option: { ...option, stops_at: null } });
  expect(view?.message).toContain("You can stop now instead.");
  expect(view?.stop).toMatchObject({
    label: "Stop now",
    confirm: "Your job will end now. You can't undo this.",
    stopsAt: null,
  });
});

it("doesn't claim the campaign's end for a job a later extension left behind", () => {
  const view = jobExtension({
    ...running,
    campaign: { end_at: "2027-03-31T17:00:00Z" } as typeof running.campaign,
    stop_option: option,
  });
  expect(view?.message).toMatch(/^Your job now runs to 28 February, at the same weekly pay\./);
});

it("tells a driver who stopped when the job ends, with no second choice", () => {
  expect(jobExtension({ ...running, stopped: true, ends_at: "2027-01-31T17:00:00Z" })).toEqual({
    jobId: "job",
    message:
      "You chose to stop, so your job ends on 31 January. Changed your mind? Contact Terrax Media before then.",
    stop: null,
  });
});

it("offers leaving at once only on a running job with no agreed way to stop", () => {
  expect(canLeaveJob(running)).toBe(true);
  expect(canLeaveJob({ ...running, stop_option: option })).toBe(false);
  expect(canLeaveJob({ ...running, stopped: true })).toBe(false);
  expect(canLeaveJob({ ...running, status: "accepted" })).toBe(false);
});

it("shows a job's own dates, not the ones it was first offered with", () => {
  const terms = {
    campaign_window_start_at: "2027-01-04T08:00:00Z",
    campaign_window_end_at: "2027-01-31T17:00:00Z",
  };
  const job = { offer_terms: terms, ends_at: null } as unknown as Parameters<
    typeof jobDatesLine
  >[0];
  expect(jobDatesLine(job)).toContain("31 Jan");
  expect(jobDatesLine({ ...job, ends_at: "2027-02-28T17:00:00Z" })).toContain("28 Feb");
});
