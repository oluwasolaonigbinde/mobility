import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
const update = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ updateUserStatusAction: update }));
import { UserStatusMenu } from "./user-status-menu";

beforeEach(() => {
  update.mockReset();
  update.mockResolvedValue({});
});

it("keeps an invited staff account waiting for its invitation", () => {
  render(<UserStatusMenu userId="staff" userLabel="New Staff" role="admin" status="invited" />);
  expect(screen.getByText("Invite sent")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it("requires a masked password to activate an administrator and clears it after submission", async () => {
  const user = userEvent.setup();
  render(<UserStatusMenu userId="target" userLabel="Ada Admin" role="admin" status="suspended" />);
  await user.click(screen.getByRole("button", { name: "Restore" }));
  expect(update).not.toHaveBeenCalled();
  const proof = screen.getByLabelText("Your current password");
  expect(proof).toHaveAttribute("type", "password");
  expect(proof).toBeRequired();
  await user.type(proof, "acting-admin-password");
  await user.click(screen.getByRole("button", { name: "Confirm reactivation" }));
  expect(update).toHaveBeenCalledWith({
    userId: "target",
    status: "active",
    current_password: "acting-admin-password",
  });
  expect(screen.queryByLabelText("Your current password")).not.toBeInTheDocument();
});

it("keeps ordinary driver reactivation free of elevation proof", async () => {
  const user = userEvent.setup();
  render(
    <UserStatusMenu userId="driver" userLabel="Tunde Driver" role="driver" status="suspended" />,
  );
  await user.click(screen.getByRole("button", { name: "Restore" }));
  expect(update).toHaveBeenCalledWith({ userId: "driver", status: "active" });
});

it("offers no activation for an invited driver applicant", () => {
  render(
    <UserStatusMenu userId="applicant" userLabel="New Driver" role="driver" status="invited" />,
  );
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.getByText("Activated through driver account setup")).toBeInTheDocument();
});

it("names the account in an on-page suspension confirmation", async () => {
  const user = userEvent.setup();
  render(<UserStatusMenu userId="driver" userLabel="Tunde Driver" role="driver" status="active" />);

  await user.click(screen.getByRole("button", { name: "Suspend" }));

  expect(update).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Tunde Driver");
  await user.click(screen.getByRole("button", { name: "Keep account active" }));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

it("takes the staff page's button style when one is given", () => {
  render(
    <UserStatusMenu
      userId="staff"
      userLabel="Hauwa Sani"
      role="admin"
      status="active"
      buttonClassName="staff-btn staff-btn-danger"
    />,
  );
  expect(screen.getByRole("button", { name: "Suspend" })).toHaveClass("staff-btn");
});

it("asks for an empty password in its own words, not the browser's", async () => {
  const user = userEvent.setup();
  render(<UserStatusMenu userId="target" userLabel="Ada Admin" role="admin" status="suspended" />);
  await user.click(screen.getByRole("button", { name: "Restore" }));
  await user.click(screen.getByRole("button", { name: "Confirm reactivation" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Enter your current password.");
  expect(update).not.toHaveBeenCalled();
});
