"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { publicActionError } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";

export interface DesignChangeState {
  error?: string;
}

const REFUSALS = {
  DESIGN_CHANGE_NOT_FINISHED: "Your current design change isn't finished yet.",
  DESIGN_NOT_IN_USE: "Cars are no longer getting that design. Refresh the page and choose again.",
  CAMPAIGN_NOT_RUNNING: "This campaign is no longer running, so its design can't be changed.",
  DESIGN_CHANGE_BEFORE_PRODUCTION:
    "Production hasn't started, so replace the campaign's artwork instead. Refresh the page.",
  DESIGN_CHANGE_ACCEPTED: "You accepted this price, so the request can't be withdrawn.",
  CREATIVE_FILE_ALREADY_BOUND: "This file is already used on a campaign. Upload a different one.",
  CREATIVE_FILE_NOT_CLEARED: "Your file isn't ready yet. Choose it again.",
} as const;

const requestSchema = z.object({
  campaign_id: z.string().uuid(),
  client_request_id: z.string().uuid(),
  replaces_creative_id: z.string().uuid(),
  stored_file_id: z.string().uuid(),
  name: z.string().trim().min(1).max(255),
});

export async function requestDesignChangeAction(
  _previous: DesignChangeState,
  form: FormData,
): Promise<DesignChangeState> {
  const parsed = requestSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Choose your new design and which one it replaces." };
  const { campaign_id, ...body } = parsed.data;
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/advertiser/campaigns/{campaign_id}/design-changes",
      { params: { path: { campaign_id } }, body },
    );
  } catch (error) {
    return { error: publicActionError(error, REFUSALS, "Your design wasn't sent. Try again.") };
  }
  refresh();
  return {};
}

export async function withdrawDesignChangeAction(
  _previous: DesignChangeState,
  form: FormData,
): Promise<DesignChangeState> {
  const change = z.string().uuid().safeParse(form.get("change_id"));
  if (!change.success) return { error: "Refresh the page and try again." };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/advertiser/design-changes/{change_id}/withdraw",
      { params: { path: { change_id: change.data } } },
    );
  } catch (error) {
    return {
      error: publicActionError(error, REFUSALS, "Your request wasn't withdrawn. Try again."),
    };
  }
  refresh();
  return {};
}
