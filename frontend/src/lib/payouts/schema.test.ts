import { describe, expect, it } from "vitest";
import { payTermsFormSchema } from "./schema";

const CAMPAIGN_ID = "7f9c1f4e-8a5b-4c3d-9e2f-1a2b3c4d5e6f";

describe("payTermsFormSchema", () => {
  // A Nigeria-time (UTC+1) wall clock three hours from now.
  const future = new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 16);
  const valid = {
    campaign_id: CAMPAIGN_ID,
    weekly_amount_naira: "61500",
    effective_from: future,
    reason: "synthetic",
  };
  const firstError = (overrides: Record<string, string>) => {
    const result = payTermsFormSchema.safeParse({ ...valid, ...overrides });
    return result.success ? null : result.error.issues[0]?.message;
  };

  it("accepts complete values and converts the start to UTC", () => {
    const result = payTermsFormSchema.parse(valid);
    expect(result.effective_from).toMatch(/Z$/);
    expect(result.weekly_amount_naira).toBe("61500");
  });

  it("uses an immediate first start when the date field is blank", () => {
    expect(payTermsFormSchema.parse({ ...valid, effective_from: "" }).effective_from).toBe("now");
  });

  it("requires the amount and reason", () => {
    expect(firstError({ weekly_amount_naira: "" })).toBe("Weekly amount is required");
    expect(firstError({ reason: " " })).toMatch(/reason is required/);
  });

  it("checks positive amounts and the future start", () => {
    expect(firstError({ weekly_amount_naira: "0" })).toBe("The weekly amount must be more than 0");
    expect(firstError({ weekly_amount_naira: "61,500" })).toBe(
      "Enter the weekly amount in naira, digits only",
    );
    expect(firstError({ effective_from: "2020-01-01T00:00" })).toMatch(/must be in the future/);
    expect(firstError({ effective_from: "soon" })).toBe("Enter a valid date and time");
  });
});
