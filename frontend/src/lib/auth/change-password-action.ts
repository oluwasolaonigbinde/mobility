"use server";

import { publicActionError } from "@/lib/api/public-action-error";
import { headers } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { createRelayedApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { roleHome } from "@/lib/auth/current-user";
import { loginClientIpHeader } from "@/lib/auth/client-ip";
import { CHANGE_PASSWORD_COPY, changePasswordSchema } from "@/lib/auth/password-rules";
import { getSessionToken, setSessionCookie } from "@/lib/auth/session";
import { env } from "@/lib/env";

export interface ChangePasswordState {
  error?: string;
  done?: string;
  fieldErrors?: Partial<Record<"currentPassword" | "newPassword" | "confirmPassword", string>>;
}

/** `forced`: the person was stopped until they changed it, so they go on to their home page. */
export async function changePasswordAction(
  forced: boolean,
  _previous: ChangePasswordState,
  formData: FormData,
): Promise<ChangePasswordState> {
  const parsed = changePasswordSchema.safeParse({
    currentPassword: formData.get("currentPassword"),
    newPassword: formData.get("newPassword"),
    confirmPassword: formData.get("confirmPassword"),
  });
  if (!parsed.success) {
    const fields = parsed.error.flatten().fieldErrors;
    return {
      fieldErrors: {
        currentPassword: fields.currentPassword?.[0],
        newPassword: fields.newPassword?.[0],
        confirmPassword: fields.confirmPassword?.[0],
      },
    };
  }

  let home: string;
  try {
    const ip = loginClientIpHeader(await headers(), env().LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER);
    const api = createRelayedApiClient(await getSessionToken(), ip);
    const { data } = await api.POST("/api/v1/auth/change-password", {
      body: {
        current_password: parsed.data.currentPassword,
        new_password: parsed.data.newPassword,
      },
    });
    if (!data) return { error: CHANGE_PASSWORD_COPY.changeUnconfirmed };
    await setSessionCookie(data.access_token, data.expires_in);
    home = roleHome(data.user.role);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) {
      if (error.status === 429) return { error: CHANGE_PASSWORD_COPY.changeTooManyAttempts };
      if (error.code === "CURRENT_PASSWORD_INCORRECT") {
        return { fieldErrors: { currentPassword: CHANGE_PASSWORD_COPY.currentPasswordWrong } };
      }
      return { error: publicActionError(error) };
    }
    return { error: CHANGE_PASSWORD_COPY.changeUnconfirmed };
  }
  if (forced) redirect(home);
  return { done: CHANGE_PASSWORD_COPY.changed };
}
