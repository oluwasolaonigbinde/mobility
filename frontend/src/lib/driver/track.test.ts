import { expect, it } from "vitest";
import type { LoadedDriverCampaignJourney } from "./campaign-journey-loader";
import { presentTrackStart, TRACK_HREF } from "./track";

const job = { id: "job", campaignName: "Abuja launch", plateNumber: "ABC-123DE" };
const step = (over: object) => ({ id: "offer", title: "", detail: "", state: "pending", ...over });
const work = (steps: object[], over: object = {}) =>
  ({
    journey: {
      steps,
      canStart: steps.every((one) => (one as { state: string }).state === "complete"),
      hasCurrentTrip: false,
      status: "ready",
    },
    activationAssignment: job,
    trackerAssignment: job,
    currentTrip: null,
    photoStatus: "ready",
    ...over,
  }) as unknown as LoadedDriverCampaignJourney;

it("starts on the running job, also for the time after a trip that is still on", () => {
  const ready = [step({ state: "complete" })];
  expect(presentTrackStart(work(ready))).toEqual({ assignment: job, wait: null });
  expect(
    presentTrackStart(work(ready, { trackerAssignment: null, currentTrip: { id: "trip" } })),
  ).toEqual({ assignment: job, wait: null });
});

it("says why no trip can start, and tries again on Track itself", () => {
  const { assignment, wait } = presentTrackStart(
    work(
      [
        step({
          state: "degraded",
          title: "We couldn't check your jobs",
          detail: "You can't start a trip until we can.",
          action: { label: "Try again", href: "/driver" },
        }),
      ],
      { activationAssignment: null, trackerAssignment: null },
    ),
  );
  expect(assignment).toBeNull();
  expect(wait).toEqual({
    heading: "We couldn't check your jobs",
    text: ["You can't start a trip until we can."],
    action: { label: "Try again", href: TRACK_HREF },
  });
});

it("leaves two live jobs to the page's own message", () => {
  expect(presentTrackStart(work([], { currentJobError: "Two jobs are live" }))).toEqual({
    assignment: null,
    wait: null,
  });
});
