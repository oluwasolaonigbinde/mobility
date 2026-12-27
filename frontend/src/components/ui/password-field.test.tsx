import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { scrubClone } from "@/components/feedback/capture";
import { PasswordField, PasswordInput } from "./password-field";

describe("PasswordField", () => {
  it("shows and hides what was typed with the eye button", () => {
    render(<PasswordField label="New password" name="new_password" />);
    const field = screen.getByLabelText("New password");
    expect(field).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide password" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("keeps the label, error and disabled state of a Field", () => {
    render(
      <PasswordField
        label="Current password"
        name="currentPassword"
        error="Enter your password."
        disabled
      />,
    );
    const field = screen.getByLabelText("Current password");
    expect(field).toBeDisabled();
    expect(field).toHaveAccessibleDescription("Enter your password.");
    expect(screen.getByRole("button", { name: "Show password" })).toBeDisabled();
  });

  it("says its rule before anything is typed, and the error in its place", () => {
    const { rerender } = render(
      <PasswordField label="New password" hint="At least 12 characters" />,
    );
    const input = screen.getByLabelText("New password");
    expect(input).toHaveAccessibleDescription("At least 12 characters");
    rerender(
      <PasswordField label="New password" hint="At least 12 characters" error="Too short." />,
    );
    expect(input).toHaveAccessibleDescription("Too short.");
    expect(screen.queryByText("At least 12 characters")).toBeNull();
  });

  it("is a bare input for a form with its own label", () => {
    render(
      <>
        <label htmlFor="proof">Your current password</label>
        <PasswordInput id="proof" name="current_password" />
      </>,
    );
    expect(screen.getByLabelText("Your current password")).toHaveAttribute("type", "password");
  });

  it("keeps a shown password out of feedback screenshots and away from autocorrect", () => {
    const { container } = render(<PasswordField label="New password" name="new_password" />);
    const field = screen.getByLabelText("New password");
    fireEvent.change(field, { target: { value: "my secret password" } });
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    expect(field).toHaveAttribute("autocorrect", "off");
    expect(field).toHaveAttribute("autocapitalize", "none");
    expect(field).toHaveAttribute("spellcheck", "false");
    const clone = container.cloneNode(true) as HTMLElement;
    scrubClone(clone);
    expect(clone.querySelector("input")?.value).toBe("");
    expect(field).toHaveValue("my secret password");
  });
});
