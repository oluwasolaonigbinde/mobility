"use server";

import { unstable_rethrow } from "next/navigation";

import { publicActionError } from "@/lib/api/public-action-error";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import {
  ASSIGNMENT_ACTION_MESSAGES,
  INVALID_ASSIGNMENT_MESSAGE,
  SERVER_UNREACHABLE_MESSAGE,
  type AssignmentAction,
} from "@/lib/driver/assignments";

/** End an extended job on the earlier date the driver was shown (null: now). */
export async function stopJobAction(
  assignmentId: string,
  stopsAt: string | null,
): Promise<{ error?: string }> {
  if (
    !z.string().uuid().safeParse(assignmentId).success ||
    !z.string().datetime({ offset: true }).nullable().safeParse(stopsAt).success
  )
    return { error: INVALID_ASSIGNMENT_MESSAGE };
  try {
    const api = createApiClient(await getSessionToken());
    await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/stop", {
      params: { path: { assignment_id: assignmentId } },
      body: { stops_at: stopsAt },
    });
  } catch (error) {
    unstable_rethrow(error);
    revalidatePath("/driver", "layout");
    if (error instanceof ApiError)
      return { error: publicActionError(error, ASSIGNMENT_ACTION_MESSAGES) };
    return { error: SERVER_UNREACHABLE_MESSAGE };
  }
  revalidatePath("/driver", "layout");
  return {};
}

export async function assignmentAction({
  assignmentId,
  action,
}: {
  assignmentId: string;
  action: AssignmentAction;
}): Promise<{ error?: string }> {
  if (!z.string().uuid().safeParse(assignmentId).success)
    return { error: INVALID_ASSIGNMENT_MESSAGE };
  try {
    const api = createApiClient(await getSessionToken());
    if (action === "accept") {
      await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/accept", {
        params: { path: { assignment_id: assignmentId } },
        body: {},
      });
    } else if (action === "decline") {
      await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/decline", {
        params: { path: { assignment_id: assignmentId } },
        body: {},
      });
    } else {
      await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/deactivate", {
        params: { path: { assignment_id: assignmentId } },
        body: {},
      });
    }
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError)
      return { error: publicActionError(error, ASSIGNMENT_ACTION_MESSAGES) };
    return { error: SERVER_UNREACHABLE_MESSAGE };
  }
  revalidatePath("/driver/assignments");
  return {};
}
