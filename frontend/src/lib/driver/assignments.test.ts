import { expect, it } from "vitest";
import {
  canLeaveJob,
  designChoices,
  installationPhotoTask,
  jobCardState,
  jobDatesLine,
  jobDesigns,
  jobExtension,
  pastJobDates,
} from "./assignments";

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
      "This campaign now runs to 28 February, 18:00, so your job does too, at the same weekly pay. You can stop on 31 January, 18:00 instead.",
    stop: {
      label: "Stop on 31 January, 18:00",
      until: "You can choose this until Fri 15 Jan, 09:00.",
      confirm:
        "Your job will end on 31 January, 18:00. You earn nothing from it after that. You can't undo this yourself: Terrax Media can only send you a new offer, before the job ends.",
      stopsAt: option.stops_at,
    },
  });
});

it("offers Stop now once the agreed date has passed", () => {
  const view = jobExtension({ ...running, stop_option: { ...option, stops_at: null } });
  expect(view?.message).toContain("You can stop now instead.");
  expect(view?.stop).toMatchObject({
    label: "Stop now",
    confirm:
      "Your job will end now. You earn nothing from it after that. You can't undo this, and Terrax Media can't offer you this campaign again.",
    stopsAt: null,
  });
});

it("doesn't claim the campaign's end for a job a later extension left behind", () => {
  const view = jobExtension({
    ...running,
    campaign: { end_at: "2027-03-31T17:00:00Z" } as typeof running.campaign,
    stop_option: option,
  });
  expect(view?.message).toMatch(
    /^Your job now runs to 28 February, 18:00, at the same weekly pay\./,
  );
});

it("tells a driver who stopped when the job ends, with no second choice", () => {
  expect(jobExtension({ ...running, stopped: true, ends_at: "2027-01-31T17:00:00Z" })).toEqual({
    jobId: "job",
    message:
      "You chose to stop, so your job ends on 31 January, 18:00. Changed your mind? Contact Terrax Media before then: they can only send you a new offer.",
    stop: null,
  });
});

it("gives midnight as a time, so the day before is the last one, and the end of a day alone", () => {
  const midnight = { ...option, stops_at: "2027-01-10T23:00:00Z" };
  expect(jobExtension({ ...running, stop_option: midnight })?.stop?.label).toBe(
    "Stop on 11 January, 00:00",
  );
  const lastMinute = { ...option, stops_at: "2027-01-10T22:59:59Z" };
  expect(jobExtension({ ...running, stop_option: lastMinute })?.stop?.label).toBe(
    "Stop on 10 January",
  );
});

it("says in the list of past jobs that the driver chose to stop", () => {
  const past = {
    status: "finished",
    ends_at: "2027-01-05T13:05:00Z",
    activated_at: "2026-12-01T08:00:00Z",
    stopped: true,
  } as unknown as Parameters<typeof pastJobDates>[0];
  expect(pastJobDates(past).summary).toBe("Finished 5 Jan 2027, 14:05 · You chose to stop");
  expect(pastJobDates({ ...past, stopped: false }).summary).toBe("Finished 5 Jan 2027, 14:05");
});

it("gives a past job's end with its time, unless it is the end of the day", () => {
  const ended = (ends_at: string) =>
    pastJobDates({ status: "finished", ends_at } as Parameters<typeof pastJobDates>[0]).summary;
  expect(ended("2027-01-10T23:00:00Z")).toBe("Finished 11 Jan 2027, 00:00");
  expect(ended("2027-01-10T22:59:59Z")).toBe("Finished 10 Jan 2027");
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
  expect(jobDatesLine(job)).toContain("31 Jan 2027, 18:00");
  expect(jobDatesLine({ ...job, ends_at: "2027-02-28T17:00:00Z" })).toContain("28 Feb");
});

const OLD = { id: "old", creative_type: "image" as const };
const NEW = { id: "new", creative_type: "pdf" as const };
const fit =
  "Your car is getting a new design. We’ll contact you to arrange the fitting. After the fitting, send 2 photos of";

it.each([
  [
    "accepted",
    "approved",
    `Your photos are approved. Terrax Media will confirm when to start. ${fit} the new design.`,
  ],
  ["active", "expired", `Next, send 2 photos of the advert on your car. ${fit} the new design.`],
  ["active", "pending_review", "Terrax Media is checking your photos."],
  [
    "active",
    "rejected",
    "Your photos weren’t approved. Send clear new photos of the advert on your car.",
  ],
  ["offered", undefined, "A new job for you. Take a look and decide."],
])("says a new design is coming on a job: %s, photos %s", (status, evidence, sentence) => {
  const a = { id: "job", status, car_design: OLD, new_design: NEW } as Input["a"];
  expect(card(status, evidence, { a }).sentence).toBe(sentence);
});

it.each([
  [
    { state: "waiting", fit_by: "2026-12-28T13:05:00Z" },
    "The new design will be fitted by Mon 28 Dec, 14:05. We’ll contact you to arrange it.",
  ],
  [
    { state: "late", fit_by: null },
    "Your fitting is late. We’ll contact you to fit the new design.",
  ],
  [{ state: "not_ready", fit_by: null }, "We’ll fit the new design once the campaign is ready."],
])("says the new design goes on a car without a wrap: %o", (fitting, sentence) => {
  const a = {
    id: "job",
    status: "accepted",
    fitting,
    car_design: OLD,
    new_design: NEW,
  } as Input["a"];
  expect(card("accepted", undefined, { a }).sentence).toBe(
    `${sentence} After the fitting, send 2 photos of the advert on your car.`,
  );
});

it("keeps the car driving with the old design until the new one is fitted", () => {
  const a = { id: "job", status: "active", car_design: OLD, new_design: NEW } as Input["a"];
  expect(card("active", "approved", { a, activeId: "job", photoStatus: "ready" })).toEqual({
    sentence: `You’re ready to drive. Start your trip on the Home tab. ${fit} the new design.`,
    readyToDrive: true,
  });
});

it.each([
  ["pending_review", "Terrax Media is checking your photos."],
  ["rejected", "Your photos weren’t approved. Send clear new photos of the advert on your car."],
])("lets a car drive on its earlier photos while newer ones are %s", (status, sentence) => {
  const a = { id: "job", status: "active", car_design: OLD, new_design: NEW } as Input["a"];
  expect(card("active", status, { a, activeId: "job", photoStatus: "ready" })).toEqual({
    sentence: `${sentence} You can still drive and earn. Start your trip on the Home tab.`,
    readyToDrive: true,
  });
  expect(
    card("active", status, { a, activeId: "job", photoStatus: "installation_required" }),
  ).toEqual({ sentence, readyToDrive: false });
});

it("offers a design to choose only while one replaces the other", () => {
  expect(designChoices({ car_design: OLD, new_design: null })).toEqual([]);
  expect(designChoices({ car_design: OLD, new_design: NEW })).toEqual([
    { id: "old", label: "The old design" },
    { id: "new", label: "The new design" },
  ]);
});

it("names both designs only while one replaces the other", () => {
  const a = { status: "active", car_design: OLD, new_design: null } as Input["a"];
  expect(jobDesigns(a)).toEqual([{ title: "The advert on your car", design: OLD }]);
  expect(jobDesigns({ ...a, new_design: NEW })).toEqual([
    { title: "The old design", design: OLD },
    { title: "The new design", design: NEW },
  ]);
  // An open offer, or a job still waiting for its first wrap.
  for (const unwrapped of [
    { status: "offered" },
    { status: "accepted", fitting: { state: "waiting", fit_by: null } },
  ] as Partial<Input["a"]>[])
    expect(jobDesigns({ ...a, new_design: NEW, ...unwrapped })).toEqual([
      { title: "The new design will go on your car", design: NEW },
      { title: "The old design", design: OLD },
    ]);
  expect(jobDesigns(null)).toEqual([{ title: "The advert on your car", design: null }]);
});

it.each([
  ["approved", false, false],
  ["approved", true, true],
  ["pending_review", true, false],
  ["rejected", true, true],
])(
  "asks for photos when %s and a new design is %s: %s",
  (latestEvidenceStatus, newDesign, asks) => {
    const task = installationPhotoTask({
      status: "active",
      latestEvidenceStatus,
      newDesign,
      now: 0,
    });
    expect(task.showUpload).toBe(asks);
    if (asks && latestEvidenceStatus === "approved")
      expect(task.prompt).toBe(
        "When the new design is on your car, take one photo of each side of the car.",
      );
  },
);

it("never says a driver is ready while new trips are paused, and gives no reason", () => {
  const paused = { activeId: "job", photoStatus: "ready", tripsPaused: true };
  expect(card("active", "approved", paused)).toEqual({
    sentence: "New trips are paused for now. This page will show when you can drive again.",
    readyToDrive: false,
  });
  const checking = card("active", "pending_review", paused);
  expect(checking.readyToDrive).toBe(false);
  expect(checking.sentence).toMatch(
    /New trips are paused for now\. This page will show when you can drive again\.$/,
  );
  expect(checking.sentence).not.toMatch(/drive and earn|Home tab/);
});
