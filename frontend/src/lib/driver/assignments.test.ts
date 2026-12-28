import { expect, it } from "vitest";
import {
  answerBy,
  canAcceptOffer,
  canLeaveJob,
  designChoices,
  groupAssignments,
  jobCardState,
  jobDatesLine,
  jobDesigns,
  jobExtension,
  jobPay,
  jobsNote,
  pastJob,
} from "./assignments";
import { START_TRIP, VIEW_LIVE_TRIP } from "./campaign-journey";

type Input = Parameters<typeof jobCardState>[0];

const TAKE = "Take one photo of each side of the car and a close-up of the advert.";
const REFUSED = "Your photos weren't approved. Take new ones.";

const card = (status: string, evidence?: string, over: Partial<Input> = {}) =>
  jobCardState({
    a: { id: "job", status } as Input["a"],
    evidence: evidence ? ({ status: evidence } as Input["evidence"]) : undefined,
    now: 0,
    ...over,
  });

it.each([
  ["offered", undefined, null, null],
  ["completed", undefined, null, null],
  ["accepted", undefined, null, TAKE],
  ["accepted", "pending_review", "Terrax Media is checking your photos.", null],
  ["accepted", "rejected", null, REFUSED],
  [
    "accepted",
    "approved",
    "Your photos are approved. Terrax Media will confirm when to start.",
    null,
  ],
  ["active", "expired", null, `New photos are due. ${TAKE}`],
])("tells the driver what comes next on a job: %s, photos %s", (status, evidence, says, photos) => {
  expect(card(status, evidence)).toEqual({
    sentence: says,
    photos: photos ? { line: photos, afterFitting: false } : null,
    drive: null,
  });
});

it("gives the reason photos were refused, once and as a sentence", () => {
  const line = (rejection_reason: string) =>
    card("accepted", undefined, {
      evidence: { status: "rejected", rejection_reason } as Input["evidence"],
    }).photos?.line;
  expect(line("The plate can't be read")).toBe(
    "Your photos weren't approved: The plate can't be read.",
  );
  expect(line("Too dark. ")).toBe("Your photos weren't approved: Too dark.");
});

const fitting = (state: string, fit_by: string | null = null, evidence?: string) =>
  card("accepted", evidence, {
    a: { id: "job", status: "accepted", fitting: { state, fit_by } } as Input["a"],
  });

it("says when the wrap will be fitted, and asks for the photos after it", () => {
  expect(fitting("waiting", "2026-12-28T13:05:00Z")).toEqual({
    sentence: "Your wrap will be fitted by Mon 28 Dec, 14:05. We’ll contact you to arrange it.",
    photos: { line: TAKE, afterFitting: true },
    drive: null,
  });
  expect(fitting("late").sentence).toBe("Your fitting is late. We’ll contact you.");
});

it("gives no time and no reason about the advertiser while the campaign isn't ready", () => {
  expect(fitting("not_ready").sentence).toBe("We’ll fit your wrap once the campaign is ready.");
});

it("keeps the photo decision first when photos were not approved", () => {
  expect(fitting("waiting", "2026-12-28T13:05:00Z", "rejected")).toMatchObject({
    sentence: null,
    photos: { line: REFUSED, afterFitting: false },
  });
});

it("leads to Track once the running job may be driven, with nothing left to say", () => {
  expect(card("active", "approved", { activeId: "job", photoStatus: "ready" })).toEqual({
    sentence: null,
    photos: null,
    drive: START_TRIP,
  });
});

it("leads to the trip that is running, also while no new one could start", () => {
  const onTrip = { activeId: "job", onTrip: true };
  for (const photoStatus of ["ready", "installation_required"])
    expect(card("active", "approved", { ...onTrip, photoStatus }).drive).toEqual(VIEW_LIVE_TRIP);
  expect(
    card("active", "approved", { ...onTrip, photoStatus: "ready", tripsPaused: true }).drive,
  ).toEqual(VIEW_LIVE_TRIP);
  expect(card("accepted", "approved", onTrip).drive).toBeNull();
});

it("says a trip can't start before new photos are approved", () => {
  const due = { activeId: "job", photoStatus: "installation_required" };
  const blocked = "You can't start a trip until Terrax Media approves new photos.";
  expect(card("active", "approved", due)).toEqual({
    sentence: null,
    photos: { line: `${blocked} ${TAKE}`, afterFitting: false },
    drive: null,
  });
  expect(card("active", "rejected", due).photos?.line).toBe(`${REFUSED} ${blocked}`);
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
      "This campaign now runs to 28 February, 18:00, so your job does too, at the same weekly pay.",
    stop: {
      button: "Stop on 31 January, 18:00 instead",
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
  expect(view?.stop).toMatchObject({
    button: "Stop now instead",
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
    /^Your job now runs to 28 February, 18:00, at the same weekly pay\.$/,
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

const past = {
  status: "finished",
  ends_at: "2027-01-05T13:05:00Z",
  activated_at: "2026-12-01T08:00:00Z",
  vehicle: { plate_number: "ABC-123DE" },
  stopped: true,
} as unknown as Parameters<typeof pastJob>[0];

it("gives a past job's end on its row and the rest when it is opened", () => {
  expect(pastJob(past)).toEqual({
    ended: true,
    row: "Finished 5 Jan 2027, 14:05",
    facts: ["Started 1 Dec 2026", "Car ABC-123DE", "You chose to stop"],
  });
  expect(pastJob({ ...past, stopped: false }).facts).not.toContain("You chose to stop");
});

it("gives a past job's end with its time, unless it is the end of the day", () => {
  const ended = (ends_at: string) => pastJob({ ...past, ends_at }).row;
  expect(ended("2027-01-10T23:00:00Z")).toBe("Finished 11 Jan 2027, 00:00");
  expect(ended("2027-01-10T22:59:59Z")).toBe("Finished 10 Jan 2027");
});

it("lists past jobs with the newest end first", () => {
  const older = { ...past, id: "older", ends_at: "2026-11-05T13:05:00Z" };
  const newer = { ...past, id: "newer" };
  expect(groupAssignments([older, newer]).past.map((a) => a.id)).toEqual(["newer", "older"]);
});

it("gives the weekly pay and its rule, with the pay day only before the job starts", () => {
  const terms = {
    currency: "NGN",
    payout: { formula_version: "payout_v5", weekly_amount_naira: "61500.00" },
  };
  const pay = (status: string, offer_terms: unknown = terms) =>
    jobPay({ status, offer_terms } as Parameters<typeof jobPay>[0]);
  const rule = expect.stringMatching(/40 hours/);
  expect(pay("active")).toEqual({ amount: "₦61,500.00 a week", rule });
  expect(pay("active").rule).not.toMatch(/Paid every week/);
  expect(pay("offered").rule).toMatch(/40 hours.*Paid every week/);
  expect(pay("finished")).toEqual({ amount: "₦61,500.00 a week", rule: null });
  expect(pay("offered", null)).toEqual({ amount: "Pay terms unavailable", rule: null });
});

it("only lets an offer with its full terms be accepted, and says until when", () => {
  const offer = {
    status: "offered",
    offer_terms: {},
    offer_terms_sha256: "x",
    expires_at: "2026-12-28T13:05:00Z",
  } as unknown as Parameters<typeof canAcceptOffer>[0] & Parameters<typeof answerBy>[0];
  expect(canAcceptOffer(offer)).toBe(true);
  expect(canAcceptOffer({ ...offer, offer_terms_sha256: null })).toBe(false);
  expect(answerBy(offer)).toBe("Answer by Mon 28 Dec, 14:05.");
  expect(answerBy({ ...offer, status: "accepted" })).toBeNull();
});

it("tells a driver without jobs why none can come, and only the fleet's part beside jobs", () => {
  const licence = ["licence_expired"] as unknown as Parameters<typeof jobsNote>[0]["work_blocks"];
  expect(jobsNote({ onboarding_status: "active", work_blocks: [] }, false)).toBeNull();
  expect(jobsNote({ onboarding_status: "suspended", work_blocks: [] }, false)).toEqual({
    text: "Your account is suspended, so you can't take jobs.",
    link: null,
  });
  expect(jobsNote({ onboarding_status: "active", work_blocks: licence }, false)).toMatchObject({
    link: "See your documents",
  });
  const bank: typeof licence = ["bank_details_missing"];
  expect(jobsNote({ onboarding_status: "active", work_blocks: bank }, false)).toMatchObject({
    link: "Add bank details",
  });
  expect(jobsNote({ onboarding_status: "active", work_blocks: licence }, true)).toBeNull();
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
const COMING = "Your car is getting a new design. We’ll contact you to arrange the fitting.";

it.each([
  [
    "accepted",
    "approved",
    `Your photos are approved. Terrax Media will confirm when to start. ${COMING}`,
  ],
  ["active", "expired", COMING],
  ["active", "pending_review", "Terrax Media is checking your photos."],
  ["active", "rejected", null],
  ["offered", undefined, null],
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
  expect(card("accepted", undefined, { a })).toMatchObject({
    sentence,
    photos: { afterFitting: true },
  });
});

it("keeps the car driving with the old design until the new one is fitted", () => {
  const a = { id: "job", status: "active", car_design: OLD, new_design: NEW } as Input["a"];
  expect(card("active", "approved", { a, activeId: "job", photoStatus: "ready" })).toEqual({
    sentence: COMING,
    photos: { line: TAKE, afterFitting: true },
    drive: START_TRIP,
  });
});

it("lets a car drive on its earlier photos while newer ones are checked or refused", () => {
  const a = { id: "job", status: "active", car_design: OLD, new_design: NEW } as Input["a"];
  const over = { a, activeId: "job", photoStatus: "ready" };
  expect(card("active", "pending_review", over)).toEqual({
    sentence: "Terrax Media is checking your photos. You can still drive and earn.",
    photos: null,
    drive: START_TRIP,
  });
  expect(card("active", "rejected", over)).toEqual({
    sentence: null,
    photos: { line: `${REFUSED} You can still drive and earn.`, afterFitting: false },
    drive: START_TRIP,
  });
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
])("asks for photos when %s and a new design is %s: %s", (evidence, coming, asks) => {
  const a = { id: "job", status: "active", car_design: OLD, new_design: coming ? NEW : null };
  expect(Boolean(card("active", evidence, { a: a as Input["a"] }).photos)).toBe(asks);
});

it("never offers a trip while new trips are paused, and gives no reason", () => {
  const paused = { activeId: "job", photoStatus: "ready", tripsPaused: true };
  expect(card("active", "approved", paused)).toEqual({
    sentence: "New trips are paused for now. This page will show when you can drive again.",
    photos: null,
    drive: null,
  });
  const checking = card("active", "pending_review", paused);
  expect(checking.drive).toBeNull();
  expect(checking.sentence).toMatch(
    /New trips are paused for now\. This page will show when you can drive again\.$/,
  );
  expect(checking.sentence).not.toMatch(/drive and earn/);
});
