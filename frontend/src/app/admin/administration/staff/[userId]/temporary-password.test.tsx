import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ action: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/components/staff/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("../../../users/actions", () => ({ setTemporaryPasswordAction: mocks.action }));
import { TemporaryPassword } from "./temporary-password";

const userId = "00000000-0000-4000-8000-00000000000b";
// jsdom has no dialog methods; closing tells the dialog, as in a browser.
beforeEach(() => {
  const proto = HTMLDialogElement.prototype;
  proto.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
beforeEach(() => vi.clearAllMocks());

async function openDialog() {
  const user = userEvent.setup();
  render(<TemporaryPassword userId={userId} name="Hauwa Sani" />);
  await user.click(screen.getByRole("button", { name: "Set temporary password" }));
  return user;
}

it("states the consequence and asks for both passwords", async () => {
  await openDialog();
  const dialog = screen.getByRole("dialog", {
    name: "Set a temporary password for Hauwa Sani?",
  });
  expect(dialog).toHaveTextContent(
    "They are signed out everywhere and must choose their own password at the next sign-in. Give them this password yourself.",
  );
  expect(screen.getByLabelText(/Temporary password/)).toHaveAttribute("type", "text");
  expect(screen.getByLabelText(/Your password/)).toHaveAttribute("type", "password");
});

it("asks for the acting password, then says why a short password is refused", async () => {
  mocks.action.mockResolvedValue({ error: "Use a password of at least 12 characters." });
  const user = await openDialog();
  await user.type(screen.getByLabelText(/Temporary password/), "short");
  await user.click(screen.getByRole("button", { name: "Set password" }));
  expect(await screen.findByText("Enter your password.")).toBeVisible();
  expect(mocks.action).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText(/Your password/), "right password");
  await user.click(screen.getByRole("button", { name: "Set password" }));
  expect(await screen.findByText("Use a password of at least 12 characters.")).toBeVisible();
  expect(mocks.toast).not.toHaveBeenCalled();
});

it("shows a refusal in the pop-up and keeps what was typed", async () => {
  mocks.action.mockResolvedValue({ error: "That password isn't right." });
  const user = await openDialog();
  await user.type(screen.getByLabelText(/Temporary password/), "temporary-pass-1");
  await user.type(screen.getByLabelText(/Your password/), "wrong");
  await user.click(screen.getByRole("button", { name: "Set password" }));
  expect(await screen.findByText("That password isn't right.")).toBeVisible();
  expect(mocks.action).toHaveBeenCalledWith({
    userId,
    password: "temporary-pass-1",
    current_password: "wrong",
  });
  expect(screen.getByLabelText(/Temporary password/)).toHaveValue("temporary-pass-1");
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeVisible();
});

it("forgets both passwords when the pop-up is cancelled", async () => {
  const user = await openDialog();
  await user.type(screen.getByLabelText(/Temporary password/), "temporary-pass-1");
  await user.type(screen.getByLabelText(/Your password/), "my password");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Set temporary password" }));
  expect(screen.getByLabelText(/Temporary password/)).toHaveValue("");
  expect(screen.getByLabelText(/Your password/)).toHaveValue("");
  expect(mocks.action).not.toHaveBeenCalled();
});

it("confirms with a toast, clears the fields and refreshes the page", async () => {
  mocks.action.mockResolvedValue({});
  const user = await openDialog();
  await user.type(screen.getByLabelText(/Temporary password/), "temporary-pass-1");
  await user.type(screen.getByLabelText(/Your password/), "right password");
  await user.click(screen.getByRole("button", { name: "Set password" }));
  await vi.waitFor(() =>
    expect(mocks.toast.mock.calls[0]?.[0]).toBe("Temporary password set for Hauwa Sani."),
  );
  expect(mocks.refresh).toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Set temporary password" }));
  expect(screen.getByLabelText(/Temporary password/)).toHaveValue("");
  expect(screen.getByLabelText(/Your password/)).toHaveValue("");
});
