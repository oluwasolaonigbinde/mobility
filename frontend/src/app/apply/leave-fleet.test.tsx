import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LeaveFleet } from "./leave-fleet";

afterEach(() => vi.unstubAllGlobals());

it("takes the person out of the fleet, and says so when that fails", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ error: { message: "Try again later" } }, { status: 503 }),
    )
    .mockResolvedValueOnce(Response.json({ step: "details" }));
  vi.stubGlobal("fetch", fetch);
  const onLeft = vi.fn();
  render(<LeaveFleet accessToken="private-code" fleetName="Eko Cabs" onLeft={onLeft} />);
  // What it means is said when they ask, not before.
  expect(screen.queryByText(/bank details/)).toBeNull();
  const button = screen.getByRole("button", { name: "I don’t drive for Eko Cabs" });
  // A slip can be taken back before anything is sent.
  fireEvent.click(button);
  const dialog = within(screen.getByRole("alertdialog", { name: "You don't drive for Eko Cabs?" }));
  expect(
    dialog.getByText(/You'll be paid yourself, so we'll ask for your bank details/),
  ).toBeVisible();
  fireEvent.click(dialog.getByRole("button", { name: "Go back" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  const leave = () => fireEvent.click(screen.getByRole("button", { name: "Apply on my own" }));
  fireEvent.click(button);
  leave();
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(onLeft).not.toHaveBeenCalled();
  leave();
  await waitFor(() => expect(onLeft).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenLastCalledWith(
    "/api/apply/onboarding/leave-fleet",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ application_access_token: "private-code" }),
    }),
  );
});
