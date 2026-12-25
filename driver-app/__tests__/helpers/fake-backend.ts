import { randomBytes, randomUUID } from "node:crypto";
import {
  batchPayloadHash,
  buildEvidenceManifest,
  type EvidenceManifest,
  type EvidencePing,
} from "@web/lib/trips/trip-evidence";
import type { RandomSource, SecretStore } from "../../src/engine/crypto";

/**
 * A stand-in for the Cardvert API, written from the backend's own rules
 * (app/services/trips.py, app/services/auth.py, app/api/v1/dependencies.py) so the
 * real session and engine can be driven through the real API client. It recomputes
 * every batch hash from the bytes on the wire with the web evidence module.
 */

export const BASE_URL = "https://cardvert.test";
export const SITE_URL = "https://cardvert.test";

export const nodeRandom: RandomSource = {
  randomUUID: () => randomUUID(),
  randomBytes: (length) => new Uint8Array(randomBytes(length)),
};

export class MemorySecrets implements SecretStore {
  readonly values = new Map<string, string>();
  async getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  async setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  async deleteItem(key: string) {
    this.values.delete(key);
  }
}

export class Clock {
  constructor(public ms = Date.UTC(2026, 10, 27, 8, 0, 0)) {}
  now = () => this.ms;
  advance(ms: number) {
    this.ms += ms;
  }
}

interface FakeUser {
  id: string;
  email: string;
  password: string;
  role: "driver" | "admin" | "advertiser";
  status: "active" | "suspended";
  mustChangePassword: boolean;
  sessionVersion: number;
}

interface FakeBatch {
  id: string;
  key: string;
  sequence: number;
  hash: string;
  submitted: number;
  accepted: number;
  rejected: number;
  scope: "manifest" | "late" | "late_dropped";
  outcome: "accepted" | "dropped";
  results: unknown[];
  body: string;
}

export interface FakeTrip {
  id: string;
  driverId: string;
  status: "active" | "ended" | "sealed";
  startedAtMs: number;
  endedAtMs: number | null;
  metadata: Record<string, unknown>;
  sealReason: string | null;
  batches: FakeBatch[];
  manifest: EvidenceManifest | null;
  adjudicated: boolean;
  graceExpired: boolean;
  payCalculated: boolean;
  /**
   * When the job was cancelled or left, else null. Uploads to the active trip are then
   * refused, and points recorded at or after it are not accepted.
   */
  jobStoppedAtMs: number | null;
}

export interface Call {
  method: string;
  path: string;
  body: string;
  token: string | null;
}

type Fault =
  /** The request never reaches the server. */
  | "network"
  /** The server handles the request but its reply is lost. */
  | "lost_reply"
  | { status: number; code: string }
  /** The server answers 200 with this body instead of its own. */
  | { body: unknown };

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const TOKEN_MINUTES = 60;
const CAP_MINUTES = 720;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function failure(status: number, code: string, details?: Record<string, unknown>): Response {
  return json(status, { error: { code, message: `server text for ${code}`, details } });
}

export class FakeBackend {
  readonly users = new Map<string, FakeUser>();
  readonly trips = new Map<string, FakeTrip>();
  readonly calls: Call[] = [];
  readonly resetTokens = new Map<string, { userId: string; used: boolean; expired: boolean }>();
  /** When false, every request fails as if the phone had no connection. */
  online = true;
  /** While set, requests to matching paths never reach the server; the rest still do. */
  unreachable: RegExp | null = null;
  private readonly faults: { match: (call: Call) => boolean; fault: Fault }[] = [];

  constructor(readonly clock: Clock) {}

  // --- set-up -----------------------------------------------------------------------

  addUser(overrides: Partial<FakeUser> = {}): FakeUser {
    const user: FakeUser = {
      id: randomUUID(),
      email: `driver${this.users.size + 1}@example.com`,
      password: "correct horse battery",
      role: "driver",
      status: "active",
      mustChangePassword: false,
      sessionVersion: 1,
      ...overrides,
    };
    this.users.set(user.id, user);
    return user;
  }

  /** Fails the next request that matches, once. */
  failNext(match: string | RegExp | ((call: Call) => boolean), fault: Fault): void {
    const test =
      typeof match === "function"
        ? match
        : (call: Call) =>
            typeof match === "string" ? call.path.includes(match) : match.test(call.path);
    this.faults.push({ match: test, fault });
  }

  issueToken(user: FakeUser, authTimeMs = this.clock.now()): { token: string; expiresIn: number } {
    const nowS = Math.floor(this.clock.now() / 1000);
    const authS = Math.floor(authTimeMs / 1000);
    const exp = Math.min(nowS + TOKEN_MINUTES * 60, authS + CAP_MINUTES * 60);
    const token = `${b64({ alg: "HS256" })}.${b64({
      sub: user.id,
      iat: nowS,
      auth_time: authS,
      sv: user.sessionVersion,
      exp,
    })}.${randomUUID()}`;
    return { token, expiresIn: exp - nowS };
  }

  /** Starts a trip directly on the server, as another device would. */
  startTripElsewhere(driverId: string, metadata: Record<string, unknown> = {}): FakeTrip {
    const trip: FakeTrip = {
      id: randomUUID(),
      driverId,
      status: "active",
      startedAtMs: this.clock.now(),
      endedAtMs: null,
      metadata,
      sealReason: null,
      batches: [],
      manifest: null,
      adjudicated: false,
      graceExpired: false,
      payCalculated: false,
      jobStoppedAtMs: null,
    };
    this.trips.set(trip.id, trip);
    return trip;
  }

  /** Another device uploads a batch with its own key at the given number. */
  async uploadElsewhere(trip: FakeTrip, sequence: number, pings: EvidencePing[]): Promise<FakeBatch> {
    const batch: FakeBatch = {
      id: randomUUID(),
      key: randomUUID(),
      sequence,
      hash: await batchPayloadHash(pings),
      submitted: pings.length,
      accepted: pings.length,
      rejected: 0,
      scope: "manifest",
      outcome: "accepted",
      results: pings.map((ping, index) => ({
        index,
        sequence_number: ping.sequence_number,
        status: "accepted",
        rejection_code: null,
      })),
      body: "",
    };
    trip.batches.push(batch);
    return batch;
  }

  /** Another device ends the trip, declaring every batch the server holds, so it seals. */
  async endElsewhere(trip: FakeTrip): Promise<void> {
    trip.manifest = await this.serverManifest(trip);
    trip.status = "sealed";
    trip.endedAtMs = this.clock.now();
    trip.sealReason = "client_complete";
  }

  /** The server's own End after 2 hours with no location (REQ-264). */
  async autoEnd(trip: FakeTrip): Promise<void> {
    trip.manifest = await this.serverManifest(trip);
    trip.status = "sealed";
    trip.endedAtMs = this.clock.now();
    trip.sealReason = "auto_ended";
  }

  activeTrip(driverId: string): FakeTrip | undefined {
    return [...this.trips.values()].find(
      (trip) => trip.driverId === driverId && trip.status === "active",
    );
  }

  callsTo(fragment: string): Call[] {
    return this.calls.filter((call) => call.path.includes(fragment));
  }

  private serverManifest(trip: FakeTrip): Promise<EvidenceManifest> {
    return buildEvidenceManifest(
      trip.id,
      trip.batches
        .filter((batch) => batch.scope === "manifest")
        .map((batch) => ({
          batch_sequence: batch.sequence,
          idempotency_key: batch.key,
          payload_hash_version: 2 as const,
          payload_hash: batch.hash,
          submitted_count: batch.submitted,
        })),
      true,
    );
  }

  // --- the fetch the app is given ---------------------------------------------------

  fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const header = request.headers.get("authorization");
    const call: Call = {
      method: request.method,
      path: url.pathname,
      body: await request.text(),
      token: header?.startsWith("Bearer ") ? header.slice(7) : null,
    };
    this.calls.push(call);
    if (!this.online || this.unreachable?.test(call.path)) throw new TypeError("Network request failed");
    const index = this.faults.findIndex((entry) => entry.match(call));
    const fault = index >= 0 ? this.faults.splice(index, 1)[0]?.fault : undefined;
    if (fault === "network") throw new TypeError("Network request failed");
    if (fault && typeof fault === "object")
      return "body" in fault ? json(200, fault.body) : failure(fault.status, fault.code);
    const response = await this.route(call);
    if (fault === "lost_reply") throw new TypeError("Network request failed");
    return response;
  };

  private authenticate(call: Call): FakeUser | Response {
    if (!call.token) return failure(401, "AUTHENTICATION_REQUIRED");
    let claims: { sub: string; sv: number; exp: number; auth_time: number };
    try {
      claims = JSON.parse(Buffer.from(call.token.split(".")[1] ?? "", "base64url").toString());
    } catch {
      return failure(401, "INVALID_TOKEN");
    }
    const nowS = this.clock.now() / 1000;
    const user = this.users.get(claims.sub);
    if (!user || nowS >= claims.exp) return failure(401, "INVALID_TOKEN");
    if (user.status !== "active") return failure(403, "USER_NOT_ACTIVE");
    if (claims.sv !== user.sessionVersion) return failure(401, "SESSION_REVOKED");
    if (nowS >= claims.auth_time + CAP_MINUTES * 60) return failure(401, "SESSION_EXPIRED");
    // The app's edge route marks every request as coming from the driver app (D177).
    if (user.role !== "driver") return failure(403, "DRIVER_APP_ONLY");
    const open = ["/api/v1/me", "/api/v1/auth/change-password", "/api/v1/auth/logout", "/api/v1/auth/refresh"];
    if (user.mustChangePassword && !open.includes(call.path))
      return failure(403, "PASSWORD_CHANGE_REQUIRED");
    return user;
  }

  private loginBody(user: FakeUser, authTimeMs?: number) {
    const { token, expiresIn } = this.issueToken(user, authTimeMs);
    return {
      access_token: token,
      expires_in: expiresIn,
      token_type: "bearer",
      user: {
        id: user.id,
        email: user.email,
        full_name: "Test Driver",
        role: user.role,
        status: user.status,
        must_change_password: user.mustChangePassword,
      },
    };
  }

  private tripBody(trip: FakeTrip) {
    return {
      id: trip.id,
      status: trip.status,
      started_at: new Date(trip.startedAtMs).toISOString(),
      ended_at: trip.endedAtMs === null ? null : new Date(trip.endedAtMs).toISOString(),
      evidence_protocol_version: 2,
      seal_reason: trip.sealReason,
      evidence_manifest_root_sha256: trip.manifest?.root_sha256 ?? null,
      metadata: trip.metadata,
    };
  }

  private receipt(batch: FakeBatch, trip: FakeTrip, duplicate: boolean) {
    return {
      batch_id: batch.id,
      trip_id: trip.id,
      accepted_count: batch.accepted,
      submitted_count: batch.submitted,
      rejected_count: batch.rejected,
      batch_sequence: batch.sequence,
      payload_hash_version: 2,
      payload_hash: batch.hash,
      outcome: batch.outcome,
      receipt_format_version: 2,
      receipt_key_version: 1,
      receipt_signature: `sig-${batch.id}`,
      duplicate,
      evidence_scope: batch.scope,
      sample_results: batch.results,
    };
  }

  private complete(trip: FakeTrip): boolean {
    const manifest = trip.manifest;
    if (!manifest) return false;
    const held = trip.batches.filter((batch) => batch.scope === "manifest");
    return (
      manifest.entries.every((entry) => {
        const batch = held.find((candidate) => candidate.key === entry.idempotency_key);
        return (
          batch !== undefined &&
          batch.sequence === entry.batch_sequence &&
          batch.hash === entry.payload_hash &&
          batch.submitted === entry.submitted_count
        );
      }) && held.every((batch) => manifest.entries.some((entry) => entry.idempotency_key === batch.key))
    );
  }

  private async route(call: Call): Promise<Response> {
    const { method, path } = call;
    const body = call.body ? (JSON.parse(call.body) as Record<string, unknown>) : {};

    if (method === "POST" && path === "/api/v1/auth/login") {
      const user = [...this.users.values()].find((candidate) => candidate.email === body.email);
      if (!user || user.password !== body.password) return failure(401, "INVALID_CREDENTIALS");
      if (user.status !== "active") return failure(403, "USER_NOT_ACTIVE");
      if (user.role !== "driver") return failure(403, "DRIVER_APP_ONLY");
      return json(200, this.loginBody(user));
    }
    if (method === "POST" && path === "/api/v1/auth/password-reset/request")
      return json(202, { message: "sent" });
    if (method === "POST" && path === "/api/v1/auth/password-reset/complete") {
      const entry = this.resetTokens.get(String(body.token));
      if (!entry || entry.used || entry.expired) return failure(400, "PASSWORD_RESET_INVALID");
      if (String(body.new_password).length < 12) return failure(400, "PASSWORD_TOO_SHORT");
      const user = this.users.get(entry.userId)!;
      entry.used = true;
      user.password = String(body.new_password);
      user.sessionVersion += 1;
      return json(200, { message: "done" });
    }

    const user = this.authenticate(call);
    if (user instanceof Response) return user;

    if (method === "GET" && path === "/api/v1/me")
      return json(200, {
        advertiser_organization: null,
        user: {
          id: user.id,
          email: user.email,
          full_name: "Test Driver",
          phone: null,
          role: user.role,
          status: user.status,
          must_change_password: user.mustChangePassword,
        },
      });
    if (method === "POST" && path === "/api/v1/auth/refresh") {
      const claims = JSON.parse(
        Buffer.from(call.token!.split(".")[1]!, "base64url").toString(),
      ) as { auth_time: number };
      return json(200, this.loginBody(user, claims.auth_time * 1000));
    }
    if (method === "POST" && path === "/api/v1/auth/logout") {
      user.sessionVersion += 1;
      return new Response(null, { status: 204 });
    }
    if (method === "POST" && path === "/api/v1/auth/change-password") {
      if (body.current_password !== user.password)
        return failure(400, "CURRENT_PASSWORD_INCORRECT");
      if (String(body.new_password).length < 12) return failure(400, "PASSWORD_TOO_SHORT");
      user.password = String(body.new_password);
      user.mustChangePassword = false;
      user.sessionVersion += 1;
      return json(200, this.loginBody(user));
    }

    // Profile's history reads (stage 3): a new driver with nothing yet.
    const emptyPage = { items: [], total: 0, limit: 1, offset: 0 };
    if (method === "GET" && path === "/api/v1/driver/vehicles") return json(200, { ...emptyPage, limit: 20 });
    if (method === "GET" && path === "/api/v1/driver/campaign-assignments") return json(200, emptyPage);
    if (method === "GET" && path === "/api/v1/driver/earnings/ledger") return json(200, emptyPage);
    if (method === "GET" && path === "/api/v1/driver/earnings/summary")
      return json(200, { driver_profile_id: user.id, totals_by_currency: [] });
    // Profile's own reads (stage 4): an active driver with nothing to renew and no phone yet.
    if (method === "GET" && path === "/api/v1/driver/profile")
      return json(200, {
        id: user.id,
        user_id: user.id,
        full_name: "Test Driver",
        email: user.email,
        phone: null,
        license_number: null,
        usual_areas: [],
        country_code: "NG",
        onboarding_status: "active",
        work_blocks: [],
        painting: { campaigns: 0, needed: 12, painted: 0, due_milestone: null },
      });
    if (method === "GET" && path === "/api/v1/driver/documents")
      return json(200, { person_payee: { status: "not_submitted" }, vehicles: [] });
    if (method === "GET" && path === "/api/v1/driver/contact")
      return json(200, { phone: null, whatsapp_consent: null, verification_available: false, challenge: null });

    if (method === "POST" && path === "/api/v1/driver/trips/start") {
      if (body.evidence_protocol_version !== 2)
        return failure(409, "TRIP_EVIDENCE_PROTOCOL_UPGRADE_REQUIRED");
      if (this.activeTrip(user.id)) return failure(409, "ACTIVE_TRIP_EXISTS");
      const trip = this.startTripElsewhere(user.id, (body.metadata as Record<string, unknown>) ?? {});
      return json(201, this.tripBody(trip));
    }
    if (method === "GET" && path === "/api/v1/driver/trips/current") {
      const trip = this.activeTrip(user.id);
      return json(200, { trip: trip ? this.tripBody(trip) : null });
    }

    const match = /^\/api\/v1\/driver\/trips\/([0-9a-f-]{36})(\/.*)?$/.exec(path);
    const trip = match ? this.trips.get(match[1]!) : undefined;
    if (!match || !trip || trip.driverId !== user.id) return failure(404, "TRIP_NOT_FOUND");
    const action = match[2] ?? "";

    if (method === "GET" && action === "") return json(200, this.tripBody(trip));
    if (method === "GET" && action === "/evidence")
      return json(200, {
        trip_id: trip.id,
        status: trip.status,
        batches: trip.batches
          .filter((batch) => batch.scope === "manifest")
          .sort((left, right) => left.sequence - right.sequence)
          .map((batch) => ({ ...this.receipt(batch, trip, true), idempotency_key: batch.key })),
      });
    if (method === "POST" && action === "/pings") return this.ingest(trip, body, call.body);
    if (method === "POST" && action === "/end") return this.end(trip, body);
    if (method === "POST" && action === "/evidence/reconcile") return this.reconcile(trip);
    return failure(404, "NOT_FOUND");
  }

  private async ingest(trip: FakeTrip, body: Record<string, unknown>, raw: string): Promise<Response> {
    if (trip.status === "active" && trip.jobStoppedAtMs !== null)
      return failure(400, "CAMPAIGN_ASSIGNMENT_NOT_ACTIVE");
    const pings = body.pings as EvidencePing[];
    const key = String(body.idempotency_key);
    const sequence = body.batch_sequence as number;
    let hash: string;
    try {
      // Recomputed from the bytes on the wire, with the web evidence module.
      hash = await batchPayloadHash(pings);
    } catch {
      return failure(400, "TRIP_EVIDENCE_TIMESTAMP_PRECISION_INVALID");
    }
    const existing = trip.batches.find((batch) => batch.key === key);
    if (existing) {
      if (existing.hash !== hash || existing.sequence !== sequence)
        return failure(409, "IDEMPOTENCY_KEY_CONFLICT");
      return json(200, this.receipt(existing, trip, true));
    }
    if (trip.sealReason === "auto_ended") return failure(409, "TRIP_ALREADY_ENDED");
    if (pings.length > 500) return failure(400, "LOCATION_PING_BATCH_TOO_LARGE");
    if (trip.status === "ended" && !trip.adjudicated) {
      const declared = trip.manifest?.entries.find((entry) => entry.idempotency_key === key);
      if (
        !declared ||
        declared.batch_sequence !== sequence ||
        declared.payload_hash !== hash ||
        declared.submitted_count !== pings.length
      )
        return failure(409, "TRIP_EVIDENCE_BATCH_UNDECLARED");
    }
    const dropped = trip.status !== "active" && trip.payCalculated;
    const closed = trip.status === "sealed" || trip.adjudicated;
    const scope = dropped ? "late_dropped" : closed ? "late" : "manifest";
    if (
      scope === "manifest" &&
      trip.batches.some((batch) => batch.scope === "manifest" && batch.sequence === sequence)
    )
      return failure(409, "TRIP_EVIDENCE_BATCH_SEQUENCE_TAKEN");
    const codes = pings.map((ping) => {
      if (dropped) return "PAY_ALREADY_CALCULATED";
      const at = Date.parse(ping.recorded_at);
      if (at > this.clock.now() + 300_000 || at < trip.startedAtMs - 900_000)
        return "INVALID_RECORDED_AT";
      if (trip.endedAtMs !== null && at > trip.endedAtMs + 300_000) return "INVALID_RECORDED_AT";
      if (trip.jobStoppedAtMs !== null && at >= trip.jobStoppedAtMs) return "INVALID_ASSIGNMENT_AUTHORITY";
      if (ping.accuracy_m !== null && ping.accuracy_m > 10_000) return "INVALID_ACCURACY";
      if (ping.speed_mps !== null && ping.speed_mps > 120) return "INVALID_SPEED";
      return null;
    });
    const accepted = codes.filter((code) => code === null).length;
    const firstRejection = codes.find((code) => code !== null);
    // D196: only a late batch for a closed trip is refused outright when nothing is
    // accepted; a batch that counts towards the End record always gets a receipt.
    if (firstRejection && accepted === 0 && scope === "late") return failure(400, firstRejection);
    const batch: FakeBatch = {
      id: randomUUID(),
      key,
      sequence,
      hash,
      submitted: pings.length,
      accepted,
      rejected: pings.length - accepted,
      scope,
      outcome: dropped ? "dropped" : "accepted",
      results: pings.map((ping, index) => ({
        index,
        sequence_number: ping.sequence_number,
        status: codes[index] === null ? "accepted" : "rejected",
        rejection_code: codes[index],
      })),
      body: raw,
    };
    trip.batches.push(batch);
    return json(200, this.receipt(batch, trip, false));
  }

  private async end(trip: FakeTrip, body: Record<string, unknown>): Promise<Response> {
    if (trip.status !== "active") return failure(400, "TRIP_ALREADY_ENDED");
    const manifest = body.evidence_manifest as EvidenceManifest | undefined;
    const held = trip.batches.filter((batch) => batch.scope === "manifest");
    if (!manifest) return failure(409, "TRIP_EVIDENCE_MANIFEST_REQUIRED");
    let rebuilt: EvidenceManifest;
    try {
      rebuilt = await buildEvidenceManifest(trip.id, manifest.entries, manifest.complete);
    } catch {
      return failure(409, "TRIP_EVIDENCE_MANIFEST_INVALID");
    }
    if (rebuilt.root_sha256 !== manifest.root_sha256 || rebuilt.ping_count !== manifest.ping_count)
      return failure(409, "TRIP_EVIDENCE_MANIFEST_INVALID");
    for (const batch of held) {
      const declared = manifest.entries.find((entry) => entry.idempotency_key === batch.key);
      if (
        !declared ||
        declared.batch_sequence !== batch.sequence ||
        declared.payload_hash !== batch.hash ||
        declared.submitted_count !== batch.submitted
      )
        return failure(409, "TRIP_EVIDENCE_MANIFEST_INVALID");
    }
    trip.manifest = manifest;
    trip.status = "ended";
    trip.endedAtMs = this.clock.now();
    if (manifest.complete && this.complete(trip)) {
      trip.status = "sealed";
      trip.sealReason = "client_complete";
    }
    return json(200, this.tripBody(trip));
  }

  private reconcile(trip: FakeTrip): Response {
    if (!trip.manifest) return failure(409, "TRIP_EVIDENCE_MANIFEST_REQUIRED");
    if (trip.status === "active") return failure(409, "TRIP_EVIDENCE_RECONCILE_NOT_READY");
    const reply = (adjudication: string | null) =>
      json(200, {
        trip_id: trip.id,
        status: trip.status,
        manifest_root_sha256: trip.manifest!.root_sha256,
        manifest_complete: trip.status === "sealed",
        adjudication_outcome: adjudication,
        receipt_format_version: 2,
        receipt_key_version: 1,
        receipt_signature: "sig",
        duplicate: false,
      });
    if (trip.status === "sealed") return reply(null);
    if (trip.adjudicated) return reply("incomplete_grace_expired");
    if (!this.complete(trip)) {
      if (!trip.graceExpired) return failure(409, "TRIP_EVIDENCE_INCOMPLETE");
      trip.adjudicated = true;
      return reply("incomplete_grace_expired");
    }
    trip.status = "sealed";
    trip.sealReason = "late_data_complete";
    return reply(null);
  }
}
