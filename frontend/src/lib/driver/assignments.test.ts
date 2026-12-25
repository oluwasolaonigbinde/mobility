import { expect, it } from "vitest";
import { jobCardState } from "./assignments";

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
