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

/** Each emailed link's endpoint and wording. `expired` is the code that needs a new link. */
const FLOWS = {
  reset: {
    path: "/api/v1/auth/password-reset/complete",
    expired: "PASSWORD_RESET_INVALID",
    errors: PASSWORD_RESET_COMPLETE_ERRORS,
    failed: PASSWORD_RESET_COPY.resetFailed,
    done: PASSWORD_RESET_COPY.resetDone,
  },
  invite: {
    path: "/api/v1/auth/advertiser-invite/complete",
    // Only staff can send a new invite.
    expired: undefined,
    errors: {
      ...PASSWORD_RESET_COMPLETE_ERRORS,
      ADVERTISER_INVITE_INVALID:
        "This invite link is invalid, expired, or already used. Ask Terrax Media for a new invite.",
    },
    failed: "The invite couldn't be completed. Ask Terrax Media for a new invite.",
    done: "Your login is ready. Sign in with your new password.",
  },
  registration: {
    path: "/api/v1/auth/advertiser-registration/complete",
    expired: "ADVERTISER_REGISTRATION_INVALID",
    errors: {
      ...PASSWORD_RESET_COMPLETE_ERRORS,
      ADVERTISER_REGISTRATION_INVALID: "This link is no longer valid.",
    },
    failed: "We couldn't finish your registration. Please try again.",
    done: "Your company is registered. Sign in with your new password.",
  },
} as const;

export async function completePasswordResetAction(
  _previous: PasswordResetCompleteState,
  formData: FormData,
): Promise<PasswordResetCompleteState> {
  return completePasswordAction(formData, "reset");
}

export async function completeAdvertiserInviteAction(
  _previous: PasswordResetCompleteState,
  formData: FormData,
): Promise<PasswordResetCompleteState> {
  return completePasswordAction(formData, "invite");
}

export async function completeRegistrationAction(
  _previous: PasswordResetCompleteState,
  formData: FormData,
): Promise<PasswordResetCompleteState> {
  return completePasswordAction(formData, "registration");
}

async function completePasswordAction(
  formData: FormData,
  purpose: keyof typeof FLOWS,
): Promise<PasswordResetCompleteState> {
  const flow = FLOWS[purpose];
  const parsed = passwordResetCompleteSchema.safeParse({
    token: formData.get("token"),
    newPassword: formData.get("new_password"),
    confirmPassword: formData.get("confirm_password"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? PASSWORD_RESET_COPY.checkFields };
  }
  try {
    await createApiClient().POST(flow.path, {
      body: { token: parsed.data.token, new_password: parsed.data.newPassword },
    });
  } catch (error) {
    unstable_rethrow(error);
    return {
      ...(error instanceof ApiError && error.code === flow.expired ? { requestNewLink: true } : {}),
      error: publicActionError(error, flow.errors, flow.failed),
    };
  }
  return { done: flow.done };
}
