import { expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { SIGN_IN_COPY, credentialsSchema, signInFailureMessage } from "./sign-in-rules";

const apiError = (status: number, details?: Record<string, unknown>) =>
  new ApiError(status, { code: "X", message: "backend text", details });

it("validates sign-in fields with the website's wording", () => {
  const parsed = credentialsSchema.safeParse({ email: "nope", password: "" });
  expect(parsed.success).toBe(false);
  expect(parsed.error?.flatten().fieldErrors).toEqual({
    email: [SIGN_IN_COPY.emailInvalid],
    password: [SIGN_IN_COPY.passwordMissing],
  });
  expect(credentialsSchema.parse({ email: " A@Example.com ", password: "x" })).toEqual({
    email: "a@example.com",
    password: "x",
  });
});

it("maps every sign-in failure to fixed wording, never backend text", () => {
  expect(signInFailureMessage(apiError(429, { retry_after_seconds: 30 }))).toBe(
    "Too many attempts. Try again in 30 seconds.",
  );
  expect(signInFailureMessage(apiError(429))).toBe(
    "Too many attempts. Try again in a few seconds.",
  );
  expect(signInFailureMessage(apiError(401))).toBe(SIGN_IN_COPY.invalidCredentials);
  expect(signInFailureMessage(apiError(403))).toBe(SIGN_IN_COPY.invalidCredentials);
  expect(signInFailureMessage(apiError(503))).toBe(SIGN_IN_COPY.signInUnavailable);
  expect(signInFailureMessage(new TypeError("fetch failed"))).toBe(SIGN_IN_COPY.unreachable);
});
