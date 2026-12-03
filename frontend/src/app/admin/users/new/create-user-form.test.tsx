import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
vi.mock("../actions", () => ({ createUserAction: create }));
import { CreateUserForm } from "./create-user-form";
beforeEach(() => {
  create.mockClear();
  create.mockResolvedValue({ error: "Creation rejected" });
});
it("keeps a staff grant fixed to staff and requires the acting staff password", () => {
  render(<CreateUserForm />);
  expect(screen.queryByRole("radio")).toBeNull();
  // Staff only: no driving details, no role choice.
  expect(screen.queryByLabelText("City")).toBeNull();
  expect(screen.queryByLabelText("Licence number")).toBeNull();
  expect(screen.getByLabelText(/Your current password/)).toHaveAttribute("type", "password");
  expect(screen.queryByLabelText("Company name")).toBeNull();
});

it("asks which departments a new staff login works in", () => {
  render(<CreateUserForm />);
  expect(screen.getByRole("group", { name: "Departments" })).toBeVisible();
  expect(screen.getByRole("checkbox", { name: /Super Admin/ })).not.toBeChecked();
});

it("keeps what was typed after a refusal and clears only the acting password", async () => {
  const user = userEvent.setup();
  render(<CreateUserForm />);
  await user.type(screen.getByLabelText("Full name"), "Amina Yusuf");
  await user.type(screen.getByLabelText("Email"), "amina@terraxmedia.com");
  await user.type(screen.getByLabelText("Temporary password"), "Temporary12345!");
  await user.click(screen.getByRole("checkbox", { name: "Finance" }));
  await user.type(screen.getByLabelText(/Your current password/), "wrong");
  await user.click(screen.getByRole("button", { name: "Create account" }));
  await screen.findByRole("alert");
  await waitFor(() => expect(screen.getByLabelText(/Your current password/)).toHaveValue(""));
  expect(screen.getByLabelText("Full name")).toHaveValue("Amina Yusuf");
  expect(screen.getByLabelText("Email")).toHaveValue("amina@terraxmedia.com");
  expect(screen.getByLabelText("Temporary password")).toHaveValue("Temporary12345!");
  expect(screen.getByRole("checkbox", { name: "Finance" })).toBeChecked();
});
