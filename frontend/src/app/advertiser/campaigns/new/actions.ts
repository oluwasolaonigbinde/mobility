"use server";

import { z } from "zod";
import { redirect, unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { publicActionError } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";
import {
  GUARANTEE_NEEDS_CARS,
  campaignWizardSchema,
  toApiDatetime,
  type CampaignWizardInput,
} from "@/lib/campaigns/schema";

const WRITE_ACCESS_MESSAGE =
  "Your advertiser access is unavailable. Ask Terrax Media to check your account.";

/** The artwork may have been added: sending it again could be refused as already used. */
const UNKNOWN = "Check the campaign before trying again.";

export interface CreateCampaignState {
  error?: string;
  /** Set when the campaign was created but a creative failed — the UI links to it. */
  createdCampaignId?: string;
  /** Stable authority used to converge a retry when the create response is unknown. */
  campaignRequestId?: string;
  /** Everything is saved and only sending it failed: nothing here may be saved again. */
  saved?: boolean;
}

/**
 * How far to go: only save the draft's details, then its artwork too, then submit it for
 * review. It is submitted only once every artwork is saved.
 */
export type WizardFinish = "details" | "artwork" | "submit";

export async function createCampaignAction(
  input: CampaignWizardInput,
  existingCampaignId?: string,
  campaignRequestId?: string,
  finish: WizardFinish = "artwork",
): Promise<CreateCampaignState> {
  if (existingCampaignId !== undefined && !z.uuid().safeParse(existingCampaignId).success) {
    return { error: "Something went wrong saving your campaign. Try again." };
  }
  if (campaignRequestId !== undefined && !z.uuid().safeParse(campaignRequestId).success) {
    return { error: "Something went wrong saving your campaign. Try again." };
  }
  // Server-side re-validation — the client schema is UX, this is the gate.
  const parsed = campaignWizardSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { error: first ? `${first.message}` : "Check the form and try again." };
  }
  const { basics, creatives } = parsed.data;

  const api = createApiClient(await getSessionToken());

  let campaignId = existingCampaignId;
  if (!campaignId) {
    const stableRequestId = campaignRequestId ?? crypto.randomUUID();
    try {
      const { data } = await api.POST("/api/v1/advertiser/campaigns", {
        body: {
          client_request_id: stableRequestId,
          name: basics.name,
          description: basics.description ?? null,
          status: "draft",
          start_at: toApiDatetime(basics.start_at) ?? null,
          end_at: toApiDatetime(basics.end_at) ?? null,
          budget_amount: basics.budget_amount ?? null,
          daily_budget_amount: basics.daily_budget_amount ?? null,
          cars_wanted: basics.cars_wanted ?? null,
          guarantee_wanted: basics.guarantee_wanted,
        },
      });
      if (!data) {
        return {
          error: "Something went wrong saving your campaign. Try again.",
          campaignRequestId: stableRequestId,
        };
      }
      campaignId = data.id;
    } catch (error) {
      unstable_rethrow(error);
      // A definite permission refusal created nothing, so there is no request to recheck.
      if (error instanceof ApiError && error.code === "ADVERTISER_MEMBERSHIP_WRITE_FORBIDDEN") {
        return { error: WRITE_ACCESS_MESSAGE };
      }
      const message = publicActionError(
        error,
        {
          CAMPAIGN_CREATE_IDEMPOTENCY_CONFLICT:
            "This campaign could not be saved. Start a new campaign.",
          INVALID_CAMPAIGN_BUDGET: "The daily budget cannot exceed the total budget.",
          INVALID_CAMPAIGN_DATES: "The campaign start must be before its end.",
          INVALID_CAMPAIGN_GUARANTEE: GUARANTEE_NEEDS_CARS,
        },
        "Something went wrong saving your campaign. Try again.",
      );
      // Any other definite refusal also created nothing, so the details can be edited again.
      if (error instanceof ApiError && [400, 403, 422].includes(error.status)) {
        return { error: message };
      }
      return { error: message, campaignRequestId: stableRequestId };
    }
  }

  if (finish === "details") {
    revalidatePath("/advertiser/campaigns");
    return { createdCampaignId: campaignId };
  }
  for (const creative of creatives) {
    try {
      await api.POST("/api/v1/advertiser/campaigns/{campaign_id}/creatives", {
        params: { path: { campaign_id: campaignId } },
        body: {
          name: creative.name,
          creative_type: creative.creative_type,
          placement: creative.placement,
          stored_file_id: creative.stored_file_id,
          status: "draft",
        },
      });
    } catch (error) {
      unstable_rethrow(error);
      // Campaign exists; be honest about exactly what failed.
      const reason = publicActionError(
        error,
        {
          CREATIVE_FILE_ALREADY_BOUND:
            "This file is already used on a campaign. Upload a different one.",
          CREATIVE_FILE_NOT_CLEARED: "Your file isn't ready yet. Choose it again.",
          CREATIVE_TYPE_MISMATCH: "The file type changed. Choose the file again.",
          CAMPAIGN_ARTWORK_LOCKED:
            "This campaign's artwork is locked. Use Change the design on its page.",
        },
        UNKNOWN,
      );
      return {
        error:
          reason === UNKNOWN
            ? `We couldn't confirm that "${creative.name}" was added. ${UNKNOWN}`
            : `"${creative.name}" wasn't added. ${reason}`,
        createdCampaignId: campaignId,
      };
    }
  }

  if (finish === "submit") {
    try {
      await api.POST("/api/v1/advertiser/campaigns/{campaign_id}/submit", {
        params: { path: { campaign_id: campaignId } },
      });
    } catch (error) {
      unstable_rethrow(error);
      const reason = publicActionError(
        error,
        {
          CAMPAIGN_INCOMPLETE_FOR_REVIEW: "Something is still missing. Open it to see what.",
          CAMPAIGN_REVIEW_STATE_CONFLICT: "Its status has changed. Open it to see where it is.",
          CREATIVE_FILE_NOT_CLEARED: "An artwork file isn't ready yet. Try again from its page.",
        },
        UNKNOWN,
      );
      return {
        error:
          reason === UNKNOWN
            ? `We couldn't confirm that your campaign was submitted. ${UNKNOWN}`
            : `Your campaign wasn't submitted. ${reason}`,
        createdCampaignId: campaignId,
        saved: true,
      };
    }
  }

  revalidatePath("/advertiser/campaigns");
  redirect(`/advertiser/campaigns/${campaignId}`);
}
