import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  expect(screen.getByText(/we’ll ask for your bank details/)).toBeVisible();
  const button = screen.getByRole("button", { name: "I don’t drive for Eko Cabs" });
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(onLeft).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(onLeft).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenLastCalledWith(
    "/api/apply/onboarding/leave-fleet",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ application_access_token: "private-code" }),
    }),
  );
});
