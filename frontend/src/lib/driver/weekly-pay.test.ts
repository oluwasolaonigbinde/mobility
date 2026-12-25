import { expect, it } from "vitest";
import { weeklyPayText } from "./weekly-pay";

const terms = (amount: unknown, currency: unknown = "NGN") => ({
  currency,
  payout: { formula_version: "payout_v5", weekly_amount_naira: amount },
});

it("says the job's own weekly amount and the whole rule", () => {
  expect(weeklyPayText(terms("61500.50"))).toBe(
    "₦61,500.50 a week for 40 hours in the campaign area. Fewer hours pay a share. More hours pay nothing extra. Paid every week, usually on Monday, for the week that ended on Sunday.",
  );
});

it.each([
  null,
  {},
  terms(undefined),
  terms(""),
  terms("0.00"),
  terms("soon"),
  terms(61500),
  terms("61500.00", "naira"),
])("never invents an amount: %j", (value) => {
  expect(weeklyPayText(value)).toBeNull();
});
