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
  for (const [seconds, wait] of [
    [840, "14 minutes"],
    [61, "2 minutes"],
    [60, "1 minute"],
    [30, "1 minute"],
    [undefined, "a few minutes"],
  ])
    expect(signInFailureMessage(apiError(429, { retry_after_seconds: seconds }))).toBe(
      `Too many attempts. Try again in ${wait}.`,
    );
  expect(signInFailureMessage(apiError(401))).toBe(SIGN_IN_COPY.invalidCredentials);
  expect(signInFailureMessage(apiError(403))).toBe(SIGN_IN_COPY.invalidCredentials);
  expect(signInFailureMessage(apiError(503))).toBe(SIGN_IN_COPY.signInUnavailable);
  expect(signInFailureMessage(new TypeError("fetch failed"))).toBe(SIGN_IN_COPY.unreachable);
});
