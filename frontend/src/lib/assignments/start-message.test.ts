import { expect, it } from "vitest";
import { fittingLine, jobBlocker } from "./start-message";

it("words why a job waiting to start has not started, falling back to the server", () => {
  expect(jobBlocker({ ready: true })).toBe("Ready to start");
  expect(jobBlocker({ blocker_code: "DRIVER_LOGIN_NOT_ACTIVE" })).toBe("Driver's login not active");
  expect(jobBlocker({ blocker_code: "ASSIGNMENT_FUNDING_REQUIRED" })).toBe(
    "Driver pay limit too low. Finance raises it on the Money tab",
  );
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

it("names a new design to fit, with a time only for the car's first wrap", () => {
  const fitting = { fit_by: null, late: false, block: null, new_design: true };
  expect(fittingLine(fitting)).toBe("Fit the new design");
  expect(fittingLine({ ...fitting, block: "photos_rejected" })).toBe(
    "Fit the new design · Photos not approved, waiting for new ones",
  );
  const first = { ...fitting, fit_by: "2026-12-28T13:05:00Z" };
  expect(fittingLine(first)).toBe("Fit the new design by Mon 28 Dec, 14:05");
  expect(fittingLine({ ...first, new_design: false })).toBe("Fit by Mon 28 Dec, 14:05");
});
