"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { createApiClient } from "@/lib/api/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FeedbackStatusState = { error?: string };

export async function setFeedbackStatusAction(
  _previous: FeedbackStatusState,
  formData: FormData,
): Promise<FeedbackStatusState> {
  const failed = { error: "That didn't work. Try again." };
  const id = formData.get("id");
  const status = formData.get("status");
  if (typeof id !== "string" || !UUID.test(id) || (status !== "opened" && status !== "resolved"))
    return failed;
  let state: FeedbackStatusState = {};
  try {
    await createApiClient().PATCH("/api/v1/feedback/{feedback_id}/status", {
      params: { path: { feedback_id: id } },
      body: { status },
    });
  } catch (error) {
    unstable_rethrow(error);
    state = failed;
  }
  // Refreshed after a failure too: an unknown note leaves the list.
  revalidatePath("/feedback");
  return state;
}
