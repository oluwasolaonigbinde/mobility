import { expect, it } from "vitest";
import {
  CHANGE_PASSWORD_COPY,
  PASSWORD_RESET_COPY,
  PASSWORD_RESET_REQUEST_ERRORS,
  changePasswordSchema,
  newPasswordRefusal,
  passwordResetCompleteSchema,
  passwordResetRequestSchema,
} from "./password-rules";

it("validates a password change with the website's wording", () => {
  const empty = changePasswordSchema.safeParse({
    currentPassword: "",
    newPassword: "short",
    confirmPassword: "",
  });
  // The web action and the app show the first message for each field.
  const fields = empty.error?.flatten().fieldErrors;
  expect(fields?.currentPassword?.[0]).toBe(CHANGE_PASSWORD_COPY.currentPasswordMissing);
  expect(fields?.newPassword?.[0]).toBe(CHANGE_PASSWORD_COPY.newPasswordShort);
  expect(fields?.confirmPassword?.[0]).toBe(CHANGE_PASSWORD_COPY.confirmPasswordMissing);
  const mismatch = changePasswordSchema.safeParse({
    currentPassword: "old",
    newPassword: "a long new password",
    confirmPassword: "another long password",
  });
  expect(mismatch.error?.flatten().fieldErrors).toEqual({
    confirmPassword: [CHANGE_PASSWORD_COPY.passwordsDiffer],
  });
});

it("validates a reset request and completion", () => {
  expect(passwordResetRequestSchema.parse({ email: " A@Example.com " })).toEqual({
    email: "a@example.com",
  });
  expect(passwordResetRequestSchema.safeParse({ email: "nope" }).error?.issues[0]?.message).toBe(
    PASSWORD_RESET_COPY.emailInvalid,
  );
  const base = { token: "t", newPassword: "a long new password", confirmPassword: "" };
  expect(
    passwordResetCompleteSchema.safeParse({
      ...base,
      newPassword: "short",
      confirmPassword: "short",
    }).error?.issues[0]?.message,
  ).toBe(PASSWORD_RESET_COPY.passwordShort);
  expect(passwordResetCompleteSchema.safeParse(base).error?.issues[0]?.message).toBe(
    PASSWORD_RESET_COPY.passwordsDiffer,
  );
  expect(
    passwordResetCompleteSchema.safeParse({
      ...base,
      token: "x".repeat(513),
      confirmPassword: base.newPassword,
    }).success,
  ).toBe(false);
});

it("names each refusal by API error code", () => {
  expect(PASSWORD_RESET_REQUEST_ERRORS.RATE_LIMIT_UNAVAILABLE).toBe(
    PASSWORD_RESET_COPY.requestUnavailable,
  );
});

it("puts a refused new password's message under its field, and a bad token's below", () => {
  const good = "a long new password";
  const refusal = (input: { token: string; newPassword: string; confirmPassword: string }) =>
    newPasswordRefusal(passwordResetCompleteSchema.safeParse(input).error!);
  expect(refusal({ token: "t", newPassword: "short", confirmPassword: "short" })).toEqual({
    fieldErrors: { newPassword: PASSWORD_RESET_COPY.passwordShort },
  });
  expect(refusal({ token: "t", newPassword: good, confirmPassword: "" })).toEqual({
    fieldErrors: { confirmPassword: PASSWORD_RESET_COPY.passwordsDiffer },
  });
  expect(refusal({ token: "", newPassword: good, confirmPassword: good })).toEqual({
    error: PASSWORD_RESET_COPY.checkFields,
  });
});
