"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { publicActionError } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";
import { bankDisplayName } from "@/lib/driver/bank-name";
import { workBlockNote } from "@/lib/staff/driver-stages";

const STALE = "This changed since you opened it. Reload the page.";

const REFUSALS: Record<string, string> = {
  DRIVER_SUSPEND_NOT_ALLOWED: "Only an approved driver can be suspended.",
  DRIVER_RESTORE_NOT_ALLOWED: "Only a suspended driver can be restored.",
  DRIVER_REJECT_NOT_ALLOWED: "Only a driver who is still applying can be turned down.",
  DRIVER_ACCOUNT_SETUP_NOT_READY: "The application isn't approved yet.",
  EMAIL_NOT_CONFIGURED: "Email isn't available. Try again later.",
  INVALID_ONBOARDING_STATUS: STALE,
  DRIVER_PROFILE_NOT_FOUND: STALE,
  BANK_ACCOUNT_VERSION_STALE: STALE,
  PAINTING_ALREADY_RECORDED: "This painting is already recorded.",
  PAINTING_NOT_DUE: STALE,
  PAINTING_DATE_INVALID: "Choose a date between the day this driver joined and today.",
  BANK_ACCOUNT_DECRYPTION_FAILED: "These details can't be read. Ask for new ones.",
};

function refusal(error: unknown): string {
  unstable_rethrow(error);
  return error instanceof ApiError
    ? publicActionError(error, REFUSALS)
    : "Couldn't reach the server. Try again.";
}

function refresh() {
  revalidatePath("/admin/drivers", "layout");
  revalidatePath("/admin/compliance", "layout");
  revalidatePath("/admin/operations");
  revalidatePath("/admin/finance", "layout");
}

const statusSchema = z.object({
  driver_id: z.string().uuid(),
  status: z.enum(["active", "suspended", "rejected"]),
  name: z.string().max(200),
});

/** Suspend, restore, or finally reject an applicant. */
export async function driverStatusAction(form: FormData): Promise<ActionResult> {
  const parsed = statusSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  let blocks: string | null;
  try {
    const { data } = await createApiClient(await getSessionToken()).PATCH(
      "/api/v1/admin/drivers/{driver_profile_id}",
      {
        params: { path: { driver_profile_id: parsed.data.driver_id } },
        body: { onboarding_status: parsed.data.status },
      },
    );
    blocks = workBlockNote(data?.work_blocks);
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh();
  const { name, status } = parsed.data;
  return {
    done:
      status === "active"
        ? // D221: a restored driver is Active; the work gates wait for current documents.
          blocks
          ? `${name} restored. Can't take jobs until renewed: ${blocks}`
          : `${name} restored`
        : status === "suspended"
          ? `${name} suspended`
          : `${name} not approved`,
  };
}

const paintingSchema = z.object({
  driver_id: z.string().uuid(),
  milestone: z.coerce.number().int().positive(),
  done_on: z.iso.date(),
  name: z.string().max(200),
});

/** Record that the free car painting for the milestone staff were shown is done. */
export async function paintingDoneAction(form: FormData): Promise<ActionResult> {
  const parsed = paintingSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  const { driver_id, name, ...body } = parsed.data;
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/drivers/{driver_profile_id}/paintings",
      { params: { path: { driver_profile_id: driver_id } }, body },
    );
  } catch (error) {
    // Someone else recorded it, or the count changed: only the reloaded page can help.
    const ended =
      error instanceof ApiError &&
      ["PAINTING_ALREADY_RECORDED", "PAINTING_NOT_DUE"].includes(error.code);
    return { error: refusal(error), ...(ended ? { final: true, refresh: true } : {}) };
  }
  refresh();
  return { done: `Free car painting recorded for ${name}` };
}

const resendSchema = z.object({
  application_id: z.string().uuid(),
  client_request_id: z.string().uuid(),
  name: z.string().max(200),
});

/** Email the driver a new account setup link; the old one stops working. */
export async function resendSetupLinkAction(form: FormData): Promise<ActionResult> {
  const parsed = resendSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/driver-applications/{application_id}/account-setup",
      {
        params: { path: { application_id: parsed.data.application_id } },
        body: { client_request_id: parsed.data.client_request_id },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh();
  return { done: `Setup link sent to ${parsed.data.name}` };
}

const bankCheckSchema = z.object({
  bank_account_version_id: z.string().uuid(),
  verification_reference: z
    .string()
    .trim()
    .min(1, "Enter the test-transfer reference.")
    .max(512, "Use the bank's reference.")
    .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/u.test(value), "Use the bank's reference."),
});

export type BankShown = { name: string; bank: string; number: string } | { error: string };

/**
 * Finance's Show for the bank check: one logged read of the exact account version being
 * checked. The details go back to the dialog only and are not kept anywhere.
 */
export async function revealBankAction(versionId: string): Promise<BankShown> {
  if (!z.string().uuid().safeParse(versionId).success) return { error: STALE };
  try {
    const { data } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/payees/bank-account-versions/{version_id}/reveal",
      { params: { path: { version_id: versionId } }, body: { purpose: "bank_check" } },
    );
    if (!data) return { error: STALE };
    return {
      name: data.account_name,
      bank: bankDisplayName(data.bank_code),
      number: data.account_number,
    };
  } catch (error) {
    return { error: refusal(error) };
  }
}

/** Finance's bank check: the test-transfer reference that proves the account pays out. */
export async function checkBankAction(form: FormData): Promise<ActionResult> {
  const parsed = bankCheckSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    // The reference's own messages; a bad hidden id or a missing field is a stale page.
    const issue = parsed.error.issues[0];
    const own = issue && ["too_small", "too_big", "custom"].includes(issue.code);
    return { error: own ? issue.message : STALE };
  }
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/payees/bank-account-versions/{version_id}/payout-verification",
      {
        params: { path: { version_id: parsed.data.bank_account_version_id } },
        body: { verification_reference: parsed.data.verification_reference },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh();
  return { done: "Bank details checked" };
}
