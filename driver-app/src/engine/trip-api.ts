/**
 * The trip calls. The website makes them inside Next server actions
 * (`frontend/src/app/driver/actions.ts`), which the app cannot import, so the
 * request and reply handling is repeated here on top of the shared wire contract
 * (`frontend/src/lib/trips/trip-protocol.ts`: schemas, codes and messages). Bodies,
 * response checks and error sorting match actions.ts step for step; the differences
 * are that the call goes straight to the API with the app's bearer token, and Start
 * carries the app's tag.
 */

import { z } from "zod";
import { ApiError } from "@web/lib/api/errors";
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
} from "@web/lib/trips/trip-protocol";
import type { EvidenceManifest } from "@web/lib/trips/trip-evidence";
import { guardedBy, type ApiClient, type SendGuard } from "../api/client";
import { publicErrorMessage as publicActionMessage } from "../api/public-error";
import type { EvidenceReceipt, QueuedPing } from "./ping-queue";

export interface ActionState {
  error?: string;
  /** True when the server was never reached (no connection), false after any reply. */
  unreachable?: boolean;
}

const GENERIC = "Something went wrong. Refresh and try again.";

function toState(error: unknown): ActionState {
  if (error instanceof ApiError) return { error: publicActionMessage(error, DRIVER_ACTION_MESSAGES) };
  return { error: SERVER_UNREACHABLE_MESSAGE, unreachable: true };
}

const uuid = z.string().uuid();

export interface TripRef {
  id: string;
  startedAt?: string;
  evidenceProtocolVersion: 2;
  /** `metadata.client` of the trip: "android" for trips started in the app. */
  client?: string;
  /** `metadata.start_request_id`: lets a phone recognise its own unconfirmed Start. */
  startRequestId?: string;
}

export interface StartTripResult extends ActionState {
  trip?: TripRef;
  outcome?: "started" | "failed" | "unknown";
}

/** The single-writer tag every app-started trip carries (contract P8). */
export const TRIP_CLIENT_TAG = "android";

interface TripLike {
  id: string;
  started_at: string;
  evidence_protocol_version: number;
  metadata?: Record<string, unknown>;
}

function tripRef(trip: TripLike): TripRef {
  const client = trip.metadata?.client;
  const startRequestId = trip.metadata?.start_request_id;
  return {
    id: trip.id,
    startedAt: trip.started_at,
    evidenceProtocolVersion: 2,
    ...(typeof client === "string" ? { client } : {}),
    ...(typeof startRequestId === "string" ? { startRequestId } : {}),
  };
}

export async function startTrip(
  api: ApiClient,
  assignmentId: string,
  startRequestId: string,
): Promise<StartTripResult> {
  if (!uuid.safeParse(assignmentId).success) return { error: GENERIC, outcome: "failed" };
  try {
    const { data } = await api.POST("/api/v1/driver/trips/start", {
      body: {
        assignment_id: assignmentId,
        evidence_protocol_version: 2,
        metadata: { client: TRIP_CLIENT_TAG, start_request_id: startRequestId },
      },
    });
    return {
      trip: data?.evidence_protocol_version === 2 ? tripRef(data) : undefined,
      outcome: data?.evidence_protocol_version === 2 ? "started" : "unknown",
    };
  } catch (error) {
    if (error instanceof ApiError && START_REFUSALS[error.code])
      return { error: START_REFUSALS[error.code], outcome: "failed" };
    if (error instanceof ApiError && [400, 403, 404, 422].includes(error.status))
      return { error: publicActionMessage(error), outcome: "failed" };
    return { ...toState(error), outcome: "unknown" };
  }
}

export async function getCurrentTrip(api: ApiClient): Promise<StartTripResult> {
  try {
    const { data } = await api.GET("/api/v1/driver/trips/current");
    return {
      trip: data?.trip?.evidence_protocol_version === 2 ? tripRef(data.trip) : undefined,
      outcome:
        data?.trip?.evidence_protocol_version === 2 ? "started" : data?.trip ? "unknown" : "failed",
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { outcome: "failed" };
    return { ...toState(error), outcome: "unknown" };
  }
}

export interface TripAuthority {
  protocolVersion: 2;
  status: "active" | "ended" | "sealed";
  /** Server-set; `auto_ended` means the server ended it after 2 hours with no location. */
  sealReason: string | null;
  /** Root of the End manifest the server committed; null while the trip is open. */
  manifestRoot: string | null;
}

/** The server's own "no such trip for this driver" answer. */
const TRIP_NOT_FOUND_CODE = "TRIP_NOT_FOUND";

/**
 * One trip's state as the server holds it. "gone" only on the API's own
 * TRIP_NOT_FOUND; undefined when the answer can't be read (offline, any other error).
 */
export async function lookupTrip(
  api: ApiClient,
  tripId: string,
): Promise<TripAuthority | "gone" | undefined> {
  if (!uuid.safeParse(tripId).success) return undefined;
  try {
    const { data } = await api.GET("/api/v1/driver/trips/{trip_id}", {
      params: { path: { trip_id: tripId } },
    });
    if (data?.id !== tripId || data.evidence_protocol_version !== 2) return undefined;
    return {
      protocolVersion: 2,
      status: data.status,
      sealReason: data.seal_reason ?? null,
      manifestRoot: data.evidence_manifest_root_sha256 ?? null,
    };
  } catch (error) {
    return error instanceof ApiError && error.status === 404 && error.code === TRIP_NOT_FOUND_CODE
      ? "gone"
      : undefined;
  }
}

export async function getTripEvidenceAuthority(
  api: ApiClient,
  tripId: string,
): Promise<TripAuthority | undefined> {
  const trip = await lookupTrip(api, tripId);
  return trip === "gone" ? undefined : trip;
}

export interface EndTripResult extends ActionState {
  /** `evidence_mismatch`: refused before any write; rebuild the manifest and retry. */
  outcome: "ended" | "failed" | "unknown" | "evidence_mismatch";
  status?: "ended" | "sealed";
  /** The server's final statement that the declared evidence can no longer arrive. */
  adjudication?: "incomplete_grace_expired";
}

export async function endTrip(
  api: ApiClient,
  tripId: string,
  evidenceManifest: EvidenceManifest,
  guard?: SendGuard,
): Promise<EndTripResult> {
  if (!uuid.safeParse(tripId).success) return { error: "Invalid trip", outcome: "failed" };
  const parsedManifest = evidenceManifestSchema.safeParse(evidenceManifest);
  if (!parsedManifest.success) return { error: GENERIC, outcome: "failed" };
  try {
    const { data } = await api.POST("/api/v1/driver/trips/{trip_id}/end", {
      params: { path: { trip_id: tripId } },
      body: { end_reason: "driver_ended", evidence_manifest: parsedManifest.data },
      middleware: guardedBy(guard),
    });
    const returnedStatus = data?.status;
    if (!data || data.id !== tripId || (returnedStatus !== "ended" && returnedStatus !== "sealed"))
      return { error: "Cardvert could not confirm whether the trip ended.", outcome: "unknown" };
    return { outcome: "ended", status: returnedStatus };
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && MANIFEST_MISMATCH_CODES.has(error.code))
      return { ...toState(error), outcome: "evidence_mismatch" };
    const outcome =
      error instanceof ApiError && [400, 403, 404, 422].includes(error.status)
        ? "failed"
        : "unknown";
    return { ...toState(error), outcome };
  }
}

/**
 * The signed receipts the server holds for this driver's trip, checked before any of
 * them is adopted. Undefined when they can't be read or don't add up.
 */
export async function getTripEvidence(
  api: ApiClient,
  tripId: string,
): Promise<EvidenceReceipt[] | undefined> {
  if (!uuid.safeParse(tripId).success) return undefined;
  try {
    const { data } = await api.GET("/api/v1/driver/trips/{trip_id}/evidence", {
      params: { path: { trip_id: tripId } },
    });
    const parsed = serverEvidenceSchema.safeParse(data);
    if (!parsed.success || parsed.data.trip_id !== tripId) return undefined;
    if (
      parsed.data.batches.some(
        (batch) =>
          batch.trip_id !== tripId ||
          batch.accepted_count + batch.rejected_count !== batch.submitted_count ||
          (batch.rejected_count > 0 && batch.sample_results.length !== batch.submitted_count),
      )
    )
      return undefined;
    return parsed.data.batches.map((batch) => receiptFromAck(batch, batch.idempotency_key));
  } catch {
    return undefined;
  }
}

export interface PingBatchInput {
  tripId: string;
  idempotencyKey: string;
  batchSequence: number;
  evidenceProtocolVersion: 2;
  pings: QueuedPing[];
}

export interface PingBatchResult extends ActionState {
  /** True only when the server returned its complete acknowledgement. */
  acknowledged: boolean;
  acceptedCount?: number;
  duplicate?: boolean;
  receipt?: EvidenceReceipt;
  /** When `error` is set: whether sending the same batch again can ever succeed. */
  retryable?: boolean;
  /** Refused only until End: keep the batch queued, never dead-letter it. */
  deferred?: boolean;
  terminalStatus?: number;
  terminalCode?: string;
  /** The server already holds this batch number: resync, renumber, resend. */
  sequenceTaken?: boolean;
  /** The server already ended this trip on its own. */
  tripEnded?: boolean;
}

export async function sendPingBatch(
  api: ApiClient,
  input: PingBatchInput,
  guard?: SendGuard,
): Promise<PingBatchResult> {
  const parsed = pingBatchSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC, retryable: false, acknowledged: false };
  try {
    const { data } = await api.POST("/api/v1/driver/trips/{trip_id}/pings", {
      params: { path: { trip_id: parsed.data.tripId } },
      body: {
        idempotency_key: parsed.data.idempotencyKey,
        batch_sequence: parsed.data.batchSequence,
        pings: parsed.data.pings,
      },
      middleware: guardedBy(guard),
    });
    const acknowledgement = pingBatchAckSchema.safeParse(data);
    const positiveAck =
      acknowledgement.success &&
      acknowledgement.data.trip_id === parsed.data.tripId &&
      acknowledgement.data.accepted_count + acknowledgement.data.rejected_count ===
        acknowledgement.data.submitted_count &&
      (acknowledgement.data.duplicate ||
        // A partially accepted batch is still settled: the server judged every sample
        // and signed the result, so resending would only replay the same answer.
        (acknowledgement.data.submitted_count === parsed.data.pings.length &&
          acknowledgement.data.sample_results.length === parsed.data.pings.length));
    if (!positiveAck)
      return {
        error: "Cardvert couldn't confirm your location updates.",
        retryable: true,
        acknowledged: false,
      };
    return {
      acknowledged: true,
      acceptedCount: acknowledgement.data.accepted_count,
      duplicate: acknowledgement.data.duplicate,
      receipt: receiptFromAck(acknowledgement.data, parsed.data.idempotencyKey),
    };
  } catch (error) {
    if (error instanceof ApiError && error.code === SEQUENCE_TAKEN_CODE)
      return {
        error: publicActionMessage(error),
        acknowledged: false,
        retryable: true,
        sequenceTaken: true,
      };
    if (error instanceof ApiError && error.status === 409 && error.code === TRIP_ENDED_CODE)
      return {
        error: publicActionMessage(error),
        acknowledged: false,
        retryable: true,
        tripEnded: true,
      };
    if (error instanceof ApiError) {
      const deferred = DEFERRABLE_REJECTION_CODES.has(error.code);
      const terminal = !deferred && [400, 409, 422].includes(error.status);
      return {
        error: publicActionMessage(error),
        acknowledged: false,
        retryable: !terminal,
        deferred,
        terminalStatus: terminal ? error.status : undefined,
        terminalCode: terminal ? error.code : undefined,
      };
    }
    return { ...toState(error), acknowledged: false, retryable: true };
  }
}

export async function reconcileTripEvidence(
  api: ApiClient,
  tripId: string,
  guard?: SendGuard,
): Promise<EndTripResult> {
  if (!uuid.safeParse(tripId).success) return { error: "Invalid trip", outcome: "failed" };
  try {
    const { data } = await api.POST("/api/v1/driver/trips/{trip_id}/evidence/reconcile", {
      params: { path: { trip_id: tripId } },
      middleware: guardedBy(guard),
    });
    if (data?.status === "sealed") return { outcome: "ended", status: "sealed" };
    if (data?.adjudication_outcome === "incomplete_grace_expired" && data.receipt_signature)
      return { outcome: "ended", status: "ended", adjudication: "incomplete_grace_expired" };
    return { error: GENERIC, outcome: "unknown" };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 409 &&
      error.code === "TRIP_EVIDENCE_INCOMPLETE"
    )
      // The server's recovery window is still open: neither success nor a final
      // refusal. Keep the evidence and keep trying.
      return { ...toState(error), outcome: "unknown" };
    const outcome =
      error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)
        ? "failed"
        : "unknown";
    return { ...toState(error), outcome };
  }
}

/**
 * The calls bound to one client, so the engine can be driven by a fake in tests. The
 * three that add to a trip, end it or settle it take a guard, asked again as the
 * request leaves the phone (`guardedBy`); a request it refuses is not sent, and
 * comes back as one that never reached the server.
 */
export interface TripApi {
  startTrip(assignmentId: string, startRequestId: string): Promise<StartTripResult>;
  getCurrentTrip(): Promise<StartTripResult>;
  getTripEvidenceAuthority(tripId: string): Promise<TripAuthority | undefined>;
  lookupTrip(tripId: string): Promise<TripAuthority | "gone" | undefined>;
  getTripEvidence(tripId: string): Promise<EvidenceReceipt[] | undefined>;
  sendPingBatch(input: PingBatchInput, guard?: SendGuard): Promise<PingBatchResult>;
  endTrip(tripId: string, manifest: EvidenceManifest, guard?: SendGuard): Promise<EndTripResult>;
  reconcileTripEvidence(tripId: string, guard?: SendGuard): Promise<EndTripResult>;
}

export function createTripApi(api: ApiClient): TripApi {
  return {
    startTrip: (assignmentId, startRequestId) => startTrip(api, assignmentId, startRequestId),
    getCurrentTrip: () => getCurrentTrip(api),
    getTripEvidenceAuthority: (tripId) => getTripEvidenceAuthority(api, tripId),
    lookupTrip: (tripId) => lookupTrip(api, tripId),
    getTripEvidence: (tripId) => getTripEvidence(api, tripId),
    sendPingBatch: (input, guard) => sendPingBatch(api, input, guard),
    endTrip: (tripId, manifest, guard) => endTrip(api, tripId, manifest, guard),
    reconcileTripEvidence: (tripId, guard) => reconcileTripEvidence(api, tripId, guard),
  };
}
