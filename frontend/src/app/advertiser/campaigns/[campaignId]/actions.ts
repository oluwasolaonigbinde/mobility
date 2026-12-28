"use server";

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { publicActionError } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";
import { GUARANTEE_NEEDS_CARS, campaignBasicsSchema, toApiDatetime } from "@/lib/campaigns/schema";

const submitSchema = z.object({
  campaignId: z.string().uuid(),
});

const creativeSubmitSchema = submitSchema.extend({
  creativeId: z.string().uuid(),
});

const creativeReplaceSchema = creativeSubmitSchema.extend({
  storedFileId: z.string().uuid(),
  creativeType: z.enum(["image", "pdf"]),
});

const optionalLagosDateTime = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  .optional()
  .or(z.literal(""));

const changeSchema = z
  .object({
    campaignId: z.string().uuid(),
    clientRequestId: z.string().uuid(),
    budgetAmount: z
      .string()
      .trim()
      .regex(/^\d+(\.\d{1,2})?$/)
      .optional()
      .or(z.literal("")),
    dailyBudgetAmount: z
      .string()
      .trim()
      .regex(/^\d+(\.\d{1,2})?$/)
      .optional()
      .or(z.literal("")),
    startAt: optionalLagosDateTime,
    endAt: optionalLagosDateTime,
    reason: z.string().trim().min(1, "A reason is required").max(1000),
  })
  .refine(
    ({ budgetAmount, dailyBudgetAmount, startAt, endAt }) =>
      Boolean(budgetAmount || dailyBudgetAmount || startAt || endAt),
    "Enter at least one change.",
  );

export interface CampaignReviewActionState {
  commandId?: string;
  error?: string;
  done?: string;
  confirmedRequest?: components["schemas"]["AdvertiserCampaignChangeRead"];
  preview?: components["schemas"]["AdvertiserCampaignChangePreviewRead"];
  proposal?: {
    budgetAmount?: string;
    dailyBudgetAmount?: string;
    startAt?: string;
    endAt?: string;
    reason: string;
  };
}

const campaignActionErrors = {
  CAMPAIGN_ARTWORK_LOCKED:
    "This campaign's artwork is locked. Refresh the page and use Change the design.",
  CAMPAIGN_CHANGE_NOOP: "Enter a change that differs from the current campaign.",
  CAMPAIGN_CHANGE_RETROACTIVE_DATE: "Choose a future campaign date.",
  INVALID_CAMPAIGN_WINDOW: "The campaign start must remain before its end.",
  INVALID_CAMPAIGN_BUDGET: "The daily budget cannot exceed the total budget.",
  CAMPAIGN_CHANGE_STALE: "Campaign details changed. Preview the change again.",
  CAMPAIGN_CHANGE_PREVIEW_STALE: "Something changed. Preview the change again.",
  CAMPAIGN_CHANGE_RETRY_CONFLICT: "This confirmation no longer matches the preview. Preview again.",
  CAMPAIGN_REVIEW_STATE_CONFLICT: "The campaign's status changed. Refresh and try again.",
  CAMPAIGN_INCOMPLETE_FOR_REVIEW:
    "Add start and end dates, a total budget, the number of cars and at least one main area before submitting for review.",
  CREATIVE_REVIEW_STATE_CONFLICT: "This artwork has changed. Refresh the page and try again.",
  CREATIVE_FILE_NOT_CLEARED: "Your artwork file isn't ready yet.",
} as const;

/** What confirming a change led to; the list below it says what a waiting one waits for. */
const changeResult: Record<string, string> = {
  applied: "Change applied.",
  pending_admin: "Change sent to Terrax Media for review.",
  pending_funding: "Change saved. It doesn't apply yet.",
  rejected: "This change was not approved.",
};

function safeCampaignError(error: unknown, fallback: string) {
  return publicActionError(error, campaignActionErrors, fallback);
}

export interface CampaignEditState {
  error?: string;
  /** The submitted values, returned with an error so a failed save keeps the edits. */
  values?: Record<string, string>;
}

const EDITABLE_FIELDS = [
  "name",
  "description",
  "start_at",
  "end_at",
  "budget_amount",
  "daily_budget_amount",
  "cars_wanted",
  "guarantee_wanted",
] as const;

const campaignEditErrors = {
  CAMPAIGN_REVIEW_STATE_CONFLICT:
    "This campaign can no longer be edited. Open it again to see its current status.",
  ORGANIZATION_WRITE_FORBIDDEN:
    "Your advertiser access is unavailable. Ask Terrax Media to check your account.",
  INVALID_CAMPAIGN_BUDGET: "The daily budget cannot exceed the total budget.",
  INVALID_CAMPAIGN_DATES: "The campaign start must be before its end.",
  INVALID_CAMPAIGN_GUARANTEE: GUARANTEE_NEEDS_CARS,
  INVALID_CAMPAIGN_UPDATE: "Check the campaign details and try again.",
} as const;

/**
 * Save changed details of a draft or rejected campaign. Only fields that differ
 * from the values the form was rendered with are sent, so an untouched window
 * keeps its exact stored instant (datetime-local inputs drop seconds).
 */
export async function updateCampaignDetailsAction(
  _previous: CampaignEditState,
  formData: FormData,
): Promise<CampaignEditState> {
  const campaignId = String(formData.get("campaign_id") ?? "");
  if (!z.uuid().safeParse(campaignId).success) {
    return { error: "Something went wrong. Refresh and try again." };
  }
  const submitted = Object.fromEntries(
    EDITABLE_FIELDS.map((field) => [field, String(formData.get(field) ?? "")]),
  ) as Record<(typeof EDITABLE_FIELDS)[number], string>;
  const parsed = campaignBasicsSchema.safeParse({
    ...submitted,
    guarantee_wanted: submitted.guarantee_wanted === "on",
  });
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "Check the campaign details.",
      values: submitted,
    };
  }
  const changed = EDITABLE_FIELDS.filter(
    (field) => submitted[field].trim() !== String(formData.get(`original_${field}`) ?? "").trim(),
  );
  if (changed.length === 0) {
    return { error: "Change at least one detail before saving.", values: submitted };
  }
  const values = parsed.data;
  const body: Record<string, string | number | boolean | null> = {};
  for (const field of changed) {
    if (field === "name") body.name = values.name;
    else if (field === "start_at" || field === "end_at")
      body[field] = toApiDatetime(values[field]) ?? null;
    else body[field] = values[field] ?? null;
  }
  try {
    const api = createApiClient(await getSessionToken());
    await api.PATCH("/api/v1/advertiser/campaigns/{campaign_id}", {
      params: { path: { campaign_id: campaignId } },
      body: body as components["schemas"]["CampaignUpdate"],
    });
  } catch (error) {
    unstable_rethrow(error);
    return {
      error: publicActionError(error, campaignEditErrors, "Could not save the changes. Try again."),
      values: submitted,
    };
  }
  revalidatePath(`/advertiser/campaigns/${campaignId}`);
  revalidatePath("/advertiser/campaigns");
  redirect(`/advertiser/campaigns/${campaignId}`);
}

export async function previewCampaignChangeAction(
  _previous: CampaignReviewActionState,
  formData: FormData,
): Promise<CampaignReviewActionState> {
  const parsed = changeSchema.safeParse({
    campaignId: String(formData.get("campaign_id") ?? ""),
    clientRequestId: String(formData.get("client_request_id") ?? ""),
    budgetAmount: String(formData.get("budget_amount") ?? ""),
    dailyBudgetAmount: String(formData.get("daily_budget_amount") ?? ""),
    startAt: String(formData.get("start_at") ?? ""),
    endAt: String(formData.get("end_at") ?? ""),
    reason: String(formData.get("reason") ?? ""),
  });
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "Something went wrong. Refresh and try again.",
    };
  }
  const body = {
    reason: parsed.data.reason,
    ...(parsed.data.budgetAmount ? { budget_amount: parsed.data.budgetAmount } : {}),
    ...(parsed.data.dailyBudgetAmount
      ? { daily_budget_amount: parsed.data.dailyBudgetAmount }
      : {}),
    ...(parsed.data.startAt ? { start_at: toApiDatetime(parsed.data.startAt) } : {}),
    ...(parsed.data.endAt ? { end_at: toApiDatetime(parsed.data.endAt) } : {}),
  };
  try {
    const api = createApiClient(await getSessionToken());
    const { data } = await api.POST("/api/v1/advertiser/campaigns/{campaign_id}/change-preview", {
      params: { path: { campaign_id: parsed.data.campaignId } },
      body,
    });
    if (!data) return { error: "The preview is unavailable. Try again." };
    return {
      commandId: parsed.data.clientRequestId,
      preview: data,
      proposal: {
        budgetAmount: parsed.data.budgetAmount || undefined,
        dailyBudgetAmount: parsed.data.dailyBudgetAmount || undefined,
        startAt: parsed.data.startAt || undefined,
        endAt: parsed.data.endAt || undefined,
        reason: parsed.data.reason,
      },
    };
  } catch (error) {
    unstable_rethrow(error);
    return { error: safeCampaignError(error, "Could not preview the change. Try again.") };
  }
}

export async function confirmCampaignChangeAction(
  _previous: CampaignReviewActionState,
  formData: FormData,
): Promise<CampaignReviewActionState> {
  const parsed = changeSchema.safeParse({
    campaignId: String(formData.get("campaign_id") ?? ""),
    clientRequestId: String(formData.get("client_request_id") ?? ""),
    budgetAmount: String(formData.get("budget_amount") ?? ""),
    dailyBudgetAmount: String(formData.get("daily_budget_amount") ?? ""),
    startAt: String(formData.get("start_at") ?? ""),
    endAt: String(formData.get("end_at") ?? ""),
    reason: String(formData.get("reason") ?? ""),
  });
  const sourceSha256 = String(formData.get("source_sha256") ?? "");
  const previewSha256 = String(formData.get("preview_sha256") ?? "");
  if (
    !parsed.success ||
    !/^[0-9a-f]{64}$/.test(sourceSha256) ||
    !/^[0-9a-f]{64}$/.test(previewSha256)
  ) {
    return { error: "This preview is invalid. Preview the change again." };
  }
  const body = {
    client_request_id: parsed.data.clientRequestId,
    source_sha256: sourceSha256,
    preview_sha256: previewSha256,
    reason: parsed.data.reason,
    ...(parsed.data.budgetAmount ? { budget_amount: parsed.data.budgetAmount } : {}),
    ...(parsed.data.dailyBudgetAmount
      ? { daily_budget_amount: parsed.data.dailyBudgetAmount }
      : {}),
    ...(parsed.data.startAt ? { start_at: toApiDatetime(parsed.data.startAt) } : {}),
    ...(parsed.data.endAt ? { end_at: toApiDatetime(parsed.data.endAt) } : {}),
  };
  try {
    const api = createApiClient(await getSessionToken());
    const { data } = await api.POST("/api/v1/advertiser/campaigns/{campaign_id}/change-requests", {
      params: { path: { campaign_id: parsed.data.campaignId } },
      body,
    });
    if (!data) return { error: "The confirmation result is unavailable. Preview again." };
    revalidatePath("/admin/campaigns");
    return {
      commandId: parsed.data.clientRequestId,
      done: changeResult[data.status] ?? "Change request recorded.",
      confirmedRequest: data,
    };
  } catch (error) {
    unstable_rethrow(error);
    return { error: safeCampaignError(error, "Could not confirm the change. Try again.") };
  }
}

export async function submitCampaignForReviewAction(
  _previous: CampaignReviewActionState,
  formData: FormData,
): Promise<CampaignReviewActionState> {
  const parsed = submitSchema.safeParse({
    campaignId: String(formData.get("campaign_id") ?? ""),
  });
  if (!parsed.success) {
    return { error: "Something went wrong. Refresh and try again." };
  }

  try {
    const api = createApiClient(await getSessionToken());
    await api.POST("/api/v1/advertiser/campaigns/{campaign_id}/submit", {
      params: { path: { campaign_id: parsed.data.campaignId } },
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: safeCampaignError(error, "Could not submit the campaign. Try again.") };
  }

  revalidatePath(`/advertiser/campaigns/${parsed.data.campaignId}`);
  revalidatePath("/advertiser/campaigns");
  return { done: "Campaign sent to Terrax Media for review." };
}

export async function submitCreativeForReviewAction(
  _previous: CampaignReviewActionState,
  formData: FormData,
): Promise<CampaignReviewActionState> {
  const parsed = creativeSubmitSchema.safeParse({
    campaignId: String(formData.get("campaign_id") ?? ""),
    creativeId: String(formData.get("creative_id") ?? ""),
  });
  if (!parsed.success) {
    return { error: "Something went wrong. Refresh and try again." };
  }

  try {
    const api = createApiClient(await getSessionToken());
    await api.POST("/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}/submit", {
      params: {
        path: {
          campaign_id: parsed.data.campaignId,
          creative_id: parsed.data.creativeId,
        },
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: safeCampaignError(error, "Could not submit the artwork. Try again.") };
  }

  revalidatePath(`/advertiser/campaigns/${parsed.data.campaignId}`);
  revalidatePath("/admin/campaigns");
  return { done: "Artwork sent to Terrax Media for review." };
}

export async function replaceCreativeAndSubmitAction(
  _previous: CampaignReviewActionState,
  formData: FormData,
): Promise<CampaignReviewActionState> {
  const parsed = creativeReplaceSchema.safeParse({
    campaignId: String(formData.get("campaign_id") ?? ""),
    creativeId: String(formData.get("creative_id") ?? ""),
    storedFileId: String(formData.get("stored_file_id") ?? ""),
    creativeType: String(formData.get("creative_type") ?? ""),
  });
  if (!parsed.success) {
    return { error: "Upload your new artwork and wait for its check to finish." };
  }

  const api = createApiClient(await getSessionToken());
  const path = {
    campaign_id: parsed.data.campaignId,
    creative_id: parsed.data.creativeId,
  };
  try {
    await api.PATCH("/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}", {
      params: { path },
      body: {
        stored_file_id: parsed.data.storedFileId,
        creative_type: parsed.data.creativeType,
      },
    });
    await api.POST("/api/v1/advertiser/campaigns/{campaign_id}/creatives/{creative_id}/submit", {
      params: { path },
    });
  } catch (error) {
    unstable_rethrow(error);
    return {
      error: safeCampaignError(error, "We couldn't confirm your artwork. Try again."),
    };
  }

  revalidatePath(`/advertiser/campaigns/${parsed.data.campaignId}`);
  revalidatePath("/admin/campaigns");
  return { done: "Replacement artwork sent to Terrax Media for review." };
}
