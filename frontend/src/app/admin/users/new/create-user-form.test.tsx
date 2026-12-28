import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), push: vi.fn(), toast: vi.fn() }));
vi.mock("../actions", () => ({ createUserAction: mocks.create }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/components/staff/toast", () => ({ useToast: () => mocks.toast }));
import { UNCONFIRMED } from "@/lib/api/form-problem";
import { CreateUserForm } from "./create-user-form";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ error: "Creation rejected" });
});

const add = () => screen.getByRole("button", { name: "Add staff" });
const password = () => screen.getByLabelText("Your password");

async function fill(temporary = "Temporary12345!") {
  const user = userEvent.setup();
  render(<CreateUserForm />);
  await user.type(screen.getByLabelText("Full name"), "Amina Yusuf");
  await user.type(screen.getByLabelText("Email"), "amina@terraxmedia.com");
  await user.type(screen.getByLabelText("Temporary password"), temporary);
  await user.click(screen.getByRole("checkbox", { name: "Finance" }));
  await user.type(password(), "wrong");
  return user;
}

it("keeps a staff grant fixed to staff and requires the acting staff password", () => {
  render(<CreateUserForm />);
  expect(screen.queryByRole("radio")).toBeNull();
  // Staff only: no driving details, no role choice.
  expect(screen.queryByLabelText("City")).toBeNull();
  expect(screen.queryByLabelText("Licence number")).toBeNull();
  expect(password()).toHaveAttribute("type", "password");
  expect(screen.queryByLabelText("Company name")).toBeNull();
});

it("says the password rule, how they get it, and which field may stay empty", () => {
  render(<CreateUserForm />);
  expect(
    screen.getByText("At least 12 characters. Give it to them yourself; no email is sent."),
  ).toBeVisible();
  expect(screen.getByLabelText("Phone (optional)")).not.toBeRequired();
});

it("asks which departments a new staff login works in", () => {
  render(<CreateUserForm />);
  expect(screen.getByRole("group", { name: "Departments" })).toBeVisible();
  expect(screen.getByRole("checkbox", { name: /Super Admin/ })).not.toBeChecked();
});

it("names what is missing under its field before anything is sent", async () => {
  const user = userEvent.setup();
  render(<CreateUserForm />);
  await user.click(add());
  expect(screen.getByRole("alert")).toHaveTextContent("Enter a full name.");
  expect(screen.getByLabelText("Full name")).toHaveFocus();
  await user.type(screen.getByLabelText("Full name"), "Amina Yusuf");
  await user.type(screen.getByLabelText("Email"), "amina@terraxmedia.com");
  await user.type(screen.getByLabelText("Temporary password"), "short");
  await user.click(add());
  expect(screen.getByRole("alert")).toHaveTextContent("Use a password of at least 12 characters.");
  expect(screen.getByLabelText("Temporary password")).toHaveFocus();
  await user.type(screen.getByLabelText("Temporary password"), "-and-longer");
  await user.click(add());
  expect(screen.getByRole("alert")).toHaveTextContent("Choose at least one department.");
  await user.click(screen.getByRole("checkbox", { name: "Finance" }));
  await user.click(add());
  expect(screen.getByRole("alert")).toHaveTextContent("Enter your password.");
  expect(password()).toHaveFocus();
  expect(mocks.create).not.toHaveBeenCalled();
});

it("keeps what was typed after a refusal and clears only the acting password", async () => {
  const user = await fill();
  await user.click(add());
  expect(await screen.findByRole("alert")).toHaveTextContent("Creation rejected");
  await waitFor(() => expect(password()).toHaveValue(""));
  expect(screen.getByLabelText("Full name")).toHaveValue("Amina Yusuf");
  expect(screen.getByLabelText("Email")).toHaveValue("amina@terraxmedia.com");
  expect(screen.getByLabelText("Temporary password")).toHaveValue("Temporary12345!");
  expect(screen.getByRole("checkbox", { name: "Finance" })).toBeChecked();
  expect(mocks.push).not.toHaveBeenCalled();
});

it("says the person was added and opens their page", async () => {
  mocks.create.mockResolvedValue({
    done: "Amina Yusuf added",
    next: "/admin/administration/staff/u1",
  });
  const user = await fill();
  await user.click(add());
  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin/administration/staff/u1"));
  expect(mocks.toast).toHaveBeenCalledWith("Amina Yusuf added");
});

it("sends once for a double tap, and never says a lost answer failed", async () => {
  let fail: (reason: Error) => void = () => {};
  mocks.create.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  const user = await fill();
  await user.dblClick(add());
  expect(mocks.create).toHaveBeenCalledTimes(1);
  fail(new Error("offline"));
  expect(await screen.findByRole("alert")).toHaveTextContent(UNCONFIRMED);
});
