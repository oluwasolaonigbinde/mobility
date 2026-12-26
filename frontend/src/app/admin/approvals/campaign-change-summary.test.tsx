import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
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
  expect(screen.getByText(/24 Oct 2026 → 31 Oct 2026/)).toBeVisible();
  expect(
    screen.getByText(
      "₦176,000.00 more driver pay limit: it is ₦400,000.00, the new total is ₦576,000.00",
    ),
  ).toBeVisible();
  expect(screen.getByText("Guarantee becomes")).toBeVisible();
  expect(screen.getByText("5 cars for 17 days (85 car-days)")).toBeVisible();
  expect(document.body).not.toHaveTextContent(/car count|vehicles/i);
});
