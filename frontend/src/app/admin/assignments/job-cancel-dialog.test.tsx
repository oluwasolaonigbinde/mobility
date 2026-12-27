import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("./actions", () => ({ cancelJobAction: vi.fn() }));

import { JobCancelDialog } from "./job-cancel-dialog";

const job = { id: "j1", driver: "Ada Obi", plate: "KJA-1", campaign: "Wuse Blitz" };

it("withdraws an offer that was not accepted, in its own words", () => {
  render(<JobCancelDialog job={{ ...job, status: "offered" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Withdraw offer" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("heading", { name: "Withdraw this offer?" })).toBeVisible();
  expect(dialog.getByText("Ada Obi, KJA-1, on Wuse Blitz.")).toBeVisible();
  expect(dialog.queryByText(/can no longer accept/)).toBeNull();
  expect(dialog.getByRole("button", { name: "Withdraw offer" })).toBeVisible();
});

it("removes the car on an accepted or running job from its campaign, in those words", () => {
  render(<JobCancelDialog job={{ ...job, status: "active" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove from campaign" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("heading", { name: "Remove this car from the campaign?" })).toBeVisible();
  expect(dialog.getByRole("button", { name: "Remove from campaign" })).toBeVisible();
  expect(dialog.queryByText(/Cancel (this )?job/)).toBeNull();
});

it("names only what the page doesn't, and asks for an empty reason in its own words", async () => {
  const { cancelJobAction } = await import("./actions");
  render(
    <JobCancelDialog
      job={{ id: "j1", status: "offered", driver: "Bisi Adewale", plate: "ABJ-822-RP" }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Withdraw offer" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("Bisi Adewale, ABJ-822-RP.")).toBeVisible();
  fireEvent.click(dialog.getByRole("button", { name: "Withdraw offer" }));
  expect(dialog.getByRole("alert")).toHaveTextContent("Enter a reason.");
  expect(dialog.getByRole("textbox", { name: "Reason" })).toHaveAttribute("aria-invalid", "true");
  expect(cancelJobAction).not.toHaveBeenCalled();
});
