"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { formProblem, STALE } from "@/lib/api/form-problem";
import { publicActionError } from "@/lib/api/public-action-error";
import { requireRole } from "@/lib/auth/current-user";
import { getSessionToken } from "@/lib/auth/session";
import { cancelWholeCampaign } from "./[campaignId]/cancellation-actions";

const REFUSALS: Record<string, string> = {
  CAMPAIGN_REVIEW_STATE_CONFLICT: STALE,
  CAMPAIGN_REJECTION_REASON_REQUIRED: "Say what needs to change.",
  PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED: "Waiting for Finance's funding approval.",
  FULL_FUNDING_REQUIRED: "Waiting for full funding.",
  PRODUCTION_WAIT_ACTIVE: "The 24-hour wait hasn't ended yet.",
  CREDIT_AUTHORITY_EXPIRED: "The company's credit has expired. Ask Finance to renew it.",
  WAIVER_NOT_APPLICABLE: STALE,
  VALID_EXPEDITED_WAIVER_REQUIRED: STALE,
  BUDGET_RESUME_NOT_AUTHORIZED:
    "Resuming needs a new payment or a bigger budget since the pause, enough to cover what's booked.",
  BUDGET_RESUME_ALREADY_RECORDED: STALE,
  BUDGET_PAUSE_AUTHORITY_MISSING: STALE,
  CAMPAIGN_NOT_BUDGET_PAUSED: STALE,
  CAMPAIGN_FINANCIAL_CUTOFF: "This campaign can no longer start production.",
  CAMPAIGN_CHANGE_STALE: STALE,
  CAMPAIGN_CHANGE_DECISION_CONFLICT: STALE,
  CAMPAIGN_CHANGE_RETROACTIVE_DATE: "The requested dates have passed. Reject this request.",
  CAMPAIGN_CANCELLED: "This campaign was cancelled.",
  CAMPAIGN_FINISHED: "This campaign has ended.",
  INVALID_CAMPAIGN_WINDOW: "The new dates don't fit this campaign.",
  COMPLAINT_NOT_WITH_OPERATIONS: "This request was already answered.",
};

/** Fields the person types; any other bad value is a stale page. */
const TYPED = ["reason"];

function refusal(error: unknown): string {
  unstable_rethrow(error);
  return error instanceof ApiError
    ? publicActionError(error, REFUSALS)
    : "Couldn't reach the server. Try again.";
}

function refresh(campaignId: string) {
  revalidatePath("/admin/campaigns", "layout");
  revalidatePath("/admin/operations");
  revalidatePath(`/advertiser/campaigns/${campaignId}`);
}

const uuid = z.string().uuid();

const decisionSchema = z.discriminatedUnion("intent", [
  z.object({ campaign_id: uuid, intent: z.literal("approve") }),
  z.object({
    campaign_id: uuid,
    intent: z.literal("reject"),
    reason: z
      .string()
      .trim()
      .min(1, "Say what needs to change.")
      .max(2000, "Keep it under 2,000 characters."),
  }),
]);

/** Approve a campaign in review, or send it back to the advertiser. */
export async function decideCampaignAction(form: FormData): Promise<ActionResult> {
  const parsed = decisionSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  const api = createApiClient(await getSessionToken());
  const path = { params: { path: { campaign_id: parsed.data.campaign_id } } };
  try {
    if (parsed.data.intent === "approve")
      await api.POST("/api/v1/admin/campaigns/{campaign_id}/approve", path);
    else
      await api.POST("/api/v1/admin/campaigns/{campaign_id}/reject", {
        ...path,
        body: { reason: parsed.data.reason },
      });
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(parsed.data.campaign_id);
  return { done: parsed.data.intent === "approve" ? "Campaign approved" : "Sent to advertiser" };
}

const productionSchema = z.object({
  campaign_id: uuid,
  waiver_id: z.union([uuid, z.literal("")]).optional(),
});

/** Operations records that production has started (wraps are being made). */
export async function startProductionAction(form: FormData): Promise<ActionResult> {
  const parsed = productionSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/campaigns/{campaign_id}/production-start",
      {
        params: { path: { campaign_id: parsed.data.campaign_id } },
        body: { waiver_id: parsed.data.waiver_id || null },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(parsed.data.campaign_id);
  return { done: "Production started" };
}

const reasonSchema = z.object({
  campaign_id: uuid,
  reason: z
    .string()
    .trim()
    .min(1, "Enter a reason.")
    .max(1000, "Keep the reason under 1,000 characters."),
});

/** Finance lifts a budget pause once funding allows it. */
export async function restartCampaignAction(form: FormData): Promise<ActionResult> {
  await requireRole("admin");
  const parsed = reasonSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/campaigns/{campaign_id}/budget-policy-resume",
      {
        params: { path: { campaign_id: parsed.data.campaign_id } },
        body: { reason: parsed.data.reason },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(parsed.data.campaign_id);
  revalidatePath("/admin/finance");
  return { done: "Campaign resumed" };
}

const cancelSchema = reasonSchema.extend({ client_request_id: uuid });

/** Cancel the whole campaign with a reason. */
export async function cancelCampaignAction(form: FormData): Promise<ActionResult> {
  const parsed = cancelSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  const result = await cancelWholeCampaign({
    campaignId: parsed.data.campaign_id,
    reason: parsed.data.reason,
    requestId: parsed.data.client_request_id,
  });
  if (result.error) return { error: result.error };
  refresh(parsed.data.campaign_id);
  return { done: "Campaign cancelled" };
}

const keepSchema = z.object({
  campaign_id: uuid,
  complaint_id: uuid,
  client_request_id: uuid,
});

/**
 * Operations keeps the campaign running: the server answers the advertiser's cancellation
 * request with its fixed reply and resolves it.
 */
export async function keepRunningAction(form: FormData): Promise<ActionResult> {
  const parsed = keepSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/complaints/{complaint_id}/keep-running",
      {
        params: { path: { complaint_id: parsed.data.complaint_id } },
        body: { client_request_id: parsed.data.client_request_id },
      },
    );
  } catch (error) {
    return { error: refusal(error), refresh: true };
  }
  refresh(parsed.data.campaign_id);
  revalidatePath("/admin/customer-service");
  return { done: "Kept running" };
}

const changeSchema = z.object({
  request_id: uuid,
  campaign_id: uuid,
  intent: z.enum(["approve", "reject"]),
  reason: z
    .string()
    .trim()
    .min(1, "Enter a reason.")
    .max(1000, "Keep the reason under 1,000 characters."),
});

/** Decide an advertiser's change request; an approval may wait for funding. */
export async function decideChangeAction(form: FormData): Promise<ActionResult> {
  const parsed = changeSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  const endpoint =
    parsed.data.intent === "approve"
      ? "/api/v1/admin/campaign-change-requests/{request_id}/approve"
      : "/api/v1/admin/campaign-change-requests/{request_id}/reject";
  let waiting = false;
  try {
    const { data } = await createApiClient(await getSessionToken()).POST(endpoint, {
      params: { path: { request_id: parsed.data.request_id } },
      body: { reason: parsed.data.reason },
    });
    waiting = parsed.data.intent === "approve" && data?.status === "pending_funding";
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(parsed.data.campaign_id);
  revalidatePath("/admin/finance");
  return {
    done:
      parsed.data.intent === "reject"
        ? "Change rejected"
        : waiting
          ? "Change approved · waiting for funding"
          : "Change approved",
  };
}
