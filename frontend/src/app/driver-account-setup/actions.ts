"use server";

import { unstable_rethrow } from "next/navigation";

import { createApiClient } from "@/lib/api/client";
import { publicActionError } from "@/lib/api/public-action-error";
import {
  ACCOUNT_SETUP_COPY,
  ACCOUNT_SETUP_ERRORS,
  accountSetupSchema,
} from "@/lib/auth/account-setup-rules";

export interface DriverAccountSetupState {
  error?: string;
  done?: string;
}

export async function completeDriverAccountSetupAction(
  _previous: DriverAccountSetupState,
  formData: FormData,
): Promise<DriverAccountSetupState> {
  const parsed = accountSetupSchema.safeParse({
    token: formData.get("token"),
    newPassword: formData.get("new_password"),
    confirmPassword: formData.get("confirm_password"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? ACCOUNT_SETUP_COPY.checkFields };
  }

  try {
    await createApiClient().POST("/api/v1/auth/driver-account-setup/complete", {
      body: { token: parsed.data.token, new_password: parsed.data.newPassword },
    });
  } catch (error) {
    unstable_rethrow(error);
    return {
      error: publicActionError(error, ACCOUNT_SETUP_ERRORS, ACCOUNT_SETUP_COPY.unavailable),
    };
  }

  return { done: ACCOUNT_SETUP_COPY.done };
}
