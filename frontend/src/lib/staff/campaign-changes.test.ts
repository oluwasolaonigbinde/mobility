import { expect, it } from "vitest";
import {
  changeDeadline,
  changeTitle,
  driverPayNeeded,
  driverPayTotal,
  whoActsNext,
} from "./campaign-changes";

const need = (short_amount: string, limit_needed_amount: string) =>
  driverPayNeeded({ short_amount, limit_amount: "400000.00", limit_needed_amount });

it("says how much the driver pay limit lacks, and the new total", () => {
  expect(need("176000.00", "576000.00")).toBe(
    "₦176,000.00 more driver pay limit: it is ₦400,000.00, the new total is ₦576,000.00",
  );
  expect(need("0.00", "400000.00")).toBe("None");
});

it("asks only for the total when no approval is in force", () => {
  expect(
    driverPayNeeded({
      short_amount: "576000.00",
      limit_amount: "0.00",
      limit_needed_amount: "576000.00",
    }),
  ).toBe("a driver pay limit of ₦576,000.00");
});

it("names the payment, not the approval, while part of the price is owed", () => {
  const driver_pay = {
    short_amount: "576000.00",
    limit_amount: "400000.00",
    limit_needed_amount: "576000.00",
    owing: { paid_amount: "900000.00", price_amount: "1000000.00" },
  };
  expect(driverPayNeeded(driver_pay)).toBe(
    "₦900,000.00 of ₦1,000,000.00 paid: the advertiser must pay the rest first; and ₦176,000.00 more driver pay limit: it is ₦400,000.00, the new total is ₦576,000.00",
  );
  expect(whoActsNext({ status: "pending_funding", driver_pay })).toBe(
    "₦900,000.00 of ₦1,000,000.00 paid: the advertiser must pay the rest, then Finance must raise the driver pay limit",
  );
});

it("says who gives a price of zero a price, never that nothing of nothing is paid", () => {
  const driver_pay = {
    short_amount: "5.00",
    limit_amount: "10.00",
    limit_needed_amount: "10.00",
    owing: { paid_amount: "0.00", price_amount: "0.00" },
  };
  expect(driverPayNeeded(driver_pay)).toBe(
    "The price is ₦0.00: Finance must add a debit note and the advertiser must pay it first",
  );
  expect(whoActsNext({ status: "pending_funding", driver_pay })).toBe(
    "The price is ₦0.00: Finance must add a debit note and the advertiser must pay it, then Finance must approve the funding for it",
  );
});

it("gives a list only totals that stand alone", () => {
  expect(
    driverPayTotal({
      short_amount: "50000.00",
      limit_amount: "400000.00",
      limit_needed_amount: "576000.00",
    }),
  ).toBe("needs a driver pay limit of ₦576,000.00 in total");
});

it("gives the campaign's end as the deadline, with its time", () => {
  expect(changeDeadline({ campaign_end_at: "2027-01-10T23:00:00Z" })).toBe(
    "before the campaign ends, Mon 11 Jan, 00:00",
  );
  expect(changeDeadline({ campaign_end_at: null })).toBe("before the campaign ends");
});

it("asks for the funding, not a higher limit, while no approval is in force", () => {
  const driver_pay = {
    short_amount: "576000.00",
    limit_amount: "0.00",
    limit_needed_amount: "576000.00",
  };
  expect(whoActsNext({ status: "pending_funding", driver_pay })).toBe(
    "Finance must approve the funding for it",
  );
});

it("names a change by what it asks for", () => {
  const title = (proposed_changes: Record<string, unknown>, classifications: string[] = []) =>
    changeTitle({ proposed_changes, classifications } as never);
  expect(title({ end_at: "2027" })).toBe("New dates");
  expect(title({ budget_amount: "5.00" })).toBe("New budget");
  expect(title({ start_at: "2027", daily_budget_amount: "5.00" })).toBe("New dates and budget");
  expect(title({ end_at: "2027" }, ["free_extension"])).toBe("Free extra time");
  expect(title({})).toBe("Change request");
});
