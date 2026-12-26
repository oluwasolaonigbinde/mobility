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
  PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED: "The advertiser must accept a quotation first.",
  FULL_FUNDING_REQUIRED: "The advertiser must pay the full price first.",
  CAMPAIGN_PRICE_ZERO: "The price is ₦0. Finance must add a debit note, and the advertiser pay it.",
  FUNDING_APPROVAL_REQUIRED: "Waiting for Finance's funding approval.",
  PRODUCTION_WAIT_ACTIVE: "The 24-hour wait hasn't ended yet.",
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
  GUARANTEE_NOT_SHORT: "The guaranteed car-days have all been delivered. No extra time is due.",
  FREE_EXTENSION_NOT_LATER: "Choose a day after the campaign ends now.",
  FREE_EXTENSION_WAITING:
    "Free extra time is already waiting. To give different extra time, reject that one on the Changes tab first.",
  ADVERTISER_DATE_CHANGE_OPEN:
    "The advertiser asked to change the dates, and that goes first. Open the Changes tab to see who acts next.",
  CAMPAIGN_CHANGE_RETRY_CONFLICT: STALE,
  COMPLAINT_NOT_WITH_OPERATIONS: "This request was already answered.",
  CAMPAIGN_NOT_RUNNING: "This campaign has ended, so the new design can't be printed.",
  DESIGN_NOT_APPROVED:
    "The new design isn't approved, or its file no longer passes the safety check. Ask Compliance.",
  DESIGN_CHANGE_NOT_PAID: "The full payment isn't in yet. Printing can start once it is.",
  DESIGN_CHANGE_CLOSED: "This request was already closed. A new design needs a new request.",
  DESIGN_CHANGE_NOT_PRINTED: "Start printing first.",
  DESIGN_CHANGE_CARS_LEFT:
    "Some offers or cars are still on the old design. Finish once none is left.",
  DESIGN_CHANGE_PRINTING_STARTED:
    "Printing has started, so this request can't be closed. Finish it once every car is changed.",
  DESIGN_CHANGE_STILL_OWED:
    "The advertiser still owes this price. Ask Finance to credit it to zero first.",
  DESIGN_CHANGE_MONEY_HELD:
    "Money received for this design is still held, so this request can't be closed. Ask Finance.",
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

const designSchema = z.object({ campaign_id: uuid, change_id: uuid });

async function changeDesign(
  { campaign_id, change_id }: z.infer<typeof designSchema>,
  call: (api: ReturnType<typeof createApiClient>, change: string) => Promise<unknown>,
  done: string,
): Promise<ActionResult> {
  try {
    await call(createApiClient(await getSessionToken()), change_id);
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(campaign_id);
  return { done };
}

/** Operations starts printing a new design that is paid in full; its drivers are told. */
export async function startPrintingAction(form: FormData): Promise<ActionResult> {
  const parsed = designSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  return changeDesign(
    parsed.data,
    (api, change_id) =>
      api.POST("/api/v1/admin/design-changes/{change_id}/start-printing", {
        params: { path: { change_id } },
      }),
    "Printing started",
  );
}

/** Every car is changed: the advertiser can ask for the next new design. */
export async function finishDesignChangeAction(form: FormData): Promise<ActionResult> {
  const parsed = designSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  return changeDesign(
    parsed.data,
    (api, change_id) =>
      api.POST("/api/v1/admin/design-changes/{change_id}/finish", {
        params: { path: { change_id } },
      }),
    "Design change finished",
  );
}

/** A request for a new design that won't go ahead. */
export async function closeDesignChangeAction(form: FormData): Promise<ActionResult> {
  const parsed = reasonSchema.extend({ change_id: uuid }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  const { reason } = parsed.data;
  return changeDesign(
    parsed.data,
    (api, change_id) =>
      api.POST("/api/v1/admin/design-changes/{change_id}/close", {
        params: { path: { change_id } },
        body: { reason },
      }),
    "Request closed",
  );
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

const changeReason = z
  .string()
  .trim()
  .min(1, "Enter a reason.")
  .max(1000, "Keep the reason under 1,000 characters.");
const changeSchema = z.object({
  request_id: uuid,
  campaign_id: uuid,
  intent: z.enum(["approve", "reject"]),
  reason: changeReason,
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

const freeExtensionSchema = z.object({
  campaign_id: uuid,
  client_request_id: uuid,
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the new last day."),
  reason: changeReason,
});

/** Make up a guarantee's shortfall with a later end, at no charge. */
export async function giveFreeExtensionAction(form: FormData): Promise<ActionResult> {
  const parsed = freeExtensionSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["end_date", ...TYPED]) };
  const { campaign_id, ...body } = parsed.data;
  let waiting = false;
  try {
    const { data } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/campaigns/{campaign_id}/free-extension",
      { params: { path: { campaign_id } }, body },
    );
    waiting = data?.status === "pending_funding";
  } catch (error) {
    return { error: refusal(error) };
  }
  refresh(campaign_id);
  revalidatePath("/admin/finance");
  return {
    done: waiting
      ? "Extra time waits for Finance to raise the driver pay limit"
      : "Extra time given",
  };
}
