"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { formProblem, STALE } from "@/lib/api/form-problem";
import { publicActionError } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";
import { lagosLocalToApi } from "@/lib/campaigns/schema";
import { formatMoney } from "@/lib/format";
import { payWeekStart } from "@/lib/staff/format";
import {
  PAY_ROW_LIMIT,
  paymentWords,
  TOO_MANY_PAYMENTS,
  type PayResult,
  type PayoutLine,
} from "@/lib/staff/payouts";

const UNREACHABLE = "Couldn't reach the server. Try again.";
const PAYOUTS = "/admin/finance/payouts";
const PAID = `${PAYOUTS}?tab=paid&status=sending`;
/** The server may have acted: the person checks before paying again. */
const UNCONFIRMED = "We couldn't confirm the payment. Check Paid before trying again.";
/** Trying again cannot help, so only Close remains. */
const NOT_CONNECTED = "Payments aren't connected, so nothing was sent.";

const notConnected = (error: unknown) =>
  error instanceof ApiError && error.code === "DISBURSEMENT_PROVIDER_UNAVAILABLE";

/** A refusal that means the list behind the dialog is out of date: it reloads. */
const PAY_CHANGED = "PAYOUT_AMOUNT_CHANGED";

const PAY_REFUSALS: Record<string, string> = {
  [PAY_CHANGED]: "This pay changed since you opened it. The list is up to date again.",
  PAYOUT_ROWS_INVALID: STALE,
  PAYOUT_REQUEST_REUSED: STALE,
  ADMIN_CAPABILITY_REQUIRED: "Your login can't pay drivers.",
};

const AUTOMATIC_REFUSALS: Record<string, string> = {
  PAYOUT_AUTOMATIC_NOT_INSTALLED: "Automatic payouts aren't set up, so there is nothing to switch.",
  PAYOUT_AUTOMATIC_ALREADY_PAUSED: STALE,
  PAYOUT_AUTOMATIC_NOT_PAUSED: STALE,
  PAYOUT_AUTOMATIC_RELEASE_REQUIRES_PAUSE:
    "Automatic payouts were resumed, so nothing was moved. Pause them first.",
};

const CORRECTION_REFUSALS: Record<string, string> = {
  CORRECTION_ORDER_STALE: "Pay for that week changed since this was worked out. Create it again.",
  CORRECTION_RELEASE_AT_REQUIRED: "Choose when the extra pay can be paid.",
  CORRECTION_WEEK_IN_FUTURE: "That week hasn't started yet. Choose this week or an earlier one.",
  CORRECTION_WEEK_HAS_NO_TRIPS:
    "This driver has no trip pay in that week, so there is nothing to correct.",
  PAYOUT_WEEK_CHANGED: "A trip in that week ended just now. Try again.",
  PAYOUT_WEEK_ENTRY_MISSING:
    "A trip's pay in that week is still being recorded. Try again in a few minutes.",
  PAYOUT_WEEK_AMOUNTS_DIFFER:
    "The driver's jobs pay different weekly amounts that week, so the pay can't be worked out.",
  PAYOUT_WEEK_CURRENCY_MISMATCH:
    "That week's pay is in more than one currency, so it can't be corrected here.",
  CORRECTION_ORDER_INVALID_STATE: STALE,
  CORRECTION_ORDER_NOT_FOUND: STALE,
};

/** `fallback` also covers refusal codes with no words of their own. */
function refusal(error: unknown, messages: Record<string, string>, fallback?: string) {
  unstable_rethrow(error);
  return error instanceof ApiError
    ? publicActionError(error, messages, fallback)
    : (fallback ?? UNREACHABLE);
}

function refresh() {
  revalidatePath(PAYOUTS);
  revalidatePath("/admin/finance");
  revalidatePath("/admin/drivers", "layout");
}

const uuid = z.string().uuid();
const reason = z
  .string({ error: "Give a reason of at least 3 characters." })
  .trim()
  .min(3, "Give a reason of at least 3 characters.")
  .max(500, "Keep the reason under 500 characters.");

// --- Pay --------------------------------------------------------------------------

const paySchema = z.object({
  request_id: uuid,
  rows: z
    .string()
    .transform((value, ctx) => {
      try {
        return JSON.parse(value) as unknown;
      } catch {
        // Reported below as a stale page.
      }
      ctx.addIssue({ code: "custom", message: STALE });
      return z.NEVER;
    })
    .pipe(
      z
        .array(
          z.object({
            driver_profile_id: uuid,
            payee_id: uuid,
            bank_account_version_id: uuid,
            amount: z.string().regex(/^\d+(\.\d+)?$/),
          }),
        )
        .min(1),
    ),
  currency: z.literal("NGN"),
});

/**
 * One confirmed Pay: one transfer for each row the person saw, exactly as they saw it.
 * The request id is the dialog's, so repeating the same click can never pay twice.
 */
export async function payAction(form: FormData): Promise<ActionResult> {
  const parsed = paySchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  const body = parsed.data;
  const chosen = body.rows.length;
  const different = new Set(body.rows.map((row) => `${row.driver_profile_id}:${row.payee_id}`));
  if (different.size !== chosen) return { error: STALE };
  if (chosen > PAY_ROW_LIMIT) return { error: TOO_MANY_PAYMENTS };
  let result: PayResult | undefined;
  try {
    ({ data: result } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/payout-batches/pay",
      { body },
    ));
  } catch (error) {
    unstable_rethrow(error);
    if (notConnected(error)) return { error: NOT_CONNECTED, final: true };
    if (!(error instanceof ApiError) || error.status >= 500) {
      console.warn("Cardvert action failed", {
        status: error instanceof ApiError ? error.status : "unavailable",
      });
      return { error: UNCONFIRMED };
    }
    const known = Object.hasOwn(PAY_REFUSALS, error.code) || error.code === "FORBIDDEN_DEPARTMENT";
    return {
      error: known ? refusal(error, PAY_REFUSALS) : UNCONFIRMED,
      refresh: error.code === PAY_CHANGED,
    };
  }
  if (!result || typeof result.queued !== "boolean") return { error: UNCONFIRMED };
  refresh();
  if (!result.queued)
    return { done: "Nothing needed sending: it all went against money owed back" };
  // A row whose pay all went against money owed back makes no transfer.
  const sent = result.transfer_count;
  const short = sent < chosen;
  return {
    done: `Sending ${short ? `${sent} of ` : ""}${paymentWords(chosen)} · ${formatMoney(result.total_amount, result.currency)}${short ? ". The rest went against money owed back." : ""}`,
    link: { href: PAID, label: "See in Paid" },
  };
}

// --- Problems ---------------------------------------------------------------------

const lineSchema = z.object({ line_id: uuid });

const STATUS_WORDS: Record<PayoutLine["status"], string> = {
  paid: "Paid",
  sending: "Still sending",
  failed: "The bank returned it",
};

/** Ask the bank where a payment that is still sending stands. */
export async function checkNowAction(form: FormData): Promise<ActionResult> {
  const parsed = lineSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  let line: PayoutLine | undefined;
  try {
    ({ data: line } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/payout-batches/lines/{line_id}/poll",
      { params: { path: { line_id: parsed.data.line_id } } },
    ));
  } catch (error) {
    return {
      error: refusal(error, {
        PAYOUT_PROVIDER_LINE_NOT_FOUND: "This payment hasn't been sent yet.",
        DISBURSEMENT_PROVIDER_UNAVAILABLE: "Payments aren't connected, so the bank can't be asked.",
        DISBURSEMENT_POLL_FAILED: "The bank didn't answer. Try again later.",
      }),
    };
  }
  refresh();
  return {
    done:
      (line?.status === "failed" && line.failure_reason) ||
      (line && STATUS_WORDS[line.status]) ||
      "Checked",
  };
}

/** Move automatic payments that were never sent to To pay, where a person pays them. */
export async function moveUnsentAction(form: FormData): Promise<ActionResult> {
  const parsed = z.object({ reason }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["reason"]) };
  let count: number | undefined;
  try {
    const { data } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/payouts/automatic/release-unsent",
      { body: { reason: parsed.data.reason } },
    );
    count = data?.released_count;
  } catch (error) {
    return { error: refusal(error, AUTOMATIC_REFUSALS) };
  }
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
    return { error: STALE };
  refresh();
  return {
    done:
      count === 0
        ? "Nothing was waiting to move"
        : `${count} ${count === 1 ? "payment" : "payments"} moved to To pay`,
  };
}

// --- Automatic switch ---------------------------------------------------------------

const switchSchema = z.object({ intent: z.enum(["pause", "resume"]), reason });

/** Pause or restart automatic payouts, with the reason D112 asks for. */
export async function switchAutomaticAction(form: FormData): Promise<ActionResult> {
  const parsed = switchSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["reason"]) };
  const { intent, reason: why } = parsed.data;
  try {
    await createApiClient(await getSessionToken()).POST(
      intent === "pause"
        ? "/api/v1/admin/payouts/automatic/pause"
        : "/api/v1/admin/payouts/automatic/resume",
      { body: { reason: why } },
    );
  } catch (error) {
    return { error: refusal(error, AUTOMATIC_REFUSALS) };
  }
  refresh();
  return { done: intent === "pause" ? "Automatic payouts paused" : "Automatic payouts resumed" };
}

// --- Corrections ------------------------------------------------------------------

const newCorrectionSchema = z.object({
  driver_profile_id: z.string({ error: "Choose a driver." }).uuid("Choose a driver."),
  lagos_week_start: z
    .string({ error: "Choose a day in the week to correct." })
    .transform((day, ctx) => {
      const monday = payWeekStart(day);
      if (monday) return monday;
      ctx.addIssue({ code: "custom", message: "Choose a day in the week to correct." });
      return z.NEVER;
    }),
  reason: z
    .string()
    .trim()
    .min(3, "Give a reason of at least 3 characters.")
    .max(500, "Keep the reason under 500 characters."),
});

/** Work out a correction for one driver's pay week; it waits in Not applied yet with its change. */
export async function newCorrectionAction(form: FormData): Promise<ActionResult> {
  const parsed = newCorrectionSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return {
      error: formProblem(parsed.error, ["driver_profile_id", "lagos_week_start", "reason"]),
    };
  try {
    await createApiClient(await getSessionToken()).POST("/api/v1/admin/payouts/correction-orders", {
      body: parsed.data,
    });
  } catch (error) {
    return { error: refusal(error, CORRECTION_REFUSALS) };
  }
  refresh();
  return { done: "Correction ready to apply" };
}

const applySchema = z.object({
  order_id: uuid,
  reason,
  release_at: z.string().optional(),
});

/** Apply a worked-out correction. Extra pay needs the time it may be paid from. */
export async function applyCorrectionAction(form: FormData): Promise<ActionResult> {
  const parsed = applySchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["reason"]) };
  let releaseAt: string | null = null;
  if (parsed.data.release_at !== undefined) {
    releaseAt = lagosLocalToApi(parsed.data.release_at.trim());
    if (!releaseAt) return { error: "Choose when the extra pay can be paid." };
  }
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/payouts/correction-orders/{order_id}/approve",
      {
        params: { path: { order_id: parsed.data.order_id } },
        body: { reason: parsed.data.reason, release_at: releaseAt },
      },
    );
  } catch (error) {
    return { error: refusal(error, CORRECTION_REFUSALS) };
  }
  refresh();
  return { done: "Correction applied" };
}

// --- Bank checks ------------------------------------------------------------------

/**
 * The bank account version a driver's bank check is for (read when the dialog opens): their
 * own unchecked account, which a driver who joined a fleet may still be owed pay on, or the
 * one sent with their papers.
 */
export async function bankVersionAction(
  driverId: string,
): Promise<{ versionId?: string; error?: string }> {
  if (!uuid.safeParse(driverId).success) return { error: STALE };
  try {
    const api = createApiClient(await getSessionToken());
    const params = { path: { driver_profile_id: driverId } };
    const { data: driver } = await api.GET("/api/v1/admin/drivers/{driver_profile_id}", {
      params,
    });
    if (driver?.own_account && !driver.own_account.checked)
      return { versionId: driver.own_account.bank_account_version_id };
    const { data } = await api.GET("/api/v1/admin/drivers/{driver_profile_id}/documents", {
      params,
    });
    const person = data?.person_payee;
    if (!person?.bank_account_version_id || person.bank_account_verified) return { error: STALE };
    return { versionId: person.bank_account_version_id };
  } catch (error) {
    return { error: refusal(error, {}) };
  }
}
