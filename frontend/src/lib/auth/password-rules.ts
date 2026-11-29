import { z } from "zod";

// Change, forgot and reset password rules and wording. No framework imports, so
// the website and the driver app share them.

export const CHANGE_PASSWORD_COPY = {
  currentPasswordMissing: "Enter your current password",
  newPasswordShort: "Use at least 12 characters",
  confirmPasswordMissing: "Confirm your new password",
  passwordsDiffer: "Passwords do not match",
  currentPasswordWrong: "Current password is incorrect",
  changeTooManyAttempts: "Too many attempts. Please try again shortly.",
  emptyResponse: "Unexpected empty response from the server.",
} as const;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, CHANGE_PASSWORD_COPY.currentPasswordMissing),
    newPassword: z.string().min(12, CHANGE_PASSWORD_COPY.newPasswordShort),
    confirmPassword: z.string().min(1, CHANGE_PASSWORD_COPY.confirmPasswordMissing),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    message: CHANGE_PASSWORD_COPY.passwordsDiffer,
    path: ["confirmPassword"],
  });

export const PASSWORD_RESET_COPY = {
  emailInvalid: "Enter a valid email address",
  requestDone:
    "If that email has an account, we've sent a link to reset your password. Check your inbox.",
  requestUnavailable: "Password recovery is temporarily unavailable. Try again later.",
  linkIncomplete: "This reset link is incomplete. Request a new one.",
  linkInvalid: "This reset link is invalid, expired, or already used.",
  passwordShort: "Use at least 12 characters",
  passwordShortRefused: "Use at least 12 characters.",
  passwordsDiffer: "Passwords do not match",
  checkFields: "Check the password fields.",
  resetFailed: "The password could not be reset. Request a new link and try again.",
  resetDone: "Password reset completed. Sign in with your new password.",
} as const;

export const passwordResetRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(PASSWORD_RESET_COPY.emailInvalid),
});

/** "Forgot password" refusals by API error code; anything else is `requestUnavailable`. */
export const PASSWORD_RESET_REQUEST_ERRORS = {
  EMAIL_NOT_CONFIGURED: "Password reset isn't available right now. Please contact Terrax Media.",
  PASSWORD_RESET_RATE_LIMITED: "Too many requests. Wait before trying again.",
  RATE_LIMIT_UNAVAILABLE: PASSWORD_RESET_COPY.requestUnavailable,
} as const;

export const passwordResetCompleteSchema = z
  .object({
    token: z.string().trim().min(1).max(512),
    newPassword: z.string().min(12, PASSWORD_RESET_COPY.passwordShort),
    confirmPassword: z.string(),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ["confirmPassword"],
    message: PASSWORD_RESET_COPY.passwordsDiffer,
  });

/** Reset refusals by API error code; anything else is `resetFailed`. */
export const PASSWORD_RESET_COMPLETE_ERRORS = {
  PASSWORD_RESET_INVALID: PASSWORD_RESET_COPY.linkInvalid,
  PASSWORD_TOO_SHORT: PASSWORD_RESET_COPY.passwordShortRefused,
} as const;
