"use server";

import { unstable_rethrow } from "next/navigation";

import { headers } from "next/headers";
import { z } from "zod";
import { createLoginApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { loginClientIpHeader } from "@/lib/auth/client-ip";
import { env } from "@/lib/env";

const text = (max: number, missing: string) =>
  z.string({ error: missing }).trim().min(1, missing).max(max);
const schema = z.object({
  company: text(160, "Enter your company."),
  contact_name: text(160, "Enter your name."),
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
  phone: z.string().trim().max(32),
  brief: z
    .string({ error: "Enter your question." })
    .trim()
    .min(1, "Enter your question.")
    .max(2000, "Shorten your question to 2,000 characters."),
});

export type EnquiryField = "company" | "contact_name" | "email" | "phone" | "brief";
export interface CampaignEnquiryState {
  submitted?: boolean;
  error?: string;
  fieldErrors?: Partial<Record<EnquiryField, string>>;
  values?: Partial<Record<EnquiryField, string>>;
}

export async function submitCampaignEnquiry(
  _previous: CampaignEnquiryState,
  formData: FormData,
): Promise<CampaignEnquiryState> {
  const raw = {
    company: formData.get("company"),
    contact_name: formData.get("contact_name"),
    email: formData.get("email"),
    phone: formData.get("phone") ?? "",
    brief: formData.get("brief"),
  };
  // Return only bounded text to preserve the form after failures, never File objects.
  const values = Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [
      key,
      typeof value === "string" ? value.slice(0, key === "brief" ? 2000 : 254) : "",
    ]),
  );
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const errors = parsed.error.flatten().fieldErrors;
    return {
      values,
      fieldErrors: Object.fromEntries(
        Object.entries(errors).map(([key, messages]) => [key, messages?.[0]]),
      ),
    };
  }
  try {
    const ip = loginClientIpHeader(await headers(), env().LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER);
    const { data } = await createLoginApiClient(ip).POST("/api/v1/campaign-enquiries", {
      body: parsed.data,
    });
    if (data?.status === "submitted") return { submitted: true };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError && error.status < 500)
      return { values, error: refused(error.status) };
  }
  // No answer, or a server failure: it may have been sent all the same.
  return {
    values,
    error: "We couldn't confirm your question was sent. Try again, or email us.",
  };
}

function refused(status: number): string {
  if (status === 429) return "Wait a while before sending another question, or email us.";
  if (status === 422) return "Your question wasn't sent. Check the form and try again.";
  return "Your question wasn't sent. Try again, or email us.";
}
