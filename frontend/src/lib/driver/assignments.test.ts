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

it("sends the driver to Home once the running job may be driven", () => {
  expect(card("active", "approved", { activeId: "job", photoStatus: "ready" })).toEqual({
    sentence: "You’re ready to drive. Start your trip on the Home tab.",
    readyToDrive: true,
  });
});
