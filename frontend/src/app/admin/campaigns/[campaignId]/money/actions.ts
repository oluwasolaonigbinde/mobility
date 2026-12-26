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
import {
  smallVatProblem,
  vatPercentageToRate,
  VAT_PERCENTAGE_ERROR,
} from "@/lib/billing/vat-percentage";
import { MIN_GUARANTEED_CARS } from "@/lib/campaigns/guarantee";
import { lagosLocalToApi } from "@/lib/campaigns/schema";
import { formatMoney } from "@/lib/format";
import { payTermsFormSchema } from "@/lib/payouts/schema";
import { sumMoney } from "@/lib/staff/payouts";
import { MONEY_REFUSALS } from "./errors";

const UNREACHABLE = "Couldn't reach the server. Try again.";
/** Refunds and settlements are paid back by bank transfer; the person gives its reference. */
const PAID_BACK_BY = "bank_transfer";

function refusal(error: unknown): string {
  unstable_rethrow(error);
  return error instanceof ApiError ? publicActionError(error, MONEY_REFUSALS) : UNREACHABLE;
}

function refresh(campaignId: string) {
  revalidatePath(`/admin/campaigns/${campaignId}`);
  revalidatePath("/admin/finance", "layout");
  revalidatePath("/admin/companies", "layout");
  revalidatePath(`/advertiser/campaigns/${campaignId}`);
}

const uuid = z.string().uuid();
const amount = (label: string) =>
  z
    .string({ error: `Enter the ${label}.` })
    .trim()
    .min(1, `Enter the ${label}.`)
    .regex(/^\d+(\.\d{1,2})?$/, `Enter the ${label} in naira, like 250000 or 250000.50.`)
    .refine(
      (value) => Number(value) > 0,
      `Enter ${/^[aeiou]/.test(label) ? "an" : "a"} ${label} above zero.`,
    );
const text = (empty: string, max = 1000) =>
  z
    .string({ error: empty })
    .trim()
    .min(1, empty)
    .max(max, `Keep it under ${max.toLocaleString("en-NG")} characters.`);
const reason = text("Enter a reason.");

async function run(
  campaignId: string,
  call: () => Promise<unknown>,
  done: string,
): Promise<ActionResult> {
  try {
    await call();
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(campaignId);
  return { done };
}

// --- Quotation ----------------------------------------------------------------------

const quotationSchema = z.object({
  campaign_id: uuid,
  quote_request_id: uuid,
  previous_production_scope: z.string(),
  previous_payment_terms: z.string(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  quote_reference: text("Enter the quote reference.", 120),
  tax_percentage: z.string().trim(),
  campaign_start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the start date."),
  campaign_end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the end date."),
  payment_class: z.enum(["standard_prepaid", "approved_corporate_credit"], {
    error: "Choose how the advertiser pays.",
  }),
  payment_terms: text("Enter the payment terms.", 2000),
});
const QUOTATION_TYPED = [
  "quote_reference",
  "campaign_start_date",
  "campaign_end_date",
  "payment_class",
  "payment_terms",
];

const wholeFrom = (least: number, message: string) =>
  z.coerce.number({ error: message }).int(message).min(least, message);
const guaranteeSchema = z.object({
  guarantee_cars: wholeFrom(
    MIN_GUARANTEED_CARS,
    `Enter the guaranteed cars, from ${MIN_GUARANTEED_CARS}.`,
  ),
  guarantee_days: wholeFrom(1, "Enter the guaranteed days, from 1."),
});

const lineSchema = z.object({
  code: z.string().min(1),
  kind: z.string().min(1),
  metadata: z.record(z.string(), z.unknown()),
  description: z.string().trim().max(500, "Keep each description under 500 characters."),
  quantity: z.coerce.number().int().min(1, "Enter how many campaigns, from 1."),
  unit_amount: z
    .string()
    .trim()
    .regex(/^(\d+(\.\d{1,2})?)?$/, "Enter prices in naira, like 250000 or 250000.50."),
});

function json(value: unknown): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(String(value ?? "") || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The quotation's lines as typed: a media line needs words and a price; printing is optional. */
function quotationLines(form: FormData): { lines?: z.infer<typeof lineSchema>[]; error?: string } {
  const field = (name: string) => form.getAll(name).map(String);
  const [codes, kinds, metadata, descriptions, quantities, amounts] = [
    "line_code",
    "line_kind",
    "line_metadata",
    "description",
    "quantity",
    "unit_amount",
  ].map(field);
  if (
    !codes!.length ||
    [kinds, metadata, descriptions, quantities, amounts].some(
      (list) => list!.length !== codes!.length,
    )
  )
    return { error: STALE };
  const lines: z.infer<typeof lineSchema>[] = [];
  for (const [index, code] of codes!.entries()) {
    const parsed = lineSchema.safeParse({
      code,
      kind: kinds![index],
      metadata: json(metadata![index]),
      description: descriptions![index],
      quantity: quantities![index],
      unit_amount: amounts![index],
    });
    if (!parsed.success)
      return { error: formProblem(parsed.error, ["description", "quantity", "unit_amount"]) };
    const line = parsed.data;
    const production = line.kind === "production";
    if (production && !(Number(line.unit_amount) > 0)) continue;
    if (!line.description)
      return { error: production ? "Describe the production." : "Describe the service." };
    if (!(Number(line.unit_amount) > 0)) return { error: "Enter a unit price above zero." };
    lines.push(line);
  }
  if (!lines.some((line) => line.kind !== "production")) return { error: STALE };
  return { lines };
}

/** Send (or revise) the quotation for the campaign's quote request. */
export async function quotationAction(form: FormData): Promise<ActionResult> {
  const parsed = quotationSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, QUOTATION_TYPED) };
  const data = parsed.data;
  const { lines, error } = quotationLines(form);
  if (!lines) return { error };
  const taxRate = vatPercentageToRate(data.tax_percentage);
  if (taxRate === null) return { error: VAT_PERCENTAGE_ERROR };
  const slip = smallVatProblem(data.tax_percentage);
  if (slip) return { error: slip };
  if (data.campaign_end_date < data.campaign_start_date)
    return { error: "The end date must be after the start date." };
  const guarantee =
    form.get("guarantee") === "on" ? guaranteeSchema.safeParse(Object.fromEntries(form)) : null;
  if (guarantee && !guarantee.success)
    return { error: formProblem(guarantee.error, ["guarantee_cars", "guarantee_days"]) };
  const scope = json(data.previous_production_scope);
  const terms = json(data.previous_payment_terms);
  if (!scope || !terms) return { error: STALE };
  // No quotation names a number of cars but in its guarantee, which the server writes.
  delete scope.vehicle_count;
  delete scope.guarantee;
  return run(
    data.campaign_id,
    async () =>
      createApiClient(await getSessionToken()).POST(
        "/api/v1/admin/quote-requests/{quote_request_id}/revisions",
        {
          params: { path: { quote_request_id: data.quote_request_id } },
          body: {
            quote_reference: data.quote_reference,
            currency: data.currency,
            line_items: lines,
            production_scope: {
              ...scope,
              campaign_start_date: data.campaign_start_date,
              campaign_end_date: data.campaign_end_date,
            },
            payment_class: data.payment_class,
            payment_terms: { ...terms, notes: data.payment_terms },
            tax_rate: taxRate,
            guarantee: guarantee && {
              cars: guarantee.data.guarantee_cars,
              days: guarantee.data.guarantee_days,
            },
          },
        },
      ),
    "Quotation sent",
  );
}

const designPrice = (label: string) =>
  z
    .string({ error: `Enter the ${label} price.` })
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, `Enter the ${label} price in naira, like 250000 or 0.`);

const designPriceSchema = z.object({
  campaign_id: uuid,
  quote_request_id: uuid,
  currency: z.string().regex(/^[A-Z]{3}$/),
  quote_reference: text("Enter the quote reference.", 120),
  printing: designPrice("printing"),
  fitting: designPrice("fitting"),
  tax_percentage: z.string().trim(),
});

/** Send (or revise) the price of a new design: printing and fitting, paid in full first. */
export async function designPriceAction(form: FormData): Promise<ActionResult> {
  const parsed = designPriceSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { error: formProblem(parsed.error, ["quote_reference", "printing", "fitting"]) };
  const data = parsed.data;
  const lines = [
    { code: "PRINTING", description: "Printing", unit_amount: data.printing },
    { code: "FITTING", description: "Fitting", unit_amount: data.fitting },
  ].filter((line) => Number(line.unit_amount) > 0);
  if (!lines.length) return { error: MONEY_REFUSALS.INVALID_DESIGN_CHANGE_PRICE };
  const taxRate = vatPercentageToRate(data.tax_percentage);
  if (taxRate === null) return { error: VAT_PERCENTAGE_ERROR };
  const slip = smallVatProblem(data.tax_percentage);
  if (slip) return { error: slip };
  return run(
    data.campaign_id,
    async () =>
      createApiClient(await getSessionToken()).POST(
        "/api/v1/admin/quote-requests/{quote_request_id}/revisions",
        {
          params: { path: { quote_request_id: data.quote_request_id } },
          body: {
            quote_reference: data.quote_reference,
            currency: data.currency,
            line_items: lines.map((line) => ({ ...line, kind: "production", quantity: 1 })),
            production_scope: {},
            payment_class: "standard_prepaid",
            payment_terms: {},
            tax_rate: taxRate,
          },
        },
      ),
    "Price sent",
  );
}

// --- Invoice ------------------------------------------------------------------------

const issueSchema = z.object({ campaign_id: uuid, commercial_terms_id: uuid });

/** Issue an accepted price's invoice in one step (staff never see a draft). */
export async function issueInvoiceAction(form: FormData): Promise<ActionResult> {
  const parsed = issueSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  const { campaign_id, commercial_terms_id: terms_id } = parsed.data;
  return run(
    campaign_id,
    async () =>
      createApiClient(await getSessionToken()).POST(
        "/api/v1/admin/commercial-terms/{terms_id}/invoice",
        { params: { path: { terms_id } } },
      ),
    "Invoice issued",
  );
}

const correctionSchema = z.object({
  campaign_id: uuid,
  invoice_id: uuid,
  correction_reference: uuid,
  correction_type: z.enum(["credit_note", "debit_note"]),
  net_amount: amount("amount before VAT"),
  reason,
});

/** A credit or debit note on the issued invoice; VAT is added at the invoice's rate. */
export async function invoiceCorrectionAction(form: FormData): Promise<ActionResult> {
  const parsed = correctionSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["net_amount", "reason"]) };
  const { campaign_id, invoice_id, ...body } = parsed.data;
  return run(
    campaign_id,
    async () =>
      createApiClient(await getSessionToken()).POST(
        "/api/v1/admin/invoices/{invoice_id}/corrections",
        { params: { path: { invoice_id } }, body },
      ),
    body.correction_type === "credit_note" ? "Credit note added" : "Debit note added",
  );
}

// --- Payments -----------------------------------------------------------------------

const paymentSchema = z.object({
  campaign_id: uuid,
  organization_id: uuid,
  commercial_terms_id: uuid,
  balance: z.string().regex(/^\d+(\.\d+)?$/),
  observed_amount: amount("amount received"),
  received_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the day it arrived."),
  payer_name: text("Enter who paid.", 255),
  external_transaction_id: text("Enter the bank reference.", 255),
  evidence_reference: text("Enter the proof of payment.", 255),
  part: z.literal("on").optional(),
});

/**
 * A bank transfer from the advertiser. The amount owed is what the invoice says; a
 * smaller amount is recorded only when the person says it is a part payment.
 */
export async function recordPaymentAction(form: FormData): Promise<ActionResult> {
  const parsed = paymentSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return {
      error: formProblem(parsed.error, [
        "observed_amount",
        "received_on",
        "payer_name",
        "external_transaction_id",
        "evidence_reference",
      ]),
    };
  const data = parsed.data;
  const difference = sumMoney([data.observed_amount, `-${data.balance}`]) ?? "0";
  if (Number(difference) > 0)
    return { error: `That's more than the ${formatMoney(data.balance)} owing.` };
  if (Number(difference) < 0 && !data.part)
    return {
      error: `That's less than the ${formatMoney(data.balance)} owing. Tick Part payment if it is part of it.`,
    };
  const observedAt = lagosLocalToApi(`${data.received_on}T12:00`);
  if (!observedAt || Date.parse(observedAt) > Date.now() + 86_400_000)
    return { error: "Choose the day it arrived." };
  let matched: boolean | undefined;
  try {
    const { data: result } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/billing/manual-transfers",
      {
        body: {
          organization_id: data.organization_id,
          commercial_terms_id: data.commercial_terms_id,
          external_transaction_id: data.external_transaction_id,
          observed_amount: data.observed_amount,
          // Whole amount owed, or the part the person confirmed.
          expected_amount: data.part ? data.observed_amount : data.balance,
          allocation_amount: null,
          currency: "NGN",
          payer_name: data.payer_name,
          evidence_reference: data.evidence_reference,
          observed_at: observedAt,
        },
      },
    );
    matched = result?.matched;
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(data.campaign_id);
  return matched === false
    ? { done: "Payment saved, but it didn't match what is owed, so it isn't counted" }
    : { done: "Payment recorded" };
}

const reverseSchema = z.object({
  campaign_id: uuid,
  receipt_id: uuid,
  kind: z.enum(["refund", "not_received"], { error: "Choose why." }),
  reason,
});

/** Take a payment back off the campaign: returned to the advertiser, or never arrived. */
export async function reverseAction(form: FormData): Promise<ActionResult> {
  const parsed = reverseSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["kind", "reason"]) };
  const { campaign_id, receipt_id, ...body } = parsed.data;
  return run(
    campaign_id,
    async () =>
      createApiClient(await getSessionToken()).POST("/api/v1/admin/receipts/{receipt_id}/reverse", {
        params: { path: { receipt_id } },
        body,
      }),
    "Payment reversed",
  );
}

const notReceivedSchema = z.object({ campaign_id: uuid, receipt_id: uuid, reason });

/** A reversed payment that never arrived. */
export async function notReceivedAction(form: FormData): Promise<ActionResult> {
  const parsed = notReceivedSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["reason"]) };
  const { campaign_id, receipt_id, reason: why } = parsed.data;
  return run(
    campaign_id,
    async () =>
      createApiClient(await getSessionToken()).POST(
        "/api/v1/admin/receipts/{receipt_id}/not-received",
        { params: { path: { receipt_id } }, body: { reason: why } },
      ),
    "Marked as not received",
  );
}

const refundSchema = z.object({
  campaign_id: uuid,
  commercial_terms_id: uuid,
  receipt_id: uuid,
  reversed: z.enum(["0", "1"]),
  refund_due: z.string().regex(/^\d+(\.\d{1,2})?$/),
  amount: amount("refund"),
  external_reference: text("Enter the bank reference.", 255),
  reason,
});
const REFUND_HALF_DONE = "The payment is marked as returned, but the refund wasn't recorded.";

/**
 * Record refund, one act for the person: mark the payment as returned to the advertiser
 * (unless it already is), then record the refund paid back. The server repeats a
 * returned-to-advertiser reversal harmlessly, so trying again never reverses twice.
 */
export async function recordRefundAction(form: FormData): Promise<ActionResult> {
  const parsed = refundSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { error: formProblem(parsed.error, ["amount", "external_reference", "reason"]) };
  const { campaign_id, reversed, refund_due, ...body } = parsed.data;
  // Checked before anything is written, so a refund too large never leaves a half-done record.
  if (Number(body.amount) > Number(refund_due))
    return { error: `Enter a refund no larger than ${formatMoney(refund_due, "NGN")}.` };
  const api = createApiClient(await getSessionToken());
  if (reversed === "0") {
    try {
      await api.POST("/api/v1/admin/receipts/{receipt_id}/reverse", {
        params: { path: { receipt_id: body.receipt_id } },
        body: { kind: "refund", reason: body.reason },
      });
    } catch (error) {
      return { error: refusal(error) };
    }
  }
  try {
    await api.POST("/api/v1/admin/refunds", {
      body: { ...body, settlement_provider: PAID_BACK_BY },
    });
  } catch (error) {
    const why = refusal(error);
    refresh(campaign_id);
    if (reversed === "1") return { error: why };
    // The reversal stands; the same button finishes the refund without reversing again.
    return {
      error: `${REFUND_HALF_DONE} ${why === UNREACHABLE || why === STALE ? "Try again." : why}`,
    };
  }
  refresh(campaign_id);
  return { done: "Refund recorded" };
}

// --- Funding ------------------------------------------------------------------------

const fundingSchema = z.object({
  campaign_id: uuid,
  payment_class: z.enum(["standard_prepaid", "approved_corporate_credit"]),
  max_driver_liability: amount("driver pay limit"),
  reason,
  credit_limit: z.string().optional(),
  due_on: z.string().optional(),
  credit_terms: z.string().optional(),
});

/**
 * Approve funding: the driver pay limit, and for company credit the credit itself. Any
 * change waiting for funding is applied by the server when the new funding covers it.
 */
export async function approveFundingAction(form: FormData): Promise<ActionResult> {
  const parsed = fundingSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { error: formProblem(parsed.error, ["max_driver_liability", "reason"]) };
  const data = parsed.data;
  const credit = data.payment_class === "approved_corporate_credit";
  let creditFields = {};
  if (credit) {
    const limit = amount("credit amount").safeParse(data.credit_limit ?? "");
    if (!limit.success) return { error: limit.error.issues[0]!.message };
    const dueAt = /^\d{4}-\d{2}-\d{2}$/.test(data.due_on ?? "")
      ? lagosLocalToApi(`${data.due_on}T23:59`)
      : null;
    if (!dueAt || Date.parse(dueAt) <= Date.now())
      return { error: "Choose a due date in the future." };
    const notes = (data.credit_terms ?? "").trim();
    if (!notes) return { error: "Enter the credit terms." };
    creditFields = {
      credit_limit: limit.data,
      due_at: dueAt,
      credit_terms: { notes: notes.slice(0, 2000) },
    };
  }
  let applied: unknown;
  try {
    const { data: result } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/campaigns/{campaign_id}/financial-authority",
      {
        params: { path: { campaign_id: data.campaign_id } },
        body: {
          authority_type: credit ? "approved_credit" : "prepaid_cash",
          max_driver_liability: data.max_driver_liability,
          reason: data.reason,
          ...creditFields,
        },
      },
    );
    applied = result?.applied_change_ids;
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(data.campaign_id);
  return {
    done:
      Array.isArray(applied) && applied.length
        ? "Funding approved · change applied"
        : "Funding approved",
  };
}

const settlementSchema = z.object({
  campaign_id: uuid,
  commercial_terms_id: uuid,
  external_reference: text("Enter the bank reference.", 255),
  reason,
});

/** The company's payment that settles a cancelled credit campaign. */
export async function creditSettlementAction(form: FormData): Promise<ActionResult> {
  const parsed = settlementSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { error: formProblem(parsed.error, ["external_reference", "reason"]) };
  const { campaign_id, ...body } = parsed.data;
  return run(
    campaign_id,
    async () =>
      createApiClient(await getSessionToken()).POST("/api/v1/admin/credit-settlements", {
        body: { ...body, settlement_provider: PAID_BACK_BY },
      }),
    "Credit payment recorded",
  );
}

// --- Pay terms ----------------------------------------------------------------------

/** Publish a new weekly amount for the campaign from a future time. */
export async function changePayTermsAction(form: FormData): Promise<ActionResult> {
  const parsed = payTermsFormSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return {
      error: formProblem(parsed.error, ["weekly_amount_naira", "effective_from", "reason"]),
    };
  const { campaign_id, ...body } = parsed.data;
  return run(
    campaign_id,
    async () =>
      createApiClient(await getSessionToken()).POST(
        "/api/v1/admin/campaigns/{campaign_id}/payout-revisions",
        { params: { path: { campaign_id } }, body },
      ),
    "Pay terms changed",
  );
}
