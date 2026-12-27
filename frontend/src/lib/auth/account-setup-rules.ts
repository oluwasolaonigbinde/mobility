import { z } from "zod";

// Driver account setup rules and wording (`app/driver-account-setup`). No framework
// imports, so the website and the driver app share them.

export const ACCOUNT_SETUP_COPY = {
  linkIncomplete: "This link is incomplete. Ask Terrax for a new account setup email.",
  passwordShort: "Use at least 12 characters.",
  passwordsDiffer: "The passwords don't match.",
  checkFields: "Check the password fields.",
  unavailable: "Account setup is temporarily unavailable. Try again later.",
  done: "Account setup completed. Sign in with your new password.",
} as const;

export const accountSetupSchema = z
  .object({
    token: z.string().trim().min(1).max(512),
    newPassword: z.string().min(12, ACCOUNT_SETUP_COPY.passwordShort),
    confirmPassword: z.string(),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ["confirmPassword"],
    message: ACCOUNT_SETUP_COPY.passwordsDiffer,
  });

/** Setup refusals by API error code; anything else is `unavailable`. */
export const ACCOUNT_SETUP_ERRORS = {
  DRIVER_ACCOUNT_SETUP_INVALID: "This link has expired or has already been used.",
  PASSWORD_TOO_SHORT: ACCOUNT_SETUP_COPY.passwordShort,
} as const;
