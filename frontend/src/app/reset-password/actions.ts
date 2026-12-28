"use server";

import { redirect, unstable_rethrow } from "next/navigation";

import { ACCOUNT_SETUP_COPY } from "@/lib/auth/account-setup-rules";
import { roleHome } from "@/lib/auth/current-user";
import { setSessionCookie } from "@/lib/auth/session";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { publicActionError } from "@/lib/api/public-action-error";
import {
  NEW_PASSWORD_TOO_SHORT,
  PASSWORD_RESET_COPY,
  newPasswordRefusal,
  passwordResetCompleteSchema,
  type NewPasswordRefusal,
} from "@/lib/auth/password-rules";

export interface PasswordLinkState extends NewPasswordRefusal {
  /** The link can't be used any more, so there is no form to try again. */
  linkDead?: boolean;
  done?: string;
}

/** Each emailed link's endpoint and wording. `dead` is the code of a link that no longer works. */
const FLOWS = {
  reset: {
    path: "/api/v1/auth/password-reset/complete",
    dead: "PASSWORD_RESET_INVALID",
    deadText: PASSWORD_RESET_COPY.linkInvalid,
    failed: PASSWORD_RESET_COPY.resetFailed,
    done: PASSWORD_RESET_COPY.resetDone,
  },
  invite: {
    path: "/api/v1/auth/advertiser-invite/complete",
    dead: "ADVERTISER_INVITE_INVALID",
    // Only staff can send a new invite.
    deadText: `${PASSWORD_RESET_COPY.linkInvalid} Ask Terrax Media for a new invite.`,
    failed: PASSWORD_RESET_COPY.resetFailed,
    done: "Your login is ready. Sign in with your new password.",
  },
  registration: {
    path: "/api/v1/auth/company-registration/complete",
    dead: "COMPANY_REGISTRATION_INVALID",
    deadText: PASSWORD_RESET_COPY.linkInvalid,
    failed: "We couldn't finish your registration. Try again.",
    // Only when the session couldn't be kept: registering signs the person in.
    done: "You're registered. Sign in with your new password.",
  },
  driver: {
    path: "/api/v1/auth/driver-account-setup/complete",
    dead: "DRIVER_ACCOUNT_SETUP_INVALID",
    deadText: ACCOUNT_SETUP_COPY.linkInvalid,
    failed: PASSWORD_RESET_COPY.resetFailed,
    done: ACCOUNT_SETUP_COPY.done,
  },
} as const;
export type PasswordLinkPurpose = keyof typeof FLOWS;

/** Sets the password an emailed link is for. Only finishing a registration signs anyone in (D241). */
export async function setLinkPasswordAction(
  purpose: PasswordLinkPurpose,
  _previous: PasswordLinkState,
  formData: FormData,
): Promise<PasswordLinkState> {
  const flow = FLOWS[purpose];
  const parsed = passwordResetCompleteSchema.safeParse({
    token: formData.get("token"),
    newPassword: formData.get("new_password"),
    confirmPassword: formData.get("confirm_password"),
  });
  if (!parsed.success) return newPasswordRefusal(parsed.error);
  let home: string | undefined;
  try {
    const { data } = await createApiClient().POST(flow.path, {
      body: { token: parsed.data.token, new_password: parsed.data.newPassword },
    });
    if (data && "access_token" in data) {
      await setSessionCookie(data.access_token, data.expires_in);
      home = roleHome(data.user.role);
    }
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError && error.code === "PASSWORD_TOO_SHORT")
      return NEW_PASSWORD_TOO_SHORT;
    return {
      ...(error instanceof ApiError && error.code === flow.dead ? { linkDead: true } : {}),
      error: publicActionError(error, { [flow.dead]: flow.deadText }, flow.failed),
    };
  }
  if (home) redirect(home);
  return { done: flow.done };
}
