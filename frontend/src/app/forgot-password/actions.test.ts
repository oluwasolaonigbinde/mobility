import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/env", () => ({
  env: () => ({ LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER: undefined }),
}));
vi.mock("@/lib/api/client", () => ({
  createLoginApiClient: () => ({ POST: mocks.post }),
}));

import { requestPasswordResetAction } from "./actions";

describe("requestPasswordResetAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.post.mockResolvedValue({ data: { message: "backend wording" } });
  });

  it("returns the same generic success and preserves normalized input", async () => {
    const form = new FormData();
    form.set("email", " Driver@Example.com ");
    await expect(requestPasswordResetAction({}, form)).resolves.toEqual({
      done: "If that email has an account, we've sent a link to reset your password. Check your inbox.",
      email: "driver@example.com",
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/auth/password-reset/request", {
      body: { email: "driver@example.com" },
    });
  });

  it("refuses an invalid email before any request and keeps what was typed", async () => {
    const form = new FormData();
    form.set("email", "not-an-email");
    await expect(requestPasswordResetAction({}, form)).resolves.toEqual({
      error: "Enter a valid email address",
      email: "not-an-email",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("never exposes backend error text", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(500, { code: "INTERNAL", message: "smtp provider secret.internal" }),
    );
    const form = new FormData();
    form.set("email", "driver@example.com");
    const result = await requestPasswordResetAction({}, form);
    expect(result.email).toBe("driver@example.com");
    expect(result.error).not.toContain("smtp");
    expect(result.error).not.toContain("secret.internal");
  });
});

it("shows a fixed unavailable reply instead of promising mail when email is off", async () => {
  mocks.post.mockRejectedValue(
    new ApiError(503, { code: "EMAIL_NOT_CONFIGURED", message: "untrusted" }),
  );
  const form = new FormData();
  form.set("email", "person@example.test");
  expect(await requestPasswordResetAction({}, form)).toEqual({
    email: "person@example.test",
    error: "Password reset isn't available right now. Please contact Terrax Media.",
  });
});
