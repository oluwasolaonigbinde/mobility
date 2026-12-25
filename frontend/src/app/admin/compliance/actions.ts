"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@/components/staff/action-dialog";
import { jobBlocker } from "@/lib/assignments/start-message";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { formProblem, STALE } from "@/lib/api/form-problem";
import { publicActionError } from "@/lib/api/public-action-error";
import type { components } from "@/lib/api/schema";
import { CAR_YEAR_MESSAGE } from "@/lib/apply/car-year";
import { getSessionToken } from "@/lib/auth/session";
import { bankDisplayName } from "@/lib/driver/bank-name";

const UNREACHABLE = "Couldn't reach the server. Try again.";

/** Server refusals in the reviewer's words. */
const REFUSALS: Record<string, string> = {
  PERSON_PAYEE_BANK_ACCOUNT_UNVERIFIED: "Waiting for Finance's bank check.",
  PERSON_PAYEE_REVIEW_EVIDENCE_INCOMPLETE: "Show the details first.",
  DOCUMENT_REVIEW_READ_REQUIRED: "Show the details first.",
  DOCUMENT_REVIEW_INCOMPLETE: STALE,
  DOCUMENT_REVIEW_REASON_REQUIRED: "Choose a reason.",
  VEHICLE_REVIEW_EVIDENCE_INCOMPLETE: "Show the documents first.",
  PERSON_PAYEE_REVISION_STALE: STALE,
  PERSON_PAYEE_ALREADY_DECIDED: STALE,
  KYC_DOCUMENT_NOT_CLEARED: "A document hasn't passed its safety check. Ask for a new copy.",
  VEHICLE_REVISION_STALE: STALE,
  VEHICLE_ALREADY_DECIDED: STALE,
  VEHICLE_CURRENT_EVIDENCE_MISMATCH: STALE,
  VEHICLE_YEAR_NOT_ACCEPTED: CAR_YEAR_MESSAGE,
  VEHICLE_APPROVAL_FACTS_REQUIRED: "Enter an expiry date that has not passed.",
  INSTALLATION_EVIDENCE_ALREADY_REVIEWED: STALE,
  DOCUMENT_EXPIRY_INVALID: "An expiry date has already passed.",
  VEHICLE_DOCUMENT_EXPIRY_REQUIRED: "Enter an expiry date that has not passed.",
  KYC_DECRYPTION_FAILED: "These details can't be read. Ask for new ones.",
  BANK_ACCOUNT_DECRYPTION_FAILED: "These details can't be read. Ask for new ones.",
  FILE_ACCESS_PURPOSE_FORBIDDEN: "This file can't be opened here. Ask for a new copy.",
  CREATIVE_FILE_NOT_CLEARED: "This file hasn't passed its safety check.",
  CREATIVE_REVIEW_STATE_CONFLICT: STALE,
  CREATIVE_REJECTION_REASON_REQUIRED: "Say what needs to change.",
  CAMPAIGN_CANCELLED: "This campaign was cancelled.",
  CAMPAIGN_FINISHED: "This campaign has ended.",
  JOB_NOT_OPEN: "This job is no longer open, so these photos need no decision.",
  INSTALLATION_EVIDENCE_REJECTION_REASON_REQUIRED: "Say what needs to change.",
  INSTALLATION_EVIDENCE_FILE_INVALID: "A photo can't be used. Ask for new photos.",
};

/** Fields the person types; any other bad value is a stale page. */
const TYPED = ["reason", "note"];

function refusal(error: unknown): string {
  unstable_rethrow(error);
  return error instanceof ApiError ? publicActionError(error, REFUSALS) : UNREACHABLE;
}

function refreshDriver() {
  revalidatePath("/admin/compliance", "layout");
  revalidatePath("/admin/drivers", "layout");
}

// --- Show ---------------------------------------------------------------------------

const uuid = z.string().uuid();
const revealSchema = z.object({
  purpose: z.enum(["person_payee_approval", "vehicle_approval"]),
  submissionId: uuid,
  bankVersionId: uuid.optional(),
  withNin: z.boolean(),
  files: z.array(z.object({ kind: z.string().max(40), fileId: uuid })).max(10),
});

export interface Revealed {
  nin?: { value?: string; error?: string };
  bank?: { name: string; bank: string; number: string } | { error: string };
  files: Record<string, { url?: string; error?: string }>;
  error?: string;
}

/**
 * The one Show: every read approval needs, each logged by the server before it answers.
 * Signed file addresses go back to this page only; nothing is kept on the server side.
 */
export async function revealEvidence(input: z.input<typeof revealSchema>): Promise<Revealed> {
  const parsed = revealSchema.safeParse(input);
  if (!parsed.success) return { files: {}, error: STALE };
  const { purpose, submissionId, bankVersionId, withNin, files } = parsed.data;
  const api = createApiClient(await getSessionToken());
  const settle = async <T>(read: () => Promise<T>) => {
    try {
      return { value: await read() };
    } catch (error) {
      return { error: refusal(error) };
    }
  };
  const [nin, bank, ...reads] = await Promise.all([
    withNin
      ? settle(async () => {
          const { data } = await api.POST(
            "/api/v1/admin/kyc/submissions/{submission_id}/nin/reveal",
            {
              params: { path: { submission_id: submissionId } },
              body: { purpose: "person_payee_approval" },
            },
          );
          return data?.nin;
        })
      : undefined,
    bankVersionId
      ? settle(async () => {
          const { data } = await api.POST(
            "/api/v1/admin/payees/bank-account-versions/{version_id}/reveal",
            {
              params: { path: { version_id: bankVersionId } },
              body: { purpose: "person_payee_approval" },
            },
          );
          return data;
        })
      : undefined,
    ...files.map((file) =>
      settle(async () => {
        const { data } = await api.POST("/api/v1/admin/files/{file_id}/download", {
          params: { path: { file_id: file.fileId } },
          body: { purpose: "kyc_review", reason: `${purpose}:${submissionId}` },
        });
        return data?.url;
      }),
    ),
  ]);
  const result: Revealed = { files: {} };
  if (nin) result.nin = nin.value ? { value: nin.value } : { error: nin.error ?? "Couldn't load" };
  if (bank)
    result.bank =
      "value" in bank && bank.value
        ? {
            name: bank.value.account_name,
            bank: bankDisplayName(bank.value.bank_code),
            number: bank.value.account_number,
          }
        : { error: ("error" in bank && bank.error) || "Couldn't load" };
  files.forEach((file, index) => {
    const read = reads[index];
    result.files[file.kind] =
      read && "value" in read && read.value
        ? { url: read.value }
        : { error: (read && "error" in read && read.error) || "Couldn't load" };
  });
  return result;
}

// --- Person and bank ----------------------------------------------------------------

const personSchema = z.object({
  driver_id: uuid,
  submission_id: uuid,
  client_request_id: uuid,
  intent: z.enum(["approve", "changes"]),
  kinds: z.string().max(200),
  name: z.string().max(200),
  /** "none" for a driver whose fleet is paid: there is no account to match. */
  bank: z.enum(["sent", "none"]),
});

type DocumentReviews = Record<string, components["schemas"]["DocumentReviewRead"]>;

function expiry(form: FormData, kind: string): string | null {
  const value = String(form.get(`expires_${kind}`) ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** Approve the person with their bank details, or ask for changes, as one decision. */
export async function decidePersonAction(form: FormData): Promise<ActionResult> {
  const parsed = personSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  const { driver_id, submission_id, client_request_id, intent, name } = parsed.data;
  const kinds = parsed.data.kinds.split(",").filter(Boolean);
  let reviews: DocumentReviews;
  let reasonCode: components["schemas"]["KycReviewReason"] = "complete_current_evidence";
  if (intent === "approve") {
    reviews = Object.fromEntries(
      kinds.map((kind) => [kind, { status: "accepted", expires_on: expiry(form, kind) }]),
    );
  } else {
    const items = form.getAll("item").map(String);
    const nin = items.includes("nin");
    const bank = items.includes("bank");
    const documents = kinds.filter((kind) => items.includes(kind));
    if (!nin && !bank && !documents.length) return { error: "Choose what needs changing." };
    if (nin && bank) return { error: "Ask for a new NIN or new bank details, one at a time." };
    const reason = z
      .enum(["unreadable_evidence", "expired_evidence", "missing_evidence", "rejected_evidence"])
      .safeParse(form.get("reason"));
    if (documents.length && !reason.success) return { error: "Choose a reason." };
    reasonCode = nin
      ? "identity_mismatch"
      : bank
        ? "bank_account_mismatch"
        : reason.success
          ? reason.data
          : "rejected_evidence";
    reviews = Object.fromEntries(
      kinds.map((kind) => [
        kind,
        documents.includes(kind) && reason.success
          ? { status: "rejected", reason_code: reason.data }
          : { status: "accepted" },
      ]),
    );
  }
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/drivers/{driver_profile_id}/documents/person-payee-decision",
      {
        params: { path: { driver_profile_id: driver_id } },
        body: {
          client_request_id,
          submission_id,
          decision: intent === "approve" ? "approved" : "rejected",
          reason_code: reasonCode,
          identity_match_confirmed: intent === "approve",
          bank_account_match_confirmed: parsed.data.bank === "none" ? null : intent === "approve",
          documents_readable_confirmed: intent === "approve",
          document_reviews: reviews,
        },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refreshDriver();
  return { done: intent === "approve" ? `${name} approved` : `Changes asked of ${name}` };
}

// --- Car -----------------------------------------------------------------------------

const carSchema = z.object({
  driver_id: uuid,
  vehicle_id: uuid,
  submission_id: uuid,
  client_request_id: uuid,
  intent: z.enum(["approve", "changes"]),
  kinds: z.string().max(200),
  plate: z.string().max(40),
});

const CAR_REASONS = [
  "unreadable_evidence",
  "expired_evidence",
  "missing_evidence",
  "owner_mismatch",
  "vehicle_identity_mismatch",
  "not_roadworthy",
  "not_pilot_eligible",
] as const;

/** Approve one car (its approval ends with its earliest document expiry) or ask for changes. */
export async function decideCarAction(form: FormData): Promise<ActionResult> {
  const parsed = carSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: STALE };
  const { driver_id, vehicle_id, submission_id, client_request_id, intent, plate } = parsed.data;
  const kinds = parsed.data.kinds.split(",").filter(Boolean);
  let reviews: DocumentReviews;
  let reasonCode: components["schemas"]["VehicleReviewReason"] = "complete_current_evidence";
  if (intent === "approve") {
    reviews = Object.fromEntries(
      kinds.map((kind) => [kind, { status: "accepted", expires_on: expiry(form, kind) }]),
    );
  } else {
    const reason = z.enum(CAR_REASONS).safeParse(form.get("reason"));
    if (!reason.success) return { error: "Choose a reason." };
    reasonCode = reason.data;
    const items = form.getAll("item").map(String);
    reviews = Object.fromEntries(
      kinds.map((kind) => [
        kind,
        items.includes(kind)
          ? { status: "rejected", reason_code: reason.data }
          : { status: "accepted" },
      ]),
    );
  }
  const approve = intent === "approve";
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/drivers/{driver_profile_id}/vehicles/{vehicle_id}/submissions/{submission_id}/decision",
      {
        params: { path: { driver_profile_id: driver_id, vehicle_id, submission_id } },
        body: {
          client_request_id,
          decision: approve ? "approved" : "rejected",
          reason_code: reasonCode,
          owner_match_confirmed: approve,
          vehicle_identity_confirmed: approve,
          roadworthy_confirmed: approve,
          pilot_car_confirmed: approve,
          documents_readable_confirmed: approve,
          document_reviews: reviews,
        },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  refreshDriver();
  revalidatePath("/admin/cars");
  return { done: approve ? `${plate} approved` : `Changes asked for ${plate}` };
}

// --- Artwork and installations -------------------------------------------------------

const decisionSchema = z.discriminatedUnion("intent", [
  z.object({ id: uuid, intent: z.literal("approve"), name: z.string().max(200) }),
  z.object({
    id: uuid,
    intent: z.literal("changes"),
    name: z.string().max(200),
    reason: z
      .string()
      .trim()
      .min(1, "Say what needs to change.")
      .max(2000, "Keep it under 2,000 characters."),
  }),
]);

export async function decideArtworkAction(form: FormData): Promise<ActionResult> {
  const parsed = decisionSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  const api = createApiClient(await getSessionToken());
  const path = { params: { path: { creative_id: parsed.data.id } } };
  try {
    if (parsed.data.intent === "approve")
      await api.POST("/api/v1/admin/creatives/{creative_id}/approve", path);
    else
      await api.POST("/api/v1/admin/creatives/{creative_id}/reject", {
        ...path,
        body: { reason: parsed.data.reason },
      });
  } catch (error) {
    return { error: refusal(error) };
  }
  revalidatePath("/admin/compliance", "layout");
  revalidatePath("/admin/campaigns", "layout");
  return {
    done:
      parsed.data.intent === "approve"
        ? `${parsed.data.name} approved`
        : `Changes asked for ${parsed.data.name}`,
  };
}

export async function decideInstallationAction(form: FormData): Promise<ActionResult> {
  const parsed = decisionSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  const api = createApiClient(await getSessionToken());
  const path = { params: { path: { submission_id: parsed.data.id } } };
  let done: string;
  try {
    if (parsed.data.intent === "approve") {
      const { data } = await api.POST(
        "/api/v1/admin/installation-evidence/{submission_id}/approve",
        { ...path, body: {} },
      );
      done = data?.activation?.ready
        ? "Installation approved · job started"
        : `Installation approved · job not started: ${jobBlocker(data?.activation).toLowerCase()}`;
    } else {
      await api.POST("/api/v1/admin/installation-evidence/{submission_id}/reject", {
        ...path,
        body: { reason: parsed.data.reason },
      });
      done = `Changes asked of ${parsed.data.name}`;
    }
  } catch (error) {
    return { error: refusal(error) };
  }
  revalidatePath("/admin/compliance", "layout");
  revalidatePath("/admin/campaigns", "layout");
  revalidatePath("/admin/operations");
  return { done };
}

// --- Trips ---------------------------------------------------------------------------

const tripSchema = z.object({
  flag_id: uuid,
  intent: z.enum(["confirm", "clear"]),
  note: z
    .string()
    .trim()
    .min(1, "Write the decision note.")
    .max(2000, "Keep the note under 2,000 characters."),
});

export async function decideTripAction(form: FormData): Promise<ActionResult> {
  const parsed = tripSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/fraud-flags/{flag_id}/review/resolve",
      {
        params: { path: { flag_id: parsed.data.flag_id } },
        body: {
          outcome: parsed.data.intent === "confirm" ? "confirmed" : "dismissed",
          note: parsed.data.note,
        },
      },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  revalidatePath("/admin/compliance", "layout");
  return { done: parsed.data.intent === "confirm" ? "Problem confirmed" : "Trip cleared" };
}

const spotCheckSchema = z.object({
  assignment_id: uuid,
  trip_session_id: uuid,
  client_request_id: uuid,
  outcome: z.enum(["passed", "failed"]),
  note: z
    .string()
    .trim()
    .min(1, "Write what was seen.")
    .max(2000, "Keep the note under 2,000 characters."),
});

export async function recordSpotCheckAction(form: FormData): Promise<ActionResult> {
  const parsed = spotCheckSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: formProblem(parsed.error, TYPED) };
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/evidence-verifications/physical-spot-checks",
      { body: parsed.data },
    );
  } catch (error) {
    return { error: refusal(error) };
  }
  revalidatePath("/admin/compliance", "layout");
  return { done: parsed.data.outcome === "passed" ? "Check passed" : "Check failed" };
}

// --- Artwork and installation files ---------------------------------------------------

const fileSchema = z.object({ fileId: uuid, use: z.enum(["artwork", "installation"]) });

/** A signed address for artwork being reviewed (also the approved artwork an installation is compared with). */
export async function artworkFileAction(
  input: z.input<typeof fileSchema>,
): Promise<{ url?: string; error?: string }> {
  const parsed = fileSchema.safeParse(input);
  if (!parsed.success) return { error: "Couldn't load" };
  try {
    const { data } = await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/files/{file_id}/download",
      {
        params: { path: { file_id: parsed.data.fileId } },
        body: {
          purpose: "creative_review",
          reason: parsed.data.use === "artwork" ? "Artwork review" : "Installation review",
        },
      },
    );
    return data?.url ? { url: data.url } : { error: "Couldn't load" };
  } catch (error) {
    return { error: refusal(error) };
  }
}
