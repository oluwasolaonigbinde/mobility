"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { STALE, formProblem } from "@/lib/api/form-problem";
import { publicActionError } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";
import { COMPANY_FIELDS } from "./fields";

const UNREACHABLE = "Couldn't reach the server. Try again.";
const UNCONFIRMED = "Couldn't confirm it was saved. Reload the page before trying again.";
const LOGIN_EXISTS = "That email already has a login. Use another email.";

const REFUSALS = {
  ADVERTISER_LOGIN_EXISTS: LOGIN_EXISTS,
  DUPLICATE_EMAIL: LOGIN_EXISTS,
  INVALID_EMAIL: "Enter a valid email.",
  INVALID_EMAIL_RECIPIENT: "Enter a valid email.",
  EMAIL_NOT_CONFIGURED: "Email isn't connected, so the invite wasn't sent.",
  COMPANY_LOGIN_UNAVAILABLE: "This company already has a login.",
  ORGANIZATION_NOT_FOUND: "This company no longer exists.",
  CAMPAIGN_ENQUIRY_CLOSED: "This enquiry was closed.",
  CAMPAIGN_ENQUIRY_CONVERTED: "This enquiry was already added as a company.",
  CAMPAIGN_ENQUIRY_REASON_INVALID: "Give a reason of 3 to 500 characters.",
  TRY_AGAIN_SOON: "This is busy. Try again in a moment.",
};

function refusal(error: unknown) {
  unstable_rethrow(error);
  return error instanceof ApiError ? publicActionError(error, REFUSALS, UNCONFIRMED) : UNREACHABLE;
}

function refresh(organizationId?: string) {
  revalidatePath("/admin/companies", "layout");
  // Conversations show the company's login, and campaigns name the company.
  revalidatePath("/admin/customer-service");
  if (organizationId) revalidatePath("/admin/campaigns", "layout");
}

const email = (empty: string) =>
  z
    .string({ error: empty })
    .trim()
    .toLowerCase()
    .min(1, empty)
    .max(254, "Enter a shorter email.")
    .email("Enter a valid email.");
const uuid = z.string().uuid();

const companySchema = z.object({
  name: z
    .string({ error: "Enter the company name." })
    .trim()
    .min(1, "Enter the company name.")
    .max(255, "Keep the name under 255 characters."),
  email: email("Enter the login email."),
});

/** Add a company and send its first login invite (the server sends it with the company). */
export async function addCompanyAction(form: FormData): Promise<ActionResult> {
  const parsed = companySchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["name", "email"]) };
  let id: string;
  let invited: boolean;
  try {
    const { data } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/advertiser-organizations",
      { body: parsed.data },
    );
    if (!data) return { error: UNCONFIRMED };
    id = data.organization.id;
    invited = data.login_invite_sent;
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh();
  return {
    done: invited
      ? `${parsed.data.name} added · invite sent`
      : `${parsed.data.name} added. Email isn't connected, so the invite wasn't sent.`,
    link: { href: `/admin/companies/${id}`, label: "Open company" },
  };
}

const conversionSchema = z.object({
  enquiry_id: uuid,
  company: z.string().trim().min(1),
  email: email("Enter the login email."),
});

/** Add an enquiry's company with its login, in one call; a wrong email can be corrected here. */
export async function addFromEnquiryAction(form: FormData): Promise<ActionResult> {
  const parsed = conversionSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["email"]) };
  let id: string;
  let invited: boolean | undefined;
  try {
    const { data } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/campaign-enquiries/{enquiry_id}/create-advertiser",
      {
        params: { path: { enquiry_id: parsed.data.enquiry_id } },
        body: { email: parsed.data.email },
      },
    );
    if (!data || !uuid.safeParse(data.organization_id).success) return { error: UNCONFIRMED };
    id = data.organization_id;
    invited = (data as { login_invite_sent?: boolean }).login_invite_sent;
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh();
  // Says what happened to the invite only when the server says (never a guess).
  return {
    done:
      invited === true
        ? `${parsed.data.company} added · invite sent`
        : invited === false
          ? `${parsed.data.company} added. Email isn't connected, so the invite wasn't sent.`
          : `${parsed.data.company} added`,
    link: { href: `/admin/companies/${id}`, label: "Open company" },
  };
}

const closeSchema = z.object({
  enquiry_id: uuid,
  reason: z
    .string({ error: "Give a reason of 3 to 500 characters." })
    .trim()
    .min(3, "Give a reason of 3 to 500 characters.")
    .max(500, "Give a reason of 3 to 500 characters."),
});

/** Close an enquiry that won't become a company (spam, a duplicate, not a fit). */
export async function closeEnquiryAction(form: FormData): Promise<ActionResult> {
  const parsed = closeSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["reason"]) };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/campaign-enquiries/{enquiry_id}/close",
      {
        params: { path: { enquiry_id: parsed.data.enquiry_id } },
        body: { reason: parsed.data.reason },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh();
  return { done: "Enquiry closed" };
}

const inviteSchema = z.object({ organization_id: uuid, email: email("Enter the login email.") });

/** Send (or send again) the company's invite. */
export async function sendInviteAction(form: FormData): Promise<ActionResult> {
  const parsed = inviteSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["email"]) };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/advertiser-organizations/{organization_id}/login-invite",
      {
        params: { path: { organization_id: parsed.data.organization_id } },
        body: { email: parsed.data.email },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(parsed.data.organization_id);
  return { done: "Invite sent" };
}

/**
 * Save the company fields the dialog showed. Only fields present in the form are sent,
 * so a login that may edit billing details alone never touches the rest.
 */
export async function editCompanyAction(form: FormData): Promise<ActionResult> {
  const organizationId = uuid.safeParse(form.get("organization_id"));
  if (!organizationId.success) return { error: STALE };
  const body: Record<string, string | null> = {};
  for (const field of COMPANY_FIELDS) {
    if (!form.has(field.name)) continue;
    const value = String(form.get(field.name) ?? "").trim();
    if (value.length > field.max)
      return { error: `Keep the ${field.label.toLowerCase()} under ${field.max} characters.` };
    if (field.kind === "email" && value && !z.string().email().safeParse(value).success)
      return { error: `Enter a valid ${field.label.toLowerCase()}.` };
    body[field.name] = value || null;
  }
  if ("name" in body && !body.name) return { error: "Enter the company name." };
  if ("address_country_code" in body && body.address_country_code)
    body.address_country_code = body.address_country_code.toUpperCase();
  if (!Object.keys(body).length) return { error: STALE };
  try {
    await createApiClient(await getSessionToken()).PATCH(
      "/api/v1/admin/advertiser-organizations/{organization_id}/company",
      { params: { path: { organization_id: organizationId.data } }, body },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(organizationId.data);
  return { done: "Details saved" };
}

const statusSchema = z.object({ organization_id: uuid, status: z.enum(["active", "suspended"]) });

/** Suspend a company, or restore it (Super Admin). */
export async function companyStatusAction(form: FormData): Promise<ActionResult> {
  const parsed = statusSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, []) };
  try {
    await createApiClient(await getSessionToken()).PATCH(
      "/api/v1/admin/advertiser-organizations/{organization_id}/company",
      {
        params: { path: { organization_id: parsed.data.organization_id } },
        body: { status: parsed.data.status },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(parsed.data.organization_id);
  return { done: parsed.data.status === "suspended" ? "Company suspended" : "Company restored" };
}

const loginSchema = z.object({
  organization_id: uuid,
  user_id: uuid,
  status: z.enum(["active", "suspended"]),
});

/** Suspend the company's login, or restore it (Super Admin). */
export async function loginStatusAction(form: FormData): Promise<ActionResult> {
  const parsed = loginSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, []) };
  try {
    await createApiClient(await getSessionToken()).PATCH("/api/v1/admin/users/{user_id}", {
      params: { path: { user_id: parsed.data.user_id } },
      body: { status: parsed.data.status },
    });
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(parsed.data.organization_id);
  return { done: parsed.data.status === "suspended" ? "Login suspended" : "Login restored" };
}
