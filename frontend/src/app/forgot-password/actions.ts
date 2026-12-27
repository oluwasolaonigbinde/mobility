"use server";

import { unstable_rethrow } from "next/navigation";

import { headers } from "next/headers";
import { createLoginApiClient } from "@/lib/api/client";
import { publicActionError } from "@/lib/api/public-action-error";
import { loginClientIpHeader } from "@/lib/auth/client-ip";
import {
  PASSWORD_RESET_COPY,
  PASSWORD_RESET_REQUEST_ERRORS,
  passwordResetRequestSchema,
} from "@/lib/auth/password-rules";
import { env } from "@/lib/env";

export interface PasswordResetRequestState {
  error?: string;
  /** What is wrong with the typed address, shown under it. */
  emailError?: string;
  done?: string;
  email?: string;
}

export async function requestPasswordResetAction(
  _previous: PasswordResetRequestState,
  formData: FormData,
): Promise<PasswordResetRequestState> {
  const parsed = passwordResetRequestSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return {
      emailError: parsed.error.flatten().fieldErrors.email?.[0] ?? PASSWORD_RESET_COPY.emailInvalid,
      email: String(formData.get("email") ?? ""),
    };
  }
  try {
    const config = env();
    const clientIp = loginClientIpHeader(
      await headers(),
      config.LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER,
    );
    await createLoginApiClient(clientIp).POST("/api/v1/auth/password-reset/request", {
      body: { email: parsed.data.email },
    });
  } catch (error) {
    unstable_rethrow(error);
    return {
      error: publicActionError(
        error,
        PASSWORD_RESET_REQUEST_ERRORS,
        PASSWORD_RESET_COPY.requestUnavailable,
      ),
      email: parsed.data.email,
    };
  }
  return {
    done: PASSWORD_RESET_COPY.requestDone,
    email: parsed.data.email,
  };
}
