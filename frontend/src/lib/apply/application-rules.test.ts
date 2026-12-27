import { describe, expect, it } from "vitest";

import {
  APPLICATION_COPY,
  ninProblem,
  parseApplication,
  parseOnboardingAccess,
} from "./application-rules";

describe("parseOnboardingAccess", () => {
  it("returns the checked email", () => {
    expect(parseOnboardingAccess(" Driver@Example.com ")).toEqual({
      success: true,
      email: "driver@example.com",
    });
  });

  it("returns the form's message for an invalid or missing email", () => {
    expect(parseOnboardingAccess("not-an-email")).toEqual({
      success: false,
      error: APPLICATION_COPY.emailInvalid,
    });
    expect(parseOnboardingAccess(undefined).success).toBe(false);
  });
});

it("says how to type a phone number that is too long", () => {
  const parsed = parseApplication({
    email: "driver@example.com",
    full_name: "Ada Driver",
    phone: "1".repeat(33),
    usual_areas: ["jabi"],
    country_code: "NG",
    fleet_code: "",
  });
  expect(parsed).toMatchObject({
    success: false,
    fieldErrors: {
      phone: "Enter your number with the country code, for example +234 803 456 7890.",
    },
  });
});

it.each([
  ["12345678901", undefined],
  ["", "Your NIN has 11 digits. Type it again."],
  ["1234567890", "Your NIN has 11 digits. Type it again."],
  ["1234567890a", "Your NIN has 11 digits. Type it again."],
])("checks the NIN %j", (nin, problem) => {
  expect(ninProblem(nin)).toBe(problem);
});
