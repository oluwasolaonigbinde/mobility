import { buildEvidenceManifest } from "@web/lib/trips/trip-evidence";
import { createApiClient } from "../src/api/client";
import { createTripApi } from "../src/engine/trip-api";
import { captureLogs } from "./helpers/harness";

const BASE = "https://cardvert.test";
const TRIP = "7d3f7a52-4b8e-4f43-9d1a-2f0c6f1b9a10";
const ASSIGNMENT = "3f0c2b1e-8d4a-4c1f-9b7e-5a6d7c8e9f01";

type Reply = { status: number; body?: unknown } | "network";

function setup(...replies: Reply[]) {
  const calls: { path: string; body: string }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    calls.push({ path: new URL(request.url).pathname, body: await request.text() });
    const reply = replies.shift() ?? { status: 500 };
    if (reply === "network") throw new TypeError("Network request failed");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  return { api: createTripApi(createApiClient({ baseUrl: BASE, getToken: () => "t", fetch })), calls };
}

const refusal = (status: number, code: string): Reply => ({ status, body: { error: { code, message: "server text" } } });
const trip = (overrides: Record<string, unknown> = {}) => ({
  id: TRIP,
  status: "active",
  started_at: "2026-11-27T08:00:00Z",
  evidence_protocol_version: 2,
  seal_reason: null,
  metadata: {},
  ...overrides,
});
const pings = [0, 1, 2].map((index) => ({
  recorded_at: `2026-11-27T08:00:0${index}.000Z`,
  lat: 6.45,
  lon: 3.39,
  accuracy_m: 5,
  speed_mps: null,
  heading_degrees: null,
  sequence_number: index,
}));
const batch = { tripId: TRIP, idempotencyKey: "0b0e7a52-4b8e-4f43-9d1a-2f0c6f1b9a10", batchSequence: 0, evidenceProtocolVersion: 2 as const, pings };
const ack = (overrides: Record<string, unknown> = {}) => ({
  batch_id: "1c1f8b63-5c9f-4a54-8e2b-3a1d7a2c0b21",
  trip_id: TRIP,
  accepted_count: 3,
  submitted_count: 3,
  rejected_count: 0,
  batch_sequence: 0,
  payload_hash_version: 2,
  payload_hash: "a".repeat(64),
  outcome: "accepted",
  receipt_format_version: 2,
  receipt_key_version: 1,
  receipt_signature: "sig",
  duplicate: false,
  evidence_scope: "manifest",
  sample_results: pings.map((ping, index) => ({ index, sequence_number: ping.sequence_number, status: "accepted", rejection_code: null })),
  ...overrides,
});

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

describe("start and current trip", () => {
  it("sorts Start outcomes as the website does", async () => {
    const { api } = setup(
      { status: 201, body: trip({ metadata: { client: "android", start_request_id: "r" } }) },
      { status: 201, body: trip({ evidence_protocol_version: 1 }) },
      refusal(409, "VEHICLE_APPROVAL_REQUIRED"),
      refusal(422, "VALIDATION"),
      refusal(409, "ACTIVE_TRIP_EXISTS"),
      refusal(500, "X"),
      "network",
    );
    await expect(api.startTrip(ASSIGNMENT, "r")).resolves.toEqual({
      outcome: "started",
      trip: { id: TRIP, startedAt: "2026-11-27T08:00:00Z", evidenceProtocolVersion: 2, client: "android", startRequestId: "r" },
    });
    await expect(api.startTrip(ASSIGNMENT, "r")).resolves.toEqual({ outcome: "unknown", trip: undefined });
    await expect(api.startTrip(ASSIGNMENT, "r")).resolves.toEqual({
      outcome: "failed",
      error: "Your car isn't ready for this job. Check your documents in Profile or contact Terrax Media.",
    });
    await expect(api.startTrip(ASSIGNMENT, "r")).resolves.toEqual({ outcome: "failed", error: "That didn't work. Please try again." });
    await expect(api.startTrip(ASSIGNMENT, "r")).resolves.toMatchObject({ outcome: "unknown" });
    await expect(api.startTrip(ASSIGNMENT, "r")).resolves.toMatchObject({ outcome: "unknown" });
    await expect(api.startTrip(ASSIGNMENT, "r")).resolves.toEqual({
      outcome: "unknown",
      error: "Could not reach the server. Please try again.",
      unreachable: true,
    });
    await expect(api.startTrip("not-an-id", "r")).resolves.toMatchObject({ outcome: "failed" });
  });

  it("reads the current trip, or none, or unknown", async () => {
    const { api } = setup(
      { status: 200, body: { trip: trip() } },
      { status: 200, body: { trip: null } },
      { status: 200, body: { trip: trip({ evidence_protocol_version: 1 }) } },
      refusal(404, "DRIVER_PROFILE_NOT_FOUND"),
      refusal(503, "X"),
    );
    await expect(api.getCurrentTrip()).resolves.toMatchObject({ outcome: "started", trip: { id: TRIP } });
    await expect(api.getCurrentTrip()).resolves.toEqual({ outcome: "failed", trip: undefined });
    await expect(api.getCurrentTrip()).resolves.toEqual({ outcome: "unknown", trip: undefined });
    await expect(api.getCurrentTrip()).resolves.toEqual({ outcome: "failed" });
    await expect(api.getCurrentTrip()).resolves.toMatchObject({ outcome: "unknown" });
  });

  it("reads a trip's status and seal reason, or nothing when it can't", async () => {
    const { api } = setup(
      { status: 200, body: trip({ status: "sealed", seal_reason: "auto_ended" }) },
      { status: 200, body: trip({ id: ASSIGNMENT }) },
      refusal(404, "TRIP_NOT_FOUND"),
    );
    await expect(api.getTripEvidenceAuthority(TRIP)).resolves.toEqual({
      protocolVersion: 2,
      status: "sealed",
      sealReason: "auto_ended",
      manifestRoot: null,
    });
    await expect(api.getTripEvidenceAuthority(TRIP)).resolves.toBeUndefined();
    await expect(api.getTripEvidenceAuthority(TRIP)).resolves.toBeUndefined();
    await expect(api.getTripEvidenceAuthority("nope")).resolves.toBeUndefined();
  });

  it("reads the committed manifest root, and tells a removed trip from an unread one", async () => {
    const { api } = setup(
      {
        status: 200,
        body: trip({ status: "ended", evidence_manifest_root_sha256: "ab".repeat(32) }),
      },
      refusal(404, "TRIP_NOT_FOUND"),
      // A 404 that is not the API's own answer (a wrong route, a proxy page) proves nothing.
      refusal(404, "NOT_FOUND"),
      { status: 404, body: "<html>Not found</html>" },
      refusal(503, "X"),
    );
    await expect(api.lookupTrip(TRIP)).resolves.toEqual({
      protocolVersion: 2,
      status: "ended",
      sealReason: null,
      manifestRoot: "ab".repeat(32),
    });
    await expect(api.lookupTrip(TRIP)).resolves.toBe("gone");
    await expect(api.lookupTrip(TRIP)).resolves.toBeUndefined();
    await expect(api.lookupTrip(TRIP)).resolves.toBeUndefined();
    await expect(api.lookupTrip(TRIP)).resolves.toBeUndefined();
    await expect(api.lookupTrip("nope")).resolves.toBeUndefined();
  });
});

describe("uploads", () => {
  it("accepts a full acknowledgement, a partial one and a duplicate", async () => {
    const partial = ack({ accepted_count: 2, rejected_count: 1 });
    const { api, calls } = setup(
      { status: 200, body: ack() },
      { status: 200, body: partial },
      { status: 200, body: ack({ duplicate: true, sample_results: [] }) },
    );
    const full = await api.sendPingBatch(batch);
    expect(full).toMatchObject({ acknowledged: true, acceptedCount: 3, duplicate: false });
    expect(full.receipt).toMatchObject({ tripId: TRIP, idempotency_key: batch.idempotencyKey, batch_sequence: 0, acceptedCount: 3, rejectedCount: 0 });
    expect(JSON.parse(calls[0]!.body)).toEqual({ idempotency_key: batch.idempotencyKey, batch_sequence: 0, pings });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ acknowledged: true, acceptedCount: 2 });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ acknowledged: true, duplicate: true });
  });

  it("acknowledges a receipt with nothing accepted (D196)", async () => {
    const refused = pings.map((ping, index) => ({
      index,
      sequence_number: ping.sequence_number,
      status: "rejected",
      rejection_code: "INVALID_ASSIGNMENT_AUTHORITY",
    }));
    const { api } = setup({
      status: 200,
      body: ack({ accepted_count: 0, rejected_count: 3, sample_results: refused }),
    });
    const reply = await api.sendPingBatch(batch);
    expect(reply).toMatchObject({ acknowledged: true, acceptedCount: 0, duplicate: false });
    if (!reply.acknowledged) throw new Error("expected an acknowledgement");
    expect(reply.receipt).toMatchObject({ acceptedCount: 0, rejectedCount: 3 });
  });

  it.each([
    ["another trip", ack({ trip_id: ASSIGNMENT })],
    ["accepted + rejected not equal to submitted", ack({ accepted_count: 2 })],
    ["a different submitted count", ack({ submitted_count: 2, accepted_count: 2 })],
    ["sample results that are not full length", ack({ sample_results: [] })],
    ["a missing signature", ack({ receipt_signature: "" })],
    ["a malformed hash", ack({ payload_hash: "xyz" })],
    ["an unknown rejection code", ack({ sample_results: [{ index: 0, sequence_number: 0, status: "rejected", rejection_code: "MADE_UP" }] })],
    ["an empty body", null],
  ])("does not treat %s as an acknowledgement", async (_name, body) => {
    const { api } = setup({ status: 200, body });
    await expect(api.sendPingBatch(batch)).resolves.toEqual({
      acknowledged: false,
      retryable: true,
      error: "Cardvert couldn't confirm your location updates.",
    });
  });

  it("sorts refusals: terminal, later, deferred, renumber, trip ended", async () => {
    const { api } = setup(
      refusal(400, "INVALID_SPEED"),
      refusal(409, "IDEMPOTENCY_KEY_CONFLICT"),
      refusal(422, "VALIDATION"),
      refusal(401, "SESSION_REVOKED"),
      refusal(500, "X"),
      refusal(400, "CAMPAIGN_ASSIGNMENT_NOT_ACTIVE"),
      refusal(409, "TRIP_EVIDENCE_BATCH_SEQUENCE_TAKEN"),
      refusal(409, "TRIP_ALREADY_ENDED"),
      "network",
    );
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: false, terminalStatus: 400, terminalCode: "INVALID_SPEED", deferred: false });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: false, terminalStatus: 409 });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: false, terminalStatus: 422 });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: true, terminalStatus: undefined });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: true });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: true, deferred: true, terminalStatus: undefined });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: true, sequenceTaken: true });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: true, tripEnded: true });
    await expect(api.sendPingBatch(batch)).resolves.toMatchObject({ retryable: true, unreachable: true, acknowledged: false });
  });

  it("refuses a batch the server could never accept before sending it", async () => {
    const { api, calls } = setup();
    for (const bad of [
      { ...batch, pings: [] },
      { ...batch, tripId: "nope" },
      { ...batch, pings: [{ ...pings[0]!, lat: 91 }] },
      { ...batch, pings: [{ ...pings[0]!, speed_mps: -1 }] },
      { ...batch, pings: [{ ...pings[0]!, heading_degrees: 360 }] },
    ])
      await expect(api.sendPingBatch(bad)).resolves.toMatchObject({ retryable: false, acknowledged: false });
    expect(calls).toHaveLength(0);
  });

  it("reads the server's receipts only when every one of them adds up", async () => {
    const receipt = { ...ack({ duplicate: true }), idempotency_key: "k" };
    const { api } = setup(
      { status: 200, body: { trip_id: TRIP, status: "active", batches: [receipt] } },
      { status: 200, body: { trip_id: ASSIGNMENT, status: "active", batches: [receipt] } },
      { status: 200, body: { trip_id: TRIP, batches: [{ ...receipt, trip_id: ASSIGNMENT }] } },
      { status: 200, body: { trip_id: TRIP, batches: [{ ...receipt, accepted_count: 1 }] } },
      { status: 200, body: { trip_id: TRIP, batches: [{ ...receipt, accepted_count: 2, rejected_count: 1, sample_results: [] }] } },
      { status: 200, body: { trip_id: TRIP, batches: [{ ...receipt, idempotency_key: "" }] } },
      refusal(500, "X"),
    );
    await expect(api.getTripEvidence(TRIP)).resolves.toMatchObject([{ idempotency_key: "k", tripId: TRIP }]);
    for (let index = 0; index < 6; index += 1) await expect(api.getTripEvidence(TRIP)).resolves.toBeUndefined();
    await expect(api.getTripEvidence("nope")).resolves.toBeUndefined();
  });
});

describe("End and reconcile", () => {
  it("sorts End outcomes and never sends a malformed manifest", async () => {
    const manifest = await buildEvidenceManifest(TRIP, [], true);
    const { api, calls } = setup(
      { status: 200, body: trip({ status: "sealed" }) },
      { status: 200, body: trip({ status: "ended" }) },
      { status: 200, body: trip({ status: "active" }) },
      { status: 200, body: trip({ id: ASSIGNMENT, status: "ended" }) },
      refusal(409, "TRIP_EVIDENCE_MANIFEST_INVALID"),
      refusal(409, "TRIP_EVIDENCE_MANIFEST_REQUIRED"),
      refusal(400, "TRIP_ALREADY_ENDED"),
      refusal(409, "SOMETHING_ELSE"),
      "network",
    );
    await expect(api.endTrip(TRIP, manifest)).resolves.toEqual({ outcome: "ended", status: "sealed" });
    expect(JSON.parse(calls[0]!.body)).toEqual({ end_reason: "driver_ended", evidence_manifest: manifest });
    await expect(api.endTrip(TRIP, manifest)).resolves.toEqual({ outcome: "ended", status: "ended" });
    await expect(api.endTrip(TRIP, manifest)).resolves.toEqual({ outcome: "unknown", error: "Cardvert could not confirm whether the trip ended." });
    await expect(api.endTrip(TRIP, manifest)).resolves.toMatchObject({ outcome: "unknown" });
    await expect(api.endTrip(TRIP, manifest)).resolves.toMatchObject({ outcome: "evidence_mismatch" });
    await expect(api.endTrip(TRIP, manifest)).resolves.toMatchObject({ outcome: "evidence_mismatch" });
    await expect(api.endTrip(TRIP, manifest)).resolves.toMatchObject({ outcome: "failed" });
    await expect(api.endTrip(TRIP, manifest)).resolves.toMatchObject({ outcome: "unknown" });
    await expect(api.endTrip(TRIP, manifest)).resolves.toMatchObject({ outcome: "unknown", unreachable: true });
    const before = calls.length;
    await expect(api.endTrip("nope", manifest)).resolves.toEqual({ outcome: "failed", error: "Invalid trip" });
    await expect(api.endTrip(TRIP, { ...manifest, root_sha256: "short" })).resolves.toMatchObject({ outcome: "failed" });
    expect(calls).toHaveLength(before);
  });

  it("sorts reconcile outcomes: sealed, finally incomplete, still open, refused", async () => {
    const { api } = setup(
      { status: 200, body: { status: "sealed" } },
      { status: 200, body: { status: "ended", adjudication_outcome: "incomplete_grace_expired", receipt_signature: "sig" } },
      { status: 200, body: { status: "ended", adjudication_outcome: "incomplete_grace_expired", receipt_signature: "" } },
      { status: 200, body: { status: "ended" } },
      refusal(409, "TRIP_EVIDENCE_INCOMPLETE"),
      refusal(409, "TRIP_EVIDENCE_RECONCILE_NOT_READY"),
      refusal(404, "TRIP_NOT_FOUND"),
      refusal(500, "X"),
    );
    await expect(api.reconcileTripEvidence(TRIP)).resolves.toEqual({ outcome: "ended", status: "sealed" });
    await expect(api.reconcileTripEvidence(TRIP)).resolves.toEqual({ outcome: "ended", status: "ended", adjudication: "incomplete_grace_expired" });
    await expect(api.reconcileTripEvidence(TRIP)).resolves.toMatchObject({ outcome: "unknown" });
    await expect(api.reconcileTripEvidence(TRIP)).resolves.toMatchObject({ outcome: "unknown" });
    await expect(api.reconcileTripEvidence(TRIP)).resolves.toMatchObject({ outcome: "unknown" });
    await expect(api.reconcileTripEvidence(TRIP)).resolves.toMatchObject({ outcome: "failed" });
    await expect(api.reconcileTripEvidence(TRIP)).resolves.toMatchObject({ outcome: "failed" });
    await expect(api.reconcileTripEvidence(TRIP)).resolves.toMatchObject({ outcome: "unknown" });
    await expect(api.reconcileTripEvidence("nope")).resolves.toEqual({ outcome: "failed", error: "Invalid trip" });
  });

  it("sends none of the three guarded calls once their guard says no, and reports each as not having reached the server", async () => {
    const manifest = await buildEvidenceManifest(TRIP, [], true);
    const { api, calls } = setup();
    const no = () => false;
    await expect(api.sendPingBatch(batch, no)).resolves.toMatchObject({ acknowledged: false, retryable: true, unreachable: true });
    await expect(api.endTrip(TRIP, manifest, no)).resolves.toMatchObject({ outcome: "unknown", unreachable: true });
    await expect(api.reconcileTripEvidence(TRIP, no)).resolves.toMatchObject({ outcome: "unknown", unreachable: true });
    expect(calls).toHaveLength(0);
    // With a yes each goes out as it would with no guard.
    const yes = () => true;
    await api.sendPingBatch(batch, yes);
    await api.endTrip(TRIP, manifest, yes);
    await api.reconcileTripEvidence(TRIP, yes);
    expect(calls.map((call) => call.path.split("/").at(-1))).toEqual(["pings", "end", "reconcile"]);
  });
});
