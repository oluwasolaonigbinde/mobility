import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  client: vi.fn(),
  setSessionCookie: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: mocks.redirect,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-client-ip": "203.0.113.9" }),
}));
vi.mock("@/lib/env", () => ({
  env: () => ({ LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER: true }),
}));
vi.mock("@/lib/api/client", () => ({ createRelayedApiClient: mocks.client }));
vi.mock("@/lib/auth/session", () => ({
  getSessionToken: vi.fn(async () => "bearer"),
  setSessionCookie: mocks.setSessionCookie,
}));
vi.mock("@/lib/auth/current-user", () => ({ roleHome: (role: string) => `/${role}` }));

import { changePasswordAction } from "./change-password-action";

function form(currentPassword: string, newPassword: string, confirmPassword: string) {
  const data = new FormData();
  data.set("currentPassword", currentPassword);
  data.set("newPassword", newPassword);
  data.set("confirmPassword", confirmPassword);
  return data;
}
const GOOD = "a long new password";

describe("changePasswordAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.client.mockReturnValue({ POST: mocks.post });
  });

  it("shows the field rules before any request", async () => {
    await expect(changePasswordAction(false, {}, form("", "short", ""))).resolves.toEqual({
      fieldErrors: {
        currentPassword: "Enter your current password.",
        newPassword: "Use at least 12 characters.",
        confirmPassword: "Confirm your new password.",
      },
    });
    await expect(
      changePasswordAction(false, {}, form("old", GOOD, "different text")),
    ).resolves.toEqual({
      fieldErrors: {
        currentPassword: undefined,
        newPassword: undefined,
        confirmPassword: "The passwords don't match.",
      },
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("stores the new session and says so, or goes home when the change was forced", async () => {
    mocks.post.mockResolvedValue({
      data: { access_token: "new", expires_in: 3600, user: { role: "driver" } },
    });
    await expect(changePasswordAction(false, {}, form("old", GOOD, GOOD))).resolves.toEqual({
      done: "Your password is changed.",
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
    await expect(changePasswordAction(true, {}, form("old", GOOD, GOOD))).rejects.toThrow(
      "redirect:/driver",
    );
    // The visitor's address goes with the attempt, so failures count against them alone.
    expect(mocks.client).toHaveBeenCalledWith("bearer", "203.0.113.9");
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/auth/change-password", {
      body: { current_password: "old", new_password: GOOD },
    });
    expect(mocks.setSessionCookie).toHaveBeenCalledWith("new", 3600);
  });

  it.each([
    [
      { data: undefined },
      { error: "We couldn't confirm your password change. Sign in again to check." },
    ],
    [
      new ApiError(429, { code: "RATE_LIMITED", message: "x" }),
      { error: "Too many attempts. Try again in a few minutes." },
    ],
    [
      new ApiError(400, { code: "CURRENT_PASSWORD_INCORRECT", message: "x" }),
      { fieldErrors: { currentPassword: "Your current password is incorrect." } },
    ],
    [
      new ApiError(500, { code: "INTERNAL", message: "backend secret" }),
      { error: "That didn't work. Try again." },
    ],
  ])("answers %j with fixed wording", async (reply, expected) => {
    if (reply instanceof ApiError) mocks.post.mockRejectedValue(reply);
    else mocks.post.mockResolvedValue(reply);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(changePasswordAction(false, {}, form("old", GOOD, GOOD))).resolves.toEqual(
      expected,
    );
  });

  it("says a change that got no answer is unconfirmed", async () => {
    mocks.post.mockRejectedValue(new TypeError("fetch failed"));
    await expect(changePasswordAction(false, {}, form("old", GOOD, GOOD))).resolves.toEqual({
      error: "We couldn't confirm your password change. Sign in again to check.",
    });
  });
});
