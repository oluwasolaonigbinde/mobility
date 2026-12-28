import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignChangeSummary } from "./campaign-change-summary";

it("shows the reason, only what changes, and the funding effect", () => {
  render(
    <CampaignChangeSummary
      currency="NGN"
      change={{
        guarantee_after: { cars: 5, days: 17 },
        driver_pay: {
          short_amount: "176000.00",
          limit_amount: "400000.00",
          limit_needed_amount: "576000.00",
        },
        impact_preview: {
          request_reason: "Keep the advert running for the launch",
          before: {
            start_at: "2026-10-01T00:00:00Z",
            end_at: "2026-10-24T00:00:00Z",
            budget_amount: "100000.00",
            daily_budget_amount: "5000.00",
          },
          after: {
            start_at: "2026-10-01T00:00:00Z",
            end_at: "2026-10-31T00:00:00Z",
            budget_amount: "125000.00",
            daily_budget_amount: "6000.00",
          },
        },
      }}
    />,
  );
  expect(screen.getByText("Keep the advert running for the launch")).toBeVisible();
  expect(screen.queryByText("Start date")).toBeNull();
  expect(screen.getByText("₦100,000.00 → ₦125,000.00")).toBeVisible();
  expect(screen.getByText("₦5,000.00 → ₦6,000.00")).toBeVisible();
  expect(screen.getByText(/^Sat,? 24 Oct( 2026)? → Sat,? 31 Oct/)).toBeVisible();
  expect(
    screen.getByText(
      "₦176,000.00 more driver pay limit: it is ₦400,000.00, the new total is ₦576,000.00",
    ),
  ).toBeVisible();
  expect(screen.getByText("Guarantee becomes")).toBeVisible();
  expect(screen.getByText("5 cars for 17 days (85 car-days)")).toBeVisible();
  expect(document.body).not.toHaveTextContent(/car count|vehicles/i);
});

describe("a shorter campaign with a guarantee", () => {
  beforeEach(() => vi.setSystemTime("2026-10-10T12:00:00Z"));
  afterEach(() => vi.useRealTimers());

  const count = {
    cars: 5,
    days: 20,
    promised_car_days: 100,
    delivered_car_days: 60,
    counted_to: "2026-10-09",
    days_being_checked: 0,
    company_sees_less: false,
  };
  const show = (
    end_at: string,
    over: Partial<typeof count> = {},
    guarantee_after: { cars: number; days: number } | null = null,
  ) => {
    const start_at = "2026-10-01T00:00:00Z";
    render(
      <CampaignChangeSummary
        currency="NGN"
        count={{ ...count, ...over }}
        change={{
          guarantee_after,
          driver_pay: null,
          impact_preview: {
            before: { start_at, end_at: "2026-10-31T22:59:00Z" },
            after: { start_at, end_at },
          },
        }}
      />,
    );
    return document.body;
  };

  it("says the promise that stays, what is missing and the days that would be left", () => {
    const body = show("2026-10-21T22:59:00Z");
    expect(body).toHaveTextContent("Guarantee stays5 cars for 20 days (100 car-days)");
    expect(body).toHaveTextContent("Still missing40 car-days. 12 days would be left, with today.");
  });

  it("counts what is missing from the lowered promise", () => {
    const body = show("2026-10-15T22:59:00Z", {}, { cars: 5, days: 15 });
    expect(body).toHaveTextContent("Guarantee becomes5 cars for 15 days (75 car-days)");
    expect(body).toHaveTextContent("Still missing15 car-days. 6 days would be left, with today.");
    expect(body).not.toHaveTextContent("Guarantee stays");
  });

  it.each([
    ["nothing is missing", "2026-10-21T22:59:00Z", { delivered_car_days: 100 }],
    ["the campaign gets longer", "2026-11-05T22:59:00Z", {}],
  ])("adds nothing when %s", (_, end, over) => {
    expect(show(end, over)).not.toHaveTextContent(/Guarantee|missing/);
  });
});
