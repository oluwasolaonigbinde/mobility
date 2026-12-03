"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { formProblem } from "@/lib/api/form-problem";
import { publicActionError } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";

const disputeReplySchema = z.object({
  dispute_id: z.string().uuid(),
  reply: z
    .string()
    .trim()
    .min(1, "Write the reply.")
    .max(2000, "Keep the reply under 2,000 characters."),
});

/** Customer Service's answer to a driver who disputes a trip review. */
export async function replyFraudDisputeAction(form: FormData): Promise<ActionResult> {
  const parsed = disputeReplySchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["reply"]) };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/fraud-disputes/{dispute_id}/reply",
      {
        params: { path: { dispute_id: parsed.data.dispute_id } },
        body: { reply: parsed.data.reply },
      },
    );
  } catch (error) {
    unstable_rethrow(error);
    return {
      error:
        error instanceof ApiError
          ? publicActionError(error)
          : "Couldn't reach the server. Try again.",
    };
  }
  revalidatePath("/admin/compliance", "layout");
  revalidatePath("/admin/customer-service");
  return { done: "Reply sent" };
}
