import { z } from "zod";
import { ApiError } from "@/lib/api/errors";

// Sign-in and sign-out rules and wording. No framework imports, so the website
// and the driver app share them.

export const SIGN_IN_COPY = {
  emailInvalid: "Enter a valid email address",
  passwordMissing: "Enter your password",
  invalidCredentials: "Invalid email or password, or the account is not active.",
  signInUnavailable: "Sign-in is temporarily unavailable. Please try again.",
  unreachable: "Could not reach the server. Please try again.",
  tooManyAttempts: (seconds: unknown) =>
    `Too many attempts. Try again in ${String(seconds ?? "a few")} seconds.`,
} as const;

export const SIGN_OUT_UNCONFIRMED =
  "Sign-out on every device could not be confirmed. Please try again.";

export const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email(SIGN_IN_COPY.emailInvalid),
  password: z.string().min(1, SIGN_IN_COPY.passwordMissing),
});

/** A refused or failed sign-in. The API does not say whether the email exists; neither does this. */
export function signInFailureMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return SIGN_IN_COPY.unreachable;
  if (error.status === 429) return SIGN_IN_COPY.tooManyAttempts(error.details?.retry_after_seconds);
  if (error.status === 401 || error.status === 403) return SIGN_IN_COPY.invalidCredentials;
  return SIGN_IN_COPY.signInUnavailable;
}
