import { describe, expect, it } from "vitest";

import { APPLICATION_COPY, parseOnboardingAccess } from "./application-rules";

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
