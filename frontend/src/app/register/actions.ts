"use server";

import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { createLoginApiClient } from "@/lib/api/client";
import { publicActionError } from "@/lib/api/public-action-error";
import { loginClientIpHeader } from "@/lib/auth/client-ip";
import { env } from "@/lib/env";

const line = (missing: string, max: number) => z.string().trim().min(1, missing).max(max);
const schema = z.object({
  company_name: line("Enter your company name.", 255),
  contact_name: line("Enter your name.", 255),
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
  phone: z
    .string()
    .trim()
    .max(32)
    .regex(/^\+?([ ()./-]*[0-9]){7,15}$/, "Enter a phone number we can call."),
});

const FIELDS = ["company_name", "contact_name", "email", "phone"] as const;
type RegisterField = (typeof FIELDS)[number];

export interface RegisterCompanyState {
  /** The address to check, once it is sent. The answer is the same for every address. */
  sentTo?: string;
  error?: string;
  fieldErrors?: Partial<Record<RegisterField, string>>;
  /** What was typed, for a refusal and for registering again from a different email. */
  values?: Partial<Record<RegisterField, string>>;
}

/** Each kind of company's own request route (REQ-409); the form and the answer are the same. */
const ROUTES = {
  advertiser: "/api/v1/auth/register-advertiser",
  fleet: "/api/v1/auth/register-fleet",
} as const;
export type CompanyKind = keyof typeof ROUTES;

export async function registerCompanyAction(
  kind: CompanyKind,
  _previous: RegisterCompanyState,
  formData: FormData,
): Promise<RegisterCompanyState> {
  const values = Object.fromEntries(
    FIELDS.map((name) => {
      const value = formData.get(name);
      return [name, typeof value === "string" ? value.slice(0, 255) : ""];
    }),
  );
  const parsed = schema.safeParse(values);
  if (!parsed.success) {
    const errors = parsed.error.flatten().fieldErrors;
    return {
      values,
      fieldErrors: Object.fromEntries(FIELDS.map((name) => [name, errors[name]?.[0]])),
    };
  }
  try {
    // Sign-up limits count per visitor: pass on the edge's address.
    const clientIp = loginClientIpHeader(
      await headers(),
      env().LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER,
    );
    await createLoginApiClient(clientIp).POST(ROUTES[kind], {
      body: parsed.data,
    });
  } catch (error) {
    unstable_rethrow(error);
    return {
      values,
      error: publicActionError(
        error,
        {
          EMAIL_NOT_CONFIGURED: "Registration isn't available right now. Contact Terrax Media.",
          RATE_LIMITED: "Too many attempts. Try again in an hour.",
          VALIDATION_ERROR: "Check your details and try again.",
        },
        "We couldn't send your registration. Try again later.",
      ),
    };
  }
  return { sentTo: parsed.data.email, values: { ...values, email: "" } };
}
