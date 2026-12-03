"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";

import { publicActionError } from "@/lib/api/public-action-error";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";

import type { ActionResult } from "@/components/staff/action-dialog";

export type PhoneVerificationState = { error?: string; done?: string };
export async function recordPhoneVerificationAction(
  _previous: PhoneVerificationState,
  form: FormData,
): Promise<PhoneVerificationState> {
  const parsed = z
    .object({
      driver_profile_id: z.string().uuid(),
      challenge_id: z.string().uuid(),
      code: z.string().regex(/^[0-9]{6}$/),
      sender_phone: z.string().trim().min(8).max(32),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { error: "Enter the six-digit code and the number the message came from." };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/drivers/{driver_profile_id}/phone-verification",
      {
        params: { path: { driver_profile_id: parsed.data.driver_profile_id } },
        body: {
          challenge_id: parsed.data.challenge_id,
          code: parsed.data.code,
          sender_phone: parsed.data.sender_phone,
        },
      },
    );
  } catch (e) {
    unstable_rethrow(e);
    return {
      error:
        e instanceof ApiError
          ? publicActionError(e)
          : "Couldn't record verification. Check the phone status before trying again.",
    };
  }
  return { done: "Phone verified." };
}

/** The same check from a staff dialog on the driver page. */
export async function phoneCheckAction(form: FormData): Promise<ActionResult> {
  const result = await recordPhoneVerificationAction({}, form);
  if (result.error) return { error: result.error };
  revalidatePath("/admin/drivers", "layout");
  return { done: "Phone verified" };
}
