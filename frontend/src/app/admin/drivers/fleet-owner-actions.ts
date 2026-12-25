"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { formProblem, STALE } from "@/lib/api/form-problem";
import { publicActionError } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";
import { testTransferReference } from "@/lib/staff/test-transfer";

const REFUSALS: Record<string, string> = {
  DRIVER_FLEET_UNCHANGED: STALE,
  FLEET_NOT_ACTIVE: "That fleet isn't active. Reload the page.",
  FLEET_NOT_FOUND: STALE,
  DRIVER_PROFILE_NOT_FOUND: STALE,
  DRIVER_HAS_OPEN_JOB: "This driver has a job offer or a job. End it or wait first.",
  DRIVER_HAS_OPEN_TRIP: "This driver is on a trip. Wait until it ends.",
  DRIVER_DETAILS_IN_REVIEW: "This driver's papers are in review. Decide them first.",
  DRIVER_CAR_NOT_SENT:
    "This driver hasn't sent their car yet. Once they have, decide their papers, then change the fleet.",
  DRIVER_CAR_IN_REVIEW: "This driver's car papers are in review. Decide them first.",
  PAYEE_NOT_FOUND: STALE,
  BANK_ACCOUNT_VERSION_STALE: "The fleet sent new bank details. Reload the page.",
  BANK_ACCOUNT_ALREADY_CHECKED: STALE,
};

const uuid = z.string().uuid();
const reason = z
  .string({ error: "Give a reason of at least 3 characters." })
  .trim()
  .min(3, "Give a reason of at least 3 characters.")
  .max(500, "Keep the reason under 500 characters.");
const name = z.string().max(255);

/** One staff change to a fleet or to a driver's place in one, answered in the dialog. */
async function change<Values>(
  schema: z.ZodType<Values>,
  typed: readonly string[],
  form: FormData,
  send: (api: ReturnType<typeof createApiClient>, values: Values) => Promise<unknown>,
  done: (values: Values) => string,
): Promise<ActionResult> {
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, typed) };
  try {
    await send(createApiClient(await getSessionToken()), parsed.data);
  } catch (error) {
    return {
      error:
        error instanceof ApiError
          ? publicActionError(error, REFUSALS)
          : "Couldn't reach the server. Try again.",
    };
  }
  revalidatePath("/admin/drivers", "layout");
  revalidatePath("/admin/compliance", "layout");
  revalidatePath("/admin/finance", "layout");
  return { done: done(parsed.data) };
}

const fleetChoiceSchema = z.object({
  driver_id: uuid,
  fleet_id: z
    .literal("none")
    .transform(() => null)
    .or(z.string().uuid("Choose a fleet.")),
  reason,
  name,
});

/** Move a driver to a fleet, to another one, or out of theirs. */
export async function changeFleetAction(form: FormData): Promise<ActionResult> {
  return change(
    fleetChoiceSchema,
    ["fleet_id", "reason"],
    form,
    (api, values) =>
      api.POST("/api/v1/admin/drivers/{driver_profile_id}/fleet", {
        params: { path: { driver_profile_id: values.driver_id } },
        body: { fleet_id: values.fleet_id, reason: values.reason },
      }),
    (values) => `Fleet changed for ${values.name}`,
  );
}

const fleetStatusSchema = z.object({
  fleet_id: uuid,
  intent: z.enum(["suspend", "restore"]),
  reason,
  name,
});

/** Suspend a fleet, restore it, or finish a restore that stopped part way. */
export async function fleetStatusAction(form: FormData): Promise<ActionResult> {
  return change(
    fleetStatusSchema,
    ["reason"],
    form,
    (api, { fleet_id, intent, reason }) => {
      const request = { params: { path: { fleet_id } }, body: { reason } };
      return intent === "suspend"
        ? api.POST("/api/v1/admin/fleets/{fleet_id}/suspend", request)
        : api.POST("/api/v1/admin/fleets/{fleet_id}/restore", request);
    },
    (values) => `${values.name} ${values.intent === "suspend" ? "suspended" : "restored"}`,
  );
}

const ownBankSchema = z.object({
  payee_id: uuid,
  bank_code: z.string().min(1, "Choose the bank.").max(16, "Choose the bank."),
  account_number: z.string().regex(/^\d{10}$/, "Enter the 10-digit account number."),
  account_name: z
    .string()
    .trim()
    .min(1, "Enter the account name.")
    .max(255, "Keep the account name shorter."),
  verification_reference: testTransferReference,
  name,
});

/** Finance adds the checked account of a fleet driver who is still owed pay of their own. */
export async function addBankAction(form: FormData): Promise<ActionResult> {
  return change(
    ownBankSchema,
    ["bank_code", "account_number", "account_name", "verification_reference"],
    form,
    (api, { payee_id, bank_code, account_number, account_name, verification_reference }) =>
      api.POST("/api/v1/admin/payees/{payee_id}/bank-account-versions", {
        params: { path: { payee_id } },
        body: { bank_code, account_number, account_name, verification_reference },
      }),
    (values) => `Bank details added for ${values.name}`,
  );
}

const fleetBankSchema = z.object({
  fleet_id: uuid,
  bank_account_version_id: uuid,
  name,
});

/** The test transfer proved the fleet's account pays out. */
export async function confirmFleetBankAction(form: FormData): Promise<ActionResult> {
  return change(
    fleetBankSchema.extend({ verification_reference: testTransferReference }),
    ["verification_reference"],
    form,
    (api, { fleet_id, bank_account_version_id, verification_reference }) =>
      api.POST("/api/v1/admin/fleets/{fleet_id}/bank-account/confirm", {
        params: { path: { fleet_id } },
        body: { bank_account_version_id, verification_reference },
      }),
    (values) => `Bank details checked for ${values.name}`,
  );
}

/** The account couldn't be confirmed: the fleet is asked for other details. */
export async function refuseFleetBankAction(form: FormData): Promise<ActionResult> {
  return change(
    fleetBankSchema,
    [],
    form,
    (api, { fleet_id, bank_account_version_id }) =>
      api.POST("/api/v1/admin/fleets/{fleet_id}/bank-account/refuse", {
        params: { path: { fleet_id } },
        body: { bank_account_version_id },
      }),
    (values) => `${values.name} asked for other bank details`,
  );
}
