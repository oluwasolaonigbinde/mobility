"use server";

import { unstable_rethrow } from "next/navigation";

import { publicActionError } from "@/lib/api/public-action-error";
import { revalidatePath } from "next/cache";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import {
  DISPUTE_FALLBACK_ERROR,
  DISPUTE_SUBMITTED,
  disputeErrorMessage,
  disputeSchema,
} from "@/lib/driver/earnings-views";

export interface FraudDisputeActionState {
  error?: string;
  done?: string;
}

export async function submitFraudDisputeAction(
  _prev: FraudDisputeActionState,
  formData: FormData,
): Promise<FraudDisputeActionState> {
  const parsed = disputeSchema.safeParse({
    flag_id: String(formData.get("flag_id") ?? ""),
    trip_id: String(formData.get("trip_id") ?? ""),
    message: String(formData.get("message") ?? ""),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? DISPUTE_FALLBACK_ERROR };
  }

  const { flag_id, trip_id, message } = parsed.data;
  const api = createApiClient(await getSessionToken());
  try {
    await api.POST("/api/v1/driver/fraud-holds/{flag_id}/disputes", {
      params: { path: { flag_id } },
      body: { message },
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: disputeErrorMessage(error, (apiError) => publicActionError(apiError)) };
  }

  revalidatePath(`/driver/earnings/trips/${trip_id}`);
  return { done: DISPUTE_SUBMITTED };
}
