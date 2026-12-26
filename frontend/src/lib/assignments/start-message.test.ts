import { expect, it } from "vitest";
import { fittingLine, fittingStatus, jobBlocker } from "./start-message";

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
  expect(fittingLine(fitting, null)).toBe("Fit the new design");
  expect(fittingLine({ ...fitting, block: "photos_rejected" }, null)).toBe(
    "Fit the new design · Photos not approved, waiting for new ones",
  );
  const first = { ...fitting, fit_by: "2026-12-28T13:05:00Z" };
  expect(fittingLine(first, null)).toBe("Fit the new design by Mon 28 Dec, 14:05");
  expect(fittingLine({ ...first, new_design: false }, null)).toBe("Fit by Mon 28 Dec, 14:05");
});

it.each([
  ["paused", "Campaign paused"],
  ["payment", "Waiting for the advertiser's payment"],
  ["no_price", "Campaign price is ₦0"],
  ["approval", "Waiting for funding approval"],
  ["driver_pay", "Driver pay limit too low. Finance raises it on the Money tab"],
] as const)(
  "says a pause or what money holds up before the time and any other wait (%s)",
  (held, words) => {
    const fitting = {
      fit_by: "2026-12-28T13:05:00Z",
      late: true,
      block: "not_started",
      new_design: false,
    } as const;
    expect(fittingLine(fitting, held)).toBe(`${words} · Fit by Mon 28 Dec, 14:05`);
    expect(fittingStatus(fitting, held)).toBe(`Late · ${words} · Fit by Mon 28 Dec, 14:05`);
    expect(jobBlocker({ blocker_code: "CAMPAIGN_NOT_STARTED" }, held)).toBe(words);
    expect(jobBlocker({ ready: true }, held)).toBe("Ready to start");
  },
);
