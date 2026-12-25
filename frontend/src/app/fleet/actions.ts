"use server";

import { revalidatePath } from "next/cache";
import { createApiClient } from "@/lib/api/client";
import { publicActionError } from "@/lib/api/public-action-error";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";

/** What went wrong in plain words, or nothing when it worked. */
type FleetActionResult = { error?: string };

const REFUSALS = {
  BANK_CHECK_INVALID: "Check your bank and account number again.",
  VALIDATION_ERROR: "Check your bank details and try again.",
  FLEET_AGREEMENT_REQUIRED: "Read and agree to the fleet agreement.",
  FLEET_NOT_ACTIVE: "Your fleet isn't active right now, so its joining link is off.",
};

async function change(
  request: (api: ReturnType<typeof createApiClient>) => Promise<unknown>,
): Promise<FleetActionResult> {
  try {
    await request(createApiClient(await getSessionToken()));
  } catch (error) {
    return { error: publicActionError(error, REFUSALS, "That didn't work. Please try again.") };
  }
  revalidatePath("/fleet", "layout");
  return {};
}

export async function newJoiningLinkAction(): Promise<FleetActionResult> {
  return change((api) => api.POST("/api/v1/fleet/join-code"));
}

export async function sendBankAccountAction(
  details: components["schemas"]["FleetBankAccountCreate"],
): Promise<FleetActionResult> {
  return change((api) => api.POST("/api/v1/fleet/bank-account", { body: details }));
}
