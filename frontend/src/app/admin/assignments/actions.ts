"use server";

import { DRIVER_WEEKLY_AMOUNT_CONFLICT, JOB_START_REFUSALS } from "@/lib/assignments/start-message";
import { lagosLocalToApi } from "@/lib/campaigns/schema";
import { publicActionError } from "@/lib/api/public-action-error";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import type { ActionResult } from "@/components/staff/action-dialog";

const createSchema = z.object({
  campaign_id: z.string().uuid("Pick a campaign"),
  driver_profile_id: z.string().uuid("Pick a driver"),
  vehicle_id: z.string().uuid("Pick a vehicle"),
  creative_id: z.string().uuid("Select approved artwork"),
  expires_at: z.string().datetime({ offset: true }),
  recommendation_context: z
    .object({
      vehicle_type: z.literal("car"),
      matching_version: z.literal("matching_v2"),
      fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .optional(),
});

const offerErrors = {
  FORBIDDEN_ROLE: "An active staff login is required to send a job offer.",
  CAMPAIGN_NOT_FOUND: "This campaign could not be found. Choose a campaign again.",
  DRIVER_PROFILE_NOT_FOUND: "This driver could not be found. Choose a driver again.",
  VEHICLE_NOT_FOUND: "This car could not be found. Choose a car again.",
  CAMPAIGN_NOT_ASSIGNABLE: "This campaign can't take job offers in its current status.",
  CAMPAIGN_EXPIRED: "This campaign has ended. You can no longer offer jobs for it.",
  CAMPAIGN_PAUSED_BY_BUDGET:
    "This campaign is paused by its budget. Resume it before offering jobs.",
  COMPLETE_CAMPAIGN_WINDOW_REQUIRED: "Set the campaign’s start and end before offering jobs.",
  INVALID_OFFER_EXPIRY: "Choose an expiry in the future and within the campaign dates.",
  DRIVER_PROFILE_NOT_ACTIVE: "Choose a driver whose profile is active.",
  VEHICLE_NOT_ACTIVE: "Choose an active car.",
  VEHICLE_DRIVER_PROFILE_MISMATCH: "Choose a car that belongs to this driver.",
  DRIVER_PERSON_PAYEE_NOT_APPROVED: "This driver's documents are not currently approved.",
  VEHICLE_APPROVAL_REQUIRED: "Approve the car before offering this job.",
  DUPLICATE_CAMPAIGN_VEHICLE_ASSIGNMENT:
    "This car already has an offer or a job on this campaign, or its job there has ended. It can't be offered this campaign again.",
  ACTIVE_ASSIGNMENT_EXISTS_FOR_DRIVER: "This driver already has a running job.",
  ACTIVE_ASSIGNMENT_EXISTS_FOR_VEHICLE: "This car already has a running job.",
  VEHICLE_BOOKED_FOR_THESE_DATES:
    "This car already has a job on some of these dates. Choose another car.",
  APPROVED_CAMPAIGN_CREATIVE_REQUIRED: "Choose approved artwork before offering this job.",
  MANAGED_CLEAN_CREATIVE_REQUIRED:
    "Upload a new artwork file and have it approved before offering this job.",
  CREATIVE_CONTENT_IDENTITY_REQUIRED:
    "Upload a new artwork file and have it approved before offering this job.",
  CREATIVE_VERSION_REQUIRED: "Save and approve the artwork before offering this job.",
  DRIVER_SERVICE_AREA_REQUIRED: "Add where the driver usually drives before sending a job offer.",
  DRIVER_WEEKLY_AMOUNT_CONFLICT,
  FROZEN_PAYOUT_TERMS_REQUIRED: "Set pay terms that are in effect before offering jobs.",
  TARGET_AREA_REQUIRED: "Add a campaign area before offering jobs.",
  CAMPAIGN_ZONE_GEOMETRY_REQUIRED: "Check that all campaign areas are drawn on the map.",
  CAMPAIGN_VERSION_REQUIRED: "Save the campaign details before offering jobs.",
  STALE_RECOMMENDATION: "Find drivers again and choose a current recommendation.",
};

const JOB_REFUSALS: Record<string, string> = {
  ...offerErrors,
  DRIVER_LOGIN_NOT_ACTIVE: "This driver's login isn't active.",
  DRIVER_PERSON_PAYEE_NOT_APPROVED: "This driver's documents are not currently approved.",
  VEHICLE_APPROVAL_REQUIRED: "This car isn't approved.",
  INVALID_ASSIGNMENT_TRANSITION: "This changed since you opened it. Reload the page.",
  ASSIGNMENT_FINISHED: "This job has already ended.",
};

const START_REFUSALS: Record<string, string> = {
  ...JOB_REFUSALS,
  ...JOB_START_REFUSALS,
};

function jobRefusal(error: unknown, messages = JOB_REFUSALS): string {
  unstable_rethrow(error);
  return error instanceof ApiError
    ? publicActionError(error, messages)
    : "Couldn't reach the server. Try again.";
}

function refreshJobs() {
  revalidatePath("/admin/campaigns", "layout");
  revalidatePath("/admin/drivers", "layout");
  revalidatePath("/admin/cars");
  revalidatePath("/admin/jobs");
  revalidatePath("/admin/operations");
}

/** Send a job offer from a dialog. */
export async function offerJobAction(form: FormData): Promise<ActionResult> {
  const expiresAt = lagosLocalToApi(String(form.get("expires_at") ?? ""));
  if (!expiresAt || Date.parse(expiresAt) <= Date.now())
    return { error: "Choose an expiry in the future." };
  const recommendation = {
    vehicle_type: form.get("recommendation_vehicle_type"),
    matching_version: form.get("recommendation_matching_version"),
    fingerprint: form.get("recommendation_fingerprint"),
  };
  const parsed = createSchema.safeParse({
    campaign_id: form.get("campaign_id"),
    driver_profile_id: form.get("driver_profile_id"),
    vehicle_id: form.get("vehicle_id"),
    creative_id: form.get("creative_id"),
    expires_at: expiresAt,
    recommendation_context: recommendation.fingerprint ? recommendation : undefined,
  });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === "recommendation_context") return { error: offerErrors.STALE_RECOMMENDATION };
    return { error: "Choose a campaign, car and artwork." };
  }
  try {
    await createApiClient(await getSessionToken()).POST("/api/v1/admin/campaign-assignments", {
      body: parsed.data,
    });
  } catch (error) {
    return { error: jobRefusal(error) };
  }
  refreshJobs();
  const name = String(form.get("name") ?? "").slice(0, 200);
  return { done: name ? `Offer sent to ${name}` : "Offer sent" };
}

const jobSchema = z.object({
  assignment_id: z.string().uuid(),
  reason: z.string().trim().max(1000).optional(),
  intent: z.enum(["withdraw", "cancel"]).optional(),
});

/** Withdraw an offer not yet accepted, or remove an accepted or running job's car from its campaign. */
export async function cancelJobAction(form: FormData): Promise<ActionResult> {
  const parsed = jobSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success || !parsed.data.reason) return { error: "Enter a reason." };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/campaign-assignments/{assignment_id}/cancel",
      {
        params: { path: { assignment_id: parsed.data.assignment_id } },
        body: { reason: parsed.data.reason },
      },
    );
  } catch (error) {
    return { error: jobRefusal(error) };
  }
  refreshJobs();
  return { done: parsed.data.intent === "withdraw" ? "Offer withdrawn" : "Removed from campaign" };
}

/** Start an accepted job whose photos are approved. */
export async function startJobAction(form: FormData): Promise<ActionResult> {
  const parsed = jobSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "This changed since you opened it. Reload the page." };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/campaign-assignments/{assignment_id}/activate",
      { params: { path: { assignment_id: parsed.data.assignment_id } }, body: {} },
    );
  } catch (error) {
    return { error: jobRefusal(error, START_REFUSALS) };
  }
  refreshJobs();
  return { done: "Job started" };
}

export interface ArtworkChoice {
  id: string;
  name: string;
}

/** A campaign's approved artwork, for the offer dialog. */
export async function campaignArtworkAction(
  campaignId: string,
): Promise<{ items?: ArtworkChoice[]; error?: string }> {
  if (!z.string().uuid().safeParse(campaignId).success) return { items: [] };
  try {
    const { data } = await createApiClient(await getSessionToken()).GET(
      "/api/v1/admin/campaigns/{campaign_id}/creatives",
      // The server lists only artwork an offer can carry, by the offer's own rule.
      { params: { path: { campaign_id: campaignId }, query: { offerable: true, limit: 100 } } },
    );
    if (!data) return { error: "Couldn't load the artwork." };
    return { items: data.items.map((item) => ({ id: item.id, name: item.name })) };
  } catch (error) {
    unstable_rethrow(error);
    return { error: "Couldn't load the artwork." };
  }
}
