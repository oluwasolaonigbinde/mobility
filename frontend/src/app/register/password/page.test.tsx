import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

const complete = vi.hoisted(() => vi.fn());
vi.mock("../../reset-password/actions", () => ({
  completeRegistrationAction: complete,
  completeAdvertiserInviteAction: vi.fn(),
  completePasswordResetAction: vi.fn(),
}));

// The link's token is read from the fragment into page memory, so each test loads the page afresh.
async function openPage(url: string) {
  window.history.replaceState(null, "", url);
  vi.resetModules();
  const { default: Page, metadata } = await import("./page");
  render(<Page />);
  return metadata;
}

function expectBothWaysBack() {
  for (const [name, href] of [
    ["Register your company again", "/register"],
    ["Register your fleet again", "/register/fleet"],
  ])
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
}

beforeEach(() => complete.mockReset());

it("opening the link only shows the form: nothing is sent until the password is", async () => {
  complete.mockResolvedValue({
    done: "Your company is registered. Sign in with your new password.",
  });
  const metadata = await openPage("/register/password#token=one-time-secret");
  const submit = await screen.findByRole("button", { name: "Set password" });
  expect(complete).not.toHaveBeenCalled();
  expect(window.location.hash).toBe("");
  expect(metadata.referrer).toBe("no-referrer");
  await userEvent.click(submit);
  expect(await screen.findByRole("link", { name: "Continue to sign in" })).toHaveAttribute(
    "href",
    "/login",
  );
  expect(screen.queryByLabelText("New password")).toBeNull();
  expect((complete.mock.calls[0]![1] as FormData).get("token")).toBe("one-time-secret");
});

it("sends a dead or incomplete link back to registering, with no staff needed", async () => {
  complete.mockResolvedValue({ error: "This link is no longer valid.", requestNewLink: true });
  await openPage("/register/password#token=old-secret");
  await userEvent.click(await screen.findByRole("button", { name: "Set password" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("This link is no longer valid.");
  expectBothWaysBack();
  expect(screen.getByRole("link", { name: "Already finished? Sign in" })).toHaveAttribute(
    "href",
    "/login",
  );
});

it("shows no form without a token", async () => {
  await openPage("/register/password");
  expect(await screen.findByRole("alert")).toHaveTextContent("This link is incomplete.");
  expectBothWaysBack();
  expect(screen.queryByLabelText("New password")).toBeNull();
});
