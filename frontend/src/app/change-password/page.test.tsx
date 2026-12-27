import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ user: vi.fn(), change: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/lib/auth/current-user", () => ({
  getCurrentUser: mocks.user,
  roleHome: (role: string) => `/${role}`,
}));
vi.mock("@/lib/auth/change-password-action", () => ({ changePasswordAction: mocks.change }));

import DriverChangePasswordPage from "../driver/change-password/page";
import ChangePasswordPage from "./page";

const signedIn = (role: string, must_change_password = false) =>
  mocks.user.mockResolvedValue({ user: { role, must_change_password } });

beforeEach(() => mocks.change.mockReset());

const PAGES = [
  {
    role: "advertiser",
    Page: ChangePasswordPage,
    why: "Replace the temporary password before continuing.",
    back: ["Back to Cardvert", "/advertiser"],
  },
  {
    role: "driver",
    Page: DriverChangePasswordPage,
    why: "Set your own password before starting a trip.",
    back: ["Back to Profile", "/driver/profile"],
  },
] as const;

it.each(PAGES)("stops a $role until the temporary password goes", async ({ role, Page, why }) => {
  signedIn(role, true);
  mocks.change.mockResolvedValue({});
  render(await Page());
  expect(screen.getByRole("heading", { level: 1, name: "Change password" })).toBeVisible();
  expect(screen.getByText(why)).toBeVisible();
  expect(screen.queryByRole("link", { name: /^Back to/ })).toBeNull();
  // Signing out stays possible.
  expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Change password" }));
  expect(mocks.change.mock.calls[0]![0]).toBe(true);
});

it.each(PAGES)("tells a $role the password is changed, and stays", async ({ role, Page, back }) => {
  signedIn(role);
  mocks.change.mockResolvedValue({ done: "Your password is changed." });
  render(await Page());
  expect(screen.getByText("At least 12 characters")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Change password" }));
  expect(mocks.change.mock.calls[0]![0]).toBe(false);
  expect(await screen.findByRole("status")).toHaveTextContent("Your password is changed.");
  expect(screen.queryByLabelText("New password")).toBeNull();
  expect(screen.getByRole("link", { name: back[0] })).toHaveAttribute("href", back[1]);
});

it("sends each person to their own page", async () => {
  mocks.user.mockResolvedValue(null);
  await expect(ChangePasswordPage()).rejects.toThrow("redirect:/login");
  await expect(DriverChangePasswordPage()).rejects.toThrow("redirect:/login");
  signedIn("driver");
  await expect(ChangePasswordPage()).rejects.toThrow("redirect:/driver/change-password");
  signedIn("fleet_owner");
  await expect(DriverChangePasswordPage()).rejects.toThrow("redirect:/fleet_owner");
});
