import { expect, it } from "vitest";
import {
  DEFERRABLE_REJECTION_CODES,
  DRIVER_ACTION_MESSAGES,
  MANIFEST_MISMATCH_CODES,
  SEQUENCE_TAKEN_CODE,
  SERVER_UNREACHABLE_MESSAGE,
  START_REFUSALS,
  TRIP_ENDED_CODE,
  evidenceManifestSchema,
  pingBatchAckSchema,
  pingBatchSchema,
  receiptFromAck,
  serverEvidenceSchema,
} from "./trip-protocol";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const HASH = "a".repeat(64);
const ack = {
  batch_id: "22222222-2222-4222-8222-222222222222",
  trip_id: TRIP_ID,
  accepted_count: 1,
  submitted_count: 2,
  rejected_count: 1,
  duplicate: false,
  evidence_scope: "manifest",
  batch_sequence: 4,
  payload_hash_version: 2,
  payload_hash: HASH,
  outcome: "accepted",
  receipt_format_version: 1,
  receipt_key_version: 1,
  receipt_signature: "signature",
  sample_results: [
    { index: 0, sequence_number: 8, status: "accepted", rejection_code: null },
    { index: 1, sequence_number: 9, status: "rejected", rejection_code: "INVALID_SPEED" },
  ],
};

it("turns a signed acknowledgement into the receipt a client stores", () => {
  const parsed = pingBatchAckSchema.parse(ack);

  expect(receiptFromAck(parsed, "batch-key-4")).toEqual({
    tripId: TRIP_ID,
    batchId: ack.batch_id,
    batch_sequence: 4,
    idempotency_key: "batch-key-4",
    payload_hash_version: 2,
    payload_hash: HASH,
    submitted_count: 2,
    acceptedCount: 1,
    rejectedCount: 1,
    outcome: "accepted",
    evidenceScope: "manifest",
    receiptFormatVersion: 1,
    receiptKeyVersion: 1,
    receiptSignature: "signature",
    sampleResults: ack.sample_results,
  });
  expect(pingBatchAckSchema.parse({ ...ack, sample_results: undefined }).sample_results).toEqual(
    [],
  );
  expect(pingBatchAckSchema.safeParse({ ...ack, payload_hash: "short" }).success).toBe(false);
  expect(pingBatchAckSchema.safeParse({ ...ack, receipt_signature: "" }).success).toBe(false);
  expect(
    serverEvidenceSchema.parse({
      trip_id: TRIP_ID,
      batches: [{ ...ack, idempotency_key: "batch-key-4" }],
    }).batches,
  ).toHaveLength(1);
  expect(serverEvidenceSchema.safeParse({ trip_id: TRIP_ID, batches: [ack] }).success).toBe(false);
});

it("accepts only well-formed batches and manifests", () => {
  const ping = {
    recorded_at: "2026-11-27T10:00:00.000Z",
    lat: 9.0765,
    lon: 7.3986,
    accuracy_m: 8.5,
    speed_mps: null,
    heading_degrees: null,
    sequence_number: 0,
  };
  const batch = {
    tripId: TRIP_ID,
    idempotencyKey: "batch-key-0",
    batchSequence: 0,
    evidenceProtocolVersion: 2,
    pings: [ping],
  };
  const manifest = {
    version: 2,
    root_sha256: HASH,
    ping_count: 1,
    complete: true,
    entries: [
      {
        batch_sequence: 0,
        idempotency_key: "batch-key-0",
        payload_hash_version: 2,
        payload_hash: HASH,
        submitted_count: 1,
      },
    ],
  };

  expect(pingBatchSchema.safeParse(batch).success).toBe(true);
  expect(pingBatchSchema.safeParse({ ...batch, pings: [] }).success).toBe(false);
  expect(pingBatchSchema.safeParse({ ...batch, pings: Array(201).fill(ping) }).success).toBe(false);
  expect(pingBatchSchema.safeParse({ ...batch, pings: [{ ...ping, lat: 91 }] }).success).toBe(
    false,
  );
  expect(pingBatchSchema.safeParse({ ...batch, evidenceProtocolVersion: 1 }).success).toBe(false);
  expect(evidenceManifestSchema.safeParse(manifest).success).toBe(true);
  expect(
    evidenceManifestSchema.safeParse({ ...manifest, root_sha256: "A".repeat(64) }).success,
  ).toBe(false);
});

it("names the codes that change what a client does next, and their approved copy", () => {
  expect([...MANIFEST_MISMATCH_CODES]).toEqual([
    "TRIP_EVIDENCE_MANIFEST_INVALID",
    "TRIP_EVIDENCE_MANIFEST_REQUIRED",
  ]);
  expect([...DEFERRABLE_REJECTION_CODES]).toEqual(["CAMPAIGN_ASSIGNMENT_NOT_ACTIVE"]);
  expect([SEQUENCE_TAKEN_CODE, TRIP_ENDED_CODE]).toEqual([
    "TRIP_EVIDENCE_BATCH_SEQUENCE_TAKEN",
    "TRIP_ALREADY_ENDED",
  ]);
  expect(Object.keys(START_REFUSALS)).toEqual([
    "TRIPS_PAUSED",
    "CAMPAIGN_NOT_ACTIVE",
    "VEHICLE_APPROVAL_REQUIRED",
    "APPROVED_INSTALLATION_EVIDENCE_REQUIRED",
    "INSTALLATION_EVIDENCE_EXPIRED",
    "VEHICLE_NOT_ACTIVE",
    "DRIVER_PERSON_PAYEE_NOT_APPROVED",
  ]);
  // One sentence for both, and never why.
  expect(START_REFUSALS.TRIPS_PAUSED).toBe("New trips are paused for now. We’ll be in touch.");
  expect(START_REFUSALS.CAMPAIGN_NOT_ACTIVE).toBe(START_REFUSALS.TRIPS_PAUSED);
  expect(Object.keys(DRIVER_ACTION_MESSAGES)).toEqual([
    "VEHICLE_APPROVAL_REQUIRED",
    "VEHICLE_BOOKED_FOR_THESE_DATES",
    "VEHICLE_NOT_ACTIVE",
    "DRIVER_PERSON_PAYEE_NOT_APPROVED",
  ]);
  expect(SERVER_UNREACHABLE_MESSAGE).toBe("Could not reach the server. Please try again.");
  // D221: worded so it also reads right while a renewal is already being checked.
  expect(START_REFUSALS.DRIVER_PERSON_PAYEE_NOT_APPROVED).toBe(
    "Your documents aren't currently approved for work. Check Profile.",
  );
  expect(DRIVER_ACTION_MESSAGES.DRIVER_PERSON_PAYEE_NOT_APPROVED).toBe(
    START_REFUSALS.DRIVER_PERSON_PAYEE_NOT_APPROVED,
  );
});
