"use server";

import { unstable_rethrow } from "next/navigation";

import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { publicActionError } from "@/lib/api/public-action-error";
import {
  PASSWORD_RESET_COMPLETE_ERRORS,
  PASSWORD_RESET_COPY,
  passwordResetCompleteSchema,
} from "@/lib/auth/password-rules";

export interface PasswordResetCompleteState {
  error?: string;
  requestNewLink?: boolean;
  done?: string;
}

export async function completePasswordResetAction(
  _previous: PasswordResetCompleteState,
  formData: FormData,
): Promise<PasswordResetCompleteState> {
  return completePasswordAction(formData, false);
}

export async function completeAdvertiserInviteAction(
  _previous: PasswordResetCompleteState,
  formData: FormData,
): Promise<PasswordResetCompleteState> {
  return completePasswordAction(formData, true);
}

async function completePasswordAction(
  formData: FormData,
  invite: boolean,
): Promise<PasswordResetCompleteState> {
  const parsed = passwordResetCompleteSchema.safeParse({
    token: formData.get("token"),
    newPassword: formData.get("new_password"),
    confirmPassword: formData.get("confirm_password"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? PASSWORD_RESET_COPY.checkFields };
  }
  try {
    await createApiClient().POST(
      invite ? "/api/v1/auth/advertiser-invite/complete" : "/api/v1/auth/password-reset/complete",
      {
        body: { token: parsed.data.token, new_password: parsed.data.newPassword },
      },
    );
  } catch (error) {
    unstable_rethrow(error);
    return {
      ...(!invite && error instanceof ApiError && error.code === "PASSWORD_RESET_INVALID"
        ? { requestNewLink: true }
        : {}),
      error: publicActionError(
        error,
        {
          ...PASSWORD_RESET_COMPLETE_ERRORS,
          ADVERTISER_INVITE_INVALID:
            "This invite link is invalid, expired, or already used. Ask Terrax Media for a new invite.",
        },
        invite
          ? "The invite couldn't be completed. Ask Terrax Media for a new invite."
          : PASSWORD_RESET_COPY.resetFailed,
      ),
    };
  }
  return {
    done: invite
      ? "Your login is ready. Sign in with your new password."
      : PASSWORD_RESET_COPY.resetDone,
  };
}
