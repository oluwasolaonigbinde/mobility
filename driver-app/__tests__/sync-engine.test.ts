import { batchPayloadHash, type EvidencePing } from "@web/lib/trips/trip-evidence";
import * as copy from "../src/engine/copy";
import * as queueCrypto from "../src/engine/crypto";
import { openPingQueue } from "../src/engine/ping-queue";
import { START_SETTLE_MS } from "../src/engine/sync-engine";
import type { DriverRuntime } from "../src/runtime/runtime";
import {
  ASSIGNMENT_ID,
  boot,
  captureLogs,
  createDevice,
  drive,
  engineOf,
  fixAt,
  settle,
  startedTrip,
  type Device,
} from "./helpers/harness";
import { nodeRandom, type Call, type FakeTrip } from "./helpers/fake-backend";

/**
 * The real session, engine, queue and API client, against the fake API and an
 * in-memory store. Each test names the rule from the contract it proves.
 */

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

const pingCalls = (device: Device) => device.backend.callsTo("/pings");
const bodyOf = (call: { body: string }) =>
  JSON.parse(call.body) as { idempotency_key: string; batch_sequence: number; pings: EvidencePing[] };
const manifestBatches = (trip: FakeTrip) =>
  trip.batches.filter((batch) => batch.scope === "manifest").sort((a, b) => a.sequence - b.sequence);

/** Lets 60 seconds pass and runs the clock-driven work (upload rhythm, recovery). */
async function minuteLater(device: Device, runtime: DriverRuntime): Promise<void> {
  device.clock.advance(61_000);
  await runtime.tick();
  await settle(runtime);
}

async function endTrip(runtime: DriverRuntime): Promise<void> {
  const engine = engineOf(runtime);
  await engine.requestEnd();
  await engine.confirmEnd();
  await settle(runtime);
}

/**
 * Holds the next matching request on its way to the server, as a slow connection
 * does, until `release` is called. `arrived` resolves once the request is waiting.
 */
function holdNext(device: Device, matches: (call: Call) => boolean) {
  const backend = device.backend as unknown as { route(call: Call): Promise<Response> };
  const route = backend.route.bind(backend);
  let release = () => {};
  let held = false;
  const arrived = new Promise<void>((waiting) => {
    jest.spyOn(backend, "route").mockImplementation(async (call) => {
      if (!held && matches(call)) {
        held = true;
        waiting();
        await new Promise<void>((resolve) => (release = resolve));
      }
      return route(call);
    });
  });
  return { arrived, release: () => release() };
}

/**
 * As `holdNext`, except that the server has already handled the request: only its
 * reply waits, as when the answer is slow to come back. Several can wait at once.
 */
function replyHolder(device: Device) {
  const backend = device.backend as unknown as { route(call: Call): Promise<Response> };
  const route = backend.route.bind(backend);
  const holds: { matches(call: Call): boolean; arrived(): void; released: Promise<void> }[] = [];
  jest.spyOn(backend, "route").mockImplementation(async (call) => {
    const response = await route(call);
    const index = holds.findIndex((hold) => hold.matches(call));
    if (index >= 0) {
      const [hold] = holds.splice(index, 1);
      hold!.arrived();
      await hold!.released;
    }
    return response;
  });
  return (matches: (call: Call) => boolean) => {
    let release = () => {};
    let arrived = () => {};
    const waiting = new Promise<void>((resolve) => (arrived = resolve));
    holds.push({ matches, arrived, released: new Promise<void>((resolve) => (release = resolve)) });
    return { arrived: waiting, release };
  };
}

/** Lets work that is already under way run on, for a bounded number of turns. */
async function soon(rounds = 60): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Holds the recorder's switch-off, as a slow phone does, until `done` is called.
 * `begun` resolves once the engine has asked for it.
 */
function holdRecorderOff(device: Device) {
  let done = () => {};
  let begin = () => {};
  const off = new Promise<void>((resolve) => (done = resolve));
  const begun = new Promise<void>((resolve) => (begin = resolve));
  const stop = device.capture.stop.bind(device.capture);
  device.capture.stop = async () => {
    begin();
    await off;
    return stop();
  };
  return { begun, done: () => done() };
}

describe("start", () => {
  it("starts a v2 trip tagged as the Android app and switches recording on", async () => {
    const device = createDevice();
    const { engine, trip } = await startedTrip(device);
    const start = JSON.parse(device.backend.callsTo("/trips/start")[0]!.body);
    expect(start).toMatchObject({
      assignment_id: ASSIGNMENT_ID,
      evidence_protocol_version: 2,
      metadata: { client: "android" },
    });
    expect(typeof start.metadata.start_request_id).toBe("string");
    expect(engine.getState()).toMatchObject({
      trip: { id: trip.id },
      capture: "running",
      serverTripVerified: true,
      startedElsewhere: false,
    });
    expect(device.capture.starts).toBe(1);
  });

  it.each([
    ["precise location is off", { preciseLocation: false }, copy.READINESS.preciseLocation.label],
    [
      "only approximate location is allowed",
      { preciseLocation: false, approximateOnly: true },
      copy.READINESS.preciseLocation.label,
    ],
    ["notifications are off", { notifications: false }, copy.READINESS.notifications.label],
    ["the phone's location is off", { locationServices: false }, copy.READINESS.locationServices.label],
  ])("is refused with a plain reason when %s", async (_name, readiness, label) => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    device.capture.ready = { ...device.capture.ready, ...readiness };
    await engineOf(runtime).start(ASSIGNMENT_ID);
    const state = engineOf(runtime).getState();
    expect(state.error).toBe(copy.START_BLOCKED);
    expect(state.blockers.map((row) => row.label)).toEqual([label]);
    expect(state.trip).toBeNull();
    expect(device.backend.callsTo("/trips/start")).toHaveLength(0);
    expect(device.capture.starts).toBe(0);
  });

  it("is refused while the phone won't say whether a notice is switched off, then starts on the next check", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    // Notifications are allowed, but Android would not list their categories.
    device.capture.ready = { ...device.capture.ready, notificationsUnchecked: true };
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({
      error: copy.START_BLOCKED,
      blockers: [
        { label: copy.READINESS.notifications.label, fix: copy.NOTIFICATIONS_UNCHECKED, ok: false },
      ],
      trip: null,
    });
    expect(device.backend.callsTo("/trips/start")).toHaveLength(0);
    expect(device.capture.starts).toBe(0);
    // Checked again once the phone answers: Start goes ahead.
    device.capture.ready = { ...device.capture.ready, notificationsUnchecked: false };
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({
      trip: { id: device.backend.activeTrip(user.id)!.id },
      capture: "running",
      error: undefined,
      blockers: [],
    });
  });

  it("shows a known refusal in the web's words and does not treat it as uncertain", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    device.backend.failNext("/trips/start", {
      status: 409,
      code: "APPROVED_INSTALLATION_EVIDENCE_REQUIRED",
    });
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({
      error: "Your installation photos need to be approved first. Send them from Jobs.",
      startUncertain: false,
      trip: null,
    });
    // The server's own refusal is final at once: nothing is left pending.
    await expect(runtime.logout()).resolves.toEqual({ status: "signed_out", everywhere: true });
  });

  it("keeps an unanswered Start pending for a minute after it was sent, then lets the driver start again", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const engine = engineOf(runtime);
    // Start gets no reply, and the look-up that follows finds no trip.
    device.backend.failNext("/trips/start", "network");
    await engine.start(ASSIGNMENT_ID);
    expect(engine.getState()).toMatchObject({
      startUncertain: true,
      trip: null,
      error: copy.START_UNCONFIRMED,
    });
    // Inside the minute a tap only asks again: the server could still open that trip.
    device.clock.advance(START_SETTLE_MS - 1);
    await engine.start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
    expect(engine.getState()).toMatchObject({ startUncertain: true, trip: null });
    // After it, "no open trip" is the answer, and the next tap is a fresh Start.
    device.clock.advance(1);
    await engine.start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
    expect(engine.getState()).toMatchObject({ startUncertain: false, trip: null });
    await engine.start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(2);
    expect(engine.getState()).toMatchObject({
      capture: "running",
      trip: { id: device.backend.activeTrip(user.id)!.id },
    });
  });

  it("recognises its own trip when the Start reply was lost, without sending Start twice", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    device.backend.failNext("/trips/start", "lost_reply");
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
    expect(engineOf(runtime).getState()).toMatchObject({
      trip: { id: device.backend.activeTrip(user.id)!.id },
      startedElsewhere: false,
      startUncertain: false,
      capture: "running",
    });
  });

  it("never sends Start again after a restart while the first one is unanswered, and knows the trip it opens as its own", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    // Start gets no reply and the look-up finds no trip: the server may still open it.
    device.backend.failNext("/trips/start", "network");
    await engineOf(runtime).start(ASSIGNMENT_ID);
    const sent = JSON.parse(device.backend.callsTo("/trips/start")[0]!.body) as {
      metadata: { start_request_id: string };
    };
    // The app is killed and reopened: the unanswered Start is still known.
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ startUncertain: true, trip: null });
    // A tap only asks the server. It has no trip yet, and it is too soon to believe that.
    await engineOf(reopened).start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
    expect(engineOf(reopened).getState()).toMatchObject({
      startUncertain: true,
      trip: null,
      error: copy.START_UNCONFIRMED,
    });
    // The server now commits that first Start. The phone still holds its request id,
    // so the next tap finds the trip and records it without asking to take it over.
    const trip = device.backend.startTripElsewhere(user.id, {
      client: "android",
      start_request_id: sent.metadata.start_request_id,
    });
    await engineOf(reopened).start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: trip.id },
      startedElsewhere: false,
      startUncertain: false,
      capture: "running",
    });
    // Settled: once that trip is over, Start is a fresh request again.
    await endTrip(reopened);
    await engineOf(reopened).start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(2);
  });

  it("stays uncertain while the trip status can't be checked, then recovers on the next tap", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    device.backend.failNext("/trips/start", "lost_reply");
    device.backend.failNext("/trips/current", "network");
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({ startUncertain: true, trip: null });
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
    expect(engineOf(runtime).getState()).toMatchObject({
      startUncertain: false,
      capture: "running",
      trip: { id: device.backend.activeTrip(user.id)!.id },
    });
  });
});

describe("queue and upload rules", () => {
  it("uploads every 15 seconds with contiguous batch and point numbers", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 9);
    const batches = pingCalls(device).map(bodyOf);
    expect(batches.map((batch) => batch.batch_sequence)).toEqual([0, 1, 2]);
    expect(batches.map((batch) => batch.pings.length)).toEqual([3, 3, 3]);
    expect(batches.flatMap((batch) => batch.pings.map((ping) => ping.sequence_number))).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(engineOf(runtime).getState()).toMatchObject({ syncedCount: 9, bufferedCount: 0 });
  });

  it("uploads as soon as 20 points are waiting", async () => {
    const device = createDevice();
    const { runtime } = await startedTrip(device);
    for (let index = 0; index < 20; index += 1) {
      device.clock.advance(100);
      await runtime.onLocations([fixAt(device.clock)]);
      if (index < 19) expect(pingCalls(device)).toHaveLength(0);
    }
    expect(pingCalls(device).map(bodyOf)[0]!.pings).toHaveLength(20);
  });

  it("never puts more than 40 points in a batch", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    device.backend.online = false;
    await drive(device, runtime, 100);
    device.backend.online = true;
    await engineOf(runtime).flush(trip.id);
    const sizes = manifestBatches(trip).map((batch) => batch.submitted);
    expect(Math.max(...sizes)).toBe(40);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(100);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual(sizes.map((_, index) => index));
  });

  it("freezes a batch before its first send, so a retry is byte-identical", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    device.backend.failNext("/pings", "network");
    await drive(device, runtime, 3);
    expect(engineOf(runtime).getState().error).toBe("Could not reach the server. Please try again.");
    await drive(device, runtime, 3);
    const [first, retry] = pingCalls(device);
    expect(retry!.body).toBe(first!.body);
    expect(manifestBatches(trip)[0]!.hash).toBe(await batchPayloadHash(bodyOf(first!).pings));
    expect(engineOf(runtime).getState().error).toBeUndefined();
  });

  it("treats a lost reply as a duplicate on resend, with nothing counted twice", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    device.backend.failNext("/pings", "lost_reply");
    await drive(device, runtime, 3);
    expect(trip.batches).toHaveLength(1);
    expect(engineOf(runtime).getState().bufferedCount).toBe(3);
    await engineOf(runtime).flush(trip.id);
    expect(trip.batches).toHaveLength(1);
    expect(pingCalls(device)).toHaveLength(2);
    expect(engineOf(runtime).getState()).toMatchObject({ syncedCount: 3, bufferedCount: 0 });
  });

  it("settles a partially accepted batch and remembers what was rejected", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    await drive(device, runtime, 1, { speed: 500 });
    expect(trip.batches[0]).toMatchObject({ accepted: 2, rejected: 1 });
    expect(engineOf(runtime).getState()).toMatchObject({
      syncedCount: 2,
      bufferedCount: 0,
      rejectedSampleCount: 1,
      rejectionCodes: ["INVALID_SPEED"],
      deadLetterCount: 0,
    });
    await drive(device, runtime, 3);
    expect(pingCalls(device)).toHaveLength(2); // the settled batch was never resent
  });

  it("keeps a batch queued and stops recording when the job is stopped, then seals at End", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    expect(trip.batches[0]).toMatchObject({ accepted: 3, rejected: 0 });
    trip.jobStoppedAtMs = device.clock.now();
    await drive(device, runtime, 3);
    expect(engineOf(runtime).getState()).toMatchObject({
      error: copy.JOB_STOPPED,
      capture: "stopped",
      captureStop: "job_stopped",
      bufferedCount: 3,
      deadLetterCount: 0,
    });
    expect(device.capture.running).toBe(false);
    // Points that still arrive are not recorded: a new point needs an active job.
    await drive(device, runtime, 3);
    expect(engineOf(runtime).getState().bufferedCount).toBe(3);
    // End commits the manifest. The kept batch, recorded after the stop, then gets a
    // receipt with nothing accepted (D196), never a dead letter, and the trip seals.
    await endTrip(runtime);
    expect(trip.status).toBe("sealed");
    expect(manifestBatches(trip).map((batch) => [batch.accepted, batch.rejected])).toEqual([
      [3, 0],
      [0, 3],
    ]);
    expect(engineOf(runtime).getState().trip).toBeNull();
    expect(engineOf(runtime).getState().notices.map((notice) => notice.text)).toEqual([
      "Earlier location updates need checking: 3 not accepted, 0 waiting for review. The job was no longer active.",
    ]);
  });

  it("seals with nothing accepted when every point came after the job stopped", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    trip.jobStoppedAtMs = device.clock.now();
    await drive(device, runtime, 3);
    expect(engineOf(runtime).getState()).toMatchObject({ captureStop: "job_stopped", bufferedCount: 3, deadLetterCount: 0 });
    await endTrip(runtime);
    expect(trip.status).toBe("sealed");
    expect(manifestBatches(trip).map((batch) => [batch.accepted, batch.rejected])).toEqual([[0, 3]]);
    expect(engineOf(runtime).getState().trip).toBeNull();
  });

  it("settles a batch whose every point is refused, not as a dead letter, and still seals at End", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3, { speed: 500 });
    expect(trip.batches[0]).toMatchObject({ accepted: 0, rejected: 3, scope: "manifest" });
    expect(engineOf(runtime).getState()).toMatchObject({
      capture: "running",
      syncedCount: 0,
      bufferedCount: 0,
      deadLetterCount: 0,
      rejectedSampleCount: 3,
      rejectionCodes: ["INVALID_SPEED"],
    });
    await drive(device, runtime, 3);
    await endTrip(runtime);
    expect(trip.status).toBe("sealed");
    expect(manifestBatches(trip).map((batch) => batch.accepted)).toEqual([0, 3]);
    expect(engineOf(runtime).getState().trip).toBeNull();
  });

  it.each([400, 409, 422])("dead-letters a batch refused with %i and carries on", async (status) => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    device.backend.failNext("/pings", { status, code: "SOME_REFUSAL" });
    await drive(device, runtime, 3);
    expect(engineOf(runtime).getState()).toMatchObject({
      error: copy.BATCH_NOT_ACCEPTED,
      deadLetterCount: 1,
      bufferedCount: 0,
    });
    await drive(device, runtime, 3);
    // The dead letter keeps its number; the next batch takes the next one.
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([1]);
  });

  it.each([403, 404, 429, 500, 503])("keeps a batch for later when refused with %i", async (status) => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    device.backend.failNext("/pings", { status, code: "SOME_FAILURE" });
    await drive(device, runtime, 3);
    expect(engineOf(runtime).getState()).toMatchObject({ deadLetterCount: 0, bufferedCount: 3 });
    await engineOf(runtime).flush(trip.id);
    expect(engineOf(runtime).getState()).toMatchObject({ syncedCount: 3, bufferedCount: 0 });
    expect(pingCalls(device)[1]!.body).toBe(pingCalls(device)[0]!.body);
  });

  it("does not adopt an acknowledgement for a different trip, count or hash", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    const ack = {
      batch_id: "0b0e7a52-4b8e-4f43-9d1a-2f0c6f1b9a10",
      trip_id: trip.id,
      accepted_count: 3,
      submitted_count: 3,
      rejected_count: 0,
      batch_sequence: 0,
      payload_hash_version: 2,
      payload_hash: "0".repeat(64),
      outcome: "accepted",
      receipt_format_version: 2,
      receipt_key_version: 1,
      receipt_signature: "sig",
      duplicate: false,
      evidence_scope: "manifest",
      sample_results: [0, 1, 2].map((index) => ({
        index,
        sequence_number: index,
        status: "accepted",
        rejection_code: null,
      })),
    };
    // Well-formed, but for a payload this phone never sent: the queue refuses it and
    // treats the mismatch as unsafe to continue.
    device.backend.failNext("/pings", { body: ack });
    await drive(device, runtime, 3);
    expect(engineOf(runtime).getState()).toMatchObject({
      bufferedCount: 3,
      syncedCount: 0,
      error: copy.FLUSH_STORAGE_FAILED,
    });
  });

  it("does not accept an acknowledgement whose counts don't add up", async () => {
    const device = createDevice();
    const { runtime } = await startedTrip(device);
    device.backend.failNext("/pings", { body: { accepted_count: 3 } });
    await drive(device, runtime, 3);
    expect(engineOf(runtime).getState()).toMatchObject({
      bufferedCount: 3,
      error: "Cardvert couldn't confirm your location updates.",
    });
  });
});

describe("saving comes before sending", () => {
  it("saves new fixes while an upload is still waiting on a slow connection", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    // The next upload reaches the network and hangs there.
    const backend = device.backend as unknown as { route(call: { path: string }): Promise<Response> };
    const route = backend.route.bind(backend);
    let release = () => {};
    let hung = false;
    const hanging = new Promise<void>((arrived) => {
      jest.spyOn(backend, "route").mockImplementation(async (call) => {
        if (call.path.endsWith("/pings") && !hung) {
          hung = true;
          arrived();
          await new Promise<void>((resolve) => (release = resolve));
        }
        return route(call);
      });
    });
    const waiting = () =>
      device.store.dump().filter((row) => row.tripId === trip.id && row.kind === "pending").length;
    device.clock.advance(5_000);
    const first = runtime.onLocations([fixAt(device.clock)]); // 15 seconds in: upload starts
    await hanging;
    expect(waiting()).toBe(0); // all three points are in the batch on its way
    // Two more deliveries arrive while that upload hangs: both are saved straight away.
    device.clock.advance(5_000);
    const second = runtime.onLocations([fixAt(device.clock)]);
    device.clock.advance(5_000);
    const third = runtime.onLocations([fixAt(device.clock)]);
    await settle();
    expect(waiting()).toBe(2);
    expect(manifestBatches(trip)).toHaveLength(0); // still hanging
    release();
    await Promise.all([first, second, third]);
    jest.restoreAllMocks();
    // Once the connection answers, everything saved meanwhile is sent, nothing twice.
    await engine.flush(trip.id);
    expect(manifestBatches(trip).reduce((sum, batch) => sum + batch.submitted, 0)).toBe(5);
    expect(engine.getState()).toMatchObject({ syncedCount: 5, bufferedCount: 0 });
  });

  it("saves deliveries in the order they arrive, even when they overlap", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    const deliveries = [0, 1, 2, 3].map(() => {
      device.clock.advance(1_000);
      return runtime.onLocations([fixAt(device.clock), { ...fixAt(device.clock), timestamp: device.clock.now() + 500 }]);
    });
    await Promise.all(deliveries);
    await drive(device, runtime, 3); // past the 15-second mark: everything is uploaded
    const sent = pingCalls(device).flatMap((call) => bodyOf(call).pings);
    expect(sent.map((ping) => ping.sequence_number)).toEqual(sent.map((_, index) => index));
    const times = sent.map((ping) => Date.parse(ping.recorded_at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(manifestBatches(trip).reduce((sum, batch) => sum + batch.submitted, 0)).toBe(11);
  });
});

describe("counts on a long trip", () => {
  it("records a fix without re-reading or decrypting the trip's receipts", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    await drive(device, runtime, 60); // 20 uploads acknowledged: 20 receipts on the phone
    const receipts = device.store.dump().filter((row) => row.kind === "receipt").length;
    expect(receipts).toBeGreaterThanOrEqual(15);
    expect(engine.getState().syncedCount).toBe(60);

    const list = jest.spyOn(device.store, "list");
    const open = jest.spyOn(queueCrypto, "openJson");
    // Two fixes between uploads: each is recorded and the counts on screen refreshed.
    device.clock.advance(1_000);
    await runtime.onLocations([fixAt(device.clock)]);
    device.clock.advance(1_000);
    await runtime.onLocations([fixAt(device.clock)]);
    expect(engine.getState()).toMatchObject({ bufferedCount: 2, syncedCount: 60 });
    expect(list.mock.calls.filter(([table, filter]) => table === "dead_letters" || filter.kind === "receipt")).toHaveLength(0);
    // A handful of small records per fix (the trip record and what is waiting to be
    // sent), however many receipts the trip has collected.
    expect(open.mock.calls.length).toBeLessThan(receipts);
    jest.restoreAllMocks();
    // The totals on screen still follow a rejected point when one arrives.
    await drive(device, runtime, 1, { speed: 500 });
    await drive(device, runtime, 2);
    expect(engine.getState()).toMatchObject({ rejectedSampleCount: 1, rejectionCodes: ["INVALID_SPEED"] });
  });
});

describe("one writer per trip", () => {
  async function secondPhone(device: Device, first: Device) {
    const other = createDevice({ clock: first.clock, backend: first.backend });
    const user = [...first.backend.users.values()][0]!;
    const runtime = boot(other);
    await runtime.login(user.email, user.password);
    return { other, runtime };
  }

  it("shows a trip this phone did not start as running elsewhere, and records and sends nothing for it", async () => {
    const first = createDevice();
    const { runtime: phoneA, trip } = await startedTrip(first);
    await drive(first, phoneA, 9); // batches 0, 1, 2 from phone A
    const writes = tripWrites(first).length;
    // The same driver signs in on a second phone, which holds no record of the trip.
    const { other, runtime: phoneB } = await secondPhone(first, first);
    const engine = engineOf(phoneB);
    const elsewhere = { trip: { id: trip.id }, startedElsewhere: true, capture: "off", endConfirmation: null };
    expect(engine.getState()).toMatchObject(elsewhere);
    expect(rowsOf(other, trip)).toHaveLength(0);

    // Fixes arrive, the clock runs, the app is opened, and every control is tried.
    await drive(other, phoneB, 3);
    await engine.resume();
    await engine.start(ASSIGNMENT_ID);
    await engine.requestEnd();
    await engine.confirmEnd();
    await engine.flush(trip.id);
    await minuteLater(other, phoneB);
    await phoneB.foreground();
    await settle(phoneB);
    expect(engine.getState()).toMatchObject({ ...elsewhere, bufferedCount: 0 });
    // Nothing was recorded: the recorder was never switched on and no point was saved.
    expect(other.capture.starts).toBe(0);
    expect(rowsOf(other, trip).filter((row) => row.kind === "pending" || row.kind === "batch")).toHaveLength(0);
    // Nothing was sent: no update, End or reconcile, and no second Start.
    expect(tripWrites(first)).toHaveLength(writes);
    expect(first.backend.callsTo("/trips/start")).toHaveLength(1);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);

    // The same after the app is closed and opened again on that phone.
    const reopenedB = boot(other);
    await reopenedB.foreground();
    await drive(other, reopenedB, 3);
    await minuteLater(other, reopenedB);
    expect(engineOf(reopenedB).getState()).toMatchObject(elsewhere);
    expect(other.capture.starts).toBe(0);
    expect(tripWrites(first)).toHaveLength(writes);

    // The phone that started the trip ends it, complete. The other phone then shows
    // no trip, so Start is on offer there again.
    await endTrip(phoneA);
    expect(trip.status).toBe("sealed");
    expect(trip.manifest).toMatchObject({ complete: true });
    expect(trip.manifest!.entries).toHaveLength(3);
    await minuteLater(other, reopenedB);
    expect(engineOf(reopenedB).getState()).toMatchObject({ trip: null, startedElsewhere: false });
  });

  it("renumbers once after a stale write from the other device, then carries on", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    // A write from elsewhere lands at number 0 before this phone's first upload.
    await device.backend.uploadElsewhere(trip, 0, [
      { recorded_at: new Date(device.clock.now()).toISOString(), lat: 6.4, lon: 3.3, accuracy_m: 5, speed_mps: null, heading_degrees: null, sequence_number: 0 },
    ]);
    await drive(device, runtime, 3);
    const sent = pingCalls(device).map(bodyOf);
    expect(sent.map((batch) => batch.batch_sequence)).toEqual([0, 1]);
    // The renumbered batch has a new key, so the refused request can never collide.
    expect(sent[1]!.idempotency_key).not.toBe(sent[0]!.idempotency_key);
    expect(sent[1]!.pings).toEqual(sent[0]!.pings);
    expect(engineOf(runtime).getState()).toMatchObject({
      capture: "running",
      bufferedCount: 0,
      error: undefined,
    });
    await drive(device, runtime, 3);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
  });

  /** Another device takes numbers 0 and 2, so this phone renumbers once and then stops. */
  async function stoppedForAnotherDevice() {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    const elsewhere = (sequence: number) =>
      device.backend.uploadElsewhere(trip, sequence, [
        { recorded_at: new Date(device.clock.now()).toISOString(), lat: 6.4, lon: 3.3, accuracy_m: 5, speed_mps: null, heading_degrees: null, sequence_number: sequence },
      ]);
    await elsewhere(0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await elsewhere(2);
    await drive(device, runtime, 3); // conflict again: another device is writing
    return { device, runtime, trip };
  }
  /** Every request that could add points to a trip, end it or settle it. */
  const tripWrites = (device: Device) =>
    device.backend.calls.filter(
      (call) => call.method === "POST" && /\/(pings|end|evidence\/reconcile)$/.test(call.path),
    );
  const rowsOf = (device: Device, trip: FakeTrip) =>
    device.store.dump().filter((row) => row.tripId === trip.id);
  /** The kinds of row a phone holds for a trip. Points live only in "pending" and "batch" rows. */
  const kindsOf = (device: Device, trip: FakeTrip) =>
    [...new Set(rowsOf(device, trip).map((row) => row.kind))].sort();

  it("stops recording when the batch-number conflict comes back, and deletes the points it still held", async () => {
    const { device, runtime, trip } = await stoppedForAnotherDevice();
    expect(engineOf(runtime).getState()).toMatchObject({
      error: copy.ANOTHER_DEVICE,
      capture: "stopped",
      captureStop: "another_device",
      // The three points it held are no longer waiting to be sent.
      bufferedCount: 0,
      // Its own first three and the one adopted from the other device.
      syncedCount: 4,
      deadLetterCount: 0,
    });
    expect(device.capture.running).toBe(false);
    expect(device.alerts.shown).toContain("another_device");
    // No location payload of the trip is left: only its record and the server's receipts.
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(device.store.dump().filter((row) => row.kind === "batch" || row.kind === "pending")).toHaveLength(0);
    // End is not offered from the phone that lost the trip.
    await engineOf(runtime).requestEnd();
    expect(engineOf(runtime).getState()).toMatchObject({ endConfirmation: null, error: copy.ANOTHER_DEVICE });
    expect(device.backend.callsTo("/end")).toHaveLength(0);
  });

  it("sends nothing more once another phone owns the trip: not while it is open, not after it seals, not after a restart", async () => {
    const first = createDevice();
    const { runtime: phoneA, trip } = await startedTrip(first);
    const writesFromA = () => tripWrites(first);
    await drive(first, phoneA, 3); // batch 0 from phone A
    await uploadAt(first, trip, 1); // another device writes the next number
    await drive(first, phoneA, 3); // phone A's number is taken: it renumbers once
    expect(engineOf(phoneA).getState().captureStop).toBeNull();
    await uploadAt(first, trip, 3);
    await drive(first, phoneA, 3); // taken again: phone A loses the trip and stops
    expect(engineOf(phoneA).getState()).toMatchObject({
      captureStop: "another_device",
      capture: "stopped",
      error: copy.ANOTHER_DEVICE,
      bufferedCount: 0,
    });
    expect(kindsOf(first, trip)).toEqual(["meta", "receipt"]);
    const atStop = writesFromA().length;

    // The trip is still open: the clock runs, the app is opened, fixes still arrive.
    await minuteLater(first, phoneA);
    await phoneA.foreground();
    await drive(first, phoneA, 3);
    await engineOf(phoneA).flush(trip.id);
    expect(writesFromA()).toHaveLength(atStop);
    expect(engineOf(phoneA).getState()).toMatchObject({ bufferedCount: 0, error: copy.ANOTHER_DEVICE });

    // The app is killed and reopened: the stop, and the silence, survive.
    const reopenedA = boot(first);
    await reopenedA.foreground();
    await minuteLater(first, reopenedA);
    expect(engineOf(reopenedA).getState()).toMatchObject({
      trip: { id: trip.id },
      captureStop: "another_device",
      capture: "stopped",
      endConfirmation: null,
    });
    // Nothing on screen invites another try.
    expect(engineOf(reopenedA).getState().error).toBeUndefined();
    await engineOf(reopenedA).requestEnd();
    await engineOf(reopenedA).confirmEnd();
    await engineOf(reopenedA).resume();
    expect(first.capture.running).toBe(false);
    expect(writesFromA()).toHaveLength(atStop);

    // The other device ends the trip and it seals.
    await first.backend.endElsewhere(trip);
    expect(trip.status).toBe("sealed");
    const sealedBatches = trip.batches.map((batch) => batch.key);

    // Phone A comes back to the foreground: the points it held are never uploaded late.
    await reopenedA.foreground();
    await minuteLater(first, reopenedA);
    expect(writesFromA()).toHaveLength(atStop);
    expect(trip.batches.map((batch) => batch.key)).toEqual(sealedBatches);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    // The trip is over, so its record has left the phone too.
    expect(engineOf(reopenedA).getState()).toMatchObject({ trip: null, error: undefined });
    expect(rowsOf(first, trip)).toHaveLength(0);
  });

  it("uploads nothing when the stopped phone is first reopened after the trip sealed", async () => {
    const { device, trip } = await stoppedForAnotherDevice();
    const before = tripWrites(device).length;
    // Ended on the other device and sealed while this app was closed.
    trip.status = "sealed";
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(before);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, error: undefined, notices: [] });
    expect(rowsOf(device, trip)).toHaveLength(0);
  });

  it("offers no End when the final upload finds another device writing the trip", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    const elsewhere = (sequence: number) =>
      device.backend.uploadElsewhere(trip, sequence, [
        { recorded_at: new Date(device.clock.now()).toISOString(), lat: 6.4, lon: 3.3, accuracy_m: 5, speed_mps: null, heading_degrees: null, sequence_number: sequence },
      ]);
    await elsewhere(0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await elsewhere(2);
    await drive(device, runtime, 2); // two points not sent yet
    await engine.requestEnd(); // End's own upload meets the conflict
    expect(engine.getState()).toMatchObject({
      captureStop: "another_device",
      capture: "stopped",
      endConfirmation: null,
      error: copy.ANOTHER_DEVICE,
      busy: false,
      bufferedCount: 0,
    });
    await engine.confirmEnd();
    await minuteLater(device, runtime);
    expect(device.backend.callsTo("/end")).toHaveLength(0);
    expect(device.backend.callsTo("/reconcile")).toHaveLength(0);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
  });

  /** Another device uploads one point at the given batch number. */
  const uploadAt = (device: Device, trip: FakeTrip, sequence: number) =>
    device.backend.uploadElsewhere(trip, sequence, [
      { recorded_at: new Date(device.clock.now()).toISOString(), lat: 6.4, lon: 3.3, accuracy_m: 5, speed_mps: null, heading_degrees: null, sequence_number: sequence },
    ]);
  /** The phone can't make the commit that deletes a held batch, as with a full disk. */
  function failDeletingBatches(device: Device) {
    const commit = device.store.commit.bind(device.store);
    return jest.spyOn(device.store, "commit").mockImplementation(async (writes) => {
      if (writes.some((write) => write.type === "delete" && write.storageKey.includes("\u001fbatch\u001f")))
        throw new Error("database or disk is full");
      return commit(writes);
    });
  }
  /**
   * As `stoppedForAnotherDevice`, except that the phone can't save the stop, and a
   * second upload is already waiting behind the one that meets the conflict.
   */
  async function stopNotSaved() {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await uploadAt(device, trip, 2);
    await drive(device, runtime, 2); // two points not sent yet
    const disk = failDeletingBatches(device);
    const uploads = pingCalls(device).length + 1; // the upload the server refuses
    await Promise.all([engine.flush(trip.id), engine.flush(trip.id)]);
    return { device, runtime, engine, trip, disk, uploads };
  }

  it("sends nothing more when the stop for another device can't be saved, not even from an upload already waiting", async () => {
    const { device, runtime, engine, trip, uploads } = await stopNotSaved();
    // Only the refused upload went out; the one waiting behind it sent nothing.
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(engine.getState()).toMatchObject({
      captureStop: "another_device",
      capture: "stopped",
      storageReady: false,
      bufferedCount: 2,
    });
    expect(device.capture.running).toBe(false);
    // The points are still on the phone, and nothing saved says to hold them back.
    expect(kindsOf(device, trip)).toContain("batch");
    const writes = tripWrites(device).length;

    // The clock runs, fixes arrive, End is tapped: nothing is sent.
    await minuteLater(device, runtime);
    await drive(device, runtime, 3);
    await engine.flush(trip.id);
    await engine.requestEnd();
    await engine.confirmEnd();
    expect(tripWrites(device)).toHaveLength(writes);
    // The app is opened and the phone can save other things again: still nothing.
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({ storageReady: true, captureStop: "another_device" });
    await drive(device, runtime, 3);
    await engine.flush(trip.id);
    await engine.requestEnd();
    await minuteLater(device, runtime);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(engine.getState()).toMatchObject({
      captureStop: "another_device",
      capture: "stopped",
      endConfirmation: null,
      bufferedCount: 2,
    });
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
  });

  it("saves the stop and deletes those points as soon as the phone can save again, without uploading", async () => {
    const { device, runtime, engine, trip, disk } = await stopNotSaved();
    const writes = tripWrites(device).length;
    // Tried again on the clock while the phone still can't save.
    device.clock.advance(5_000);
    await runtime.tick();
    expect(kindsOf(device, trip)).toContain("batch");
    expect(device.alerts.shown).not.toContain("another_device");

    disk.mockRestore();
    device.clock.advance(5_000);
    await runtime.tick();
    // No location payload of the trip is left, and the stop is on the trip's record.
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(engine.getState()).toMatchObject({
      captureStop: "another_device",
      capture: "stopped",
      bufferedCount: 0,
      error: copy.ANOTHER_DEVICE,
    });
    expect(device.alerts.shown).toContain("another_device");
    expect(tripWrites(device)).toHaveLength(writes);

    // The stop survives a restart, and the trip sealing on the other device.
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: trip.id },
      captureStop: "another_device",
      storageReady: true,
    });
    trip.status = "sealed";
    await minuteLater(device, reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, error: undefined });
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
  });

  it("never sends those points when the trip is over before the stop could be saved", async () => {
    const { device, runtime, engine, trip, disk } = await stopNotSaved();
    const writes = tripWrites(device).length;
    // Ended on the other device. This phone lets the trip go, but still can't delete:
    // that is a write that failed, so its storage is not usable again yet.
    trip.status = "ended";
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({ trip: null, storageReady: false });
    expect(kindsOf(device, trip)).toContain("batch");
    trip.status = "sealed";
    await minuteLater(device, runtime);
    expect(kindsOf(device, trip)).toContain("batch");
    expect(tripWrites(device)).toHaveLength(writes);

    // Space is freed, and the next open finds that the phone can save again.
    disk.mockRestore();
    await runtime.foreground();
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(engine.getState()).toMatchObject({ trip: null, error: undefined });
    expect(device.alerts.shown).not.toContain("another_device");
  });

  it("finds the other device again from the server's receipts after a restart, before anything is uploaded", async () => {
    const { device, trip, disk } = await stopNotSaved();
    const writes = tripWrites(device).length;
    // The app is killed with the stop unsaved. The other device ends the trip and it
    // seals: from now on the server would take these points as late evidence.
    disk.mockRestore();
    trip.status = "sealed";
    // The next process can't learn yet that the trip is over, or read its receipts.
    device.backend.failNext("/trips/current", "network");
    device.backend.failNext("/evidence", "network");
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    device.clock.advance(16_000);
    await reopened.tick();
    expect(tripWrites(device)).toHaveLength(writes);
    expect(kindsOf(device, trip)).toContain("batch");
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: trip.id },
      captureStop: null,
      error: copy.SEQUENCE_UNMATCHED,
    });

    // The receipts show another device at this batch number: stopped, nothing uploaded.
    device.clock.advance(16_000);
    await reopened.tick();
    expect(tripWrites(device)).toHaveLength(writes);
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(engineOf(reopened).getState()).toMatchObject({
      captureStop: "another_device",
      capture: "stopped",
      bufferedCount: 0,
    });
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);

    // Once the server is heard, the trip is let go and its record removed.
    await minuteLater(device, reopened);
    expect(engineOf(reopened).getState().trip).toBeNull();
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(tripWrites(device)).toHaveLength(writes);
  });

  it("holds back a frozen End after a restart too, when the stop could not be saved", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    // The last points can't be sent, and End is confirmed and frozen offline.
    device.backend.online = false;
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    await uploadAt(device, trip, 2);
    // Back online the End is lost on the way, the upload after it finds the conflict,
    // and the phone can't save the stop.
    device.backend.online = true;
    device.backend.failNext("/end", "network");
    const disk = failDeletingBatches(device);
    await minuteLater(device, runtime);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", storageReady: false });
    expect(kindsOf(device, trip)).toContain("batch");
    const ends = device.backend.callsTo("/end").length;
    const uploads = pingCalls(device).length;
    await engine.requestEnd();
    await minuteLater(device, runtime);

    // Killed there. The next process must not send the End that declares those points.
    disk.mockRestore();
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(device.backend.callsTo("/end")).toHaveLength(ends);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(device.backend.callsTo("/reconcile")).toHaveLength(0);
    expect(engineOf(reopened).getState().captureStop).toBe("another_device");
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
  });

  it("sends no End after a restart with the stop unsaved: not while the server's receipts can't be read, not once they show the other device", async () => {
    const { device, trip, disk } = await stopNotSaved();
    const writes = tripWrites(device).length;
    // The app is killed with the stop unsaved. The trip stays open on the other device.
    disk.mockRestore();
    // For now the server's receipts can't be read.
    device.backend.unreachable = /\/evidence$/;
    const reopened = boot(device);
    await reopened.foreground();
    const engine = engineOf(reopened);
    expect(engine.getState()).toMatchObject({
      trip: { id: trip.id },
      serverTripVerified: true,
      captureStop: null,
      error: copy.SEQUENCE_UNMATCHED,
    });

    // End is tapped and confirmed while the receipts still can't be read.
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).not.toBeNull();
    await engine.confirmEnd();
    expect(device.backend.callsTo("/end")).toHaveLength(0);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(engine.getState()).toMatchObject({
      endConfirmation: null,
      error: copy.END_NOT_POSSIBLE,
      captureStop: null,
      authorityUncertain: false,
    });
    expect(kindsOf(device, trip)).toContain("batch");

    // Tried again. By the driver's yes the receipts can be read, and they show the
    // other device at this phone's batch number: stopped, and still no End.
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).not.toBeNull();
    device.backend.unreachable = null;
    await engine.confirmEnd();
    await minuteLater(device, reopened);
    expect(device.backend.callsTo("/end")).toHaveLength(0);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(engine.getState()).toMatchObject({
      endConfirmation: null,
      captureStop: "another_device",
      capture: "stopped",
      error: copy.ANOTHER_DEVICE,
      bufferedCount: 0,
    });
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
  });

  it("does not send a repaired End, or the upload waiting behind it, when the End meets the other device and the stop can't be saved", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await uploadAt(device, trip, 2);
    await drive(device, runtime, 2); // two points not sent yet
    // End's own upload never reaches the server, so the conflict is not seen yet.
    device.backend.failNext("/pings", "network");
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).toEqual({
      complete: false,
      message: copy.END_CONFIRM_INCOMPLETE,
    });
    // The driver says yes, and the End is on its way to the server...
    const end = holdNext(device, (call) => call.path.endsWith("/end"));
    const confirming = engine.confirmEnd();
    await end.arrived;
    // ...when a location callback asks for an upload. It waits its turn behind the End.
    const uploads = pingCalls(device).length;
    const flushing = engine.flush(trip.id);
    await soon();
    expect(pingCalls(device)).toHaveLength(uploads);
    // The server refuses that End as a mismatch. Repairing it would renumber a batch
    // on a trip that has renumbered before: another device. The phone can't save the stop.
    const disk = failDeletingBatches(device);
    end.release();
    await Promise.all([confirming, flushing]);
    await settle(runtime);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", storageReady: false });
    // The upload that waited sends nothing either.
    expect(pingCalls(device)).toHaveLength(uploads);
    disk.mockRestore();
    // No second End that would declare the renumbered batch, and nothing settled.
    expect(device.backend.callsTo("/end")).toHaveLength(1);
    expect(device.backend.callsTo("/reconcile")).toHaveLength(0);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
    expect(engine.getState()).toMatchObject({
      captureStop: "another_device",
      authorityUncertain: true,
      endConfirmation: null,
      busy: false,
    });

    // The stop is saved on the next tick and the held points deleted. Nothing is sent
    // then, when the app is opened, or after a restart.
    const writes = tripWrites(device).length;
    await minuteLater(device, runtime);
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({ storageReady: true, captureStop: "another_device" });
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
  });

  it("does not send a repaired End, or the upload waiting behind it, when the End meets the other device and the stop is saved", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await uploadAt(device, trip, 2);
    await drive(device, runtime, 2); // two points not sent yet
    // End's own upload never reaches the server, so the conflict is not seen yet.
    device.backend.failNext("/pings", "network");
    await engine.requestEnd();
    // The driver says yes, and the End is on its way to the server...
    const end = holdNext(device, (call) => call.path.endsWith("/end"));
    const confirming = engine.confirmEnd();
    await end.arrived;
    // ...when a location callback asks for an upload. It waits its turn behind the End.
    const uploads = pingCalls(device).length;
    const flushing = engine.flush(trip.id);
    await soon();
    expect(pingCalls(device)).toHaveLength(uploads);
    // The server refuses that End as a mismatch. Repairing it would renumber a batch
    // on a trip that has renumbered before: another device. This time the phone saves
    // the stop and deletes the points it held.
    end.release();
    await Promise.all([confirming, flushing]);
    await settle(runtime);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", storageReady: true });
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(pingCalls(device)).toHaveLength(uploads);
    // No second End, rebuilt from the server's receipts, to end the other device's trip.
    expect(device.backend.callsTo("/end")).toHaveLength(1);
    expect(device.backend.callsTo("/reconcile")).toHaveLength(0);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
    expect(engine.getState()).toMatchObject({
      captureStop: "another_device",
      authorityUncertain: true,
      endConfirmation: null,
      busy: false,
    });

    // Nothing is sent on the clock, when the app is opened, or after a restart.
    const writes = tripWrites(device).length;
    await minuteLater(device, runtime);
    await runtime.foreground();
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
  });

  it("does not settle the trip when the upload that waited while the trip's status was asked finds the other device, and saves the stop", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await uploadAt(device, trip, 2);
    await drive(device, runtime, 2); // two points not sent yet
    device.backend.failNext("/pings", "network");
    await engine.requestEnd();
    // Neither the End nor the upload after it reaches the server, so the phone asks
    // what trip is open.
    device.backend.failNext("/end", "network");
    device.backend.failNext("/pings", "network");
    const status = holdNext(device, (call) => call.path.endsWith("/trips/current"));
    const confirming = engine.confirmEnd();
    await status.arrived;
    // While that question is on its way, a location callback asks for an upload. It
    // waits its turn.
    const uploads = pingCalls(device).length;
    const flushing = engine.flush(trip.id);
    await soon();
    expect(pingCalls(device)).toHaveLength(uploads);
    // The trip is still open. Then the upload has its turn, meets the conflict, and
    // the phone saves the stop.
    status.release();
    await Promise.all([confirming, flushing]);
    expect(pingCalls(device)).toHaveLength(uploads + 1);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", storageReady: true });
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", busy: false });
    // The other device ends the trip, so the answer is that none is open. Nothing is
    // settled from this phone.
    trip.status = "ended";
    await minuteLater(device, runtime);
    await settle(runtime);
    expect(device.backend.callsTo("/reconcile")).toHaveLength(0);
    expect(device.backend.callsTo("/end")).toHaveLength(1);
  });

  it("keeps the record of the conflict when the End's repair is refused and the stop can't be saved, through a restart", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await uploadAt(device, trip, 2);
    await drive(device, runtime, 2); // two points not sent yet
    device.backend.failNext("/pings", "network");
    await engine.requestEnd();
    // The driver says yes. The server refuses the End as a mismatch, and its reply is
    // slow. Meanwhile a location callback asks for an upload, which waits its turn.
    const end = replyHolder(device)((call) => call.path.endsWith("/end"));
    const confirming = engine.confirmEnd();
    await end.arrived;
    const uploads = pingCalls(device).length;
    const flushing = engine.flush(trip.id);
    await soon();
    expect(pingCalls(device)).toHaveLength(uploads);
    // The phone can't make the commit that saves the stop and deletes what it holds.
    const commit = device.store.commit.bind(device.store);
    const disk = jest.spyOn(device.store, "commit").mockImplementation(async (writes) => {
      const batchRows = writes.filter((write) =>
        (write.type === "put" ? write.record.storageKey : write.storageKey).includes("\u001fbatch\u001f"),
      );
      if (batchRows.length > 0 && batchRows.every((write) => write.type === "delete"))
        throw new Error("database or disk is full");
      return commit(writes);
    });
    // The End's reply arrives. Its repair would renumber on a trip that has renumbered
    // before, so nothing is moved and the trip stops. The upload behind it sends nothing.
    end.release();
    await Promise.all([confirming, flushing]);
    await settle(runtime);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", storageReady: false });
    expect(device.backend.callsTo("/end")).toHaveLength(1);
    expect(kindsOf(device, trip)).toContain("batch");
    const writes = tripWrites(device).length;

    // Killed there, with the stop unsaved. The next process still finds the other
    // device at the number its batch was sent under: no End, and nothing uploaded.
    disk.mockRestore();
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(engineOf(reopened).getState()).toMatchObject({ captureStop: "another_device", bufferedCount: 0 });
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
  });

  it("stops at the next conflict after an End repair renumbered a batch, instead of repairing again", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    // The last points can't be sent, and End is confirmed and frozen offline.
    device.backend.online = false;
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    // A write from elsewhere lands on the number that End declares...
    await uploadAt(device, trip, 1);
    // ...and that device is about to write the next number too.
    const next = await uploadAt(device, trip, 2);
    trip.batches.splice(trip.batches.indexOf(next), 1);
    // Back online the End is refused as a mismatch and repaired: this phone's batch
    // moves to number 2. The repaired End never reaches the server, and the other
    // device writes number 2 meanwhile.
    device.backend.online = true;
    let ends = 0;
    device.backend.failNext((call) => {
      if (!call.path.endsWith("/end") || (ends += 1) < 2) return false;
      trip.batches.push(next);
      return true;
    }, "network");
    await minuteLater(device, runtime);
    // The upload after it is refused: a second conflict, so this phone stops.
    expect(ends).toBe(2);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", error: copy.ANOTHER_DEVICE });
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(device.alerts.shown).toContain("another_device");

    // No later End repairs its way past the other device, restart or not.
    const writes = tripWrites(device).length;
    await minuteLater(device, runtime);
    await minuteLater(device, runtime);
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
  });

  it("stops, rather than repairing the End, when the repair would renumber a batch a second time", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    // The last points can't be sent, and End is confirmed and frozen offline.
    device.backend.online = false;
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    // Meanwhile another device writes the number that End declares.
    await uploadAt(device, trip, 2);
    // Back online, on a trip that has renumbered, the server's receipts are read before
    // the End is sent again. They show the other device at that number: a second
    // conflict, so it stops, and the End is not sent into it.
    device.backend.online = true;
    const ends = device.backend.callsTo("/end").length;
    await minuteLater(device, runtime);
    expect(device.backend.callsTo("/end")).toHaveLength(ends);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", error: copy.ANOTHER_DEVICE });
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);

    const writes = tripWrites(device).length;
    await minuteLater(device, runtime);
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
  });

  it("settles a first conflict once when End is tapped while its refusal is on the way: the End waits, then declares the batch at its new number", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    await uploadAt(device, trip, 1); // a stale write from elsewhere at the next number
    await drive(device, runtime, 2); // two points not sent yet
    // End's own upload never reaches the server, so the conflict is not seen yet.
    device.backend.failNext("/pings", "network");
    await engine.requestEnd();
    // An upload a location callback asked for is refused, number 1 being taken, but
    // the refusal is slow to come back.
    const upload = replyHolder(device)((call) => call.path.endsWith("/pings"));
    const flushing = engine.flush(trip.id);
    await upload.arrived;
    // Meanwhile the driver says yes. The End waits its turn: nothing of it leaves the phone.
    const confirming = engine.confirmEnd();
    await soon();
    expect(device.backend.callsTo("/end")).toHaveLength(0);
    expect(trip.status).toBe("active");
    // The refusal arrives. That batch moves to number 2 (this trip's one renumbering)
    // and is delivered; then the End goes out, declares it there, and is taken.
    upload.release();
    await Promise.all([flushing, confirming]);
    await settle(runtime);
    expect(pingCalls(device).map((call) => bodyOf(call).batch_sequence)).toEqual([0, 1, 1, 2]);
    expect(device.backend.callsTo("/end")).toHaveLength(1);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.batches.reduce((sum, batch) => sum + batch.submitted, 0)).toBe(6);
    expect(trip.status).toBe("sealed");
    expect(engine.getState()).toMatchObject({ trip: null, captureStop: null });
    expect(device.alerts.shown).not.toContain("another_device");
  });

  it("checks the server's receipts after a restart even when nothing could be saved after the renumbering", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    // The disk fills straight after the commit that gives the batch its new number.
    const commit = device.store.commit.bind(device.store);
    let renumbered = false;
    const disk = jest.spyOn(device.store, "commit").mockImplementation(async (writes) => {
      if (renumbered) throw new Error("database or disk is full");
      await commit(writes);
      const batchRows = writes.filter((write) =>
        (write.type === "put" ? write.record.storageKey : write.storageKey).includes("\u001fbatch\u001f"),
      );
      renumbered = batchRows.some((write) => write.type === "delete") && batchRows.some((write) => write.type === "put");
    });
    await drive(device, runtime, 3); // refused at 0, renumbered to 1, then nothing saves
    expect(renumbered).toBe(true);
    expect(engine.getState()).toMatchObject({ storageReady: false, bufferedCount: 3, captureStop: null });
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0]);
    const writes = tripWrites(device).length;

    // The app is killed. The other device takes number 1 too and ends the trip; it
    // seals, so from now on the server would take this batch as late evidence.
    disk.mockRestore();
    await uploadAt(device, trip, 1);
    trip.status = "sealed";
    // The next process can't learn yet that the trip is over.
    device.backend.failNext("/trips/current", "network");
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    device.clock.advance(16_000);
    await reopened.tick();
    // The renumbering was saved with the batch, so the receipts are read before any
    // upload. They show the other device at that number: stopped, nothing uploaded.
    expect(tripWrites(device)).toHaveLength(writes);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(engineOf(reopened).getState()).toMatchObject({
      captureStop: "another_device",
      capture: "stopped",
      bufferedCount: 0,
    });
  });

  it("does not take one conflict on a frozen End for two: the points are kept, and delivered once the End is repaired", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    // The last points can't be sent, and End is confirmed and frozen offline.
    device.backend.online = false;
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    expect(engine.getState()).toMatchObject({ authorityUncertain: true, bufferedCount: 3 });
    // A stale write from elsewhere lands on the number that End declares.
    await uploadAt(device, trip, 1);
    // Back online the End is lost on the way, and the upload after it meets the
    // conflict: the first one on this trip.
    device.backend.online = true;
    device.backend.failNext("/end", "network");
    const uploads = pingCalls(device).length;
    await minuteLater(device, runtime);
    // Refused once and not sent again: nothing is renumbered while End is frozen, so
    // nothing is counted as a renumbering and this phone does not give the trip up.
    expect(pingCalls(device)).toHaveLength(uploads + 1);
    expect(engine.getState()).toMatchObject({
      captureStop: null,
      bufferedCount: 3,
      error: copy.END_NOT_CONFIRMED_YET,
    });
    expect(kindsOf(device, trip)).toContain("batch");
    expect(device.alerts.shown).not.toContain("another_device");

    // The next End is refused as a mismatch, repaired from the server's receipts,
    // and every point this phone recorded is delivered.
    await minuteLater(device, runtime);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.batches.reduce((sum, batch) => sum + batch.submitted, 0)).toBe(7);
    expect(trip.status).toBe("sealed");
    expect(engine.getState()).toMatchObject({ trip: null, captureStop: null });
  });

  it("still delivers a batch whose first send failed, after a restart on a renumbered trip", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    device.backend.failNext("/pings", "network");
    await drive(device, runtime, 3); // batch 2 never reaches the server
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
    const asked = device.backend.callsTo("/evidence").length;
    const reopened = boot(device);
    await reopened.foreground();
    // The receipts are read once, show no other device at that number, and it is sent.
    expect(device.backend.callsTo("/evidence")).toHaveLength(asked + 1);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(engineOf(reopened).getState()).toMatchObject({ captureStop: null, bufferedCount: 0 });
    await engineOf(reopened).resume();
    await drive(device, reopened, 3);
    expect(device.backend.callsTo("/evidence")).toHaveLength(asked + 1);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2, 3]);
  });

  it("keeps the stopped trip's record while it is open, and removes it once another device has ended it", async () => {
    const { device, runtime, trip } = await stoppedForAnotherDevice();
    const before = tripWrites(device).length;
    // The server can't be reached: nothing asks the driver to try again.
    device.backend.online = false;
    await minuteLater(device, runtime);
    expect(engineOf(runtime).getState()).toMatchObject({ trip: { id: trip.id }, error: copy.ANOTHER_DEVICE });
    device.backend.online = true;
    // Still open after a restart: the phone still knows it lost the trip and dropped points.
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: { id: trip.id }, captureStop: "another_device" });
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    // Ended on the other device, not sealed yet: it is no longer this phone's to continue.
    trip.status = "ended";
    await minuteLater(device, reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, error: undefined, notices: [] });
    expect(rowsOf(device, trip)).toHaveLength(0);
    // With no trip and nothing waiting to be sent, signing out is allowed.
    expect(await engineOf(reopened).signOutBlock()).toBeNull();
    // Nothing asks about the trip again, and nothing was ever written to it.
    const asked = tripReads(device, trip).length;
    await minuteLater(device, reopened);
    await minuteLater(device, reopened);
    expect(tripReads(device, trip)).toHaveLength(asked);
    expect(tripWrites(device)).toHaveLength(before);
  });

  /**
   * Phone A delivers 3 points, then goes offline with 4 more and confirms End there.
   * Another device adds a batch of its own, ends the trip and it seals.
   */
  async function endedOfflineThenSealedElsewhere() {
    const first = createDevice();
    const { runtime: phoneA, engine, trip } = await startedTrip(first);
    await drive(first, phoneA, 3);
    first.backend.online = false;
    await drive(first, phoneA, 4);
    await engine.requestEnd();
    await engine.confirmEnd();
    expect(engine.getState()).toMatchObject({ authorityUncertain: true, bufferedCount: 4 });
    first.backend.online = true;
    await uploadAt(first, trip, 1);
    await first.backend.endElsewhere(trip);
    expect(trip.status).toBe("sealed");
    const sealedWith = trip.batches.map((batch) => batch.key);
    return { first, phoneA, trip, sealedWith, uploads: pingCalls(first).length };
  }
  const tripReads = (device: Device, trip: FakeTrip) =>
    device.backend.calls.filter((call) => call.method === "GET" && call.path.endsWith(`/trips/${trip.id}`));

  it("sends none of its backlog into a trip another device sealed while its own End waited offline", async () => {
    const { first, phoneA, trip, sealedWith, uploads } = await endedOfflineThenSealedElsewhere();
    // Back online, but the trip's own state can't be read yet: nothing is sent on a guess.
    first.backend.failNext(new RegExp(`/trips/${trip.id}$`), "network");
    await minuteLater(first, phoneA);
    expect(pingCalls(first)).toHaveLength(uploads);
    expect(engineOf(phoneA).getState()).toMatchObject({ authorityUncertain: true, trip: { id: trip.id } });
    expect(rowsOf(first, trip).filter((row) => row.kind === "batch" || row.kind === "pending")).not.toHaveLength(0);

    await minuteLater(first, phoneA);
    // Not one upload, and the sealed trip holds exactly what it was sealed with.
    expect(pingCalls(first)).toHaveLength(uploads);
    expect(trip.batches.map((batch) => batch.key)).toEqual(sealedWith);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(first.backend.callsTo("/evidence/reconcile")).toHaveLength(0);
    expect(engineOf(phoneA).getState()).toMatchObject({
      trip: null,
      authorityUncertain: false,
      error: undefined,
      notices: [{ id: `ended-elsewhere:${trip.id}`, kind: "message", text: copy.ENDED_ELSEWHERE }],
    });
    // What phone A held is gone from it.
    expect(rowsOf(first, trip)).toHaveLength(0);
    await minuteLater(first, phoneA);
    expect(pingCalls(first)).toHaveLength(uploads);
  });

  it("sends none of it after a restart either, when the frozen End comes back as an earlier trip", async () => {
    const { first, trip, sealedWith, uploads } = await endedOfflineThenSealedElsewhere();
    const reopened = boot(first); // the app was closed the whole time
    await reopened.foreground();
    await minuteLater(first, reopened);
    expect(pingCalls(first)).toHaveLength(uploads);
    expect(trip.batches.map((batch) => batch.key)).toEqual(sealedWith);
    expect(first.backend.callsTo("/evidence/reconcile")).toHaveLength(0);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, capture: "off" });
    expect(rowsOf(first, trip)).toHaveLength(0);
  });

  it("deletes its backlog when the other device's End is not final yet, and never sends it once it is", async () => {
    const { first, trip, sealedWith, uploads } = await endedOfflineThenSealedElsewhere();
    trip.status = "ended"; // ended by the other device, not sealed yet
    const reopened = boot(first);
    await reopened.foreground();
    await minuteLater(first, reopened);
    expect(pingCalls(first)).toHaveLength(uploads);
    expect(rowsOf(first, trip)).toHaveLength(0);
    expect(engineOf(reopened).getState().trip).toBeNull();
    expect(await engineOf(reopened).signOutBlock()).toBeNull();
    trip.status = "sealed";
    await minuteLater(first, reopened);
    expect(pingCalls(first)).toHaveLength(uploads);
    expect(first.backend.callsTo("/evidence/reconcile")).toHaveLength(0);
    expect(trip.batches.map((batch) => batch.key)).toEqual(sealedWith);
  });

  it("keeps the trip stopped when the app dies between deleting its backlog and letting the trip go", async () => {
    const { first, phoneA, trip, sealedWith, uploads } = await endedOfflineThenSealedElsewhere();
    // The trip's own state is read, the backlog is deleted, and the app dies there.
    jest
      .spyOn(engineOf(phoneA) as unknown as { releaseTrip(): Promise<void> }, "releaseTrip")
      .mockRejectedValueOnce(new Error("process killed"));
    await minuteLater(first, phoneA);
    expect(kindsOf(first, trip)).toEqual(["meta", "receipt"]);
    // The next process still has the trip, marked as another device's, even before the
    // server can be asked: nothing is sent for it.
    first.backend.failNext("/trips/current", "network");
    const reopened = boot(first);
    await reopened.start();
    await settle(reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: { id: trip.id }, captureStop: "another_device" });
    // Once the server answers, the trip is let go and its record removed.
    await minuteLater(first, reopened);
    expect(engineOf(reopened).getState().trip).toBeNull();
    expect(rowsOf(first, trip)).toHaveLength(0);
    expect(pingCalls(first)).toHaveLength(uploads);
    expect(first.backend.callsTo("/evidence/reconcile")).toHaveLength(0);
    expect(trip.batches.map((batch) => batch.key)).toEqual(sealedWith);
  });

  it("still delivers what its own End declared, when that End is the one the server took", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await drive(device, runtime, 2);
    // The final upload fails, so End declares a batch the server does not hold yet.
    device.backend.failNext("/pings", "network");
    await engine.requestEnd();
    expect(engine.getState().endConfirmation?.complete).toBe(false);
    device.backend.failNext("/end", "lost_reply");
    await engine.confirmEnd();
    await settle(runtime);
    // The server ended the trip with this phone's manifest, so the declared batch is
    // delivered and the trip seals with every point.
    expect(trip.manifest!.ping_count).toBe(5);
    expect(manifestBatches(trip).reduce((sum, batch) => sum + batch.submitted, 0)).toBe(5);
    expect(trip.status).toBe("sealed");
    expect(engine.getState().trip).toBeNull();
  });

  it("keeps the trip's record while the server can't be read, and removes it once the server no longer has the trip", async () => {
    const { device, runtime, trip } = await stoppedForAnotherDevice();
    const before = tripWrites(device).length;
    trip.status = "ended";
    // An answer that is not the API's own "no such trip" proves nothing: kept, without points.
    device.backend.failNext(new RegExp(`/trips/${trip.id}$`), { status: 404, code: "NOT_FOUND" });
    await minuteLater(device, runtime); // released: now an earlier trip
    expect(engineOf(runtime).getState().trip).toBeNull();
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    device.backend.trips.delete(trip.id);
    await minuteLater(device, runtime);
    expect(rowsOf(device, trip)).toHaveLength(0);
    const asked = tripReads(device, trip).length;
    await minuteLater(device, runtime);
    expect(tripReads(device, trip)).toHaveLength(asked);
    expect(tripWrites(device)).toHaveLength(before);
  });

  /**
   * Makes chosen answers slow. Each matching request waits until it is opened: on its
   * way to the server, or (`after`) once the server has handled it and only the reply
   * is outstanding. `reached` resolves when the first one is waiting.
   */
  function slowAnswers(device: Device) {
    const backend = device.backend as unknown as { route(call: Call): Promise<Response> };
    const route = backend.route.bind(backend);
    const waits: { matches(call: Call): boolean; after: boolean; reach(): void; opened: Promise<void> }[] = [];
    jest.spyOn(backend, "route").mockImplementation(async (call) => {
      const wait = waits.find((entry) => entry.matches(call));
      if (wait && !wait.after) {
        wait.reach();
        await wait.opened;
      }
      const response = await route(call);
      if (wait?.after) {
        wait.reach();
        await wait.opened;
      }
      return response;
    });
    return (matches: (call: Call) => boolean, after = false) => {
      let open = () => {};
      let reach = () => {};
      const opened = new Promise<void>((resolve) => (open = resolve));
      const reached = new Promise<void>((resolve) => (reach = resolve));
      waits.push({ matches, after, reach, opened });
      return { reached, open };
    };
  }

  it("sends no End again after a restart when only the End met the other device, at a batch that was never sent", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    // The next upload reaches the server, but its reply is lost.
    device.backend.failNext("/pings", "lost_reply");
    await drive(device, runtime, 3); // batch 2: on the server, still queued here
    await drive(device, runtime, 2); // two points not cut into a batch yet
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    // Another device takes the number those two points are about to be given.
    await uploadAt(device, trip, 3);
    // End's own upload never reaches the server, so that batch is never attempted.
    device.backend.failNext("/pings", "network");
    await engine.requestEnd();
    expect(engine.getState().endConfirmation?.complete).toBe(false);
    // The driver says yes. End freezes both batches and the server refuses it.
    // Repairing it would renumber the second batch on a trip that has renumbered
    // before: another device. The phone can't save that stop.
    const disk = failDeletingBatches(device);
    await engine.confirmEnd();
    await settle(runtime);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", storageReady: false });
    expect(device.backend.callsTo("/end")).toHaveLength(1);
    expect(kindsOf(device, trip)).toContain("batch");
    const writes = tripWrites(device).length;

    // Killed there, with the stop unsaved. The batch that was sent before still has its
    // own number on the server; the one that was never sent does not. The next process
    // checks both, finds the other device, and sends nothing: no End, no upload.
    disk.mockRestore();
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(engineOf(reopened).getState()).toMatchObject({
      captureStop: "another_device",
      error: copy.ANOTHER_DEVICE,
      bufferedCount: 0,
    });
    expect(device.capture.running).toBe(false);
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2, 3]);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
  });

  /**
   * The driver's next trip, started on another device, which the server names as the
   * open one while `trip` still reads as running there.
   */
  function nextTripNamedFirst(device: Device, driverId: string, trip: FakeTrip) {
    device.backend.trips.delete(trip.id);
    const next = device.backend.startTripElsewhere(driverId);
    device.backend.trips.set(trip.id, trip);
    return next;
  }

  it("stops a trip the phone has moved off when a conflict comes back for it, instead of renumbering into it", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await drive(device, runtime, 2); // two points not sent yet
    await uploadAt(device, trip, 2); // the other device writes the next number
    const uploads = pingCalls(device).length;
    void runtime;
    // The driver's next trip is open on that device, and the server names it.
    const next = nextTripNamedFirst(device, user.id, trip);
    // A new process moves on to that trip, then sends what it holds for the one it
    // left, which still reads as open. The upload is refused: the number is taken.
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    const engine = engineOf(reopened);
    expect(engine.getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true });
    // The trip is stopped: its batch is not given a new number and sent again.
    expect(pingCalls(device)).toHaveLength(uploads + 1);
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    // The other device ends that trip and it seals.
    trip.status = "sealed";
    await minuteLater(device, reopened);
    expect(pingCalls(device)).toHaveLength(uploads + 1);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(next.batches).toHaveLength(0);
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(engine.getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true });
  });

  it("does not clear a trip for sending once the phone has moved off it, for an upload that waited while the phone learned of the move", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    device.backend.failNext("/pings", "network");
    await drive(device, runtime, 3); // batch 2 never reaches the server
    const uploads = pingCalls(device).length;
    void runtime;
    const current = slowAnswers(device)((call) => call.path.endsWith("/trips/current"));

    // A new process asks what trip is open. Meanwhile a location callback asks for an
    // upload: it waits its turn behind that question.
    const reopened = boot(device);
    const starting = reopened.start();
    await current.reached;
    const engine = engineOf(reopened);
    const uploading = engine.flush(trip.id);
    await soon();
    expect(pingCalls(device)).toHaveLength(uploads);
    // Before the answer arrives the trip is ended on another device and seals, the
    // next trip starts there, and the phone moves on to it.
    trip.status = "sealed";
    const next = device.backend.startTripElsewhere(user.id);
    current.open();
    await Promise.all([starting, uploading]);
    expect(engine.getState()).toMatchObject({ trip: { id: next.id } });
    // The batch is not sent: the trip had been left by the time the upload's turn came.
    expect(pingCalls(device)).toHaveLength(uploads);
    await settle(reopened);
    await minuteLater(device, reopened);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
    expect(rowsOf(device, trip)).toHaveLength(0);
  });

  it("sends nothing for a trip the phone has moved off until the server has said how that trip stands", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0: this trip never meets a conflict
    await drive(device, runtime, 2); // two points not sent yet
    const uploads = pingCalls(device).length;
    void runtime;
    // The app is closed. The trip is ended on another device and seals, and the next
    // trip starts there. The new process moves on to that trip, but can't read the
    // state of the one it left.
    trip.status = "sealed";
    const next = device.backend.startTripElsewhere(user.id);
    device.backend.unreachable = new RegExp(`/trips/${trip.id}$`);
    const reopened = boot(device);
    await reopened.foreground();
    expect(engineOf(reopened).getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true });
    // An upload for the old trip, as a location callback from before the move starts
    // one: its points are not sent into the sealed trip as late evidence.
    await engineOf(reopened).flush(trip.id);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(kindsOf(device, trip)).toContain("pending");

    // Once that trip's state can be read, what is left of it goes, unsent.
    device.backend.unreachable = null;
    await minuteLater(device, reopened);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0]);
    expect(rowsOf(device, trip)).toHaveLength(0);
  });

  it("sends no End again after a restart when the trip had ended elsewhere and that could not be saved", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0: this trip never renumbers
    // The last points can't be sent, and End is confirmed and frozen offline.
    device.backend.online = false;
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    // Another device ends the trip. Back online this phone's End is refused, the
    // trip's own state shows that it ended some other way, and the phone can't save that.
    trip.status = "ended";
    device.backend.online = true;
    const disk = failDeletingBatches(device);
    await minuteLater(device, runtime);
    expect(engine.getState().trip).toEqual(expect.objectContaining({ id: trip.id }));
    expect(kindsOf(device, trip)).toContain("batch");
    const writes = tripWrites(device).length;

    // Killed there. The phone can save again, but for now the next process can't learn
    // what trip is open, or read this trip's own state: nothing is sent on a guess.
    disk.mockRestore();
    device.backend.unreachable = /\/trips\/(current|[0-9a-f-]{36})$/;
    const reopened = boot(device);
    await reopened.foreground();
    expect(tripWrites(device)).toHaveLength(writes);
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: trip.id },
      authorityUncertain: true,
      error: copy.TRIP_STATUS_UNCONFIRMED,
    });
    expect(kindsOf(device, trip)).toContain("batch");

    // The trip's own state can be read before the open trip can. It ended without this
    // phone's End, so that End is never sent again, and what the phone held for the
    // trip is deleted with the points that End declared.
    device.backend.unreachable = /\/trips\/current$/;
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: null,
      authorityUncertain: false,
      notices: [{ id: `ended-elsewhere:${trip.id}`, kind: "message", text: copy.ENDED_ELSEWHERE }],
    });

    // The other device's End becomes final: still nothing from here.
    device.backend.unreachable = null;
    trip.status = "sealed";
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0]);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
  });

  it("does not send an End that had passed its check when the phone stops being able to save before it leaves the phone", async () => {
    const device = createDevice();
    const { user, runtime, engine } = await startedTrip(device);
    // An earlier trip leaves a notice for the driver to clear.
    await drive(device, runtime, 2);
    await drive(device, runtime, 1, { speed: 500 });
    await endTrip(runtime);
    const [notice] = engine.getState().notices;
    expect(notice).toBeDefined();
    await engine.start(ASSIGNMENT_ID);
    await drive(device, runtime, 3);
    const trip = device.backend.activeTrip(user.id)!;
    const ends = device.backend.callsTo("/end").length;
    const reconciles = device.backend.callsTo("/reconcile").length;
    await engine.requestEnd();
    // The driver says yes. The End is checked and handed to the API client, which is
    // still waiting (as it does for the sign-in token) before it sends...
    let letGo = () => {};
    let reach = () => {};
    const waiting = new Promise<void>((resolve) => (letGo = resolve));
    const reached = new Promise<void>((resolve) => (reach = resolve));
    runtime.session.api.use({
      async onRequest({ request }) {
        if (!request.url.endsWith("/end")) return;
        reach();
        await waiting;
      },
    });
    const confirming = engine.confirmEnd();
    await reached;
    // ...when the driver clears that notice, and the phone can't save that. Clearing a
    // notice does not wait its turn behind the End.
    device.store.failWrites = new Error("database or disk is full");
    await engine.dismissNotice(notice!.id);
    device.store.failWrites = null;
    expect(engine.getState().storageReady).toBe(false);
    // The client is ready to send. The End is not sent: nothing reaches the server.
    letGo();
    await confirming;
    await settle(runtime);
    expect(device.backend.callsTo("/end")).toHaveLength(ends);
    expect(device.backend.callsTo("/reconcile")).toHaveLength(reconciles);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
    expect(engine.getState()).toMatchObject({
      authorityUncertain: true,
      endConfirmation: null,
      busy: false,
      storageReady: false,
    });

    // Nothing is sent on the clock either, until the phone is seen to save again.
    const writes = tripWrites(device).length;
    await minuteLater(device, runtime);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(trip.status).toBe("active");
    // Once it can, this phone's own End goes out and the trip seals.
    await runtime.foreground();
    await settle(runtime);
    expect(trip.status).toBe("sealed");
    expect(engine.getState()).toMatchObject({ trip: null, storageReady: true });
  });

  it("still ends a trip that renumbered once, after a restart with its End frozen: the owner's phone is not held back", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0); // one stale write from elsewhere, and no more
    await drive(device, runtime, 3); // one resync, resent as 1
    // The last points can't be sent, and End is confirmed and frozen offline.
    device.backend.online = false;
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    const frozen = device.backend.callsTo("/end")[0]!.body;

    // A new process, back online: the trip is still open and no other device holds a
    // number this phone declared, so the End goes out as frozen and the backlog follows.
    const reopened = boot(device);
    device.backend.online = true;
    await reopened.foreground();
    await settle(reopened);
    expect(device.backend.callsTo("/end").at(-1)!.body).toBe(frozen);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.batches.reduce((sum, batch) => sum + batch.submitted, 0)).toBe(7);
    expect(trip.status).toBe("sealed");
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, captureStop: null });
    expect(device.alerts.shown).not.toContain("another_device");
  });

  it("uploads straight away after a restart on a trip that never met a conflict, without reading its receipts or its state first", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    device.backend.failNext("/pings", "network");
    await drive(device, runtime, 3); // batch 1 never reaches the server
    const reopened = boot(device);
    const before = device.backend.calls.length;
    await reopened.foreground();
    const asked = device.backend.calls.slice(before).map((call) => call.path);
    // The batch is sent again with no receipts or trip state read to clear it.
    expect(asked.filter((path) => path.endsWith("/evidence"))).toHaveLength(0);
    expect(asked.filter((path) => path.endsWith(`/trips/${trip.id}`))).toHaveLength(0);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
    expect(engineOf(reopened).getState()).toMatchObject({ captureStop: null, bufferedCount: 0 });
  });

  /** What the phone has saved, read as a new run of the app reads it. */
  async function saved(device: Device, driverId: string) {
    return openPingQueue({ driverId, store: device.store, secrets: device.secrets, random: nodeRandom });
  }
  const stateReads = (device: Device, trip: FakeTrip) =>
    device.backend.calls.filter((call) => call.method === "GET" && call.path.endsWith(`/trips/${trip.id}`));

  it("does not come back, after a restart, on a trip it left for one started on another device", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    await drive(device, runtime, 2); // two points not sent yet
    await uploadAt(device, trip, 1); // another device writes the number they will get
    void runtime;
    // The driver's next trip is open on that device, and the server names it.
    const next = nextTripNamedFirst(device, user.id, trip);
    // A new run moves on to that trip, and saves that it has left this one. Then what
    // it holds for this one, which still reads as open, is refused. It is the first
    // conflict on a trip the phone has left, so that trip is stopped; but the phone
    // can't save the stop.
    const disk = failDeletingBatches(device);
    const second = boot(device);
    await second.start();
    await settle(second);
    const engine = engineOf(second);
    expect(engine.getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true });
    // Leaving the trip was saved as the phone moved on.
    expect((await (await saved(device, user.id)).driverState()).activeTrip).toBeNull();
    expect(engine.getState().storageReady).toBe(false);
    expect(kindsOf(device, trip)).toContain("batch");
    expect((await (await saved(device, user.id)).meta(trip.id)).app?.stop).toBeUndefined();
    const writes = tripWrites(device).length;

    // Killed there, with the stop lost. The trip is ended on that device and seals.
    // The next run can't learn what trip is open. It is not on the trip it left, so
    // the upload clock sends nothing into it.
    disk.mockRestore();
    trip.status = "sealed";
    device.backend.unreachable = /\/trips\/current$/;
    const third = boot(device);
    await third.start();
    await settle(third);
    expect(engineOf(third).getState().trip).toBeNull();
    device.clock.advance(16_000);
    await third.tick();
    expect(tripWrites(device)).toHaveLength(writes);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    // It is an earlier trip now: its own state says it is over, and it leaves the phone.
    await minuteLater(device, third);
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(tripWrites(device)).toHaveLength(writes);
  });

  it("sends nothing for the trip the saved record names, after a restart, until the server has said it is still open", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    device.backend.failNext("/pings", "network");
    await drive(device, runtime, 3); // batch 1 never reaches the server
    await uploadAt(device, trip, 1); // another device writes that number
    void runtime;
    // The trip is ended on that device and seals, and the next trip starts there.
    trip.status = "sealed";
    const next = device.backend.startTripElsewhere(user.id);
    // The disk is full when a new run moves on, so leaving the trip can't be saved.
    device.store.failWrites = new Error("database or disk is full");
    const second = boot(device);
    await second.start();
    await settle(second);
    expect(engineOf(second).getState()).toMatchObject({ trip: { id: next.id }, storageReady: false });
    expect((await (await saved(device, user.id)).driverState()).activeTrip).toMatchObject({ id: trip.id });
    expect(kindsOf(device, trip)).toContain("batch");
    const writes = tripWrites(device).length;

    // Killed there. The next run finds the old trip in its saved record, with no stop,
    // no frozen End and no renumbering, and can't learn what trip is open. That record
    // alone clears nothing: the trip's own state is read, and it is over.
    device.store.failWrites = null;
    device.backend.unreachable = /\/trips\/current$/;
    const third = boot(device);
    await third.start();
    await settle(third);
    expect(engineOf(third).getState()).toMatchObject({ trip: { id: trip.id }, captureStop: null });
    const asked = stateReads(device, trip).length;
    device.clock.advance(16_000);
    await third.tick();
    expect(stateReads(device, trip)).toHaveLength(asked + 1);
    expect(tripWrites(device)).toHaveLength(writes);
    // Nor is anything sent while that state can't be read either.
    device.backend.unreachable = /\/trips\/(current|[0-9a-f-]{36})$/;
    device.clock.advance(16_000);
    await third.tick();
    expect(tripWrites(device)).toHaveLength(writes);
    expect(kindsOf(device, trip)).toContain("batch");

    // Once the server is heard, the phone moves on again, and this time saves it.
    device.backend.unreachable = null;
    await minuteLater(device, third);
    expect(engineOf(third).getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true });
    expect((await (await saved(device, user.id)).driverState()).activeTrip).toBeNull();
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
  });

  it("still uploads after a restart before the open trip can be asked for, once the trip's own state says it is open", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    device.backend.failNext("/pings", "network");
    await drive(device, runtime, 3); // batch 1 never reaches the server
    // A new run that can reach neither answer sends nothing on its saved record alone.
    device.backend.unreachable = /\/trips\/(current|[0-9a-f-]{36})$/;
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    const uploads = pingCalls(device).length;
    device.clock.advance(16_000);
    await reopened.tick();
    expect(pingCalls(device)).toHaveLength(uploads);
    // The trip's own state can be read: it is still open, and that is asked once.
    device.backend.unreachable = /\/trips\/current$/;
    const asked = stateReads(device, trip).length;
    device.clock.advance(16_000);
    await reopened.tick();
    expect(stateReads(device, trip)).toHaveLength(asked + 1);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
    await drive(device, reopened, 3);
    expect(stateReads(device, trip)).toHaveLength(asked + 1);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(engineOf(reopened).getState()).toMatchObject({ captureStop: null, bufferedCount: 0 });
  });

  it("sends nothing more for a trip from the step the server names another one, even while the recorder is still being switched off", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    device.backend.failNext("/pings", "network");
    await drive(device, runtime, 3); // batch 1 never reaches the server
    await drive(device, runtime, 2); // two more points, not cut into a batch yet
    const uploads = pingCalls(device).length;
    void runtime;
    const slow = slowAnswers(device);
    const current = slow((call) => call.path.endsWith("/trips/current"));
    // The server's answer that the trip is still open is slow to come back.
    const stillOpen = slow((call) => call.method === "GET" && call.path.endsWith(`/trips/${trip.id}`), true);
    // A new run asks what trip is open. Meanwhile a location callback asks for an upload.
    const reopened = boot(device);
    const starting = reopened.start();
    await current.reached;
    const engine = engineOf(reopened);
    const uploading = engine.flush(trip.id);
    await Promise.race([stillOpen.reached, soon()]);
    // The trip is ended on another device and seals, and the next trip starts there.
    // The phone learns of it, and is still switching its recorder off...
    trip.status = "sealed";
    const next = device.backend.startTripElsewhere(user.id);
    const recorder = holdRecorderOff(device);
    current.open();
    await recorder.begun;
    // ...when everything that upload could have been waiting for is answered. Nothing
    // is sent for the trip the phone has left.
    stillOpen.open();
    await soon();
    expect(pingCalls(device)).toHaveLength(uploads);
    recorder.done();
    await Promise.all([starting, uploading]);
    await settle(reopened);
    await minuteLater(device, reopened);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(engine.getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true });
    expect(rowsOf(device, trip)).toHaveLength(0);
  });

  it("does not renumber a trip from the step the server names another one, when the receipts for its first conflict arrive while the recorder is being switched off", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    await drive(device, runtime, 2); // two points not sent yet
    await uploadAt(device, trip, 1); // another device writes the number they will get
    void runtime;
    const slow = slowAnswers(device);
    const current = slow((call) => call.path.endsWith("/trips/current"));
    const receipts = slow((call) => call.path.endsWith("/evidence"));
    // A new run asks what trip is open. Meanwhile a location callback asks for an upload.
    const reopened = boot(device);
    const starting = reopened.start();
    await current.reached;
    const engine = engineOf(reopened);
    const uploading = engine.flush(trip.id);
    await Promise.race([receipts.reached, soon()]);
    const uploads = pingCalls(device).length;
    // The trip is ended on that device and seals, and the next trip starts there. The
    // phone learns of it, and is still switching its recorder off...
    trip.status = "sealed";
    const next = device.backend.startTripElsewhere(user.id);
    const recorder = holdRecorderOff(device);
    current.open();
    await recorder.begun;
    // ...when the server's receipts for that trip can be read. No batch of the trip the
    // phone has left is given a new number, and none is sent.
    receipts.open();
    await soon();
    expect((await (await saved(device, user.id)).meta(trip.id)).app?.resyncs).toBeUndefined();
    expect(pingCalls(device)).toHaveLength(uploads);
    recorder.done();
    await Promise.all([starting, uploading]);
    await settle(reopened);
    await minuteLater(device, reopened);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
    expect(next.batches).toHaveLength(0);
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(engine.getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true });
  });

  it("does not renumber a trip from the step the server says no trip is open, when the receipts for its first conflict arrive while the recorder is being switched off", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    await drive(device, runtime, 2); // two points not sent yet
    await uploadAt(device, trip, 1); // another device writes the number they will get
    void runtime;
    const slow = slowAnswers(device);
    const current = slow((call) => call.path.endsWith("/trips/current"));
    const receipts = slow((call) => call.path.endsWith("/evidence"));
    // A new run asks what trip is open. Meanwhile a location callback asks for an upload.
    const reopened = boot(device);
    const starting = reopened.start();
    await current.reached;
    const engine = engineOf(reopened);
    const uploading = engine.flush(trip.id);
    await Promise.race([receipts.reached, soon()]);
    const uploads = pingCalls(device).length;
    // The trip is ended on that device and seals: no trip is open. The phone learns of
    // it, and is still switching its recorder off...
    trip.status = "sealed";
    const recorder = holdRecorderOff(device);
    current.open();
    await recorder.begun;
    // ...when the server's receipts for that trip can be read. No batch of the trip the
    // phone has left is given a new number, and none is sent.
    receipts.open();
    await soon();
    expect((await (await saved(device, user.id)).meta(trip.id)).app?.resyncs).toBeUndefined();
    expect(pingCalls(device)).toHaveLength(uploads);
    recorder.done();
    await Promise.all([starting, uploading]);
    await settle(reopened);
    await minuteLater(device, reopened);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(engine.getState()).toMatchObject({ trip: null, startedElsewhere: false });
  });

  it("records and sends nothing for another device's trip from a fix that arrives while the phone is moving on to it", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    void runtime;
    // The trip is ended on another device and seals, and the next trip starts there.
    trip.status = "sealed";
    const next = device.backend.startTripElsewhere(user.id);
    const current = slowAnswers(device)((call) => call.path.endsWith("/trips/current"));
    const reopened = boot(device);
    const starting = reopened.start();
    await current.reached;
    const engine = engineOf(reopened);
    // From here the phone's recorder hands over a fix at every step of the move: each
    // time storage is read or written, and while the recorder is being switched off.
    let moving = true;
    let delivering = false;
    let delivered = 0;
    const deliver = async () => {
      if (!moving || delivering || delivered >= 12) return;
      delivering = true;
      delivered += 1;
      device.clock.advance(16_000);
      void engine.handleFixes([fixAt(device.clock)]);
      await soon(5);
      delivering = false;
    };
    const store = device.store;
    const get = store.get.bind(store);
    const list = store.list.bind(store);
    const commit = store.commit.bind(store);
    const reads = [
      jest.spyOn(store, "get").mockImplementation(async (...args) => (await deliver(), get(...args))),
      jest.spyOn(store, "list").mockImplementation(async (...args) => (await deliver(), list(...args))),
      jest.spyOn(store, "commit").mockImplementation(async (...args) => (await deliver(), commit(...args))),
    ];
    const stop = device.capture.stop.bind(device.capture);
    device.capture.stop = async () => (await deliver(), stop());
    current.open();
    await starting;
    await settle(reopened);
    moving = false;
    await soon();
    reads.forEach((spy) => spy.mockRestore());
    device.capture.stop = stop;
    expect(delivered).toBeGreaterThan(0);
    // The phone is on the other device's trip, which is not its to record. Not one of
    // those fixes was saved onto that trip, and nothing was sent into it.
    expect(engine.getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true, capture: "off" });
    expect(rowsOf(device, next).filter((row) => row.kind === "pending" || row.kind === "batch")).toHaveLength(0);
    expect(next.batches).toHaveLength(0);
    await minuteLater(device, reopened);
    expect(next.batches).toHaveLength(0);
  });

  it("records nothing when the trip it could not end is over and another device's trip is open", async () => {
    const device = createDevice();
    const { user, runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    await engine.requestEnd();
    // The driver says yes, but the End can't be frozen: the disk is full.
    device.store.failWrites = new Error("database or disk is full");
    await engine.confirmEnd();
    expect(engine.getState()).toMatchObject({ storageReady: false, error: copy.END_STORAGE_FAILED });
    expect(device.backend.callsTo("/end")).toHaveLength(0);
    // Meanwhile the trip is ended on another device and seals, and the next one starts there.
    trip.status = "sealed";
    const next = device.backend.startTripElsewhere(user.id);
    device.store.failWrites = null;
    const starts = device.capture.starts;
    await runtime.foreground();
    // No End was ever declared, and the open trip is not the one this phone was ending.
    // It is another device's: nothing is recorded here.
    expect(engine.getState()).toMatchObject({
      trip: { id: next.id },
      startedElsewhere: true,
      capture: "off",
      error: undefined,
    });
    await engine.resume();
    await drive(device, runtime, 3);
    expect(device.capture.starts).toBe(starts);
    expect(rowsOf(device, next)).toHaveLength(0);
    expect(next.batches).toHaveLength(0);
    // Leaving the old trip was saved, and what was left of it has gone.
    expect((await (await saved(device, user.id)).driverState()).activeTrip).toBeNull();
    expect(rowsOf(device, trip)).toHaveLength(0);
    expect(device.backend.callsTo("/end")).toHaveLength(0);
  });

  it("stops, rather than repairing the End, when the repair would renumber a refused batch on a trip that has renumbered", async () => {
    const device = createDevice();
    const { user, runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    // The next batch is refused for good, and is kept only to be declared at End...
    device.backend.failNext("/pings", { status: 400, code: "INVALID_SPEED" });
    await drive(device, runtime, 3);
    expect(engine.getState()).toMatchObject({ deadLetterCount: 1, bufferedCount: 0, captureStop: null });
    // ...and another device writes the number it was given.
    await uploadAt(device, trip, 2);
    await engine.requestEnd();
    expect(engine.getState().endConfirmation?.complete).toBe(false);
    // The driver says yes. The End is refused as a mismatch. Repairing it would move
    // that refused batch to a new number: a second conflict on this trip, so it stops.
    await engine.confirmEnd();
    await settle(runtime);
    expect(device.backend.callsTo("/end")).toHaveLength(1);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", error: copy.ANOTHER_DEVICE });
    expect(device.alerts.shown).toContain("another_device");
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
    // The refused batch still sits at the number where the two collided.
    const queue = await saved(device, user.id);
    expect(await queue.listDeadLetters(trip.id)).toMatchObject([{ cutSeq: 2 }]);
    expect((await queue.meta(trip.id)).app).toMatchObject({ resyncs: 1, stop: "another_device" });

    // No later End repairs its way past the other device, restart or not.
    const writes = tripWrites(device).length;
    await minuteLater(device, runtime);
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
  });

  it("stops a trip the phone has moved off at its first conflict, instead of renumbering it", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    await drive(device, runtime, 2); // two points not sent yet
    await uploadAt(device, trip, 1); // another device writes the number they will get
    const uploads = pingCalls(device).length;
    void runtime;
    // The driver's next trip is open on that device, and the server names it.
    const next = nextTripNamedFirst(device, user.id, trip);
    // A new run moves on to that trip, then sends what it holds for the one it left,
    // which still reads as open. The upload is refused: the trip's first conflict, met
    // once the phone is off the trip.
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    const engine = engineOf(reopened);
    expect(engine.getState()).toMatchObject({ trip: { id: next.id }, startedElsewhere: true });
    // The phone is no longer on the trip, so its batch is not given a new number: the
    // trip is stopped, and what it held is deleted.
    expect(pingCalls(device)).toHaveLength(uploads + 1);
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    const app = (await (await saved(device, user.id)).meta(trip.id)).app;
    expect(app).toMatchObject({ stop: "another_device", withheld: true });
    expect(app?.resyncs).toBeUndefined();

    // The other device ends that trip and it seals.
    trip.status = "sealed";
    await minuteLater(device, reopened);
    expect(pingCalls(device)).toHaveLength(uploads + 1);
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
    expect(next.batches).toHaveLength(0);
    expect(rowsOf(device, trip)).toHaveLength(0);
  });

  it("finds the other device at the number of a batch the server refused for good, after a restart, before anything is uploaded", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    // The server refuses the next batch for good. The phone keeps it, at number 2, to
    // declare at End.
    device.backend.failNext("/pings", { status: 400, code: "INVALID_SPEED" });
    await drive(device, runtime, 3);
    const queue = await saved(device, user.id);
    expect((await queue.listDeadLetters(trip.id)).map((refused) => refused.cutSeq)).toEqual([2]);
    // Another device then writes that number.
    await uploadAt(device, trip, 2);
    await drive(device, runtime, 2); // two points not sent yet
    const writes = tripWrites(device).length;

    // The app is killed. The next run reads the server's receipts before it uploads:
    // another device holds a number this phone has given out.
    const reopened = boot(device);
    await reopened.foreground();
    await settle(reopened);
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(engineOf(reopened).getState()).toMatchObject({
      captureStop: "another_device",
      capture: "stopped",
      bufferedCount: 0,
    });
    expect(device.alerts.shown).toContain("another_device");
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
    expect((await (await saved(device, user.id)).meta(trip.id)).app).toMatchObject({
      resyncs: 1,
      stop: "another_device",
    });
  });

  it("never sends the points it held when the phone can't delete them, not even after a restart", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await uploadAt(device, trip, 0);
    await drive(device, runtime, 3); // one resync, resent as 1
    await uploadAt(device, trip, 2);
    await drive(device, runtime, 2); // two points not sent yet
    // The phone can't make a commit that only deletes held batches, as when the disk
    // is full: the stop for another device is not saved.
    const commit = device.store.commit.bind(device.store);
    const disk = jest.spyOn(device.store, "commit").mockImplementation(async (writes) => {
      const batchRows = writes.filter((write) =>
        (write.type === "put" ? write.record.storageKey : write.storageKey).includes("\u001fbatch\u001f"),
      );
      if (batchRows.length > 0 && batchRows.every((write) => write.type === "delete"))
        throw new Error("database or disk is full");
      return commit(writes);
    });
    await engine.flush(trip.id);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", storageReady: false });
    expect(kindsOf(device, trip)).toContain("batch");
    const writes = tripWrites(device).length;
    // The driver opens the app. The stop still can't be saved: the trip stays stopped.
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({ captureStop: "another_device" });
    expect(tripWrites(device)).toHaveLength(writes);

    // Killed there. The next run still finds the other device at the number its batch
    // was sent under, and sends nothing.
    disk.mockRestore();
    const reopened = boot(device);
    await reopened.foreground();
    await settle(reopened);
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(engineOf(reopened).getState()).toMatchObject({ captureStop: "another_device", bufferedCount: 0 });
    expect(kindsOf(device, trip)).toEqual(["meta", "receipt"]);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1, 2]);
  });

  it("records nothing when the phone has no record that the trip its saved state names is its own", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    void runtime;
    // The trip's own record is lost; the driver's saved state still names the trip.
    await device.store.commit(
      rowsOf(device, trip).map((row) => ({ type: "delete" as const, table: "records" as const, storageKey: row.storageKey })),
    );
    expect((await (await saved(device, user.id)).driverState()).activeTrip).toMatchObject({ id: trip.id });
    // A new run, with no connection, does not take the trip for its own.
    device.backend.online = false;
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    const engine = engineOf(reopened);
    expect(engine.getState()).toMatchObject({ trip: { id: trip.id }, startedElsewhere: true });
    const starts = device.capture.starts;
    await engine.resume();
    await drive(device, reopened, 3);
    expect(device.capture.starts).toBe(starts);
    expect(rowsOf(device, trip).filter((row) => row.kind === "pending" || row.kind === "batch")).toHaveLength(0);
    // Back online it is the same: the trip is not recorded here.
    device.backend.online = true;
    await reopened.foreground();
    await settle(reopened);
    expect(engine.getState()).toMatchObject({ trip: { id: trip.id }, startedElsewhere: true });
    await drive(device, reopened, 3);
    expect(trip.batches).toHaveLength(0);
  });
});

describe("one lane", () => {
  it("runs a location callback's upload, the clock's upload and an End one after another, never inside each other", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    // Every upload and every End, as the screen is told they begin and end.
    const trace: string[] = [];
    let last = engine.getState();
    engine.subscribe((state) => {
      if (state.isSending !== last.isSending) trace.push(state.isSending ? "upload begins" : "upload ends");
      if (state.busy !== last.busy) trace.push(state.busy ? "End begins" : "End ends");
      last = state;
    });
    await drive(device, runtime, 2);
    // A location callback's upload is slow to reach the server.
    const upload = holdNext(device, (call) => call.path.endsWith("/pings"));
    device.clock.advance(5_000);
    const first = runtime.onLocations([fixAt(device.clock)]);
    await upload.arrived;
    // Meanwhile another fix arrives: it is saved at once, without waiting for a turn.
    device.clock.advance(5_000);
    await runtime.onLocations([fixAt(device.clock)]);
    const pending = () => device.store.dump().filter((row) => row.tripId === trip.id && row.kind === "pending");
    expect(pending()).toHaveLength(1);
    // The clock asks for its upload, and the driver taps End. Both wait: neither
    // sends, stops the recorder or shows anything while the first upload is under way.
    device.clock.advance(16_000);
    const ticking = runtime.tick();
    await soon();
    const ending = engine.requestEnd();
    await soon();
    expect(trace).toEqual(["upload begins"]);
    expect(pingCalls(device)).toHaveLength(1);
    expect(engine.getState()).toMatchObject({ busy: false, endConfirmation: null });
    expect({ ...device.capture }).toMatchObject({ running: true, stops: 0 });

    // The first upload is answered. Then each has its turn, in the order asked for:
    // the clock's upload from start to finish, then the End with its own upload.
    upload.release();
    await Promise.all([first, ticking, ending]);
    expect(trace).toEqual([
      "upload begins",
      "upload ends",
      "upload begins",
      "upload ends",
      "End begins",
      "upload begins",
      "upload ends",
      "End ends",
    ]);
    expect(pingCalls(device).map(bodyOf).map((batch) => batch.pings.length)).toEqual([3, 1]);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
    expect(engine.getState().endConfirmation).toEqual({ complete: true, message: copy.END_CONFIRM_COMPLETE });
  });

  it("holds back one upload, not one for every fix and tick, behind a slow one, and loses no fix meanwhile", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    const upload = holdNext(device, (call) => call.path.endsWith("/pings"));
    device.clock.advance(5_000);
    const first = runtime.onLocations([fixAt(device.clock)]);
    await upload.arrived;
    // Four fixes arrive, each one due an upload, and the clock ticks twice.
    const waiting: Promise<void>[] = [];
    for (let fix = 0; fix < 4; fix += 1) {
      device.clock.advance(16_000);
      waiting.push(runtime.onLocations([fixAt(device.clock)]));
      await soon(10);
    }
    waiting.push(runtime.tick(), runtime.tick());
    await soon();
    expect(pingCalls(device)).toHaveLength(1);
    expect(device.store.dump().filter((row) => row.tripId === trip.id && row.kind === "pending")).toHaveLength(4);
    upload.release();
    await Promise.all([first, ...waiting]);
    await settle(runtime);
    // One more upload carries every fix that was saved while the first was under way.
    expect(pingCalls(device).map(bodyOf).map((batch) => batch.pings.length)).toEqual([3, 4]);
    expect(
      pingCalls(device)
        .map(bodyOf)
        .flatMap((batch) => batch.pings.map((ping) => ping.sequence_number)),
    ).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(engine.getState()).toMatchObject({ syncedCount: 7, bufferedCount: 0 });
  });
});

describe("End", () => {
  it("ends a clean trip as complete, seals it and removes it from the phone", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 7);
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).toEqual({
      complete: true,
      message: copy.END_CONFIRM_COMPLETE,
    });
    expect(device.capture.running).toBe(false);
    await engine.confirmEnd();
    expect(trip.status).toBe("sealed");
    expect(trip.manifest).toMatchObject({ complete: true, ping_count: 7 });
    expect(engine.getState()).toMatchObject({ trip: null, capture: "off", authorityUncertain: false });
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
  });

  it("carries on recording at once when the driver cancels, even offline", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    device.backend.online = false;
    await engine.requestEnd();
    expect(engine.getState().endConfirmation?.complete).toBe(true);
    await engine.cancelEnd();
    expect(engine.getState()).toMatchObject({ endConfirmation: null, capture: "running" });
    expect(device.capture.running).toBe(true);
    device.backend.online = true;
    await drive(device, runtime, 3);
    expect(trip.status).toBe("active");
    expect(manifestBatches(trip)).toHaveLength(2);
  });

  it("ends offline with a frozen manifest, then finishes by itself when back online", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    device.backend.online = false;
    await drive(device, runtime, 4);
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).toEqual({
      complete: false,
      message: copy.END_CONFIRM_INCOMPLETE,
    });
    await engine.confirmEnd();
    expect(engine.getState()).toMatchObject({
      authorityUncertain: true,
      error: copy.TRIP_STATUS_UNCONFIRMED,
      trip: { id: trip.id },
    });
    expect(trip.status).toBe("active");
    // Nothing more is recorded after End.
    await drive(device, runtime, 2);
    const frozen = device.backend.callsTo("/end")[0]!.body;

    device.backend.online = true;
    await minuteLater(device, runtime);
    expect(trip.status).toBe("sealed");
    expect(trip.manifest!.ping_count).toBe(7);
    // Every later attempt sent the manifest exactly as frozen.
    for (const call of device.backend.callsTo("/end")) expect(call.body).toBe(frozen);
    expect(engine.getState().trip).toBeNull();
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
  });

  it("reconciles a lost End reply instead of ending twice", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 6);
    await engine.requestEnd();
    device.backend.failNext("/end", "lost_reply");
    await engine.confirmEnd();
    expect(device.backend.callsTo("/end")).toHaveLength(1);
    expect(device.backend.callsTo("/evidence/reconcile")).toHaveLength(1);
    expect(trip.status).toBe("sealed");
    expect(engine.getState()).toMatchObject({ trip: null, authorityUncertain: false });
  });

  it("retries a frozen End first after the app was killed", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 5);
    device.backend.online = false;
    await engine.requestEnd();
    await engine.confirmEnd();
    const frozen = device.backend.callsTo("/end")[0]!.body;

    const reopened = boot(device); // a new process on the same phone
    device.backend.online = true;
    const before = device.backend.calls.length;
    await reopened.foreground();
    await settle(reopened);
    const after = device.backend.calls.slice(before).map((call) => call.path);
    // The End is resent, byte for byte, before any upload.
    expect(after.indexOf(`/api/v1/driver/trips/${trip.id}/end`)).toBeLessThan(
      after.indexOf(`/api/v1/driver/trips/${trip.id}/pings`),
    );
    expect(device.backend.callsTo("/end").at(-1)!.body).toBe(frozen);
    expect(trip.status).toBe("sealed");
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, capture: "off" });
    expect(device.capture.starts).toBe(1); // recording was never switched back on
  });

  it("keeps a merely ended trip on the phone until the server's outcome is final", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    device.backend.failNext("/pings", { status: 422, code: "SOME_REFUSAL" });
    await drive(device, runtime, 3); // dead-lettered: declared but never delivered
    await drive(device, runtime, 3);
    await engine.requestEnd();
    expect(engine.getState().endConfirmation?.complete).toBe(false);
    await engine.confirmEnd();
    expect(trip.status).toBe("ended");
    expect(engine.getState()).toMatchObject({ trip: { id: trip.id }, authorityUncertain: true });
    expect(device.store.dump().some((row) => row.tripId === trip.id)).toBe(true);

    await minuteLater(device, runtime);
    expect(device.store.dump().some((row) => row.tripId === trip.id)).toBe(true);

    // The server closes its recovery window and states the final outcome.
    trip.graceExpired = true;
    await minuteLater(device, runtime);
    expect(trip.adjudicated).toBe(true);
    expect(engine.getState().trip).toBeNull();
    expect(engine.getState().notices.map((notice) => notice.text)).toContain(copy.EARLIER_INCOMPLETE);
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
  });

  it.each([
    [
      "a point was rejected",
      async (device: Device, runtime: DriverRuntime) => {
        await drive(device, runtime, 2);
        await drive(device, runtime, 1, { speed: 500 });
      },
    ],
    [
      "a batch is dead",
      async (device: Device, runtime: DriverRuntime) => {
        device.backend.failNext("/pings", { status: 400, code: "SOME_REFUSAL" });
        await drive(device, runtime, 3);
      },
    ],
    [
      "location permission was lost mid-trip",
      async (device: Device, runtime: DriverRuntime) => {
        await drive(device, runtime, 3);
        device.capture.ready.preciseLocation = false;
        await runtime.foreground();
        device.capture.ready.preciseLocation = true;
        await engineOf(runtime).resume();
      },
    ],
    [
      "the phone's location was switched off mid-trip",
      async (device: Device, runtime: DriverRuntime) => {
        await drive(device, runtime, 3);
        device.capture.ready.locationServices = false;
        await runtime.foreground();
        device.capture.ready.locationServices = true;
      },
    ],
  ])("declares the trip not complete when %s", async (_name, scenario) => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await scenario(device, runtime);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    expect(engine.getState().endConfirmation?.complete).toBe(false);
    await engine.confirmEnd();
    expect(trip.manifest!.complete).toBe(false);
  });

  it("rebuilds the manifest from the server's receipts when End is refused as a mismatch", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    // The server holds a batch this phone has no record of.
    await device.backend.uploadElsewhere(trip, 1, [
      { recorded_at: new Date(device.clock.now()).toISOString(), lat: 6.4, lon: 3.3, accuracy_m: 5, speed_mps: null, heading_degrees: null, sequence_number: 3 },
    ]);
    await engine.requestEnd();
    await engine.confirmEnd();
    expect(device.backend.callsTo("/end")).toHaveLength(2);
    expect(trip.status).toBe("sealed");
    expect(trip.manifest!.entries).toHaveLength(2);
  });

  it("is not offered while signed out", async () => {
    const device = createDevice();
    const { runtime, engine, trip, user } = await startedTrip(device);
    await drive(device, runtime, 3);
    user.sessionVersion += 1; // signed out everywhere, from the website
    await drive(device, runtime, 3);
    await settle(runtime);
    await engine.requestEnd();
    expect(engine.getState()).toMatchObject({ error: copy.SIGNED_OUT, endConfirmation: null });
    expect(trip.status).toBe("active");
    expect(device.capture.running).toBe(true);
  });
});

describe("server auto-end", () => {
  it("stops recording with the plain notice when uploads are refused as already ended", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await device.backend.autoEnd(trip);
    await drive(device, runtime, 3);
    await settle(runtime);
    expect(device.capture.running).toBe(false);
    expect(engine.getState()).toMatchObject({ trip: null, capture: "off", error: undefined });
    expect(engine.getState().notices).toEqual([
      { id: `auto-ended:${trip.id}`, kind: "auto_ended", text: copy.AUTO_ENDED_NOTICE },
    ]);
    // Ended by the server: the unsent points can never be added, so they are removed.
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
    // The notice survives a restart until the driver has seen it.
    const reopened = boot(device);
    await reopened.start();
    expect(engineOf(reopened).getState().notices).toHaveLength(1);
    await engineOf(reopened).dismissNotice(`auto-ended:${trip.id}`);
    const again = boot(device);
    await again.start();
    expect(engineOf(again).getState().notices).toHaveLength(0);
  });

  it("is a notice, not an error, when the driver taps End afterwards", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await device.backend.autoEnd(trip);
    await engine.requestEnd();
    await engine.confirmEnd();
    await settle(runtime);
    expect(engine.getState()).toMatchObject({ trip: null, error: undefined });
    expect(engine.getState().notices[0]?.kind).toBe("auto_ended");
  });

  it("finds out on the next open when nothing was left to send", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await device.backend.autoEnd(trip);
    const reopened = boot(device);
    await reopened.foreground();
    await settle(reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, capture: "off" });
    expect(engineOf(reopened).getState().notices[0]?.kind).toBe("auto_ended");
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
    void runtime;
  });
});

describe("earlier trips", () => {
  it("tells the driver once about rejected points of a sealed trip, then removes it", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    await drive(device, runtime, 1, { speed: 500 });
    await endTrip(runtime);
    expect(trip.status).toBe("sealed");
    expect(engine.getState().notices.map((notice) => notice.text)).toEqual([
      "Earlier location updates need checking: 1 not accepted, 0 waiting for review. The recorded speed was too high.",
    ]);
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
  });

  it("settles a trip whose End the server took while the app was closed, and reports its rejected points", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    await drive(device, runtime, 1, { speed: 500 });
    await engine.requestEnd();
    // The End arrives and ends the trip, but the phone hears nothing and is closed.
    device.backend.failNext("/end", "lost_reply");
    device.backend.failNext(new RegExp(`/trips/${trip.id}$`), "network");
    await engine.confirmEnd();
    expect(trip.status).toBe("ended");
    expect(engine.getState()).toMatchObject({ trip: { id: trip.id }, authorityUncertain: true });
    const uploads = pingCalls(device).length;
    const reopened = boot(device);
    await reopened.foreground();
    await settle(reopened);
    // Ended with this phone's own manifest: settled from here, with nothing resent.
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(trip.status).toBe("sealed");
    expect(engineOf(reopened).getState().trip).toBeNull();
    expect(engineOf(reopened).getState().notices.map((notice) => notice.text)).toEqual([
      "Earlier location updates need checking: 1 not accepted, 0 waiting for review. The recorded speed was too high.",
    ]);
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
  });

  it("drops a trip the server no longer has, without sending its frozen End's backlog anywhere", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    device.backend.online = false;
    await drive(device, runtime, 2);
    await engine.requestEnd();
    await engine.confirmEnd();
    const uploads = pingCalls(device).length;
    device.backend.trips.delete(trip.id);
    device.backend.online = true;
    await minuteLater(device, runtime);
    await minuteLater(device, runtime);
    expect(pingCalls(device)).toHaveLength(uploads);
    expect(engine.getState()).toMatchObject({ trip: null, notices: [], error: undefined });
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
  });

  it("reports an earlier trip the server refuses to settle once, not every minute", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    // The server takes the End, but this phone never hears back and is closed.
    device.backend.failNext("/end", "lost_reply");
    device.backend.failNext("/trips/current", "network");
    await engine.confirmEnd();
    trip.status = "ended"; // taken, but not settled
    trip.sealReason = null;
    const reopened = boot(device);
    // The server refuses to settle it, for good.
    device.backend.failNext("/evidence/reconcile", { status: 409, code: "TRIP_EVIDENCE_RECEIPT_INVALID" });
    await reopened.foreground();
    await settle(reopened);
    expect(engineOf(reopened).getState().error).toBe(copy.EARLIER_STILL_INCOMPLETE);
    const calls = device.backend.callsTo("/evidence/reconcile").length;
    expect(calls).toBe(1);
    await minuteLater(device, reopened);
    expect(device.backend.callsTo("/evidence/reconcile")).toHaveLength(calls);
  });

  it("does not settle an earlier trip when its upload finds that the phone can't read its storage", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    // The server takes the End, but this phone never hears back and is closed.
    device.backend.failNext("/end", "lost_reply");
    device.backend.failNext("/trips/current", "network");
    await engine.confirmEnd();
    trip.status = "ended"; // taken, and waiting to be settled
    trip.sealReason = null;
    const lookups = () =>
      device.backend.calls.filter((call) => call.method === "GET" && call.path.endsWith(`/trips/${trip.id}`));
    const asked = lookups().length;
    // In the next process the trip is an earlier one with nothing left to send. The
    // read of its queued batches, made once the server has been asked about it, fails.
    const list = device.store.list.bind(device.store);
    let failed = false;
    jest.spyOn(device.store, "list").mockImplementation(async (table, filter) => {
      if (!failed && filter.kind === "batch" && filter.tripId === trip.id && lookups().length > asked) {
        failed = true;
        throw new Error("disk I/O error");
      }
      return list(table, filter);
    });
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    expect(failed).toBe(true);
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: null,
      storageReady: false,
      error: copy.FLUSH_STORAGE_FAILED,
    });
    // Nothing is settled from a phone that can't read what it holds.
    expect(device.backend.callsTo("/evidence/reconcile")).toHaveLength(0);
    expect(trip.status).toBe("ended");
    expect(device.store.dump().some((row) => row.tripId === trip.id)).toBe(true);

    // Once the phone can read and save again, the trip is settled and removed.
    await reopened.foreground();
    await settle(reopened);
    expect(device.backend.callsTo("/evidence/reconcile")).toHaveLength(1);
    expect(trip.status).toBe("sealed");
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
    void runtime;
  });
});

describe("storage", () => {
  /** Every request that could add points to a trip, end it or settle it. */
  const tripWrites = (device: Device) =>
    device.backend.calls.filter(
      (call) => call.method === "POST" && /\/(pings|end|evidence\/reconcile)$/.test(call.path),
    );

  it("does not settle an earlier trip after a restart on a phone that can read its storage but not save", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    // The server takes the End, but this phone never hears back and is closed.
    device.backend.failNext("/end", "lost_reply");
    device.backend.failNext("/trips/current", "network");
    await engine.confirmEnd();
    trip.status = "ended"; // taken, and waiting to be settled
    trip.sealReason = null;
    const writes = tripWrites(device).length;
    // In the next process every read works and every write fails. The trip is no
    // longer open, and nothing is left to upload for it.
    device.store.failWrites = new Error("database or disk is full");
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    await minuteLater(device, reopened);
    // Nothing is settled from a phone that can't save what it did.
    expect(tripWrites(device)).toHaveLength(writes);
    expect(trip.status).toBe("ended");
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: null,
      storageReady: false,
      error: copy.STORAGE_UNAVAILABLE,
    });

    // Once the phone can save again, the trip is settled and removed, and letting it
    // go is saved too: signing out is allowed.
    device.store.failWrites = null;
    await reopened.foreground();
    await settle(reopened);
    expect(device.backend.callsTo("/evidence/reconcile")).toHaveLength(1);
    expect(trip.status).toBe("sealed");
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, storageReady: true, error: undefined });
    expect(await engineOf(reopened).signOutBlock()).toBeNull();
    void runtime;
  });

  it("does not resend a frozen End after a restart on a phone that can read its storage but not save", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    // End is confirmed and frozen offline: it never reached the server.
    device.backend.online = false;
    await engine.requestEnd();
    await engine.confirmEnd();
    device.backend.online = true;
    const writes = tripWrites(device).length;
    // In the next process every read works and every write fails, and the phone
    // can't learn what trip is open.
    device.store.failWrites = new Error("database or disk is full");
    device.backend.failNext("/trips/current", "network");
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    await minuteLater(device, reopened);
    expect(tripWrites(device)).toHaveLength(writes);
    expect(trip.status).toBe("active");
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: trip.id },
      authorityUncertain: true,
      storageReady: false,
      error: copy.STORAGE_UNAVAILABLE,
    });

    // Once the phone can save again, the End goes out and the trip seals.
    device.store.failWrites = null;
    await reopened.foreground();
    await settle(reopened);
    expect(trip.status).toBe("sealed");
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null, storageReady: true });
    void runtime;
  });

  it("stops recording, alerts and keeps earlier points when the phone can't save", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    device.store.failWrites = new Error("database or disk is full");
    await drive(device, runtime, 1);
    expect(engine.getState()).toMatchObject({
      storageReady: false,
      capture: "stopped",
      error: copy.CAPTURE_STORAGE_FAILED,
      syncedCount: 3,
    });
    expect(device.capture.running).toBe(false);
    expect(device.alerts.shown).toContain("storage");
    expect(trip.batches).toHaveLength(1);

    // Space is freed: the next open makes storage usable again, and the lost points
    // mean the trip can no longer be declared complete.
    device.store.failWrites = null;
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({ storageReady: true, capture: "needs_resume" });
    expect(engine.getState().faults).toContain("storage");
    await engine.resume();
    await drive(device, runtime, 3);
    await engine.requestEnd();
    expect(engine.getState().endConfirmation?.complete).toBe(false);
  });

  it("says so when the request to end can't be saved", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    device.store.failWrites = new Error("database or disk is full");
    await engine.confirmEnd();
    expect(engine.getState()).toMatchObject({ error: copy.END_STORAGE_FAILED, storageReady: false });
    expect(trip.status).toBe("active");
  });

  it("does not send End while the phone can't save", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).not.toBeNull();
    // Between the question and the driver's yes, an upload a location callback left
    // waiting finds that the phone can't read its storage.
    jest.spyOn(device.store, "list").mockRejectedValueOnce(new Error("disk I/O error"));
    await engine.flush(trip.id);
    expect(engine.getState()).toMatchObject({ storageReady: false, error: copy.FLUSH_STORAGE_FAILED });
    await engine.confirmEnd();
    expect(device.backend.callsTo("/end")).toHaveLength(0);
    expect(engine.getState()).toMatchObject({ error: copy.END_NOT_POSSIBLE, endConfirmation: null });
    expect(trip.status).toBe("active");
  });

  it("uploads nothing more once a point can't be saved, even with an upload already under way", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    const upload = holdNext(device, (call) => call.path.endsWith("/pings"));
    device.clock.advance(5_000);
    const first = runtime.onLocations([fixAt(device.clock)]); // 15 seconds in: upload starts
    await upload.arrived;
    // One more point is saved while that upload hangs. The next one can't be saved;
    // a moment later the phone has room again.
    device.clock.advance(5_000);
    await runtime.onLocations([fixAt(device.clock)]);
    device.store.failWrites = new Error("database or disk is full");
    device.clock.advance(5_000);
    await runtime.onLocations([fixAt(device.clock)]);
    device.store.failWrites = null;
    expect(engine.getState()).toMatchObject({ storageReady: false, capture: "stopped" });
    upload.release();
    await first;
    // The upload under way is settled; the point saved meanwhile stays on the phone.
    expect(pingCalls(device)).toHaveLength(1);
    expect(manifestBatches(trip).map((batch) => batch.submitted)).toEqual([3]);
    expect(engine.getState()).toMatchObject({ syncedCount: 3, bufferedCount: 1, storageReady: false });
  });

  it("does not settle the trip when the phone stops being able to read its storage while its End is being settled", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    // The server takes the End but its reply is lost, so the phone goes on to settle
    // it. The upload that comes first finds that the phone can't read its storage.
    device.backend.failNext("/end", "lost_reply");
    const list = device.store.list.bind(device.store);
    let failed = false;
    const disk = jest.spyOn(device.store, "list").mockImplementation(async (table, filter) => {
      if (!failed && filter.kind === "batch" && device.backend.callsTo("/end").length > 0) {
        failed = true;
        throw new Error("disk I/O error");
      }
      return list(table, filter);
    });
    await engine.confirmEnd();
    expect(failed).toBe(true);
    disk.mockRestore();
    expect(engine.getState().storageReady).toBe(false);
    expect(device.backend.callsTo("/evidence/reconcile")).toHaveLength(0);
    expect(engine.getState()).toMatchObject({ trip: { id: trip.id }, authorityUncertain: true });

    // Once the phone can read and save again, the End is settled from here.
    await runtime.foreground();
    await settle(runtime);
    expect(trip.status).toBe("sealed");
    expect(engine.getState()).toMatchObject({ trip: null, storageReady: true });
  });

  it("does not settle the trip when a write fails while the trip's status is asked, whatever the write was for", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    // A check of the phone's settings starts, and the phone is slow to answer it.
    let answer = () => {};
    const ready = device.capture.ready;
    jest.spyOn(device.capture, "readiness").mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve({ ...ready, notifications: false }))),
    );
    const checking = runtime.onLocationError();
    await settle();
    await engine.requestEnd();
    // The server takes the End but its reply is lost, so the phone asks what is open.
    device.backend.failNext("/end", "lost_reply");
    const status = holdNext(device, (call) => call.path.endsWith("/trips/current"));
    const confirming = engine.confirmEnd();
    await status.arrived;
    // While that question is with the server the check answers: notifications are off.
    // Noting that on the trip fails. It is only a note, but the phone can't save.
    device.store.failWrites = new Error("database or disk is full");
    answer();
    await checking;
    device.store.failWrites = null;
    expect(engine.getState().faults).toEqual(["notifications_off"]);
    status.release();
    await confirming;
    expect(device.backend.callsTo("/evidence/reconcile")).toHaveLength(0);
    expect(engine.getState()).toMatchObject({
      trip: { id: trip.id },
      authorityUncertain: true,
      storageReady: false,
      error: copy.STORAGE_UNAVAILABLE,
    });
    // Nothing on the clock either, until the phone is seen to save again.
    await minuteLater(device, runtime);
    expect(device.backend.callsTo("/end")).toHaveLength(1);
    expect(device.backend.callsTo("/evidence/reconcile")).toHaveLength(0);

    // Once it can, the End is settled from here.
    await runtime.foreground();
    await settle(runtime);
    expect(trip.status).toBe("sealed");
    expect(engine.getState()).toMatchObject({ trip: null, storageReady: true });
  });

  it("stops sending when a notice can't be saved or cleared, and when a finished trip can't be deleted", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    await drive(device, runtime, 1, { speed: 500 });
    await endTrip(runtime);
    const [notice] = engine.getState().notices;
    expect(notice).toBeDefined();
    // The driver dismisses the notice; the phone can't save that.
    device.store.failWrites = new Error("database or disk is full");
    await engine.dismissNotice(notice!.id);
    device.store.failWrites = null;
    expect(engine.getState()).toMatchObject({ storageReady: false, error: copy.STORAGE_UNAVAILABLE, notices: [] });
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({ storageReady: true, error: undefined });
    void trip;

    // The next trip ends and seals, but its record can't be deleted.
    await engine.start(ASSIGNMENT_ID);
    await drive(device, runtime, 3);
    const second = device.backend.activeTrip([...device.backend.users.values()][0]!.id)!;
    await engine.requestEnd();
    const commit = device.store.commit.bind(device.store);
    const disk = jest.spyOn(device.store, "commit").mockImplementation(async (writes) => {
      if (writes.some((write) => write.type === "delete" && write.storageKey.includes("\u001freceipt\u001f")))
        throw new Error("database or disk is full");
      return commit(writes);
    });
    await engine.confirmEnd();
    expect(second.status).toBe("sealed");
    expect(engine.getState()).toMatchObject({ trip: null, storageReady: false });
    expect(device.store.dump().some((row) => row.tripId === second.id)).toBe(true);
    // Deleted at the next open that finds the phone able to save, with nothing resent.
    disk.mockRestore();
    const sent = device.backend.calls.filter((call) => call.method === "POST").length;
    await runtime.foreground();
    await settle(runtime);
    expect(device.store.dump().filter((row) => row.tripId === second.id)).toHaveLength(0);
    expect(
      device.backend.calls
        .filter((call) => call.method === "POST")
        .slice(sent)
        .filter((call) => /\/(pings|end)$/.test(call.path)),
    ).toHaveLength(0);
    expect(engine.getState()).toMatchObject({ trip: null, storageReady: true });
  });

  it("reports unreadable saved trips instead of starting over with a new key", async () => {
    const device = createDevice();
    const { runtime, user } = await startedTrip(device);
    await drive(device, runtime, 3);
    for (const key of [...device.secrets.values.keys()])
      if (key.startsWith("cardvert.queue-key")) device.secrets.values.delete(key);
    const reopened = boot(device);
    await reopened.start();
    expect(engineOf(reopened).getState()).toMatchObject({
      storageReady: false,
      error: copy.UNREADABLE_EVIDENCE,
    });
    expect(device.store.dump().length).toBeGreaterThan(0);
    void user;
  });
});

describe("recording with the screen off, and after the app is killed", () => {
  it("offers Resume trip after the process died, and never switches off the recorder the old process left registered", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    expect(device.capture.running).toBe(true); // the registration the old process leaves behind
    const stopsBefore = device.capture.stops;

    const reopened = boot(device);
    await reopened.foreground();
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: trip.id },
      capture: "needs_resume",
      serverTripVerified: true,
      startedElsewhere: false,
    });
    // The trip should be recorded, so the leftover recorder is left as it is: it may
    // be recording. Nothing has shown that yet, so "Resume trip" is offered.
    expect(device.capture.stops).toBe(stopsBefore);
    expect(device.capture.running).toBe(true);

    await engineOf(reopened).resume();
    expect(device.capture.running).toBe(true);
    expect(engineOf(reopened).getState().capture).toBe("running");
    await drive(device, reopened, 3);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
  });

  it("keeps recording fixes that wake the app with no screen open", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    const headless = boot(device); // started by a location update, not by the driver
    const stops = device.capture.stops;
    await drive(device, headless, 4);
    expect(device.capture.stops).toBe(stops); // a headless start never stops the recorder
    // The fixes were saved without waiting for the server; the upload follows.
    await settle(headless);
    expect(manifestBatches(trip).reduce((sum, batch) => sum + batch.submitted, 0)).toBe(7);
    // Opened while fixes are still arriving: recording is live, no Resume needed.
    await headless.foreground();
    expect(engineOf(headless).getState().capture).toBe("running");
    expect(device.capture.stops).toBe(stops);
  });

  it("refuses Resume with a plain reason while precise location is off", async () => {
    const device = createDevice();
    const { runtime } = await startedTrip(device);
    await drive(device, runtime, 3);
    const reopened = boot(device);
    device.capture.ready.preciseLocation = false;
    await reopened.foreground();
    expect(engineOf(reopened).getState()).toMatchObject({ capture: "needs_resume", gps: "denied" });
    expect(engineOf(reopened).getState().faults).toContain("location_permission");
    expect(device.alerts.shown).toContain("location_permission");
    await engineOf(reopened).resume();
    expect(engineOf(reopened).getState()).toMatchObject({ error: copy.START_BLOCKED });
    expect(engineOf(reopened).getState().blockers[0]?.label).toBe(copy.READINESS.preciseLocation.label);
    expect(device.capture.starts).toBe(1);
  });

  it("switches the recorder off when a fix arrives with no open trip", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    device.capture.running = true;
    await runtime.onLocations([fixAt(device.clock)]);
    expect(device.capture.running).toBe(false);
    expect(device.store.dump().filter((row) => row.kind === "pending")).toHaveLength(0);
  });

  it("drops a cached fix from before recording was switched on", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    const cached = fixAt(device.clock);
    cached.timestamp = device.clock.now() - 6_000;
    const recent = fixAt(device.clock);
    recent.timestamp = device.clock.now() - 4_000;
    await runtime.onLocations([cached, recent]);
    expect(engine.getState().bufferedCount).toBe(1);
  });

  it("records the fix's own time, and out-of-order fixes in arrival order, as the web does", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    const later = fixAt(device.clock);
    later.timestamp = device.clock.now() + 2_000.75;
    const earlier = fixAt(device.clock);
    earlier.timestamp = device.clock.now() + 1_000;
    device.clock.advance(16_000);
    await runtime.onLocations([later, earlier]);
    const sent = bodyOf(pingCalls(device)[0]!).pings;
    expect(sent.map((ping) => ping.sequence_number)).toEqual([0, 1]);
    expect(sent[0]!.recorded_at).toBe(new Date(later.timestamp).toISOString());
    expect(sent[1]!.recorded_at).toBe(new Date(earlier.timestamp).toISOString());
    expect(trip.batches[0]!.accepted).toBe(2);
  });
});

describe("privacy", () => {
  it("never logs coordinates, tokens, emails or bodies, and stores only ciphertext", async () => {
    const device = createDevice();
    const { runtime, engine, user, trip } = await startedTrip(device);
    device.backend.failNext("/pings", "network");
    await drive(device, runtime, 3);
    device.backend.failNext("/pings", { status: 422, code: "SOME_REFUSAL" });
    await drive(device, runtime, 3);
    await drive(device, runtime, 1, { speed: 500 });
    const stored = device.store.dump();
    expect(stored.length).toBeGreaterThan(0);
    const atRest = stored.map((row) => Buffer.from(row.ciphertext).toString("latin1")).join("|");
    expect(atRest).not.toMatch(/recorded_at|"lat"|6\.45|3\.39/);
    device.store.failWrites = new Error("database or disk is full");
    await drive(device, runtime, 1);
    device.store.failWrites = null;
    await runtime.foreground();
    await engine.resume();
    await endTrip(runtime);

    expect(logs.entries.length).toBeGreaterThan(0);
    const logged = JSON.stringify(logs.entries);
    const token = JSON.parse(device.secrets.values.get("cardvert.session")!).token as string;
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(token.split(".")[2]);
    expect(logged).not.toContain(user.email);
    expect(logged).not.toContain(user.password);
    expect(logged).not.toContain(trip.id);
    expect(logged).not.toMatch(/6\.4\d|3\.3\d|recorded_at|eyJ|Bearer/);
    for (const entry of logs.entries)
      for (const value of Object.values(entry.fields))
        expect(typeof value === "number" ? Number.isInteger(value) : true).toBe(true);
  });
});
