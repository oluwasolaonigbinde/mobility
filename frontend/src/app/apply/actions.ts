"use server";

import { unstable_rethrow } from "next/navigation";

import { headers } from "next/headers";
import { createLoginApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { publicActionError } from "@/lib/api/public-action-error";
import {
  APPLICATION_COPY,
  APPLICATION_ERRORS,
  ONBOARDING_ACCESS_ERRORS,
  parseApplication,
  parseOnboardingAccess,
  refusedPhone,
  typedContactValues,
  type ApplicationFieldErrors,
  type TypedContact,
} from "@/lib/apply/application-rules";
import { loginClientIpHeader } from "@/lib/auth/client-ip";
import { env } from "@/lib/env";

export interface DriverApplicationState {
  error?: string;
  fieldErrors?: ApplicationFieldErrors;
  /** The address the next link goes to, once the application is sent. */
  sentTo?: string;
  /** What was typed, for a failed send and for sending again from a different email. */
  values?: TypedContact;
}

function typedValues(formData: FormData): DriverApplicationState["values"] {
  return typedContactValues((name) => formData.get(name), formData.getAll("usual_areas"));
}

export interface DriverOnboardingAccessState {
  error?: string;
  /** What is wrong with the typed address, shown under it. */
  emailError?: string;
  done?: string;
  email?: string;
}

export async function submitDriverApplicationAction(
  _previous: DriverApplicationState,
  formData: FormData,
): Promise<DriverApplicationState> {
  const parsed = parseApplication({
    email: formData.get("email"),
    full_name: formData.get("full_name"),
    phone: formData.get("phone"),
    usual_areas: formData.getAll("usual_areas"),
    country_code: formData.get("country_code"),
    fleet_code: formData.get("fleet_code"),
  });
  if (!parsed.success) {
    return { fieldErrors: parsed.fieldErrors, values: typedValues(formData) };
  }

  try {
    const clientIp = loginClientIpHeader(
      await headers(),
      env().LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER,
    );
    // Sign-up limits count per visitor (D216): pass on the edge's address.
    const { data } = await createLoginApiClient(clientIp).POST("/api/v1/auth/register-driver", {
      body: parsed.data,
    });
    if (!data) return { error: APPLICATION_COPY.sendFailed, values: typedValues(formData) };
    return {
      sentTo: parsed.data.email,
      values: typedContactValues(
        (name) => (name === "email" ? "" : formData.get(name)),
        formData.getAll("usual_areas"),
      ),
    };
  } catch (error) {
    unstable_rethrow(error);
    const fieldErrors = refusedPhone(error);
    if (fieldErrors) return { fieldErrors, values: typedValues(formData) };
    return {
      values: typedValues(formData),
      error:
        error instanceof ApiError
          ? publicActionError(error, APPLICATION_ERRORS, APPLICATION_COPY.sendFailed)
          : APPLICATION_COPY.noConnection,
    };
  }
}

export async function requestDriverOnboardingAccessAction(
  _previous: DriverOnboardingAccessState,
  formData: FormData,
): Promise<DriverOnboardingAccessState> {
  const parsed = parseOnboardingAccess(formData.get("email"));
  if (!parsed.success) {
    return { emailError: parsed.error, email: String(formData.get("email") ?? "") };
  }

  try {
    const config = env();
    const clientIp = loginClientIpHeader(
      await headers(),
      config.LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER,
    );
    await createLoginApiClient(clientIp).POST("/api/v1/auth/driver-onboarding-access/request", {
      body: { email: parsed.email },
    });
  } catch (caught) {
    unstable_rethrow(caught);
    return {
      error: publicActionError(caught, ONBOARDING_ACCESS_ERRORS, APPLICATION_COPY.linkFailed),
      email: parsed.email,
    };
  }

  return { done: APPLICATION_COPY.linkSent, email: parsed.email };
}
