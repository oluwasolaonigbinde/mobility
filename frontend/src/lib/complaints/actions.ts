"use server";

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import {
  CHECK_THE_FORM,
  FOLLOW_UP_NOT_FOUND,
  FOLLOW_UP_SENT,
  RAISE_NOT_FOUND,
  explainComplaintError as explain,
  followUpSchema,
  raiseComplaintBody,
  raiseSchema,
  type ComplaintActionState,
} from "./complaint-rules";

export type { ComplaintActionState } from "./complaint-rules";

type Party = "driver" | "advertiser";

const BASE: Record<Party, string> = { driver: "/driver/help", advertiser: "/advertiser/help" };

const replySchema = followUpSchema.extend({ resolve: z.boolean() });

const updateSchema = z.object({
  complaint_id: z.string().uuid(),
  status: z.enum(["open", "resolved", ""]),
});

function field(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "");
}

async function raise(party: Party, formData: FormData): Promise<ComplaintActionState> {
  const parsed = raiseSchema.safeParse({
    category: field(formData, "category"),
    message: field(formData, "message"),
    reference: field(formData, "reference"),
    client_request_id: field(formData, "client_request_id"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? CHECK_THE_FORM };
  const body = raiseComplaintBody(parsed.data);
  const api = createApiClient(await getSessionToken());
  let complaintId: string;
  try {
    const path = party === "driver" ? "/api/v1/driver/complaints" : "/api/v1/advertiser/complaints";
    const { data } = await api.POST(path, { body });
    if (!data) return explain(undefined, "");
    complaintId = data.id;
  } catch (error) {
    unstable_rethrow(error);
    return explain(error, RAISE_NOT_FOUND);
  }
  revalidatePath(BASE[party]);
  redirect(`${BASE[party]}/${complaintId}`);
}

async function followUp(party: Party, formData: FormData): Promise<ComplaintActionState> {
  const parsed = followUpSchema.safeParse({
    complaint_id: field(formData, "complaint_id"),
    message: field(formData, "message"),
    client_request_id: field(formData, "client_request_id"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? CHECK_THE_FORM };
  const { complaint_id, ...body } = parsed.data;
  const api = createApiClient(await getSessionToken());
  try {
    const options = { params: { path: { complaint_id } }, body };
    if (party === "driver") {
      await api.POST("/api/v1/driver/complaints/{complaint_id}/messages", options);
    } else {
      await api.POST("/api/v1/advertiser/complaints/{complaint_id}/messages", options);
    }
  } catch (error) {
    unstable_rethrow(error);
    return explain(error, FOLLOW_UP_NOT_FOUND);
  }
  revalidatePath(`${BASE[party]}/${complaint_id}`);
  return { done: FOLLOW_UP_SENT };
}

export async function raiseDriverComplaintAction(
  _prev: ComplaintActionState,
  formData: FormData,
): Promise<ComplaintActionState> {
  return raise("driver", formData);
}

export async function raiseAdvertiserComplaintAction(
  _prev: ComplaintActionState,
  formData: FormData,
): Promise<ComplaintActionState> {
  return raise("advertiser", formData);
}

export async function followUpDriverComplaintAction(
  _prev: ComplaintActionState,
  formData: FormData,
): Promise<ComplaintActionState> {
  return followUp("driver", formData);
}

export async function followUpAdvertiserComplaintAction(
  _prev: ComplaintActionState,
  formData: FormData,
): Promise<ComplaintActionState> {
  return followUp("advertiser", formData);
}

export async function replyToComplaintAction(
  _prev: ComplaintActionState,
  formData: FormData,
): Promise<ComplaintActionState> {
  const parsed = replySchema.safeParse({
    complaint_id: field(formData, "complaint_id"),
    message: field(formData, "message"),
    client_request_id: field(formData, "client_request_id"),
    resolve: formData.get("resolve") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? CHECK_THE_FORM };
  const { complaint_id, ...body } = parsed.data;
  const api = createApiClient(await getSessionToken());
  try {
    await api.POST("/api/v1/admin/complaints/{complaint_id}/messages", {
      params: { path: { complaint_id } },
      body,
    });
  } catch (error) {
    unstable_rethrow(error);
    return explain(error, "This conversation couldn't be found.");
  }
  revalidatePath("/admin/support");
  return { done: body.resolve ? "Reply sent and conversation resolved." : "Reply sent." };
}

export async function updateComplaintAction(
  _prev: ComplaintActionState,
  formData: FormData,
): Promise<ComplaintActionState> {
  const parsed = updateSchema.safeParse({
    complaint_id: field(formData, "complaint_id"),
    status: field(formData, "status"),
  });
  if (!parsed.success) return { error: "Choose a status." };
  const { complaint_id, status } = parsed.data;
  const body: { status?: "open" | "resolved" } = {};
  if (status) body.status = status;
  const api = createApiClient(await getSessionToken());
  try {
    await api.PATCH("/api/v1/admin/complaints/{complaint_id}", {
      params: { path: { complaint_id } },
      body,
    });
  } catch (error) {
    unstable_rethrow(error);
    return explain(error, "This conversation couldn't be found.");
  }
  revalidatePath("/admin/support");
  return { done: "Saved." };
}
