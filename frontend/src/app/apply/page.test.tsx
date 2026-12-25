import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const ApplicationJourney = vi.hoisted(() =>
  vi.fn(({ requestedStep }: { requestedStep?: string }) => (
    <p>Journey step: {requestedStep ?? "none"}</p>
  )),
);
vi.mock("./application-journey", () => ({ ApplicationJourney }));

import ApplyPage from "./page";

const NO_WAITING_LIST =
  "There is no waiting list. We accept you once your details, documents and car pass our checks. You are paid only once a campaign is running on your car. Paid every week, usually on Monday, for the week that ended on Sunday.";

async function renderStep(step?: string) {
  render(await ApplyPage({ searchParams: Promise.resolve(step ? { step } : {}) }));
}

describe("public driver application page", () => {
  it("shows the application journey with a sign-in link for existing drivers", async () => {
    await renderStep();

    expect(screen.getByRole("heading", { level: 1, name: "Apply to drive" })).toBeInTheDocument();
    expect(screen.getByText("Journey step: none")).toBeInTheDocument();
    expect(screen.getByText(NO_WAITING_LIST)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Already have a driver account? Sign in" }),
    ).toHaveAttribute("href", "/login");
    expect(screen.queryByText("Drive the city.")).not.toBeInTheDocument();
  });

  it("passes the requested step to the journey, which decides what it may show", async () => {
    await renderStep("car");
    const journey = screen.getByText("Journey step: car");
    // Above the steps, so every step and emailed link shows it.
    expect(
      screen.getByText(NO_WAITING_LIST).compareDocumentPosition(journey) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
