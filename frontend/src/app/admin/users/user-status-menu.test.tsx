import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ update: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/components/staff/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("./actions", () => ({ updateUserStatusAction: mocks.update }));
import { UserStatusMenu } from "./user-status-menu";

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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.update.mockResolvedValue({});
});

it("offers nothing for an invited login: it starts when its person signs in", () => {
  const { container } = render(<UserStatusMenu userId="u1" name="New Staff" status="invited" />);
  expect(container).toBeEmptyDOMElement();
});

it("says what suspending does before it does it, and Cancel changes nothing", async () => {
  const user = userEvent.setup();
  render(<UserStatusMenu userId="u1" name="Hauwa Sani" status="active" />);
  await user.click(screen.getByRole("button", { name: "Suspend" }));
  const dialog = screen.getByRole("dialog", { name: "Suspend Hauwa Sani?" });
  expect(dialog).toHaveTextContent(
    "They are signed out now and can't sign in until you restore them.",
  );
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.update).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Suspend" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend" }));
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  expect(mocks.toast.mock.calls[0]![0]).toBe("Hauwa Sani suspended.");
  expect(mocks.update).toHaveBeenCalledWith({ userId: "u1", status: "suspended" });
});

it("restores only with the acting password, masked and forgotten afterwards", async () => {
  const user = userEvent.setup();
  render(<UserStatusMenu userId="u1" name="Ada Admin" status="suspended" />);
  await user.click(screen.getByRole("button", { name: "Restore" }));
  const dialog = within(screen.getByRole("dialog", { name: "Restore Ada Admin?" }));
  await user.click(dialog.getByRole("button", { name: "Restore" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Enter your password.");
  expect(mocks.update).not.toHaveBeenCalled();

  const proof = dialog.getByLabelText("Your password");
  expect(proof).toHaveAttribute("type", "password");
  await user.type(proof, "acting-admin-password");
  await user.click(dialog.getByRole("button", { name: "Restore" }));
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  expect(mocks.toast.mock.calls[0]![0]).toBe("Ada Admin restored.");
  expect(mocks.update).toHaveBeenCalledWith({
    userId: "u1",
    status: "active",
    current_password: "acting-admin-password",
  });
  expect(screen.queryByLabelText("Your password")).toBeNull();
});

it("keeps a refusal in the pop-up", async () => {
  mocks.update.mockResolvedValue({ error: "Someone else must stay Super Admin first." });
  const user = userEvent.setup();
  render(<UserStatusMenu userId="u1" name="Ada Admin" status="active" />);
  await user.click(screen.getByRole("button", { name: "Suspend" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Suspend" }));
  expect(await screen.findByText("Someone else must stay Super Admin first.")).toBeVisible();
  expect(screen.getByRole("dialog", { name: "Suspend Ada Admin?" })).toBeVisible();
  expect(mocks.toast).not.toHaveBeenCalled();
});
