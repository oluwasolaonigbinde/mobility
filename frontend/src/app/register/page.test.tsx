import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const register = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ registerCompanyAction: register }));
import RegisterCompanyPage from "./company/page";
import RegisterFleetPage from "./fleet/page";
import RegisterPage from "./page";

it("asks who is registering and opens the form for them", () => {
  render(<RegisterPage />);
  expect(screen.getByRole("heading", { name: "Register with Cardvert" })).toBeVisible();
  for (const [name, href] of [
    [/^Register your company/, "/register/company"],
    [/^Apply to drive/, "/apply"],
    [/^Register your fleet/, "/register/fleet"],
    [/^Sign in/, "/login"],
  ] as const)
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
});

it("asks for the four details, then only says to check the email", async () => {
  register.mockResolvedValue({ sentTo: "ada@sunrise.example" });
  render(<RegisterCompanyPage />);
  expect(screen.getByRole("heading", { name: "Register your company" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  expect(screen.getByRole("link", { name: "See every way to register" })).toHaveAttribute(
    "href",
    "/register",
  );
  for (const label of ["Company name", "Your name", "Email", "Phone"]) {
    expect(screen.getByLabelText(label)).toBeRequired();
    // Preview feedback screenshots are readable without signing in.
    expect(screen.getByLabelText(label).closest("[data-feedback-private]")).not.toBeNull();
  }
  await userEvent.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Check ada@sunrise.example. We've emailed you what to do next.",
  );
  // The same answer whoever the email belongs to.
  expect(screen.getByRole("link", { name: "sign in" })).toHaveAttribute("href", "/login");
  expect(screen.getByRole("link", { name: "reset your password" })).toHaveAttribute(
    "href",
    "/forgot-password",
  );
  expect(screen.getByRole("button", { name: "Use a different email" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Register" })).toBeNull();
  // The page is about the email now, not about registering.
  expect(screen.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
  expect(screen.queryByText(/For companies that want to advertise/)).toBeNull();
  expect(screen.queryByText(/Already registered|Not what you need/)).toBeNull();
});

it("asks only for the email again when it was the wrong one", async () => {
  register.mockImplementation(async () => ({
    sentTo: "ada@sunrise.example",
    values: { company_name: "Sunrise Foods", contact_name: "Ada", email: "", phone: "0803" },
  }));
  render(<RegisterCompanyPage />);
  await userEvent.click(screen.getByRole("button", { name: "Register" }));
  await userEvent.click(await screen.findByRole("button", { name: "Use a different email" }));
  expect(screen.getByRole("heading", { name: "Register your company" })).toBeVisible();
  expect(screen.getByLabelText("Company name")).toHaveValue("Sunrise Foods");
  expect(screen.getByLabelText("Your name")).toHaveValue("Ada");
  expect(screen.getByLabelText("Phone")).toHaveValue("0803");
  expect(screen.getByLabelText("Email")).toHaveValue("");
  expect(screen.getByLabelText("Email")).toHaveFocus();
  await userEvent.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
});

it.each([
  ["advertiser", RegisterCompanyPage, "Register your company"],
  ["fleet", RegisterFleetPage, "Register your fleet"],
])("registers as the page says: %s", async (kind, Page, heading) => {
  register.mockReset().mockResolvedValue({ sentTo: "ada@sunrise.example" });
  render(<Page />);
  expect(screen.getByRole("heading", { name: heading })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("status")).toBeVisible();
  expect(register.mock.calls[0]![0]).toBe(kind);
});

it("keeps what was typed beside each problem", async () => {
  register.mockResolvedValue({
    values: { company_name: "Sunrise Foods", email: "nope" },
    fieldErrors: { email: "Enter a valid email address." },
  });
  render(<RegisterCompanyPage />);
  await userEvent.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByText("Enter a valid email address.")).toBeVisible();
  expect(screen.getByLabelText("Company name")).toHaveValue("Sunrise Foods");
  expect(screen.getByLabelText("Email")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Email")).toHaveFocus();
});

it("cannot be sent twice while the first try is on its way", async () => {
  let answer: (state: object) => void = () => {};
  register.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  render(<RegisterCompanyPage />);
  await userEvent.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("button", { name: "Sending…" })).toBeDisabled();
  answer({ sentTo: "ada@sunrise.example" });
  expect(await screen.findByRole("status")).toBeVisible();
});

it("says why registering failed and leaves the form to try again", async () => {
  register.mockResolvedValue({ error: "Too many attempts. Try again in an hour." });
  render(<RegisterCompanyPage />);
  await userEvent.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Too many attempts. Try again in an hour.",
  );
  expect(screen.getByRole("button", { name: "Register" })).toBeEnabled();
});

it("clears a message once it is dealt with", async () => {
  register.mockResolvedValue({
    fieldErrors: { email: "Enter a valid email address.", phone: "Enter your number." },
  });
  render(<RegisterCompanyPage />);
  await userEvent.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByText("Enter a valid email address.")).toBeVisible();
  await userEvent.type(screen.getByLabelText("Email"), "ada@sunrise.example");
  expect(screen.queryByText("Enter a valid email address.")).toBeNull();
  expect(screen.getByText("Enter your number.")).toBeVisible();
});
