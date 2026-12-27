"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { createApiClient } from "@/lib/api/client";
import { formProblem, STALE } from "@/lib/api/form-problem";
import { sendRefusal } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";

const schema = z.object({
  alert_id: z.string().uuid(),
  note: z
    .string({ error: "Say what was done, in at least 3 characters." })
    .trim()
    .min(3, "Say what was done, in at least 3 characters.")
    .max(500, "Keep it under 500 characters."),
});

async function resolve(form: FormData): Promise<string | undefined> {
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return formProblem(parsed.error, ["note"]);
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/payouts/automatic/alerts/{alert_id}/resolve",
      { params: { path: { alert_id: parsed.data.alert_id } }, body: { note: parsed.data.note } },
    );
  } catch (error) {
    return sendRefusal(error, {
      PAYOUT_AUTOMATIC_ALERT_RESOLVED: "Someone already followed this up.",
      PAYOUT_AUTOMATIC_ALERT_NOT_FOUND: STALE,
    });
  }
  // An alert shows in Finance's Problems, Operations' Cars and Today, and Administration's System.
  revalidatePath("/admin/finance", "layout");
  revalidatePath("/admin/tracking");
  revalidatePath("/admin/operations");
  revalidatePath("/admin/administration/system");
  return undefined;
}

/** Record how a payment, system or tracking alert was followed up. */
export async function followUpAlertAction(form: FormData): Promise<ActionResult> {
  const error = await resolve(form);
  return error ? { error } : { done: "Marked followed up" };
}
