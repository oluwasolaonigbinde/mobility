"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { createApiClient } from "@/lib/api/client";
import { formProblem } from "@/lib/api/form-problem";
import { sendRefusal } from "@/lib/api/public-action-error";
import { getSessionToken } from "@/lib/auth/session";
import { COMPLAINT_MESSAGE_MAX_LENGTH } from "@/lib/complaints/complaint-rules";
import { SENT_UNCONFIRMED } from "./sent";

const CONVERSATION_REFUSALS = {
  COMPLAINT_WITH_OPERATIONS:
    "Operations decides this cancellation request. You can reply, but not resolve it.",
  COMPLAINT_MESSAGE_LIMIT: "This conversation is full. Resolve it instead.",
  COMPLAINT_MESSAGE_REPLAY_CONFLICT: "This reply was already sent. Reload the page to see it.",
  COMPLAINT_NOT_FOUND: "This conversation no longer exists.",
};

const CONTACT_REFUSALS = {
  CONTACT_TASK_AUTHORITY_INACTIVE:
    "This driver can no longer be contacted on that number, so there is nothing to record.",
  CONTACT_TASK_COMPLETION_CONFLICT: "Someone already recorded this contact.",
  CONTACT_TASK_NOT_FOUND: "This contact task no longer exists.",
  INVALID_CONTACT_COMPLETION: "Choose what happened and write a note.",
};

function refresh() {
  // A conversation shows in the Inbox, on its company page and, for a cancellation
  // request, in Operations' Today and on the campaign.
  revalidatePath("/admin/customer-service");
  revalidatePath("/admin/companies", "layout");
  revalidatePath("/admin/operations");
  revalidatePath("/admin/campaigns", "layout");
}

const replySchema = z.object({
  complaint_id: z.string().uuid(),
  client_request_id: z.string().uuid(),
  message: z
    .string({ error: "Write a reply." })
    .trim()
    .min(1, "Write a reply.")
    .max(COMPLAINT_MESSAGE_MAX_LENGTH, "Keep the reply under 2,000 characters."),
  resolve: z.enum(["true", "false"]).default("false"),
  next: z
    .string()
    .regex(/^\/admin\/customer-service(\?.*)?$/)
    .optional(),
});

/** Reply to a conversation, and resolve it too when asked; then open the next one waiting. */
export async function replyAction(form: FormData): Promise<ActionResult> {
  const parsed = replySchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["message"]) };
  const { complaint_id, client_request_id, message, next } = parsed.data;
  const resolve = parsed.data.resolve === "true";
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/complaints/{complaint_id}/messages",
      { params: { path: { complaint_id } }, body: { message, resolve, client_request_id } },
    );
  } catch (error) {
    return { error: sendRefusal(error, CONVERSATION_REFUSALS, SENT_UNCONFIRMED), refresh: true };
  }
  refresh();
  return resolve ? { done: "Reply sent and resolved", next } : { done: "Reply sent" };
}

const statusSchema = z.object({
  complaint_id: z.string().uuid(),
  status: z.enum(["open", "resolved"]),
});

/** Resolve a conversation without replying, or reopen a resolved one. */
export async function setConversationStatusAction(form: FormData): Promise<ActionResult> {
  const parsed = statusSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, []) };
  const { complaint_id, status } = parsed.data;
  try {
    await createApiClient(await getSessionToken()).PATCH(
      "/api/v1/admin/complaints/{complaint_id}",
      { params: { path: { complaint_id } }, body: { status } },
    );
  } catch (error) {
    return { error: sendRefusal(error, CONVERSATION_REFUSALS), refresh: true };
  }
  refresh();
  return { done: status === "resolved" ? "Resolved" : "Reopened" };
}

const contactSchema = z.object({
  task_id: z.string().uuid(),
  outcome: z.enum(["reached", "attempted", "failed"], { error: "Choose what happened." }),
  note: z
    .string({ error: "Write a note." })
    .trim()
    .min(1, "Write a note.")
    .max(2000, "Keep the note under 2,000 characters."),
});

/** Record how a call to a driver went. */
export async function recordContactAction(form: FormData): Promise<ActionResult> {
  const parsed = contactSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, ["outcome", "note"]) };
  const { task_id, outcome, note } = parsed.data;
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/manual-driver-contact-tasks/{task_id}/complete",
      { params: { path: { task_id } }, body: { outcome, note } },
    );
  } catch (error) {
    return { error: sendRefusal(error, CONTACT_REFUSALS) };
  }
  revalidatePath("/admin/customer-service");
  return { done: "Outcome saved" };
}
