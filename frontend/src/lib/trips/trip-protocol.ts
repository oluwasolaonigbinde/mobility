import { z } from "zod";
import { TRIPS_PAUSED } from "@/lib/driver/campaign-journey";
import type { EvidenceReceipt } from "@/lib/trips/ping-queue";

// The driver trip calls' wire contract: request and acknowledgement shapes, the
// error codes that change what a client does next, and the approved messages.
// No framework imports, so the website and the driver app share it.

export const DRIVER_ACTION_MESSAGES: Readonly<Record<string, string>> = {
  VEHICLE_APPROVAL_REQUIRED:
    "Your car isn't ready for this job. Check your documents in Profile or contact Terrax Media.",
  VEHICLE_BOOKED_FOR_THESE_DATES:
    "This car is already booked on another campaign for some of these dates. A car can only run one campaign at a time.",
  // D221: an Active driver whose car or documents lapsed.
  VEHICLE_NOT_ACTIVE:
    "Your car isn't ready for this job. Check your documents in Profile or contact Terrax Media.",
  DRIVER_PERSON_PAYEE_NOT_APPROVED:
    "Your documents aren't currently approved for work. Check Profile.",
};
export const SERVER_UNREACHABLE_MESSAGE = "Could not reach the server. Please try again.";

/** Known start refusals require driver action; they are never an uncertain start. */
export const START_REFUSALS: Record<string, string> = {
  TRIPS_PAUSED,
  CAMPAIGN_NOT_ACTIVE: TRIPS_PAUSED,
  VEHICLE_APPROVAL_REQUIRED:
    "Your car isn't ready for this job. Check your documents in Profile or contact Terrax Media.",
  APPROVED_INSTALLATION_EVIDENCE_REQUIRED:
    "Your installation photos need to be approved first. Send them from Jobs.",
  INSTALLATION_EVIDENCE_EXPIRED: "New installation photos are due. Send them from Jobs.",
  // D221: settle at once with the reason, so the driver is never left in an uncertain start.
  VEHICLE_NOT_ACTIVE:
    "Your car isn't ready for this job. Check your documents in Profile or contact Terrax Media.",
  DRIVER_PERSON_PAYEE_NOT_APPROVED:
    "Your documents aren't currently approved for work. Check Profile.",
};

const manifestEntrySchema = z.object({
  batch_sequence: z.number().int().nonnegative(),
  idempotency_key: z.string().min(1),
  payload_hash_version: z.literal(2),
  payload_hash: z.string().regex(/^[0-9a-f]{64}$/),
  submitted_count: z.number().int().nonnegative(),
});

export const evidenceManifestSchema = z.object({
  version: z.literal(2),
  root_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  ping_count: z.number().int().nonnegative(),
  complete: z.boolean(),
  entries: z.array(manifestEntrySchema),
});

/**
 * End refusals raised before the server writes anything: the manifest does
 * not match the evidence it holds (e.g. this device lost its local record).
 * The caller may rebuild the manifest from the server's receipts and retry.
 */
export const MANIFEST_MISMATCH_CODES = new Set([
  "TRIP_EVIDENCE_MANIFEST_INVALID",
  "TRIP_EVIDENCE_MANIFEST_REQUIRED",
]);

const pingSchema = z.object({
  recorded_at: z.string(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  accuracy_m: z.number().nonnegative().nullable(),
  speed_mps: z.number().nonnegative().nullable(),
  heading_degrees: z.number().min(0).lt(360).nullable(),
  sequence_number: z.number().int().nonnegative(),
});

export const pingBatchSchema = z.object({
  tripId: z.string().uuid(),
  idempotencyKey: z.string().min(8).max(128),
  batchSequence: z.number().int().nonnegative(),
  evidenceProtocolVersion: z.literal(2),
  pings: z.array(pingSchema).min(1).max(200),
});

const basePingBatchAckSchema = z.object({
  batch_id: z.string().uuid(),
  trip_id: z.string().uuid(),
  accepted_count: z.number().int().nonnegative(),
  submitted_count: z.number().int().nonnegative(),
  rejected_count: z.number().int().nonnegative(),
  duplicate: z.boolean(),
  evidence_scope: z.enum(["manifest", "late", "late_dropped"]),
});

const sampleResultSchema = z.object({
  index: z.number().int().nonnegative(),
  sequence_number: z.number().int().nonnegative().nullable(),
  status: z.enum(["accepted", "rejected"]),
  rejection_code: z
    .enum([
      "INVALID_RECORDED_AT",
      "INVALID_ASSIGNMENT_AUTHORITY",
      "INVALID_ACCURACY",
      "INVALID_SPEED",
      "PAY_ALREADY_CALCULATED",
    ])
    .nullable(),
});

export const pingBatchAckSchema = basePingBatchAckSchema.extend({
  batch_sequence: z.number().int().nonnegative(),
  payload_hash_version: z.literal(2),
  payload_hash: z.string().regex(/^[0-9a-f]{64}$/),
  outcome: z.enum(["accepted", "dropped"]),
  receipt_format_version: z.number().int().positive(),
  receipt_key_version: z.number().int().positive(),
  receipt_signature: z.string().min(1),
  sample_results: z.array(sampleResultSchema).default([]),
});

/**
 * Rejections the ended-policy authority may still accept. Evidence already
 * captured under a since-deactivated assignment is refused while the trip is
 * active, but the exact same batch lands once End commits its manifest — so
 * dead-lettering it here would destroy valid evidence the server would take.
 */
export const DEFERRABLE_REJECTION_CODES = new Set(["CAMPAIGN_ASSIGNMENT_NOT_ACTIVE"]);
export const SEQUENCE_TAKEN_CODE = "TRIP_EVIDENCE_BATCH_SEQUENCE_TAKEN";
export const TRIP_ENDED_CODE = "TRIP_ALREADY_ENDED";

export function receiptFromAck(
  ack: z.infer<typeof pingBatchAckSchema>,
  idempotencyKey: string,
): EvidenceReceipt {
  return {
    tripId: ack.trip_id,
    batchId: ack.batch_id,
    batch_sequence: ack.batch_sequence,
    idempotency_key: idempotencyKey,
    payload_hash_version: ack.payload_hash_version,
    payload_hash: ack.payload_hash,
    submitted_count: ack.submitted_count,
    acceptedCount: ack.accepted_count,
    rejectedCount: ack.rejected_count,
    outcome: ack.outcome,
    evidenceScope: ack.evidence_scope,
    receiptFormatVersion: ack.receipt_format_version,
    receiptKeyVersion: ack.receipt_key_version,
    receiptSignature: ack.receipt_signature,
    sampleResults: ack.sample_results,
  };
}

export const serverEvidenceSchema = z.object({
  trip_id: z.string().uuid(),
  batches: z.array(pingBatchAckSchema.extend({ idempotency_key: z.string().min(1) })),
});
