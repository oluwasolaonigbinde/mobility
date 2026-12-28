import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requestPasswordResetAction = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ requestPasswordResetAction }));

import ForgotPasswordPage from "./page";

const genericResponse =
  "If that email has an account, we've sent a link to reset your password. Check your inbox.";

describe("password reset request page", () => {
  beforeEach(() => requestPasswordResetAction.mockReset());

  it("explains the request and links back to sign in", () => {
    render(<ForgotPasswordPage />);
    expect(screen.getByRole("heading", { name: "Reset your password" })).toBeTruthy();
    expect(
      screen.getByText("Enter your email and we’ll send you a link to choose a new password."),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to sign in" })).toHaveAttribute("href", "/login");
  });

  it("submits the email and shows only the generic confirmation", async () => {
    requestPasswordResetAction.mockResolvedValue({ done: genericResponse });
    const user = userEvent.setup();
    render(<ForgotPasswordPage />);
    await user.type(screen.getByLabelText("Email"), "ada@example.com");
    await user.click(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(genericResponse);
    expect(screen.queryByRole("alert")).toBeNull();
    // Nothing left to send twice: only a way to start again, or go back.
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByText(/Enter your email/)).toBeNull();
    expect(screen.getByRole("button", { name: "Use a different email" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to sign in" })).toBeVisible();
    expect((requestPasswordResetAction.mock.calls[0]![1] as FormData).get("email")).toBe(
      "ada@example.com",
    );
  });

  it("shows a validation refusal and keeps the entered email", async () => {
    requestPasswordResetAction.mockResolvedValue({
      emailError: "Enter a valid email address.",
      email: "not-an-email",
    });
    const user = userEvent.setup();
    render(<ForgotPasswordPage />);
    await user.type(screen.getByLabelText("Email"), "not-an-email");
    await user.click(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a valid email address.");
    expect(screen.getByLabelText("Email")).toHaveValue("not-an-email");
    expect(screen.getByLabelText("Email")).toHaveAccessibleDescription(
      "Enter a valid email address.",
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("gives a mail link when resets are off, as this person has no Help page", async () => {
    requestPasswordResetAction.mockResolvedValue({
      error: "Password reset isn't available right now. Contact Terrax Media.",
    });
    render(<ForgotPasswordPage />);
    await userEvent.click(screen.getByRole("button", { name: "Email me a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Contact Terrax Media.");
    expect(screen.getByRole("link", { name: "Terrax Media" })).toHaveAttribute(
      "href",
      "mailto:terraxmediacompany@gmail.com",
    );
  });
});
