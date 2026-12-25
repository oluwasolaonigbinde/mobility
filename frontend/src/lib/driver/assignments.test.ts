import { expect, it } from "vitest";
import { designChoices, installationPhotoTask, jobCardState, jobDesigns } from "./assignments";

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
