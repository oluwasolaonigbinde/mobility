/* eslint-disable no-console -- a command-line report, not app logging */
/**
 * Headless trip simulation (REQ-343 AC3). It drives the app's real session, queue,
 * sync engine and evidence modules, with no screens and no phone, against a real
 * Cardvert API:
 *
 *   sign in → current job → Start → batches (one forced retry, one lost reply)
 *   → the driver signs in on a second phone, which only shows that the trip is
 *   running elsewhere and sends nothing → End on the first phone → the second phone
 *   comes back and restarts, still sending nothing → reconcile → sealed
 *
 * and then prints each batch's server `payload_hash` next to the web module's
 * `batchPayloadHash` of the bytes the phones sent, and checks the manifest root.
 *
 * Run it from driver-app/ (see README "Trip simulation"):
 *   SIM_API_BASE_URL=http://127.0.0.1:8000 SIM_EMAIL=… SIM_PASSWORD=… npm run simulate
 */

import { randomBytes, randomUUID } from "node:crypto";
import {
  batchPayloadHash,
  buildEvidenceManifest,
  type EvidencePing,
} from "@web/lib/trips/trip-evidence";
import { ANOTHER_DEVICE } from "../src/engine/copy";
import type { SecretStore } from "../src/engine/crypto";
import type { CaptureControl, TripEngine } from "../src/engine/sync-engine";
import { setLogSink } from "../src/log/logger";
import { DriverRuntime } from "../src/runtime/runtime";
import { SqliteQueueStore } from "../src/storage/sqlite-queue-store";
import { nodeSqlDatabase } from "./node-sqlite";

export interface SimulationOptions {
  /** The API to drive, e.g. http://127.0.0.1:8000 (plain http is fine here). */
  apiBaseUrl: string;
  email: string;
  password: string;
  /** Send the header the edge adds on the app's route, to exercise driver-only rules. */
  nativeHeader?: boolean;
  /** Seconds between simulated fixes (kept short: the server limits future times). */
  fixSpacingSeconds?: number;
  fetch?: typeof globalThis.fetch;
  print?: (line: string) => void;
}

export interface SimulatedBatch {
  sequence: number;
  key: string;
  submitted: number;
  accepted: number;
  serverHash: string;
  webHash: string | null;
  match: boolean;
}

export interface SimulationResult {
  tripId: string;
  status: string;
  sealed: boolean;
  batches: SimulatedBatch[];
  manifestRootServer: string | null;
  manifestRootRebuilt: string;
  manifestVerified: boolean;
  retryWasIdentical: boolean;
  lostReplyWasDuplicate: boolean;
  /** The second phone showed the trip as running elsewhere, recorded nothing and offered no End. */
  secondPhoneHeldBack: boolean;
  /** Updates, Ends and reconciles the second phone sent, before or after a restart: must be 0. */
  secondPhoneSent: number;
  /** Batches the server took in after the trip ended: must be 0. */
  lateBatches: number;
  ok: boolean;
}

/** The app only speaks https; the simulation maps its placeholder origin to the real API. */
const APP_ORIGIN = "https://cardvert.simulation";

class Secrets implements SecretStore {
  private readonly values = new Map<string, string>();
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

const readyCapture: CaptureControl = {
  readiness: async () => ({
    preciseLocation: true,
    approximateOnly: false,
    notifications: true,
    locationServices: true,
  }),
  start: async () => undefined,
  stop: async () => undefined,
};

interface Wire {
  /** Every body sent for a batch key, in order. */
  sent: Map<string, string[]>;
  /** `duplicate` flags of the acknowledgements received for a batch key. */
  duplicates: Map<string, boolean[]>;
  pingCalls: number;
  /** Every update, End and reconcile request made, whether or not it got through. */
  tripWrites: number;
  /** 1-based upload numbers to fail before sending / after the server handled them. */
  dropBefore: Set<number>;
  dropAfter: Set<number>;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Simulation failed: ${message}`);
}

export async function simulateTrip(options: SimulationOptions): Promise<SimulationResult> {
  const print = options.print ?? ((line: string) => console.log(line));
  const realFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const target = options.apiBaseUrl.replace(/\/+$/, "");
  const spacingMs = (options.fixSpacingSeconds ?? 3) * 1000;
  const clock = { ms: Date.now() };
  const now = () => clock.ms;
  // The app's logger stays quiet; this script prints its own report.
  setLogSink(() => undefined);
  const consoleWarn = console.warn;
  console.warn = () => undefined;

  const phone = async (name: string, wire: Wire) => {
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const original = input instanceof Request ? input : new Request(input, init);
      const url = original.url.replace(APP_ORIGIN, target);
      const body = original.method === "GET" || original.method === "HEAD" ? undefined : await original.text();
      const headers = new Headers(original.headers);
      if (options.nativeHeader ?? true) headers.set("X-Cardvert-Native-Client", "1");
      const isUpload = original.method === "POST" && url.endsWith("/pings");
      if (original.method === "POST" && /\/(pings|end|evidence\/reconcile)$/.test(url)) wire.tripWrites += 1;
      let key: string | undefined;
      if (isUpload && body) {
        wire.pingCalls += 1;
        key = (JSON.parse(body) as { idempotency_key: string }).idempotency_key;
        wire.sent.set(key, [...(wire.sent.get(key) ?? []), body]);
        if (wire.dropBefore.has(wire.pingCalls)) {
          print(`  [${name}] upload ${wire.pingCalls}: request dropped before it left (forced retry)`);
          throw new TypeError("simulated: request never sent");
        }
      }
      const response = await realFetch(url, { method: original.method, headers, body });
      if (isUpload && key) {
        if (response.ok) {
          const ack = (await response.clone().json()) as { duplicate?: boolean };
          wire.duplicates.set(key, [...(wire.duplicates.get(key) ?? []), ack.duplicate === true]);
        }
        if (wire.dropAfter.has(wire.pingCalls)) {
          print(`  [${name}] upload ${wire.pingCalls}: reply dropped after the server stored it (lost reply)`);
          throw new TypeError("simulated: reply lost");
        }
      }
      return response;
    };
    const store = await SqliteQueueStore.open(nodeSqlDatabase());
    const secrets = new Secrets();
    /** A fresh app process on the same phone: same storage, same saved sign-in. */
    const boot = () =>
      new DriverRuntime({
        apiBaseUrl: APP_ORIGIN,
        websiteBaseUrl: APP_ORIGIN,
        secrets,
        openStore: async () => store,
        random: {
          randomUUID: () => randomUUID(),
          randomBytes: (length) => new Uint8Array(randomBytes(length)),
        },
        capture: readyCapture,
        fetch,
        now,
      });
    const device = {
      name,
      runtime: boot(),
      engine: (): TripEngine => {
        const current = device.runtime.getEngine();
        check(current, `${name} has no trip engine`);
        return current;
      },
      restart: () => {
        device.runtime = boot();
      },
    };
    return device;
  };

  let step = 0;
  /** Records fixes along a straight road, one every few seconds of simulated time. */
  const drive = async (target: { runtime: DriverRuntime }, count: number) => {
    for (let index = 0; index < count; index += 1) {
      clock.ms += spacingMs;
      step += 1;
      await target.runtime.onLocations([
        {
          timestamp: clock.ms,
          coords: {
            latitude: 6.45 + step * 0.0002,
            longitude: 3.39 + step * 0.0002,
            accuracy: 6.5,
            speed: 9.75,
            heading: 45.5,
          },
        },
      ]);
    }
  };

  try {
    const wireA: Wire = { sent: new Map(), duplicates: new Map(), pingCalls: 0, tripWrites: 0, dropBefore: new Set([2]), dropAfter: new Set([4]) };
    const wireB: Wire = { sent: new Map(), duplicates: new Map(), pingCalls: 0, tripWrites: 0, dropBefore: new Set(), dropAfter: new Set() };
    const a = await phone("phone A", wireA);
    const b = await phone("phone B", wireB);

    print("1. Sign in");
    const signIn = await a.runtime.login(options.email, options.password);
    check(signIn.status === "signed_in", `sign-in returned "${signIn.status}"${"error" in signIn ? `: ${signIn.error}` : ""}`);

    print("2. Current job");
    const { data: job } = await a.runtime.session.api.GET("/api/v1/driver/current-job");
    check(job?.assignment, "the driver has no active job (accept a job and approve its installation photos first)");
    print(`   job ${job.assignment.id}, photos: ${job.photo_status}`);
    check(!a.engine().getState().trip, "the driver already has an open trip; end it before simulating");

    print("3. Start");
    await a.engine().start(job.assignment.id);
    const started = a.engine().getState();
    check(started.trip && started.capture === "running", `Start did not begin a trip: ${started.error ?? "no reason given"}`);
    const tripId = started.trip.id;
    print(`   trip ${tripId}`);

    print("4. Batches, with a forced retry and a lost reply");
    await drive(a, 30);
    await a.engine().flush(tripId);
    const afterBatches = a.engine().getState();
    check(afterBatches.bufferedCount === 0, `phone A still holds ${afterBatches.bufferedCount} unsent points: ${afterBatches.error ?? ""}`);
    const retried = [...wireA.sent.values()].filter((bodies) => bodies.length > 1);
    const retryWasIdentical = retried.length >= 2 && retried.every((bodies) => bodies.every((body) => body === bodies[0]));
    const lostReplyWasDuplicate = [...wireA.duplicates.values()].some((flags) => flags.length > 1 && flags.at(-1) === true);
    print(`   ${wireA.sent.size} batches sent in ${wireA.pingCalls} uploads; retries byte-identical: ${retryWasIdentical}; lost reply answered as duplicate: ${lostReplyWasDuplicate}`);

    print("5. The driver signs in on a second phone");
    const secondSignIn = await b.runtime.login(options.email, options.password);
    check(secondSignIn.status === "signed_in", `second sign-in returned "${secondSignIn.status}"`);
    /** Opens the app on phone B and lets its upload and recovery clock run. */
    const wakeSecondPhone = async () => {
      await b.runtime.foreground();
      await b.runtime.settled();
      clock.ms += 61_000;
      await b.runtime.tick();
      await b.runtime.settled();
    };
    // Fixes arrive there, the app is opened, and Resume and End are tried.
    await drive(b, 5);
    await wakeSecondPhone();
    await b.engine().resume();
    await b.engine().requestEnd();
    const second = b.engine().getState();
    const secondPhoneHeldBack =
      second.trip?.id === tripId &&
      second.startedElsewhere &&
      second.capture !== "running" &&
      second.bufferedCount === 0 &&
      !second.endConfirmation;
    print(`   phone B: "${second.startedElsewhere ? ANOTHER_DEVICE : (second.error ?? "")}" (records nothing, no End: ${secondPhoneHeldBack})`);
    check(secondPhoneHeldBack, "phone B did not show the trip as running elsewhere, or recorded it, or offered End");
    check(wireB.tripWrites === 0, "phone B sent a trip request for a trip it did not start");
    // The phone that started the trip carries on, untouched.
    await drive(a, 5);
    check(!a.engine().getState().captureStop, `phone A stopped recording: ${a.engine().getState().error ?? ""}`);

    print("6. End on the first phone");
    await a.engine().flush(tripId);
    await a.engine().requestEnd();
    const confirmation = a.engine().getState().endConfirmation;
    check(confirmation, `End was not offered: ${a.engine().getState().error ?? ""}`);
    print(`   "${confirmation.message}"`);
    await a.engine().confirmEnd();
    for (let attempt = 0; attempt < 5 && a.engine().getState().trip; attempt += 1) {
      clock.ms += 61_000;
      await a.runtime.tick();
      await a.runtime.settled();
    }
    check(!a.engine().getState().trip, `the trip did not reach a final outcome: ${a.engine().getState().error ?? ""}`);

    print("7. The second phone comes back, then restarts");
    await wakeSecondPhone();
    const sentBeforeRestart = wireB.tripWrites;
    b.restart();
    await wakeSecondPhone();
    const secondPhoneSent = wireB.tripWrites;
    print(`   phone B sent ${sentBeforeRestart} trip requests, ${secondPhoneSent} including after a restart`);
    check(secondPhoneSent === 0, `phone B sent ${secondPhoneSent} trip requests for a trip it did not start`);
    check(!b.engine().getState().trip, `phone B still shows the ended trip: ${b.engine().getState().error ?? ""}`);

    print("8. Reconcile: what the server holds");
    const api = a.runtime.session.api;
    const { data: trip } = await api.GET("/api/v1/driver/trips/{trip_id}", { params: { path: { trip_id: tripId } } });
    const { data: evidence } = await api.GET("/api/v1/driver/trips/{trip_id}/evidence", { params: { path: { trip_id: tripId } } });
    check(trip && evidence, "the trip could not be read back");
    const sentByKey = wireA.sent;
    const batches: SimulatedBatch[] = [];
    for (const batch of evidence.batches) {
      const body = sentByKey.get(batch.idempotency_key)?.[0];
      const webHash = body ? await batchPayloadHash((JSON.parse(body) as { pings: EvidencePing[] }).pings) : null;
      batches.push({
        sequence: batch.batch_sequence ?? -1,
        key: batch.idempotency_key,
        submitted: batch.submitted_count,
        accepted: batch.accepted_count,
        serverHash: batch.payload_hash,
        webHash,
        match: webHash === batch.payload_hash,
      });
    }
    print("   seq  points  accepted  server payload_hash                                               web batchPayloadHash                                              match");
    for (const batch of batches)
      print(`   ${String(batch.sequence).padStart(3)}  ${String(batch.submitted).padStart(6)}  ${String(batch.accepted).padStart(8)}  ${batch.serverHash}  ${batch.webHash ?? "(not sent by this run)".padEnd(64)}  ${batch.match ? "yes" : "NO"}`);
    const rebuilt = await buildEvidenceManifest(
      tripId,
      evidence.batches.map((batch) => ({
        batch_sequence: batch.batch_sequence ?? -1,
        idempotency_key: batch.idempotency_key,
        payload_hash_version: 2 as const,
        payload_hash: batch.payload_hash,
        submitted_count: batch.submitted_count,
      })),
      true,
    );
    const manifestRootServer = trip.evidence_manifest_root_sha256 ?? null;
    const manifestVerified = manifestRootServer === rebuilt.root_sha256 && trip.evidence_manifest_verified_at != null;
    print(`   status: ${trip.status}; manifest root ${manifestRootServer}; rebuilt ${rebuilt.root_sha256}; verified: ${manifestVerified}`);
    const lateBatches = evidence.batches.filter((batch) => batch.evidence_scope !== "manifest").length;
    print(`   batches taken in after the trip ended: ${lateBatches}`);

    const result: SimulationResult = {
      tripId,
      status: trip.status,
      sealed: trip.status === "sealed",
      batches,
      manifestRootServer,
      manifestRootRebuilt: rebuilt.root_sha256,
      manifestVerified,
      retryWasIdentical,
      lostReplyWasDuplicate,
      secondPhoneHeldBack,
      secondPhoneSent,
      lateBatches,
      ok: false,
    };
    result.ok =
      result.sealed &&
      manifestVerified &&
      batches.length > 0 &&
      batches.every((batch) => batch.match) &&
      batches.every((batch, index) => batch.sequence === index) &&
      retryWasIdentical &&
      lostReplyWasDuplicate &&
      secondPhoneHeldBack &&
      secondPhoneSent === 0 &&
      lateBatches === 0;
    print(result.ok ? "RESULT: PASS" : "RESULT: FAIL");
    return result;
  } finally {
    setLogSink(null);
    console.warn = consoleWarn;
  }
}
