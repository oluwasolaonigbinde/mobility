import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ action: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/components/staff/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("../../../users/actions", () => ({ updateStaffDepartmentsAction: mocks.action }));
import { DepartmentsForm } from "./departments-form";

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

async function openConfirmation() {
  const user = userEvent.setup();
  render(<DepartmentsForm userId={userId} name="Hauwa Sani" current={["finance"]} />);
  const save = screen.getByRole("button", { name: "Save departments" });
  expect(save).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: "Compliance" }));
  expect(save).toBeEnabled();
  await user.click(save);
  return user;
}

it("states the consequence and asks for the acting password", async () => {
  await openConfirmation();
  const dialog = screen.getByRole("dialog", { name: "Change Hauwa Sani's departments?" });
  expect(dialog).toHaveTextContent(
    "Now: Finance. New: Compliance, Finance. They are signed out and get the new access when they sign in again.",
  );
  expect(screen.getByLabelText(/Your password/)).toHaveAttribute("type", "password");
});

it("shows a refused password in the dialog and keeps it open", async () => {
  mocks.action.mockResolvedValue({ error: "That password isn't right." });
  const user = await openConfirmation();
  await user.type(screen.getByLabelText(/Your password/), "wrong");
  await user.click(screen.getByRole("button", { name: "Change departments" }));
  expect(await screen.findByText("That password isn't right.")).toBeVisible();
  expect(mocks.action).toHaveBeenCalledWith({
    userId,
    departments: ["finance", "compliance"],
    current_password: "wrong",
  });
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeVisible();
});

it("confirms a change with a toast and refreshes the page", async () => {
  mocks.action.mockResolvedValue({});
  const user = await openConfirmation();
  await user.type(screen.getByLabelText(/Your password/), "right password");
  await user.click(screen.getByRole("button", { name: "Change departments" }));
  await vi.waitFor(() =>
    expect(mocks.toast.mock.calls[0]?.[0]).toBe("Hauwa Sani's departments changed."),
  );
  expect(mocks.refresh).toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("sends Super Admin alone even when other boxes stay ticked", async () => {
  mocks.action.mockResolvedValue({});
  const user = userEvent.setup();
  render(<DepartmentsForm userId={userId} name="Hauwa Sani" current={["finance"]} />);
  await user.click(screen.getByRole("checkbox", { name: /Super Admin/ }));
  await user.click(screen.getByRole("button", { name: "Save departments" }));
  await user.type(screen.getByLabelText(/Your password/), "pw");
  await user.click(screen.getByRole("button", { name: "Change departments" }));
  await vi.waitFor(() =>
    expect(mocks.action).toHaveBeenCalledWith(
      expect.objectContaining({ departments: ["super_admin"] }),
    ),
  );
});

it("asks for an empty password in its own words and sends nothing", async () => {
  const user = await openConfirmation();
  await user.click(screen.getByRole("button", { name: "Change departments" }));
  expect(await screen.findByText("Enter your password.")).toBeVisible();
  expect(mocks.action).not.toHaveBeenCalled();
});
