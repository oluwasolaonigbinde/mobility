"use server";

import { unstable_rethrow } from "next/navigation";

import { publicActionError } from "@/lib/api/public-action-error";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { formProblem } from "@/lib/api/form-problem";
import { adminStatus } from "@/lib/status/admin";
import { formatDuration, formatMoney } from "@/lib/format";
import type { ActionResult } from "@/components/staff/action-dialog";

const tripSchema = z.object({ trip_id: z.string().uuid("Enter a trip's ID from its page.") });

const PAY_REFUSALS = {
  PAYOUT_WEEK_PREDECESSOR_UNPRICED:
    "An earlier trip of this driver that week has no pay worked out yet. Cardvert keeps trying. Try again later.",
  PAYOUT_WEEK_AMOUNTS_DIFFER:
    "This driver's jobs pay different weekly amounts that week, so the pay can't be worked out.",
};

/**
 * The full trip → money pipeline, in order:
 *   1. recompute route analytics (zones, quality, fraud checks)
 *   2. estimate impressions from the analyzed route
 *   3. calculate the payout and write the ledger entry
 * Each step is idempotent on the backend; running it again refreshes the
 * downstream artifacts.
 */
export async function processTripAction(formData: FormData): Promise<ActionResult> {
  const parsed = tripSchema.safeParse({ trip_id: String(formData.get("trip_id") ?? "").trim() });
  if (!parsed.success) return { error: formProblem(parsed.error, ["trip_id"]) };
  const tripId = parsed.data.trip_id;

  const api = createApiClient(await getSessionToken());
  const steps: string[] = [];

  try {
    await api.POST("/api/v1/admin/trips/{trip_id}/recompute-analytics", {
      params: { path: { trip_id: tripId } },
      body: {},
    });
    steps.push("Trip recalculated");

    const { data: estimate } = await api.POST(
      "/api/v1/admin/trips/{trip_id}/estimate-impressions",
      {
        params: { path: { trip_id: tripId } },
        body: {},
      },
    );
    steps.push(
      estimate
        ? `Estimated views: ${Math.round(Number(estimate.estimated_impressions ?? 0)).toLocaleString()}`
        : "Views estimated",
    );

    const { data: payout } = await api.POST("/api/v1/admin/trips/{trip_id}/calculate-payout", {
      params: { path: { trip_id: tripId } },
      body: {},
    });
    steps.push(
      payout
        ? `Trip pay: ${formatMoney(payout.final_payout, payout.currency)} for ${formatDuration(payout.eligible_seconds)} in the campaign area · Status: ${adminStatus(payout.ledger_entry?.status)}`
        : "Trip pay calculated",
    );
  } catch (error) {
    unstable_rethrow(error);
    const reason =
      error instanceof ApiError
        ? publicActionError(error, PAY_REFUSALS)
        : "Could not reach the server. Try again.";
    return { error: `${reason}${steps.length ? ` (completed: ${steps.join(" · ")})` : ""}` };
  }

  revalidatePath("/admin/finance/payouts");
  revalidatePath("/admin/drivers/[driverId]", "page");
  return { done: steps.join(" · ") };
}

const DEDUCT_REFUSALS = {
  PAYOUT_ADJUSTMENT_AMOUNT_INVALID: "Enter an amount above zero, to the kobo.",
  PAYOUT_ADJUSTMENT_DAY_REQUIRED: "This trip ran past midnight. Choose the day to deduct from.",
  PAYOUT_ADJUSTMENT_DAY_INVALID: "Choose a day the trip ran on.",
  PAYOUT_ADJUSTMENT_SOURCE_INVALID: "This trip's pay can no longer be changed.",
  PAYOUT_ADJUSTMENT_CURRENCY_INVALID: "This changed since you opened it. Reload the page.",
  PAYOUT_ADJUSTMENT_RETRY_CONFLICT: "This deduction was already recorded with other details.",
};

const deductSchema = z.object({
  entry_id: z.string().uuid(),
  request_id: z.string().uuid(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  amount: z
    .string({ error: "Enter the amount." })
    .trim()
    .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, "Enter an amount above zero, to the kobo.")
    .refine((value) => /[1-9]/.test(value), "Enter an amount above zero, to the kobo."),
  reason: z
    .string({ error: "Give a reason of 3 to 500 characters." })
    .trim()
    .min(3, "Give a reason of 3 to 500 characters.")
    .max(500, "Give a reason of 3 to 500 characters."),
  lagos_day: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Choose a day the trip ran on.")
    .optional(),
});

/**
 * Take money off one trip's pay. When the trip was already paid, the difference comes off
 * the driver's next payment. One request id per dialog, so a retry never deducts twice.
 */
export async function deductAction(form: FormData): Promise<ActionResult> {
  const parsed = deductSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { error: formProblem(parsed.error, ["amount", "reason", "lagos_day"]) };
  const { entry_id, lagos_day, ...body } = parsed.data;
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/earnings-ledger/{entry_id}/negative-adjustments",
      { params: { path: { entry_id } }, body: { ...body, lagos_day: lagos_day || null } },
    );
  } catch (error) {
    unstable_rethrow(error);
    return {
      error:
        error instanceof ApiError
          ? publicActionError(
              error,
              DEDUCT_REFUSALS,
              "Couldn't confirm the deduction. Reload the page before trying again.",
            )
          : "Couldn't reach the server. Try again.",
    };
  }
  revalidatePath("/admin/drivers", "layout");
  revalidatePath("/admin/finance/payouts");
  return { done: `${formatMoney(body.amount, body.currency)} deducted` };
}
