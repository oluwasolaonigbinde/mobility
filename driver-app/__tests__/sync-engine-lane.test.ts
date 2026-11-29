import type { EvidencePing } from "@web/lib/trips/trip-evidence";
import * as copy from "../src/engine/copy";
import { openPingQueue, type PingQueue } from "../src/engine/ping-queue";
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
  nextFix,
  settle,
  startedTrip,
  type Device,
} from "./helpers/harness";
import { nodeRandom, type Call, type FakeTrip } from "./helpers/fake-backend";

/**
 * The edges of the engine's one lane: a second conflict met by End, the recorder's
 * calls kept in order and bounded, and a backlog that never holds up what the driver
 * taps.
 */

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  logs.restore();
});

const pingCalls = (device: Device) => device.backend.callsTo("/pings");
const endCalls = (device: Device) => device.backend.callsTo("/end");
const pointsOf = (call: { body: string }) => (JSON.parse(call.body) as { pings: EvidencePing[] }).pings;
const heldPoints = (device: Device, trip: FakeTrip) =>
  device.store.dump().filter((row) => row.tripId === trip.id && (row.kind === "pending" || row.kind === "batch"));

const pointAt = (device: Device, sequence: number): EvidencePing => ({
  recorded_at: new Date(device.clock.now()).toISOString(),
  lat: 6.4,
  lon: 3.3,
  accuracy_m: 5,
  speed_mps: null,
  heading_degrees: null,
  sequence_number: sequence,
});

/** Another device uploads one point at the given batch number. */
const uploadAt = (device: Device, trip: FakeTrip, sequence: number) =>
  device.backend.uploadElsewhere(trip, sequence, [pointAt(device, sequence)]);

function saved(device: Device, driverId: string) {
  return openPingQueue({ driverId, store: device.store, secrets: device.secrets, random: nodeRandom });
}

async function minuteLater(device: Device, runtime: DriverRuntime): Promise<void> {
  device.clock.advance(61_000);
  await runtime.tick();
  await settle(runtime);
}

/** Lets work that is already under way run on, for a bounded number of turns. */
async function soon(rounds = 60): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Lets work that is already under way run on until `done` says so, however slow the machine. */
async function until(done: () => boolean): Promise<void> {
  for (let round = 0; round < 5_000 && !done(); round += 1) await soon(1);
}

/** With Jest's clock: lets a minute pass for every wait that is running or begins meanwhile. */
async function minutePasses(): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    await soon(20);
    await jest.advanceTimersByTimeAsync(60_000);
  }
}

/** Jest's clock for `setTimeout` only, so the phone's own waits can be run out. */
function fakeTimeouts(): void {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
}

/** Holds the next matching request on its way to the server until `release` is called. */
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

/** Holds the recorder's next switch-off, as a slow phone does, until `done` is called. */
function holdNextRecorderOff(device: Device) {
  let done = () => {};
  let begin = () => {};
  let held = false;
  const off = new Promise<void>((resolve) => (done = resolve));
  const begun = new Promise<void>((resolve) => (begin = resolve));
  const stop = device.capture.stop.bind(device.capture);
  device.capture.stop = async () => {
    if (!held) {
      held = true;
      begin();
      await off;
    }
    return stop();
  };
  return { begun, done: () => done() };
}

/** Holds the phone's next settings check, as a slow phone does, until `answer` is called. */
function holdNextSettingsCheck(device: Device) {
  const readiness = device.capture.readiness.bind(device.capture);
  let asked = () => {};
  let answer = () => {};
  const begun = new Promise<void>((resolve) => (asked = resolve));
  const settings = new Promise<void>((resolve) => (answer = resolve));
  let held = false;
  device.capture.readiness = async () => {
    if (!held) {
      held = true;
      asked();
      await settings;
    }
    return readiness();
  };
  return { begun, answer: () => answer() };
}

/**
 * Android killed the app in the middle of a trip, and the location service the old run
 * started is still recording. A new run of the app has not been handed a fix yet, so
 * it has "Resume trip" on screen.
 */
async function reopenedWithRecorderStillOn(device: Device) {
  const { runtime, trip } = await startedTrip(device);
  await drive(device, runtime, 2);
  const reopened = boot(device);
  await reopened.start();
  const engine = engineOf(reopened);
  expect({ ...device.capture }).toMatchObject({ running: true, delivering: true });
  expect(engine.getState()).toMatchObject({ capture: "needs_resume", busy: false });
  return { reopened, engine, trip };
}

/**
 * Android killed the app in the middle of a trip, and its location service with it.
 * Opened again, the app has "Resume trip" on screen and the recorder is off.
 */
async function reopenedWithRecorderOff(device: Device) {
  const { trip } = await startedTrip(device);
  device.capture.running = false;
  device.capture.delivering = false;
  const reopened = boot(device);
  await reopened.foreground();
  const engine = engineOf(reopened);
  expect(engine.getState()).toMatchObject({ capture: "needs_resume", busy: false });
  return { reopened, engine, trip };
}

/** A recorder whose next start the phone is slow to make: it ends when `answer` is called. */
function slowStart(device: Device) {
  const start = device.capture.start.bind(device.capture);
  let answer = () => {};
  const slow = new Promise<void>((resolve) => (answer = resolve));
  device.capture.start = async () => {
    await slow;
    return start();
  };
  return { answer: () => answer() };
}

/**
 * Android restarted the app's process in the middle of a trip while the phone's
 * Location was off. It restored the recorder's registration and asked for no fixes
 * (expo-location `startLocationUpdates` returns when no provider is available). The
 * new run has "Resume trip" on screen; Location is back on, and nothing has asked for
 * fixes since.
 */
async function restartedWithLocationOff(device: Device) {
  const { runtime, trip } = await startedTrip(device);
  await drive(device, runtime, 2);
  device.capture.delivering = false;
  const reopened = boot(device);
  await reopened.start();
  const engine = engineOf(reopened);
  expect({ ...device.capture }).toMatchObject({ running: true, delivering: false });
  expect(engine.getState()).toMatchObject({ capture: "needs_resume", busy: false });
  return { reopened, engine, trip };
}

/** The queue the engine has open. */
const queueOf = (engine: object) => (engine as { queue: PingQueue }).queue;

/** Holds the next batch at the write made just before it is sent, until `release` is called. */
function holdNextAttempt(engine: object) {
  const queue = queueOf(engine);
  const recordAttempt = queue.recordAttempt.bind(queue);
  let release = () => {};
  let held = false;
  const arrived = new Promise<void>((waiting) => {
    jest.spyOn(queue, "recordAttempt").mockImplementation(async (key) => {
      if (!held) {
        held = true;
        waiting();
        await new Promise<void>((resolve) => (release = resolve));
      }
      return recordAttempt(key);
    });
  });
  return { arrived, release: () => release() };
}

/**
 * A trip whose End is refused as a mismatch at its first conflict: one batch is on the
 * server, the next was refused for good (kept at number 1 only to be declared at End),
 * and another device has written number 1. Repairing the End moves that refused batch
 * to number 2: the trip's one renumbering.
 */
async function endMeetsItsFirstConflict() {
  const device = createDevice();
  const { user, runtime, engine, trip } = await startedTrip(device);
  await drive(device, runtime, 3); // batch 0
  device.backend.failNext("/pings", { status: 400, code: "INVALID_SPEED" });
  await drive(device, runtime, 3);
  expect(engine.getState()).toMatchObject({ deadLetterCount: 1, bufferedCount: 0 });
  await uploadAt(device, trip, 1);
  await engine.requestEnd();
  expect(engine.getState().endConfirmation?.complete).toBe(false);
  return { device, user, runtime, engine, trip };
}

describe("a second conflict met by End", () => {
  it("stops the trip when the repaired End is refused as a mismatch again, and sends no third End", async () => {
    const { device, user, runtime, engine, trip } = await endMeetsItsFirstConflict();
    // The other device writes number 2 as well, after the receipts for the repair were
    // read and before the repaired End arrives.
    const late = await device.backend.uploadElsewhere({ batches: [] } as unknown as FakeTrip, 2, [
      pointAt(device, 2),
    ]);
    let ends = 0;
    device.backend.failNext((call) => {
      if (call.path.endsWith("/end") && (ends += 1) === 2) trip.batches.push(late);
      return false;
    }, "network");
    await engine.confirmEnd();
    await settle(runtime);
    // Refused, repaired, refused again: a second conflict, so this phone stops.
    expect(endCalls(device)).toHaveLength(2);
    expect(engine.getState()).toMatchObject({
      captureStop: "another_device",
      error: copy.ANOTHER_DEVICE,
    });
    expect(device.alerts.shown).toContain("another_device");
    expect((await (await saved(device, user.id)).meta(trip.id)).app).toMatchObject({
      resyncs: 1,
      stop: "another_device",
    });

    // No End goes out again: not on the next recovery passes, not after a restart.
    await minuteLater(device, runtime);
    await minuteLater(device, runtime);
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(endCalls(device)).toHaveLength(2);
    expect(device.backend.callsTo("/reconcile")).toHaveLength(0);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
  });

  it("reads the server's receipts before a frozen End is sent again on a trip that has renumbered", async () => {
    const { device, runtime, engine, trip } = await endMeetsItsFirstConflict();
    // The repaired End is lost on the way, so its answer is unknown...
    let ends = 0;
    device.backend.failNext((call) => call.path.endsWith("/end") && (ends += 1) === 2, "network");
    await engine.confirmEnd();
    await settle(runtime);
    expect(endCalls(device)).toHaveLength(2);
    expect(engine.getState()).toMatchObject({ authorityUncertain: true, captureStop: null });
    // ...and the other device then takes the number the refused batch was moved to.
    // That batch is never uploaded, so no upload can meet the conflict.
    await uploadAt(device, trip, 2);
    const asked = device.backend.callsTo("/evidence").length;

    // The recovery pass reads the receipts first, finds the other device there, and
    // stops. The frozen End is not sent into it.
    await minuteLater(device, runtime);
    expect(device.backend.callsTo("/evidence")).toHaveLength(asked + 1);
    expect(endCalls(device)).toHaveLength(2);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", capture: "stopped" });
    await minuteLater(device, runtime);
    expect(endCalls(device)).toHaveLength(2);
    expect(trip.status).toBe("active");
    expect(trip.manifest).toBeNull();
  });
});

describe("the recorder", () => {
  it("does not show as running when a write fails while it is being switched on", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const engine = engineOf(runtime);
    const start = device.capture.start.bind(device.capture);
    let answer = () => {};
    let ask = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const asked = new Promise<void>((resolve) => (ask = resolve));
    device.capture.start = async () => {
      ask();
      await answered;
      return start();
    };
    const starting = engine.start(ASSIGNMENT_ID);
    await asked;
    // While the recorder is starting, a write fails: nothing can be saved.
    device.store.failWrites = new Error("database or disk is full");
    await engine.dismissNotice("any");
    device.store.failWrites = null;
    answer();
    await starting;
    // The recorder is switched off again, and the app does not say it is recording.
    expect(engine.getState()).toMatchObject({ capture: "stopped", storageReady: false });
    expect(device.capture.running).toBe(false);
    // Opening the app finds that the phone can save again, and offers "Resume trip".
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", storageReady: true });
    await engine.resume();
    expect(engine.getState().capture).toBe("running");
    expect(device.capture.running).toBe(true);
  });

  it("sends no Start when the phone will not say whether it is ready to record", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const engine = engineOf(runtime);
    device.capture.readiness = () => new Promise<never>(() => {});
    fakeTimeouts();
    const starting = engine.start(ASSIGNMENT_ID);
    await minutePasses();
    await starting;
    expect(engine.getState()).toMatchObject({
      trip: null,
      error: copy.CAPTURE_START_FAILED,
      startUncertain: false,
      busy: false,
    });
    expect(device.backend.callsTo("/trips/start")).toHaveLength(0);
    expect(device.capture.starts).toBe(0);
  }, 4_000);


  it("is on after Start when a stray switch-off from before it is still under way", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const engine = engineOf(runtime);
    // A fix arrives with no trip open: the recorder is switched off, slowly.
    const off = holdNextRecorderOff(device);
    const stray = runtime.onLocations([fixAt(device.clock)]);
    await off.begun;
    // The driver starts a trip while that switch-off has still not ended.
    const starting = engine.start(ASSIGNMENT_ID);
    await soon();
    off.done();
    await Promise.all([stray, starting]);
    // The switch-off was asked for first, so it ends first: the recorder is on.
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
    expect(device.capture.running).toBe(true);
    expect(device.capture.starts).toBe(1);
    await drive(device, runtime, 3);
    expect(engine.getState().syncedCount).toBe(3);
  });

  it("never holds the lane when the phone does not answer: recovery, End and Resume all carry on", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    await drive(device, runtime, 3);
    // From here the phone answers none of the recorder's calls.
    const never = new Promise<never>(() => {});
    device.capture.readiness = () => never;
    device.capture.start = () => never;
    device.capture.stop = () => never;
    fakeTimeouts();

    // The recovery pass asks for the phone's settings. Nothing is known, so no fault
    // is recorded against the trip and recording is not marked as stopped.
    const opening = runtime.foreground();
    await minutePasses();
    await opening;
    expect(engine.getState()).toMatchObject({ capture: "running", faults: [] });

    // End switches the recorder off first. It goes on to ask the driver.
    const ending = engine.requestEnd();
    await minutePasses();
    await ending;
    expect(engine.getState().endConfirmation).toEqual({
      complete: true,
      message: copy.END_CONFIRM_COMPLETE,
    });

    // The driver says no. The phone will not say whether it is ready to record, so it
    // is not taken to be: recording waits for "Resume trip".
    const cancelling = engine.cancelEnd();
    await minutePasses();
    await cancelling;
    expect(engine.getState()).toMatchObject({
      endConfirmation: null,
      capture: "needs_resume",
      error: copy.CAPTURE_START_FAILED,
      busy: false,
    });
    expect(device.capture.starts).toBe(1);
  }, 4_000);

  it("says tracking could not start when the recorder's start does not answer, and takes that start when it ends late on a trip that should be recorded", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const engine = engineOf(runtime);
    const slow = slowStart(device);
    fakeTimeouts();
    const starting = engine.start(ASSIGNMENT_ID);
    await minutePasses();
    await starting;
    const trip = device.backend.activeTrip(user.id)!;
    // The trip is open; the recorder is not known to be on, so the app does not say so.
    expect(engine.getState()).toMatchObject({
      trip: { id: trip.id },
      capture: "needs_resume",
      error: copy.CAPTURE_START_FAILED,
      busy: false,
    });
    // The start ends after all. The trip should be recorded, so nothing switches it off.
    slow.answer();
    await minutePasses();
    expect({ ...device.capture }).toMatchObject({ running: true, stops: 0 });
    // Nothing has shown that it is recording yet, so the app still does not say so.
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.CAPTURE_START_FAILED });
    // Its first fix is saved, and shows it.
    expect(await nextFix(device, runtime)).toBe(true);
    expect(heldPoints(device, trip)).toHaveLength(1);
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
    // End switches it off.
    await engine.requestEnd();
    expect(device.capture.running).toBe(false);
  }, 4_000);

  it("switches off a start that ends late once the trip is no longer to be recorded", async () => {
    const device = createDevice();
    const { engine } = await reopenedWithRecorderOff(device);
    const slow = slowStart(device);
    fakeTimeouts();
    const resuming = engine.resume();
    await minutePasses();
    await resuming;
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.CAPTURE_START_FAILED });
    // The driver taps End while the phone is still making that start. The switch-off
    // waits its turn behind it.
    const stops = device.capture.stops;
    const ending = engine.requestEnd();
    await minutePasses();
    await ending;
    expect(engine.getState().endConfirmation).not.toBeNull();
    expect(device.capture.stops).toBe(stops);
    // The start ends at last, and is undone: the recorder is not left on behind an End.
    slow.answer();
    await minutePasses();
    expect({ ...device.capture }).toMatchObject({ running: false, delivering: false, stops: stops + 1 });
  }, 4_000);

  it("switches off a start the phone reports as failed when nothing can be saved by then", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const engine = engineOf(runtime);
    // The phone switches the recorder on, slowly, and then reports the start as failed.
    const start = device.capture.start.bind(device.capture);
    let answer = () => {};
    let ask = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const asked = new Promise<void>((resolve) => (ask = resolve));
    device.capture.start = async () => {
      ask();
      await answered;
      await start();
      throw new Error("foreground service refused");
    };
    const starting = engine.start(ASSIGNMENT_ID);
    await asked;
    // Meanwhile a write fails: nothing can be saved, so the trip is not to be recorded.
    device.store.failWrites = new Error("database or disk is full");
    await engine.dismissNotice("any");
    device.store.failWrites = null;
    answer();
    await starting;
    await settle(runtime);
    // What that start switched on is switched off again.
    expect(engine.getState()).toMatchObject({ capture: "stopped", storageReady: false });
    expect({ ...device.capture }).toMatchObject({ running: false, delivering: false });
  });

  it("leaves on a start the phone reports as failed after switching the recorder on, and says it is recording once a fix shows it", async () => {
    const device = createDevice();
    const { reopened, engine, trip } = await reopenedWithRecorderOff(device);
    const start = device.capture.start.bind(device.capture);
    device.capture.start = async () => {
      await start();
      throw new Error("foreground service refused");
    };
    const stops = device.capture.stops;
    await engine.resume();
    await settle(reopened);
    // The start is reported as failed, and the app says so. The trip should be
    // recorded, so the recorder that start switched on is not switched off.
    expect(engine.getState()).toMatchObject({
      capture: "needs_resume",
      error: copy.CAPTURE_START_FAILED,
      busy: false,
    });
    expect({ ...device.capture }).toMatchObject({ running: true, stops });
    // Its first fix is saved, and shows the trip as recording.
    const held = heldPoints(device, trip).length + pingCalls(device).length;
    expect(await nextFix(device, reopened)).toBe(true);
    expect(heldPoints(device, trip).length + pingCalls(device).length).toBeGreaterThan(held);
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
    expect({ ...device.capture }).toMatchObject({ running: true, stops });
  });

  it("asks the phone once when \"Resume trip\" is tapped twice behind a slow step, and never says it is recording with the recorder off", async () => {
    const device = createDevice();
    const { reopened: runtime, engine } = await reopenedWithRecorderOff(device);
    const { startCalls } = device.capture;
    // A background step holds the lane: the clock's recovery pass, waiting for the
    // phone's settings.
    const settings = holdNextSettingsCheck(device);
    device.clock.advance(61_000);
    const ticking = runtime.tick();
    await settings.begun;
    // The screen is not busy yet, so "Resume trip" takes two taps. Both wait.
    const first = engine.resume();
    const second = engine.resume();
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", busy: false });
    expect(device.capture.running).toBe(false);
    settings.answer();
    await Promise.all([ticking, first, second]);
    // The second tap joined the first: the phone was asked for one start, and made it.
    expect(device.capture.startCalls).toBe(startCalls + 1);
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined, busy: false });
    expect(device.capture.running).toBe(true);
    // A fix arrives, and the driver opens the app again.
    expect(await nextFix(device, runtime)).toBe(true);
    device.clock.advance(2_000);
    await runtime.foreground();
    expect({ shown: engine.getState().capture, recorderOn: device.capture.running }).toEqual({
      shown: "running",
      recorderOn: true,
    });
    expect(device.capture.startCalls).toBe(startCalls + 1);
  });

  it("sends one Start and asks the phone once when Start is tapped twice behind a slow step", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const engine = engineOf(runtime);
    const slow = holdNext(device, (call) => call.path.endsWith("/trips/start"));
    const first = engine.start(ASSIGNMENT_ID);
    const second = engine.start(ASSIGNMENT_ID);
    await slow.arrived;
    slow.release();
    await Promise.all([first, second]);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
    expect(device.capture.starts).toBe(1);
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined, busy: false });
    expect(device.capture.running).toBe(true);
  });

  it("still takes a fix delivered to a new run of the app as showing that the recorder is on", async () => {
    const device = createDevice();
    const { runtime } = await startedTrip(device);
    await drive(device, runtime, 2);
    // Android killed the app; the location service lives on and starts it again with a fix.
    const reopened = boot(device);
    device.clock.advance(5_000);
    await reopened.onLocations([fixAt(device.clock)]);
    await settle(reopened);
    device.clock.advance(2_000);
    await reopened.foreground();
    // The foreground also uploads what was waiting: all three points, the new one included.
    expect(engineOf(reopened).getState()).toMatchObject({ capture: "running", syncedCount: 3 });
  });

  it("asks the phone for a start on \"Resume trip\" even while a last fix still shows the trip as recording", async () => {
    const device = createDevice();
    const { runtime } = await startedTrip(device);
    await drive(device, runtime, 2);
    // Android killed the app. The old run's location service hands the new run one
    // last fix, and then stops.
    const reopened = boot(device);
    await reopened.start();
    const engine = engineOf(reopened);
    expect(await nextFix(device, reopened)).toBe(true);
    device.capture.running = false;
    device.capture.delivering = false;
    // For the moment that fix shows the trip as recording.
    expect(engine.getState()).toMatchObject({ capture: "running", busy: false });
    // The driver opens the app. Its recovery pass holds the lane, waiting for the
    // phone's settings, and "Resume trip" is asked for twice behind it.
    const settings = holdNextSettingsCheck(device);
    device.clock.advance(2_000);
    const opening = reopened.foreground();
    await settings.begun;
    const { startCalls } = device.capture;
    const first = engine.resume();
    const second = engine.resume();
    settings.answer();
    await Promise.all([opening, first, second]);
    // What the screen said did not answer the tap: the phone was asked, once, and the
    // recorder is on.
    expect(device.capture.startCalls).toBe(startCalls + 1);
    expect({ shown: engine.getState().capture, recorderOn: device.capture.running }).toEqual({
      shown: "running",
      recorderOn: true,
    });
    expect(engine.getState()).toMatchObject({ error: undefined, busy: false });
  });

  it("never switches off an earlier run's recorder when \"Resume trip\" reaches the phone with the app off screen", async () => {
    const device = createDevice();
    const { reopened, engine, trip } = await reopenedWithRecorderStillOn(device);
    // The driver opens the app. Its recovery pass holds the lane, waiting for the
    // phone's settings, and "Resume trip" is tapped behind it.
    const settings = holdNextSettingsCheck(device);
    device.clock.advance(2_000);
    const opening = reopened.foreground();
    await settings.begun;
    const { starts, stops, startCalls } = device.capture;
    const resuming = engine.resume();
    // The driver leaves the app before the tap has its turn. Android refuses to start
    // a foreground service from here on.
    device.capture.failStart = true;
    settings.answer();
    await Promise.all([opening, resuming]);
    await settle(reopened);
    // The start was asked for and refused. Nothing was switched off: the trip is still
    // being recorded. The app does not say so yet, and says why.
    expect({ ...device.capture }).toMatchObject({
      running: true,
      delivering: true,
      starts,
      stops,
      startCalls: startCalls + 1,
    });
    expect(engine.getState()).toMatchObject({
      capture: "needs_resume",
      error: copy.CAPTURE_START_FAILED,
      busy: false,
    });
    // The recorder's next fix is saved, and shows the trip as recording.
    const held = heldPoints(device, trip).length + pingCalls(device).length;
    expect(await nextFix(device, reopened)).toBe(true);
    expect(heldPoints(device, trip).length + pingCalls(device).length).toBeGreaterThan(held);
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
    expect({ ...device.capture }).toMatchObject({ running: true, stops });
  });

  it("starts an earlier run's recorder again on \"Resume trip\", once for two taps, and never switches it off", async () => {
    const device = createDevice();
    const { reopened, engine } = await reopenedWithRecorderStillOn(device);
    const { starts, stops, startCalls } = device.capture;
    // "Resume trip" takes two taps, with the app on screen. The first starts the
    // recorder again, registered as it is; the second joins it.
    await Promise.all([engine.resume(), engine.resume()]);
    expect({ ...device.capture }).toMatchObject({
      running: true,
      delivering: true,
      starts: starts + 1,
      startCalls: startCalls + 1,
      stops,
    });
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined, busy: false });
    expect(await nextFix(device, reopened)).toBe(true);
    expect(engine.getState().capture).toBe("running");
    // No fix for a minute. Opened then, the app no longer says it is recording, and
    // offers "Resume trip". The recorder is not touched.
    device.clock.advance(60_000);
    await reopened.foreground();
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: undefined });
    expect({ ...device.capture }).toMatchObject({ running: true, starts: starts + 1, stops });
    // The next fix shows it as recording again, with no tap.
    expect(await nextFix(device, reopened)).toBe(true);
    expect(engine.getState().capture).toBe("running");
    // End switches it off.
    await engine.requestEnd();
    expect(device.capture.running).toBe(false);
  });

  it("starts the recorder for \"Resume trip\" when Android restored it with Location off and it delivers nothing", async () => {
    const device = createDevice();
    const { reopened, engine, trip } = await restartedWithLocationOff(device);
    const { starts, stops } = device.capture;
    // The driver switches Location back on and taps "Resume trip" before the app's
    // own check on opening has had its turn.
    await engine.resume();
    await reopened.foreground();
    // Registered was not taken as recording: the phone was asked to start, and it is.
    expect({ ...device.capture }).toMatchObject({
      running: true,
      delivering: true,
      starts: starts + 1,
      stops,
    });
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined, busy: false });
    const held = heldPoints(device, trip).length;
    expect(await nextFix(device, reopened)).toBe(true);
    expect(heldPoints(device, trip).length + pingCalls(device).length).toBeGreaterThan(held);
  });

  it("offers \"Resume trip\" again within 20 seconds, with the app left on screen, when a start on an old registration brings no fix", async () => {
    const device = createDevice();
    const { reopened, engine } = await restartedWithLocationOff(device);
    const { starts, stops, startCalls } = device.capture;
    await engine.resume();
    expect(device.capture.starts).toBe(starts + 1);
    expect(engine.getState().capture).toBe("running");
    // The phone took that start and still asks for no fixes.
    device.capture.delivering = false;
    // The driver stays on the screen: the app is not opened again, and only its clock
    // runs, every 5 seconds. A first fix is given 15 seconds.
    for (const seconds of [5, 10]) {
      expect(await nextFix(device, reopened)).toBe(false);
      await reopened.tick();
      expect({ seconds, shown: engine.getState().capture }).toEqual({ seconds, shown: "running" });
    }
    expect(await nextFix(device, reopened)).toBe(false);
    await reopened.tick();
    // None came: "Resume trip" is offered. The start was made, so no failure is
    // reported, and nothing is switched off.
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: undefined, busy: false });
    expect({ ...device.capture }).toMatchObject({ running: true, stops });
    // That tap is not held back by the earlier one: the phone is asked again.
    await engine.resume();
    expect({ ...device.capture }).toMatchObject({
      running: true,
      delivering: true,
      starts: starts + 2,
      startCalls: startCalls + 2,
      stops,
    });
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
    // With fixes arriving it stays so, on the clock alone.
    for (let fixes = 0; fixes < 4; fixes += 1) {
      expect(await nextFix(device, reopened)).toBe(true);
      await reopened.tick();
      expect(engine.getState().capture).toBe("running");
    }
  });

  it("does not say it is recording when \"Resume trip\" is refused off screen on a recorder that delivers nothing, and starts it once the app is open", async () => {
    const device = createDevice();
    const { reopened, engine } = await restartedWithLocationOff(device);
    const { starts, stops } = device.capture;
    // The driver taps "Resume trip" and leaves the app before the tap has its turn:
    // Android refuses the start.
    device.capture.failStart = true;
    await engine.resume();
    // Nothing was started and nothing switched off, and the registration is not taken
    // as recording: the app does not say it is.
    expect({ ...device.capture }).toMatchObject({ running: true, delivering: false, starts, stops });
    expect(engine.getState()).toMatchObject({
      capture: "needs_resume",
      error: copy.CAPTURE_START_FAILED,
      busy: false,
    });
    // No fix comes. Back on screen, "Resume trip" is still offered, with the reason,
    // and the recorder is left as it is.
    for (let fixes = 0; fixes < 4; fixes += 1) expect(await nextFix(device, reopened)).toBe(false);
    device.capture.failStart = false;
    await reopened.foreground();
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.CAPTURE_START_FAILED });
    expect({ ...device.capture }).toMatchObject({ running: true, starts, stops });
    // The tap is not held back by the refused one, and starts the recorder.
    await engine.resume();
    expect({ ...device.capture }).toMatchObject({
      running: true,
      delivering: true,
      starts: starts + 1,
      stops,
    });
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
    expect(await nextFix(device, reopened)).toBe(true);
  });

  it("never switches off a recorder that is recording when the app is opened before a new run has been handed its first fix", async () => {
    const device = createDevice();
    const { reopened, engine, trip } = await reopenedWithRecorderStillOn(device);
    const { starts, stops } = device.capture;
    // Nothing failed and nothing was refused: the driver just opens the app.
    device.clock.advance(2_000);
    await reopened.foreground();
    // "Resume trip" is offered, since no fix has shown that the recorder is on. The
    // recorder is left alone.
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: undefined, busy: false });
    expect({ ...device.capture }).toMatchObject({ running: true, delivering: true, starts, stops });
    // Its next fix is saved, and shows the trip as recording, with no tap.
    const held = heldPoints(device, trip).length + pingCalls(device).length;
    expect(await nextFix(device, reopened)).toBe(true);
    expect(heldPoints(device, trip).length + pingCalls(device).length).toBeGreaterThan(held);
    expect(engine.getState().capture).toBe("running");
    expect({ ...device.capture }).toMatchObject({ running: true, starts, stops });
  });

  it("never switches off a recorder kept through a refusal off screen, however late its next fix is", async () => {
    const device = createDevice();
    const { reopened, engine } = await reopenedWithRecorderStillOn(device);
    expect(await nextFix(device, reopened)).toBe(true);
    const { starts, stops } = device.capture;
    // "Resume trip" reaches the phone with the app off screen, and is refused.
    device.capture.failStart = true;
    await engine.resume();
    device.capture.failStart = false;
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.CAPTURE_START_FAILED });
    // The next fix is late: 20 seconds on, none has come. The app is opened.
    device.clock.advance(20_000);
    await reopened.foreground();
    // The recorder is not switched off for that. The app still does not say it is
    // recording, and still says why.
    expect({ ...device.capture }).toMatchObject({ running: true, delivering: true, starts, stops });
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.CAPTURE_START_FAILED });
    // The late fix arrives and shows the trip as recording.
    expect(await nextFix(device, reopened)).toBe(true);
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
    expect({ ...device.capture }).toMatchObject({ running: true, starts, stops });
  });

  it("does not take a fix the phone took before a refused start as showing that the recorder is on, however late it is saved", async () => {
    const device = createDevice();
    const { reopened, engine, trip } = await reopenedWithRecorderStillOn(device);
    // The phone takes a fix. Before the app is handed it, "Resume trip" reaches the
    // phone with the app off screen, and is refused.
    const early = fixAt(device.clock);
    device.clock.advance(1_000);
    device.capture.failStart = true;
    await engine.resume();
    device.capture.failStart = false;
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.CAPTURE_START_FAILED });
    // The fix is handed over and saved after the refusal. It is real, so it is kept.
    const held = heldPoints(device, trip).length + pingCalls(device).length;
    device.clock.advance(1_000);
    await reopened.onLocations([early]);
    expect(heldPoints(device, trip).length + pingCalls(device).length).toBe(held + 1);
    // It was taken before that start was refused, so it shows nothing about the
    // recorder since: the app still does not say it is recording, and still says why.
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.CAPTURE_START_FAILED });
    // The same when the app is opened, which also sends that point.
    const sent = pingCalls(device).length;
    device.clock.advance(2_000);
    await reopened.foreground();
    expect(pingCalls(device).length).toBe(sent + 1);
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.CAPTURE_START_FAILED });
    // A fix taken after the refusal shows it, and the line goes.
    expect(await nextFix(device, reopened)).toBe(true);
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
  });

  it("goes by a fix's own time: one handed over 20 seconds late does not show the trip as recording", async () => {
    const device = createDevice();
    const { reopened, engine, trip } = await reopenedWithRecorderStillOn(device);
    const late = fixAt(device.clock);
    device.clock.advance(20_000);
    const held = heldPoints(device, trip).length + pingCalls(device).length;
    await reopened.onLocations([late]);
    await settle(reopened);
    expect(heldPoints(device, trip).length + pingCalls(device).length).toBeGreaterThan(held);
    expect(engine.getState().capture).toBe("needs_resume");
    // One taken just now does.
    expect(await nextFix(device, reopened)).toBe(true);
    expect(engine.getState().capture).toBe("running");
  });

  it("keeps a fix stamped ahead of the phone's clock from showing the trip as recording for longer than one taken now", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    device.clock.advance(5_000);
    const ahead = fixAt(device.clock);
    ahead.timestamp = device.clock.now() + 60 * 60_000;
    await runtime.onLocations([ahead]);
    expect(engine.getState().capture).toBe("running");
    // No fix after it. Fifteen seconds on, "Resume trip" is offered.
    device.capture.delivering = false;
    for (let ticks = 0; ticks < 2; ticks += 1) {
      expect(await nextFix(device, runtime)).toBe(false);
      await runtime.tick();
      expect(engine.getState().capture).toBe("running");
    }
    expect(await nextFix(device, runtime)).toBe(false);
    await runtime.tick();
    expect(engine.getState().capture).toBe("needs_resume");
    expect(device.capture.running).toBe(true);
  });

  it("takes a start on an old registration that ends late, shows it on its first fix, and switches it off when the trip is ended", async () => {
    const device = createDevice();
    const { reopened, engine } = await restartedWithLocationOff(device);
    const slow = slowStart(device);
    fakeTimeouts();
    const resuming = engine.resume();
    await minutePasses();
    await resuming;
    // The phone did not answer in time: the app says tracking could not start.
    expect(engine.getState()).toMatchObject({
      capture: "needs_resume",
      error: copy.CAPTURE_START_FAILED,
      busy: false,
    });
    const stops = device.capture.stops;
    // The start ends after all, and the phone asks for fixes again. The trip should be
    // recorded, so nothing switches that off.
    slow.answer();
    await minutePasses();
    expect({ ...device.capture }).toMatchObject({ running: true, delivering: true, stops });
    // Its first fix shows the trip as recording at once: the app is not opened again.
    expect(await nextFix(device, reopened)).toBe(true);
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
    expect(device.capture.stops).toBe(stops);
    // Once the trip is no longer to be recorded, the recorder goes off.
    await engine.requestEnd();
    expect({ ...device.capture }).toMatchObject({ running: false, delivering: false });
  }, 4_000);

  it("asks the phone for one start when \"Resume trip\" is tapped twice and the start is refused", async () => {
    const device = createDevice();
    const { engine } = await reopenedWithRecorderStillOn(device);
    const { starts, stops, startCalls } = device.capture;
    // Both taps wait for the lane. The start the first one asks for is refused.
    device.capture.failStart = true;
    await Promise.all([engine.resume(), engine.resume()]);
    // The second tap joined the first: one start reached the phone, refused or not.
    expect({ ...device.capture }).toMatchObject({
      running: true,
      starts,
      stops,
      startCalls: startCalls + 1,
    });
    expect(engine.getState()).toMatchObject({
      capture: "needs_resume",
      error: copy.CAPTURE_START_FAILED,
      busy: false,
    });
    // A tap after that one has ended is a new one, and asks again.
    device.capture.failStart = false;
    await engine.resume();
    expect({ ...device.capture }).toMatchObject({
      running: true,
      starts: starts + 1,
      stops,
      startCalls: startCalls + 2,
    });
    expect(engine.getState()).toMatchObject({ capture: "running", error: undefined });
  });
});

describe("a complete End", () => {
  it("is not sent as complete when a lost permission is noted after the driver was asked", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    // Location updates fail. The phone is asked why, and is slow to answer.
    let answer = () => {};
    let ask = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const asked = new Promise<void>((resolve) => (ask = resolve));
    device.capture.readiness = async () => {
      ask();
      await answered;
      return { ...device.capture.ready, preciseLocation: false };
    };
    const lost = runtime.onLocationError();
    await asked;
    // Meanwhile the driver taps End. Nothing is known against the trip yet.
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).toEqual({
      complete: true,
      message: copy.END_CONFIRM_COMPLETE,
    });
    // The answer arrives: precise location was taken away. Then the driver says yes.
    answer();
    await lost;
    expect(engine.getState().faults).toEqual(["location_permission"]);
    await engine.confirmEnd();
    await settle(runtime);
    expect(endCalls(device)).toHaveLength(1);
    expect(trip.manifest).toMatchObject({ complete: false });
    expect(trip.sealReason).not.toBe("client_complete");
  });

  it("is not sent as complete when a lost permission is noted while the End is being frozen", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    // Location updates fail. The phone is asked why, and is slow to answer.
    let answer = () => {};
    let ask = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const asked = new Promise<void>((resolve) => (ask = resolve));
    device.capture.readiness = async () => {
      ask();
      await answered;
      return { ...device.capture.ready, preciseLocation: false };
    };
    const lost = runtime.onLocationError();
    await asked;
    // Meanwhile the driver taps End, and says yes. Nothing is known against the trip.
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).toEqual({
      complete: true,
      message: copy.END_CONFIRM_COMPLETE,
    });
    // The write that freezes the End takes the queue, and its first read is slow. The
    // phone's answer arrives in that moment: precise location was taken away.
    let read = () => {};
    let reading: Promise<void> = Promise.resolve();
    const list = device.store.list.bind(device.store);
    jest.spyOn(device.store, "list").mockImplementation(async (table, filter) => {
      await reading;
      return list(table, filter);
    });
    const queue = queueOf(engine);
    const freezeEnd = queue.freezeEnd.bind(queue);
    jest.spyOn(queue, "freezeEnd").mockImplementation((...asking) => {
      reading = new Promise<void>((resolve) => (read = resolve));
      const frozen = freezeEnd(...asking);
      answer();
      return frozen;
    });
    const ending = engine.confirmEnd();
    await soon();
    // The loss is known to the app, but saving it waits behind the freeze.
    expect(engine.getState().faults).toEqual(["location_permission"]);
    expect(endCalls(device)).toHaveLength(0);
    read();
    await Promise.all([ending, lost]);
    await settle(runtime);
    expect(endCalls(device)).toHaveLength(1);
    expect(trip.manifest).toMatchObject({ complete: false });
    expect(trip.sealReason).not.toBe("client_complete");
  });
});

describe("a tap made while a batch is being prepared", () => {
  /** A trip with two points waiting, and the clock's upload due. */
  async function uploadDue() {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    expect(engine.getState().bufferedCount).toBe(2);
    expect(pingCalls(device)).toHaveLength(0);
    device.clock.advance(16_000);
    return { device, runtime, engine, trip };
  }

  it("holds the batch back for End, which then sends it itself", async () => {
    const { device, runtime, engine, trip } = await uploadDue();
    // When End begins (the screen is told it is busy), how many batches had been sent.
    let sentWhenEndBegan: number | null = null;
    let last = engine.getState();
    engine.subscribe((state) => {
      if (state.busy && !last.busy && sentWhenEndBegan === null)
        sentWhenEndBegan = pingCalls(device).length;
      last = state;
    });
    // The clock's upload has cut its batch and is noting the attempt...
    const attempt = holdNextAttempt(engine);
    const ticking = runtime.tick();
    await attempt.arrived;
    // ...when the driver taps End. That batch has not left the phone, and does not.
    const ending = engine.requestEnd();
    await soon();
    attempt.release();
    await Promise.all([ticking, ending]);
    expect(sentWhenEndBegan).toBe(0);
    // End sends it in its own step, and decides on it.
    expect(pingCalls(device).map(pointsOf).map((points) => points.length)).toEqual([2]);
    expect(trip.batches.map((batch) => batch.sequence)).toEqual([0]);
    expect(engine.getState()).toMatchObject({
      bufferedCount: 0,
      syncedCount: 2,
      endConfirmation: { complete: true, message: copy.END_CONFIRM_COMPLETE },
    });
  });

  it("holds the batch back for sign-out, and sends it once sign-out has had its turn", async () => {
    const { device, runtime, engine, trip } = await uploadDue();
    // When sign-out gets its turn in the lane, how many batches had been sent.
    let sentAtSignOut: number | null = null;
    const signOutBlock = engine.signOutBlock.bind(engine);
    jest.spyOn(engine, "signOutBlock").mockImplementation(() => {
      sentAtSignOut ??= pingCalls(device).length;
      return signOutBlock();
    });
    const attempt = holdNextAttempt(engine);
    const ticking = runtime.tick();
    await attempt.arrived;
    const leaving = runtime.logout();
    await soon();
    attempt.release();
    await expect(leaving).resolves.toMatchObject({ status: "blocked", reason: "trip" });
    expect(sentAtSignOut).toBe(0);
    // The upload is not lost to the tap: the same clock tick sends the batch in a
    // later turn, behind sign-out's step.
    await ticking;
    expect(pingCalls(device).map(pointsOf).map((points) => points.length)).toEqual([2]);
    expect(trip.batches.map((batch) => batch.sequence)).toEqual([0]);
    expect(engine.getState()).toMatchObject({ bufferedCount: 0, syncedCount: 2 });
    // Nothing switched the recorder off.
    expect({ ...device.capture }).toMatchObject({ running: true, stops: 0 });
  });
});

describe("a backlog", () => {
  /** A trip with a long stretch recorded offline: four batches wait once it is back. */
  async function backlog() {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    device.backend.online = false;
    await drive(device, runtime, 100);
    device.backend.online = true;
    expect(engine.getState().bufferedCount).toBe(100);
    return { device, runtime, engine, trip, before: pingCalls(device).length };
  }

  it("does not hold up End: it waits for the one batch on its way, not for the rest", async () => {
    const { device, runtime, engine, trip, before } = await backlog();
    // When End begins (the screen is told it is busy), how many batches had been sent.
    let sentWhenEndBegan: number | null = null;
    let last = engine.getState();
    engine.subscribe((state) => {
      if (state.busy && !last.busy && sentWhenEndBegan === null)
        sentWhenEndBegan = pingCalls(device).length - before;
      last = state;
    });
    // The clock's upload begins on the backlog, and its first batch is slow.
    const first = holdNext(device, (call) => call.path.endsWith("/pings"));
    device.clock.advance(16_000);
    const ticking = runtime.tick();
    await first.arrived;
    // The driver taps End while that batch is on its way.
    const ending = engine.requestEnd();
    await soon();
    expect(engine.getState().busy).toBe(false);
    expect({ ...device.capture }).toMatchObject({ running: true, stops: 0 });
    first.release();
    await Promise.all([ticking, ending]);
    expect(sentWhenEndBegan).toBe(1);
    // End then sends the rest itself, and decides on all of it.
    expect(engine.getState()).toMatchObject({
      bufferedCount: 0,
      syncedCount: 103,
      endConfirmation: { complete: true, message: copy.END_CONFIRM_COMPLETE },
    });
    expect(pingCalls(device).slice(before).map(pointsOf).map((points) => points.length)).toEqual([
      3, 40, 40, 17,
    ]);
    expect(trip.batches.map((batch) => batch.sequence)).toEqual([0, 1, 2, 3, 4]);
  });

  it("does not hold up sign-out's answer either, and is still sent in full afterwards", async () => {
    const { device, runtime, engine, trip, before } = await backlog();
    // When sign-out gets its turn in the lane, how many batches had been sent.
    let sentAtSignOut: number | null = null;
    const signOutBlock = engine.signOutBlock.bind(engine);
    jest.spyOn(engine, "signOutBlock").mockImplementation(() => {
      sentAtSignOut ??= pingCalls(device).length - before;
      return signOutBlock();
    });
    const first = holdNext(device, (call) => call.path.endsWith("/pings"));
    device.clock.advance(16_000);
    const ticking = runtime.tick();
    await first.arrived;
    const leaving = runtime.logout();
    await soon();
    first.release();
    await expect(leaving).resolves.toMatchObject({ status: "blocked", reason: "trip" });
    expect(sentAtSignOut).toBe(1);
    // The clock's upload carries on, a batch a turn, until nothing is left.
    await ticking;
    expect(engine.getState()).toMatchObject({ bufferedCount: 0, syncedCount: 103 });
    // Nothing switched the recorder off.
    expect({ ...device.capture }).toMatchObject({ running: true, stops: 0 });
    expect(pingCalls(device).slice(before).map(pointsOf).map((points) => points.length)).toEqual([
      3, 40, 40, 17,
    ]);
    expect(trip.batches.map((batch) => batch.sequence)).toEqual([0, 1, 2, 3, 4]);
  });

  it("sends an earlier trip's backlog a batch a turn too, and settles it when the last one is in", async () => {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    device.backend.online = false;
    await drive(device, runtime, 60);
    // End is confirmed offline: the manifest is frozen with the backlog declared.
    await engineOf(runtime).requestEnd();
    await engineOf(runtime).confirmEnd();
    // The app is killed. Meanwhile the server takes that End (its reply was lost).
    const frozen = (await (await saved(device, user.id)).meta(trip.id)).endManifest!;
    trip.manifest = frozen;
    trip.status = "ended";
    trip.endedAtMs = device.clock.now();
    // A new run, still offline at first. How many batches each of its steps sends.
    const sentPerStep: number[] = [];
    const reopened = boot(device);
    await reopened.start();
    const before = pingCalls(device).length;
    const engine = engineOf(reopened);
    const lane = engine as unknown as { inLane(step: () => Promise<unknown>, tapped?: boolean): Promise<unknown> };
    const inLane = lane.inLane.bind(engine);
    jest.spyOn(lane, "inLane").mockImplementation((step, tapped) =>
      inLane(async () => {
        const sent = pingCalls(device).length;
        try {
          return await step();
        } finally {
          sentPerStep.push(pingCalls(device).length - sent);
        }
      }, tapped),
    );
    // Back online it finds no open trip: this one is an earlier trip now. Each step
    // sends one of its batches, and the last one settles it.
    device.backend.online = true;
    await reopened.foreground();
    await settle(reopened);
    expect(pingCalls(device).length - before).toBeGreaterThan(1);
    expect(Math.max(...sentPerStep)).toBe(1);
    expect(trip.status).toBe("sealed");
    expect(trip.batches.reduce((sum, batch) => sum + batch.submitted, 0)).toBe(63);
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
  });
});

describe("a sign-out confirmed while the app is still starting", () => {
  /**
   * An earlier trip with one batch (two points) the server still expects: its End was
   * confirmed offline and taken by the server, and the app was killed before the batch
   * went. The app is opened again, online, and its start-up is reading that trip's
   * state before sending the batch (`lookup` holds that read).
   *
   * With `unansweredStart`, a run in between came off that trip without being able to
   * read its state, so the batch stayed, and sent a Start that got no answer. By the
   * time the app is opened again the server's "no open trip" settles that Start.
   */
  async function coldOpenWithABatchWaiting({ unansweredStart = false } = {}) {
    const device = createDevice();
    const { user, runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // batch 0
    device.backend.online = false;
    await drive(device, runtime, 2);
    await engineOf(runtime).requestEnd();
    await engineOf(runtime).confirmEnd();
    const frozen = (await (await saved(device, user.id)).meta(trip.id)).endManifest!;
    trip.manifest = frozen;
    trip.status = "ended";
    trip.endedAtMs = device.clock.now();
    device.backend.online = true;
    const before = pingCalls(device).length;
    if (unansweredStart) {
      device.backend.failNext(new RegExp(`/trips/${trip.id}$`), "network");
      const between = boot(device);
      await between.start();
      device.backend.failNext("/trips/start", "network");
      device.backend.failNext("/trips/current", "network");
      await engineOf(between).start(ASSIGNMENT_ID);
      expect(engineOf(between).getState()).toMatchObject({ startUncertain: true, trip: null });
      expect(heldPoints(device, trip)).toHaveLength(1);
      device.clock.advance(START_SETTLE_MS);
    }
    const reopened = boot(device);
    const lookup = holdNext(device, (call) => call.path.endsWith(`/trips/${trip.id}`));
    const starting = reopened.start();
    await lookup.arrived;
    // The driver is signed in, so Profile already offers Sign out.
    expect(reopened.getSnapshot().session.status).toBe("active");
    const sent = () => pingCalls(device).length - before;
    return { device, user, trip, reopened, engine: engineOf(reopened), lookup, starting, sent };
  }

  it("sends nothing behind the driver's yes, refuses while the batch is unsent, then sends it", async () => {
    const { device, trip, reopened, engine, lookup, starting, sent } = await coldOpenWithABatchWaiting();
    // When sign-out gets its turn in the lane, how many batches had been sent.
    let sentAtSignOut: number | null = null;
    const signOutBlock = engine.signOutBlock.bind(engine);
    jest.spyOn(engine, "signOutBlock").mockImplementation(() => {
      sentAtSignOut ??= sent();
      return signOutBlock();
    });
    // The driver confirms Sign out while start-up is still preparing that upload.
    const leaving = reopened.logout();
    await soon();
    lookup.release();
    const result = await leaving;
    await starting;
    expect(sentAtSignOut).toBe(0);
    expect(result).toMatchObject({ status: "blocked", reason: "unsent" });
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
    // The refused sign-out is over, so the batch goes: no clock tick is needed.
    const held = () => device.store.dump().filter((row) => row.tripId === trip.id).length;
    await until(() => held() === 0);
    expect(pingCalls(device).slice(-sent()).map(pointsOf).map((points) => points.length)).toEqual([2]);
    expect(trip.status).toBe("sealed");
    expect(held()).toBe(0);
    // With nothing left on the phone, sign-out goes through.
    await expect(reopened.logout()).resolves.toEqual({ status: "signed_out", everywhere: true });
  });

  it("sends nothing while sign-out puts an unanswered Start to the server, and still refuses while the batch is unsent", async () => {
    const { device, user, trip, reopened, engine, lookup, starting, sent } =
      await coldOpenWithABatchWaiting({ unansweredStart: true });
    // When sign-out comes to decide, how many batches had been sent.
    let sentAtSignOut: number | null = null;
    const signOutBlock = engine.signOutBlock.bind(engine);
    jest.spyOn(engine, "signOutBlock").mockImplementation(() => {
      sentAtSignOut ??= sent();
      return signOutBlock();
    });
    const asked = device.backend.callsTo("/trips/current").length;
    // The driver confirms Sign out while start-up is still preparing that upload.
    const leaving = reopened.logout();
    await soon();
    lookup.release();
    const result = await leaving;
    await starting;
    // Sign-out asked the server about that Start in its own step, and it opened nothing.
    expect(device.backend.callsTo("/trips/current").length).toBe(asked + 1);
    expect(engine.getState()).toMatchObject({ startUncertain: false, trip: null });
    expect(device.backend.activeTrip(user.id)).toBeUndefined();
    // That look sent nothing: the batch was still on the phone when sign-out decided.
    expect(sentAtSignOut).toBe(0);
    expect(result).toMatchObject({ status: "blocked", reason: "unsent" });
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
    expect(reopened.getSnapshot().session.status).toBe("active");
    // The refused sign-out is over, so the batch goes: no clock tick is needed.
    const held = () => device.store.dump().filter((row) => row.tripId === trip.id).length;
    await until(() => held() === 0);
    expect(pingCalls(device).slice(-sent()).map(pointsOf).map((points) => points.length)).toEqual([2]);
    expect(trip.status).toBe("sealed");
    expect(held()).toBe(0);
    // With nothing left on the phone, a fresh confirmation signs the driver out.
    await expect(reopened.logout()).resolves.toEqual({ status: "signed_out", everywhere: true });
  });

  it("holds nothing back once a sign-out has thrown", async () => {
    const { device, trip, reopened, lookup, starting, sent } = await coldOpenWithABatchWaiting();
    jest.spyOn(reopened.session, "logout").mockRejectedValue(new Error("secure storage failed"));
    const leaving = reopened.logout();
    await soon();
    lookup.release();
    await expect(leaving).rejects.toThrow("secure storage failed");
    await starting;
    const held = () => device.store.dump().filter((row) => row.tripId === trip.id).length;
    await until(() => held() === 0);
    expect(sent()).toBe(1);
    expect(trip.status).toBe("sealed");
    expect(held()).toBe(0);
  });

  it("holds nothing back once a sign-out has failed at the server", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    device.backend.failNext(/\/auth\/logout$/, "network");
    await expect(runtime.logout()).resolves.toMatchObject({ status: "failed" });
    expect(runtime.getSnapshot().session.status).toBe("active");
    // Still signed in: the driver starts a trip, and its points are sent as usual.
    await engineOf(runtime).start(ASSIGNMENT_ID);
    await drive(device, runtime, 3);
    expect(pingCalls(device).map(pointsOf).map((points) => points.length)).toEqual([3]);
    expect(engineOf(runtime).getState()).toMatchObject({ syncedCount: 3, bufferedCount: 0 });
  });

  it("holds nothing back when the sign-out is given up, and ends the hold only once", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    await drive(device, runtime, 2);
    // Sign out is confirmed, and nothing follows it. The clock's upload is due.
    const over = engine.signOutAsked();
    device.clock.advance(16_000);
    await runtime.tick();
    expect(pingCalls(device)).toHaveLength(0);
    expect(engine.getState().bufferedCount).toBe(2);
    // Given up: what was held is sent without waiting for the next tick.
    over();
    await until(() => engine.getState().syncedCount === 2);
    expect(pingCalls(device).map(pointsOf).map((points) => points.length)).toEqual([2]);
    // Ending it a second time does not undo a later sign-out's hold.
    over();
    const again = engine.signOutAsked();
    await drive(device, runtime, 2);
    device.clock.advance(16_000);
    await runtime.tick();
    expect(pingCalls(device)).toHaveLength(1);
    again();
    await until(() => engine.getState().syncedCount === 4);
    expect(pingCalls(device).map(pointsOf).map((points) => points.length)).toEqual([2, 2]);
    expect(engine.getState()).toMatchObject({ syncedCount: 4, bufferedCount: 0 });
  });
});
