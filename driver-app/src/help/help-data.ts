import { readComplaintApi } from "@web/lib/complaints/complaint-read";
import {
  CHECK_THE_FORM,
  FOLLOW_UP_NOT_FOUND,
  FOLLOW_UP_SENT,
  RAISE_NOT_FOUND,
  explainComplaintError,
  followUpSchema,
  raiseComplaintBody,
  raiseSchema,
  type ComplaintActionState,
} from "@web/lib/complaints/complaint-rules";
import { driverHelpPayText } from "@web/lib/complaints/driver-help";
import { readDriverApi } from "@web/lib/driver/driver-read";
import type { ApiClient } from "../api/client";

/**
 * The website's driver Help pages' reads and the two complaint actions
 * (`driver/(portal)/help/`, `components/complaints/complainant-pages.tsx`,
 * `lib/complaints/actions.ts`), for the app's Help and Conversation screens. The
 * read states, the validation, the request bodies and every message are the
 * website's own (`frontend/src/lib/complaints`). A signed-out answer is handled by
 * the session itself, as the website's redirect to sign-in is.
 */

/** The Help page: the pay line (from the active job), the list and the reference options. */
export async function loadHelp(api: ApiClient) {
  const [active, list, options] = await Promise.all([
    readDriverApi(() => api.GET("/api/v1/driver/campaign-assignments/active")),
    readComplaintApi(() => api.GET("/api/v1/driver/complaints")),
    readComplaintApi(() => api.GET("/api/v1/driver/complaints/reference-options")),
  ]);
  return {
    conflictMessage: active.state === "unavailable" ? active.message : undefined,
    payText: driverHelpPayText(active),
    list,
    options,
  };
}

export type HelpData = Awaited<ReturnType<typeof loadHelp>>;

/** One conversation: ready, missing (not this driver's, or gone) or unavailable. */
export function loadConversation(api: ApiClient, complaintId: string) {
  return readComplaintApi(() =>
    api.GET("/api/v1/driver/complaints/{complaint_id}", {
      params: { path: { complaint_id: complaintId } },
    }),
  );
}

export type ComplaintResult = ComplaintActionState & { complaintId?: string };

/**
 * The website's `raiseDriverComplaintAction`: the same schema and body; success
 * opens the new conversation, as the website's redirect does.
 */
export async function raiseComplaint(
  api: ApiClient,
  input: { category: string; reference: string; message: string; clientRequestId: string },
): Promise<ComplaintResult> {
  const parsed = raiseSchema.safeParse({
    category: input.category,
    message: input.message,
    reference: input.reference,
    client_request_id: input.clientRequestId,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? CHECK_THE_FORM };
  try {
    const { data } = await api.POST("/api/v1/driver/complaints", {
      body: raiseComplaintBody(parsed.data),
    });
    if (!data) return explainComplaintError(undefined, "");
    return { complaintId: data.id };
  } catch (error) {
    return explainComplaintError(error, RAISE_NOT_FOUND);
  }
}

/** The website's `followUpDriverComplaintAction`. */
export async function sendFollowUp(
  api: ApiClient,
  input: { complaintId: string; message: string; clientRequestId: string },
): Promise<ComplaintResult> {
  const parsed = followUpSchema.safeParse({
    complaint_id: input.complaintId,
    message: input.message,
    client_request_id: input.clientRequestId,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? CHECK_THE_FORM };
  const { complaint_id, ...body } = parsed.data;
  try {
    await api.POST("/api/v1/driver/complaints/{complaint_id}/messages", {
      params: { path: { complaint_id } },
      body,
    });
  } catch (error) {
    return explainComplaintError(error, FOLLOW_UP_NOT_FOUND);
  }
  return { done: FOLLOW_UP_SENT };
}
