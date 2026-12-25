import { expect, it } from "vitest";
import { fittingLine, jobBlocker } from "./start-message";

it("words why a job waiting to start has not started, falling back to the server", () => {
  expect(jobBlocker({ ready: true })).toBe("Ready to start");
  expect(jobBlocker({ blocker_code: "DRIVER_LOGIN_NOT_ACTIVE" })).toBe("Driver's login not active");
  expect(jobBlocker({ blocker_code: "ASSIGNMENT_FUNDING_REQUIRED" })).toBe("Waiting for funding");
  expect(jobBlocker({ blocker_code: "DRIVER_WEEKLY_AMOUNT_CONFLICT" })).toBe(
    "Other job pays differently",
  );
  expect(jobBlocker({ blocker_code: "SOMETHING_NEW", message: " The zone is closed. " })).toBe(
    "The zone is closed.",
  );
  expect(jobBlocker({ blocker_code: "SOMETHING_NEW", message: null })).toBe("Not ready");
  expect(
    jobBlocker({
      blocker_code: "INVALID_ASSIGNMENT_TRANSITION",
      message: "Only accepted or active assignments can be activated",
    }),
  ).toBe("Job no longer accepted");
});

it("says a paused campaign is paused, and keeps not started for one still to start", () => {
  expect(jobBlocker({ blocker_code: "CAMPAIGN_PAUSED" })).toBe("Campaign paused");
  expect(jobBlocker({ blocker_code: "CAMPAIGN_NOT_STARTED" })).toBe("Campaign not started");
});

it("gives a car changing to a new design no time to be fitted by", () => {
  expect(fittingLine({ fit_by: null, block: null } as never)).toBe("New design");
  expect(fittingLine({ fit_by: null, block: "photos_rejected" } as never)).toBe(
    "New design · Photos not approved, waiting for new ones",
  );
});
