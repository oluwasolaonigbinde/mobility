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
  PAY_ENTRY_LIMIT,
  TOO_MANY_PAYMENTS,
  type PayResult,
  type PayoutLine,
} from "@/lib/staff/payouts";

const UNREACHABLE = "Couldn't reach the server. Try again.";
const PAYOUTS = "/admin/finance/payouts";
const PAID = `${PAYOUTS}?tab=paid&status=sending`;
/** The server may have acted: the person checks before paying again. */
const UNCONFIRMED = "We couldn't confirm the payment. Check Paid before trying again.";
/** One sentence for Pay and Retry alike; trying again cannot help, so only Close remains. */
const NOT_CONNECTED = "Payments aren't connected, so nothing was sent.";

const notConnected = (error: unknown) =>
  error instanceof ApiError && error.code === "DISBURSEMENT_PROVIDER_UNAVAILABLE";

const BANK = {
  PAYOUT_PAYEE_MISSING: "The driver's bank details haven't been checked.",
  PAYOUT_BANK_ACCOUNT_MISSING: "The driver's bank details haven't been checked.",
  PAYOUT_BANK_ACCOUNT_UNVERIFIED: "The driver's bank details haven't been checked.",
  PAYOUT_PAYEE_VERSION_STALE: "The driver's bank details changed. Check them first.",
};

/** Refusals that mean the list behind the dialog is out of date: it reloads. */
const RELOAD: Record<string, string> = {
  PAYOUT_AMOUNT_CHANGED: "The amount changed since you opened this. The list is up to date again.",
  PAYOUT_ENTRY_HELD: "Some of this pay is now on hold. The list is up to date again.",
  PAYOUT_ENTRY_ALREADY_RESERVED:
    "Some of this pay is already being paid. The list is up to date again.",
  PAYOUT_ENTRY_INELIGIBLE: "Some of this pay can no longer be paid. The list is up to date again.",
};

const PAY_REFUSALS: Record<string, string> = {
  ...RELOAD,
  ...BANK,
  DISBURSEMENT_PROVIDER_UNAVAILABLE: NOT_CONNECTED,
  PAYOUT_CURRENCY_MIXED: STALE,
  PAYOUT_BATCH_ENTRIES_INVALID: STALE,
  PAYOUT_DRAFT_RETRY_CONFLICT: STALE,
  PAYOUT_REPLACEMENT_REQUIRED: "Some of this pay failed before. Send it again from Problems.",
  PAYOUT_ASSESSMENT_NOT_CURRENT: "This pay is being recalculated. Try again in a minute.",
  ADMIN_CAPABILITY_REQUIRED: "Your login can't pay drivers.",
};

const RETRY_REFUSALS: Record<string, string> = {
  ...BANK,
  DISBURSEMENT_PROVIDER_UNAVAILABLE: NOT_CONNECTED,
  PAYOUT_LINE_NOT_FAILED: STALE,
  PAYOUT_LINE_ALREADY_RETRIED: "This payment was already sent again.",
  PAYOUT_ENTRY_HELD: "This pay is now on hold.",
  PAYOUT_ASSESSMENT_NOT_CURRENT: "This pay is being recalculated. Try again in a minute.",
  PAYOUT_ENTRY_INELIGIBLE: "Nothing is left to pay on this trip.",
  PAYOUT_LINE_NOT_FOUND: STALE,
  PAYOUT_LINE_STATE_INVALID: STALE,
  // The failed payment's pay is no longer waiting to be paid (another attempt may have
  // succeeded); the server sends nothing.
  PAYOUT_REPLACEMENT_CONFLICT: "This pay is no longer available for retry. Refresh the list.",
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
const money = z.string().regex(/^\d+(\.\d+)?$/);
const reason = z
  .string({ error: "Give a reason of at least 3 characters." })
  .trim()
  .min(3, "Give a reason of at least 3 characters.")
  .max(500, "Keep the reason under 500 characters.");

// --- Pay --------------------------------------------------------------------------

const paySchema = z.object({
  request_id: uuid,
  ledger_entry_ids: z
    .string()
    .transform((value, ctx) => {
      try {
        const ids: unknown = JSON.parse(value);
        if (Array.isArray(ids)) return ids;
      } catch {
        // Reported below as a stale page.
      }
      ctx.addIssue({ code: "custom", message: STALE });
      return z.NEVER;
    })
    .pipe(z.array(uuid).min(1)),
  expected_total: money,
  currency: z.literal("NGN"),
  // What the dialog said, for the confirmation's wording only; never sent to the server.
  chosen_drivers: z.coerce.number().int().min(1),
});

const driverWords = (count: number) => (count === 1 ? "1 driver" : `${count} drivers`);

/**
 * One confirmed Pay: exactly the entries the person saw, at the total they saw. The
 * request id is the dialog's, so repeating the same click can never pay twice.
 */
export async function payAction(form: FormData): Promise<ActionResult> {
  const parsed = paySchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  const { chosen_drivers: chosen, ...body } = parsed.data;
  const ids = body.ledger_entry_ids;
  if (new Set(ids).size !== ids.length) return { error: STALE };
  if (ids.length > PAY_ENTRY_LIMIT) return { error: TOO_MANY_PAYMENTS };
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
      refresh: Object.hasOwn(RELOAD, error.code),
    };
  }
  if (!result || typeof result.queued !== "boolean") return { error: UNCONFIRMED };
  refresh();
  if (!result.queued)
    return { done: "Nothing needed sending: it all went against money owed back" };
  // Drivers paid and payments are the server's own counts: a driver's pay is one payment
  // per pay entry, and a chosen driver whose pay all went against money owed back gets none.
  const paid = result.driver_count;
  const short = paid < chosen;
  const who = short ? `${paid} of ${driverWords(chosen)}` : driverWords(paid);
  const payments = result.line_count === paid ? "" : ` · ${result.line_count} separate payments`;
  return {
    done: `Paying ${who} · ${formatMoney(result.total_amount, result.currency)}${payments}${short ? ". The rest went against money owed back." : ""}`,
    link: { href: PAID, label: "See in Paid" },
  };
}

// --- Problems ---------------------------------------------------------------------

const lineSchema = z.object({ line_id: uuid });

/** Send one failed payment again to the driver's current checked bank account. */
export async function retryAction(form: FormData): Promise<ActionResult> {
  const parsed = lineSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  let sent: { total_amount: string; currency: string } | undefined;
  try {
    const { data } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/payout-batches/lines/{line_id}/retry",
      { params: { path: { line_id: parsed.data.line_id } } },
    );
    if (!data) return { error: UNCONFIRMED };
    sent = data;
  } catch (error) {
    unstable_rethrow(error);
    if (notConnected(error)) return { error: NOT_CONNECTED, final: true };
    if (!(error instanceof ApiError)) return { error: UNCONFIRMED };
    return { error: refusal(error, RETRY_REFUSALS, UNCONFIRMED) };
  }
  refresh();
  // The confirmation names what was actually sent, which can be less than what failed.
  return {
    done: `Sending ${formatMoney(sent.total_amount, sent.currency)} again`,
    link: { href: PAID, label: "See in Paid" },
  };
}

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
        // It may or may not have reached the bank; only its check is unavailable.
        PAYOUT_LINE_NOT_SUBMITTED: "This payment can't be checked with the bank yet.",
        PAYOUT_LINE_STATE_INVALID: STALE,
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

/** The bank account version a driver's bank check is for (read when the dialog opens). */
export async function bankVersionAction(
  driverId: string,
): Promise<{ versionId?: string; error?: string }> {
  if (!uuid.safeParse(driverId).success) return { error: STALE };
  try {
    const { data } = await createApiClient(await getSessionToken()).GET(
      "/api/v1/admin/drivers/{driver_profile_id}/documents",
      { params: { path: { driver_profile_id: driverId } } },
    );
    const person = data?.person_payee;
    if (!person?.bank_account_version_id || person.bank_account_verified) return { error: STALE };
    return { versionId: person.bank_account_version_id };
  } catch (error) {
    return { error: refusal(error, {}) };
  }
}
