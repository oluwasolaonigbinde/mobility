import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LoginForm } from "./login-form";
import type { LoginState } from "./actions";

const actionState = vi.hoisted(() => ({ state: {} as LoginState, pending: false }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useActionState: () => [actionState.state, () => undefined, actionState.pending],
}));

vi.mock("./actions", () => ({
  demoLoginAction: vi.fn(),
  loginAction: vi.fn(),
}));

describe("LoginForm", () => {
  it.each([undefined, "admin"] as const)(
    "preserves the return input for %s sign-in",
    (demoLoginRole) => {
      const { container } = render(
        <LoginForm demoLoginRole={demoLoginRole} from="/admin/campaigns/123" />,
      );
      expect(container.querySelector('input[name="from"]')).toHaveValue("/admin/campaigns/123");
    },
  );
  beforeEach(() => {
    actionState.state = {};
    actionState.pending = false;
  });
  it.each(["advertiser", "driver", "admin"] as const)(
    "shows one-click access without credential fields for %s",
    (demoLoginRole) => {
      render(<LoginForm demoLoginRole={demoLoginRole} />);

      expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
      expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(/demo|synthetic/i);
    },
  );

  it("shows the typed email again after a failed sign-in and leaves the password empty", () => {
    actionState.state = {
      email: "person@example.test",
      error: "Invalid email or password, or the account is not active.",
    };
    render(<LoginForm />);
    expect(screen.getByLabelText("Email")).toHaveValue("person@example.test");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("shows and hides the typed password with the eye button", () => {
    render(<LoginForm />);
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password).toHaveAttribute("type", "password");
  });

  it.each([undefined, "advertiser"] as const)(
    "keeps sign-in errors and pending state visible for %s",
    (demoLoginRole) => {
      actionState.state = {
        error: "Could not sign in.",
        fieldErrors: { email: "Enter email", password: "Enter password" },
      };
      actionState.pending = true;
      render(<LoginForm demoLoginRole={demoLoginRole} />);
      expect(screen.getByText("Could not sign in.")).toHaveAttribute("role", "alert");
      expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();
      if (!demoLoginRole) {
        expect(screen.getByText("Enter email")).toBeInTheDocument();
        expect(screen.getByText("Enter password")).toBeInTheDocument();
      }
    },
  );
});
