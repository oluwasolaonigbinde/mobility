import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { applicationSteps } from "@/lib/apply/continuation";
import { Steps } from "./steps";

it("ticks what is done and says where the person is", () => {
  const { rerender } = render(
    <Steps label="Application steps" items={applicationSteps("details", null)} />,
  );
  expect(
    screen.getByRole("navigation", { name: "Application steps: step 2 of 3" }),
  ).toBeInTheDocument();
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Contact details, done",
    "2ID and bank details",
    "3Your car",
  ]);
  expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("aria-current", "step");
  // A fleet's driver gives no bank details; in review every step is done.
  rerender(<Steps label="Application steps" items={applicationSteps("review", "Eko Cabs")} />);
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Contact details, done",
    "Your ID, done",
    "Your car, done",
  ]);
});
