import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), cookie: vi.fn(), redirect: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: mocks.redirect,
}));
vi.mock("@/lib/auth/session", () => ({
  setSessionCookie: mocks.cookie,
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));

import { setLinkPasswordAction } from "./actions";

function passwordForm(change: Record<string, string> = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    token: "one-use-token",
    new_password: "replacement-password",
    confirm_password: "replacement-password",
    ...change,
  }))
    form.set(name, value);
  return form;
}

const LINKS = [
  {
    purpose: "reset",
    path: "/api/v1/auth/password-reset/complete",
    done: "Your password is changed. Sign in with it.",
    code: "PASSWORD_RESET_INVALID",
    dead: "This link has expired or was already used.",
  },
  {
    purpose: "invite",
    path: "/api/v1/auth/advertiser-invite/complete",
    done: "Your login is ready. Sign in with your new password.",
    code: "ADVERTISER_INVITE_INVALID",
    dead: "This link has expired or was already used. Ask Terrax Media for a new invite.",
  },
  {
    purpose: "registration",
    path: "/api/v1/auth/company-registration/complete",
    done: "You're registered. Sign in with your new password.",
    code: "COMPANY_REGISTRATION_INVALID",
    dead: "This link has expired or was already used.",
  },
  {
    purpose: "driver",
    path: "/api/v1/auth/driver-account-setup/complete",
    done: "Your account is ready. Sign in with your new password.",
    code: "DRIVER_ACCOUNT_SETUP_INVALID",
    dead: "This link has expired or was already used. If you've set your password, sign in. If not, contact Terrax Media.",
  },
] as const;

describe.each(LINKS)("the $purpose link", ({ purpose, path, done, code, dead }) => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.post.mockReset().mockResolvedValue({ data: { message: "private service detail" } });
  });

  it("sets the password at its own endpoint, with no automatic sign-in", async () => {
    await expect(setLinkPasswordAction(purpose, {}, passwordForm())).resolves.toEqual({ done });
    expect(mocks.post).toHaveBeenCalledWith(path, {
      body: { token: "one-use-token", new_password: "replacement-password" },
    });
  });

  it("says a used, expired or refused link is dead, without the server's words", async () => {
    mocks.post.mockRejectedValue(
      new ApiError(400, { code, message: "application 42 was rejected and token row 7 replayed" }),
    );
    await expect(setLinkPasswordAction(purpose, {}, passwordForm())).resolves.toEqual({
      linkDead: true,
      error: dead,
    });
  });

  it("puts a short or different password under its field, without spending the link", async () => {
    const short = { new_password: "short", confirm_password: "short" };
    await expect(setLinkPasswordAction(purpose, {}, passwordForm(short))).resolves.toEqual({
      fieldErrors: { newPassword: "Use at least 12 characters." },
    });
    const different = { confirm_password: "a different long password" };
    await expect(setLinkPasswordAction(purpose, {}, passwordForm(different))).resolves.toEqual({
      fieldErrors: { confirmPassword: "The passwords don't match." },
    });
    expect(mocks.post).not.toHaveBeenCalled();

    mocks.post.mockRejectedValue(new ApiError(400, { code: "PASSWORD_TOO_SHORT", message: "x" }));
    await expect(setLinkPasswordAction(purpose, {}, passwordForm())).resolves.toEqual({
      fieldErrors: { newPassword: "Use at least 12 characters." },
    });
  });

  it("keeps the link for another try when the service is down", async () => {
    mocks.post.mockRejectedValue(new TypeError("fetch failed"));
    const state = await setLinkPasswordAction(purpose, {}, passwordForm());
    expect(state.linkDead).toBeUndefined();
    expect(state.error).toBe(
      purpose === "registration"
        ? "We couldn't finish your registration. Try again."
        : "We couldn't set your password. Try again.",
    );
  });
});

it("refuses a form without a usable token before any request", async () => {
  mocks.post.mockReset();
  await expect(setLinkPasswordAction("reset", {}, passwordForm({ token: " " }))).resolves.toEqual({
    error: "Check the password fields.",
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it.each([
  ["advertiser", "/advertiser"],
  ["fleet_owner", "/fleet"],
])("signs a newly registered %s in and opens their home (D241)", async (role, home) => {
  mocks.post.mockReset().mockResolvedValue({
    data: { access_token: "session", expires_in: 3600, user: { role } },
  });
  const state = await setLinkPasswordAction("registration", {}, passwordForm());
  expect(mocks.cookie).toHaveBeenCalledWith("session", 3600);
  expect(mocks.redirect).toHaveBeenCalledWith(home);
  // The browser never sees the session itself.
  expect(JSON.stringify(state)).not.toContain('"session"');
});

it("signs nobody in when the registration link is dead", async () => {
  mocks.cookie.mockClear();
  mocks.redirect.mockClear();
  mocks.post
    .mockReset()
    .mockRejectedValue(new ApiError(400, { code: "COMPANY_REGISTRATION_INVALID", message: "x" }));
  const state = await setLinkPasswordAction("registration", {}, passwordForm());
  expect(state.linkDead).toBe(true);
  expect(mocks.cookie).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});
