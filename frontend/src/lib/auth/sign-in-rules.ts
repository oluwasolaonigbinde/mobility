import { z } from "zod";
import { ApiError } from "@/lib/api/errors";

// Sign-in and sign-out rules and wording. No framework imports, so the website
// and the driver app share them.

export const SIGN_IN_COPY = {
  emailInvalid: "Enter a valid email address.",
  passwordMissing: "Enter your password.",
  invalidCredentials: "Invalid email or password, or the account is not active.",
  signInUnavailable: "Sign-in is temporarily unavailable. Try again.",
  unreachable: "We couldn't sign you in. Check your connection and try again.",
  tooManyAttempts: (seconds: unknown) => {
    const minutes = Math.ceil(Number(seconds) / 60);
    const wait = !(minutes > 0)
      ? "a few minutes"
      : minutes === 1
        ? "1 minute"
        : `${minutes} minutes`;
    return `Too many attempts. Try again in ${wait}.`;
  },
} as const;

export const SIGN_OUT_UNCONFIRMED =
  "We couldn't confirm you're signed out on every device. Try again.";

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
