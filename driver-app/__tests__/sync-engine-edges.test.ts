import * as copy from "../src/engine/copy";
import type { DriverRuntime } from "../src/runtime/runtime";
import {
  ASSIGNMENT_ID,
  boot,
  captureLogs,
  createDevice,
  drive,
  engineOf,
  settle,
  startedTrip,
  type Device,
} from "./helpers/harness";

/** The less travelled paths of the engine: each is a real situation on a phone. */

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

async function minuteLater(device: Device, runtime: DriverRuntime): Promise<void> {
  device.clock.advance(61_000);
  await runtime.tick();
  await settle(runtime);
}

const point = (device: Device, sequence: number) => ({
  recorded_at: new Date(device.clock.now()).toISOString(),
  lat: 6.4,
  lon: 3.3,
  accuracy_m: 5,
  speed_mps: null,
  heading_degrees: null,
  sequence_number: sequence,
});

describe("start", () => {
  it("shows the trip as running elsewhere when Start finds one already open from another device", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const elsewhere = device.backend.startTripElsewhere(user.id, { client: "android" });
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({
      trip: { id: elsewhere.id },
      startedElsewhere: true,
      startUncertain: false,
      capture: "off",
    });
    expect(device.capture.starts).toBe(0);
    // A second tap does nothing: there is already a trip.
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
  });

  it("leaves the trip open with Resume when the phone refuses to start the tracking service", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    device.capture.failStart = true;
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({
      trip: { id: device.backend.activeTrip(user.id)!.id },
      capture: "needs_resume",
      error: copy.CAPTURE_START_FAILED,
    });
    device.capture.failStart = false;
    await engineOf(runtime).resume();
    expect(engineOf(runtime).getState()).toMatchObject({ capture: "running", error: undefined });
  });

  it("keeps the local trip and says so when the server can't be asked on opening", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    const reopened = boot(device);
    device.backend.online = false;
    await reopened.foreground();
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: trip.id },
      serverTripVerified: false,
      error: copy.CURRENT_TRIP_UNCHECKED,
      capture: "needs_resume",
      online: false,
    });
    // Offline, the driver can still resume recording; End waits for the server.
    await engineOf(reopened).resume();
    await drive(device, reopened, 3);
    expect(engineOf(reopened).getState()).toMatchObject({ capture: "running", bufferedCount: 3 });
    await engineOf(reopened).requestEnd();
    expect(engineOf(reopened).getState().endConfirmation).toBeNull();
    device.backend.online = true;
    await minuteLater(device, reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ serverTripVerified: true, bufferedCount: 0 });
  });
});

describe("uploads", () => {
  it("keeps the batch when the conflict can't be resolved yet, and resolves it later", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await device.backend.uploadElsewhere(trip, 0, [point(device, 0)]);
    device.backend.failNext("/evidence", "network");
    await drive(device, runtime, 3);
    expect(engine.getState()).toMatchObject({
      error: copy.SEQUENCE_UNMATCHED,
      bufferedCount: 3,
      capture: "running",
      captureStop: null,
    });
    // The failed attempt did not count as a renumbering: the next one succeeds.
    await drive(device, runtime, 3);
    expect(engine.getState()).toMatchObject({ bufferedCount: 0, capture: "running" });
    expect(trip.batches.map((batch) => batch.sequence).sort()).toEqual([0, 1, 2]);
  });

  it("waits, without deleting, when it can't confirm that the server ended an earlier trip", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3); // the trip's protocol is known from Start
    device.backend.online = false;
    await drive(device, runtime, 3);
    await device.backend.autoEnd(trip);
    device.backend.online = true;
    // Uploads are refused as already ended, but the trip's status can't be read yet.
    for (let attempt = 0; attempt < 6; attempt += 1)
      device.backend.failNext(new RegExp(`/trips/${trip.id}$`), { status: 503, code: "X" });
    await minuteLater(device, runtime);
    expect(device.capture.running).toBe(false);
    expect(device.store.dump().some((row) => row.tripId === trip.id)).toBe(true);
    expect(engineOf(runtime).getState().notices).toHaveLength(0);
  });

  it("tells the driver once when an earlier trip is finally judged incomplete, then removes it", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    device.backend.failNext("/pings", { status: 422, code: "SOME_REFUSAL" });
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    expect(trip.status).toBe("ended");
    // The app is closed; the server's window closes meanwhile.
    trip.graceExpired = true;
    const reopened = boot(device);
    await reopened.foreground();
    await settle(reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null });
    expect(engineOf(reopened).getState().notices.map((notice) => notice.text)).toEqual([copy.EARLIER_INCOMPLETE]);
    expect(device.store.dump().filter((row) => row.tripId === trip.id)).toHaveLength(0);
  });

  it("warns about earlier updates that were not accepted while their trip is still open", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    device.backend.failNext("/pings", { status: 422, code: "SOME_REFUSAL" });
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    const reopened = boot(device);
    await reopened.foreground();
    await settle(reopened);
    expect(engineOf(reopened).getState().error).toBe(copy.EARLIER_NOT_ACCEPTED);
    expect(device.store.dump().some((row) => row.tripId === trip.id)).toBe(true);
  });
});

describe("End", () => {
  it("says End is not confirmed while the server still shows the trip as running", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    device.backend.failNext("/end", { status: 403, code: "SOMETHING" });
    await engine.confirmEnd();
    expect(engine.getState()).toMatchObject({
      authorityUncertain: true,
      serverTripVerified: true,
      error: copy.END_NOT_CONFIRMED_YET,
      capture: "off",
    });
    expect(trip.status).toBe("active");
    // "Check trip status": the same frozen manifest is sent again and the trip seals.
    await engine.requestEnd();
    expect(trip.status).toBe("sealed");
    expect(device.backend.callsTo("/end")[1]!.body).toBe(device.backend.callsTo("/end")[0]!.body);
    expect(engine.getState()).toMatchObject({ trip: null, error: undefined });
  });

  it("finishes straight away when the resent End seals", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    device.backend.failNext("/end", "network");
    device.backend.failNext("/trips/current", "network");
    await engine.confirmEnd();
    expect(engine.getState()).toMatchObject({ authorityUncertain: true, error: copy.TRIP_STATUS_UNCONFIRMED });
    // A cold start has to learn how the trip's evidence is saved before resending.
    const reopened = boot(device);
    await reopened.foreground();
    await settle(reopened);
    expect(trip.status).toBe("sealed");
    expect(engineOf(reopened).getState().trip).toBeNull();
  });

  it("can't end while the session is lost during the final upload, and carries on recording", async () => {
    const device = createDevice();
    const { runtime, engine, trip, user } = await startedTrip(device);
    await drive(device, runtime, 3);
    device.backend.online = false;
    await drive(device, runtime, 3);
    device.backend.online = true;
    user.sessionVersion += 1; // revoked: the End's own upload is the first call to find out
    await engine.requestEnd();
    await settle(runtime);
    expect(engine.getState()).toMatchObject({ endConfirmation: null, error: copy.END_NOT_POSSIBLE });
    expect(trip.status).toBe("active");
    expect(device.capture.running).toBe(true);
    expect(engine.getState().capture).toBe("running");
  });

  it("says so when the phone can't read its saved points for End", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    await drive(device, runtime, 3);
    const failing = jest.spyOn(device.store, "list").mockRejectedValue(new Error("disk I/O error"));
    await engine.requestEnd();
    failing.mockRestore();
    expect(engine.getState()).toMatchObject({
      storageReady: false,
      endConfirmation: null,
      error: copy.END_NOT_POSSIBLE,
    });
  });

  /** End is refused as a mismatch, and the phone can't write the repaired manifest. */
  async function repairFailsToSave() {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await device.backend.uploadElsewhere(trip, 1, [point(device, 3)]);
    await engine.requestEnd();
    const commit = device.store.commit.bind(device.store);
    jest.spyOn(device.store, "commit").mockImplementation(async (writes) => {
      // The first write after the server refused the End is the repair itself.
      if (device.backend.callsTo("/end").length === 1) throw new Error("database or disk is full");
      return commit(writes);
    });
    await engine.confirmEnd();
    jest.restoreAllMocks();
    logs = captureLogs();
    expect(engine.getState()).toMatchObject({ storageReady: false, error: copy.END_STORAGE_FAILED });
    expect(trip.status).toBe("active");
    return { device, runtime, engine, trip };
  }

  it("keeps the driver's End when the repaired manifest can't be saved, and finishes it once storage works", async () => {
    const { device, runtime, engine, trip } = await repairFailsToSave();
    await runtime.foreground();
    await settle(runtime);
    // Never back to "Resume trip": the End was confirmed, and it is carried through.
    expect(device.capture.starts).toBe(1);
    expect(trip.status).toBe("sealed");
    expect(trip.manifest!.entries).toHaveLength(2);
    expect(engine.getState()).toMatchObject({ trip: null, storageReady: true });
  });

  it("still knows the trip was ended if the app dies in the middle of the repair", async () => {
    const { device, trip } = await repairFailsToSave();
    device.backend.online = false;
    const reopened = boot(device); // a new process; the old one never finished the repair
    await reopened.foreground();
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: trip.id },
      authorityUncertain: true,
      capture: "off",
    });
    // Resume is not on offer, and tapping it would do nothing.
    await engineOf(reopened).resume();
    await drive(device, reopened, 2);
    expect(device.capture.starts).toBe(1);
    expect(engineOf(reopened).getState().bufferedCount).toBe(0);
    device.backend.online = true;
    await minuteLater(device, reopened);
    expect(trip.status).toBe("sealed");
    expect(trip.manifest!.ping_count).toBe(4);
  });

  it("does not call the trip complete after a repair that adopts a refused point", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    // The server holds a batch this phone has no record of, with one point refused.
    const foreign = await device.backend.uploadElsewhere(trip, 1, [point(device, 3), point(device, 4)]);
    foreign.accepted = 1;
    foreign.rejected = 1;
    foreign.results = [
      { index: 0, sequence_number: 3, status: "accepted", rejection_code: null },
      { index: 1, sequence_number: 4, status: "rejected", rejection_code: "INVALID_SPEED" },
    ];
    await engine.requestEnd();
    // As far as this phone knew, everything was delivered and clean.
    expect(engine.getState().endConfirmation?.complete).toBe(true);
    await engine.confirmEnd();
    const sent = device.backend.callsTo("/end").map((call) => JSON.parse(call.body).evidence_manifest);
    expect(sent.map((manifest) => manifest.complete)).toEqual([true, false]);
    expect(trip.manifest).toMatchObject({ complete: false });
    expect(trip.manifest!.entries).toHaveLength(2);
  });

  it("ignores End and Resume when there is nothing for them to act on", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const engine = engineOf(runtime);
    await engine.requestEnd();
    await engine.confirmEnd();
    await engine.cancelEnd();
    await engine.resume();
    await engine.handleLocationError();
    await engine.flush("7d3f7a52-4b8e-4f43-9d1a-2f0c6f1b9a10");
    expect(engine.getState()).toMatchObject({ trip: null, busy: false, endConfirmation: null });
    expect(device.capture.starts).toBe(0);
    expect(await engine.signOutBlock()).toBeNull();
  });
});

describe("recording health", () => {
  it("notes a native location failure and checks what was lost", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    await drive(device, runtime, 3);
    device.capture.ready.locationServices = false;
    await runtime.onLocationError();
    expect(engine.getState()).toMatchObject({ gps: "unavailable" });
    expect(engine.getState().faults).toEqual(["location_off"]);
    expect(device.alerts.shown).toEqual(["location_off"]);
    // The same loss is alerted once, not on every check.
    await runtime.onLocationError();
    expect(device.alerts.shown).toEqual(["location_off"]);
  });

  it("says it is recording again once fixes are saved after location came back, with nothing left of a refused Resume", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    await drive(device, runtime, 3);
    // The phone's location is switched off: no fix comes, and the loss is on the trip.
    device.capture.ready.locationServices = false;
    await runtime.onLocationError();
    device.clock.advance(20_000);
    await runtime.tick();
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", gps: "unavailable" });
    // The driver taps "Resume trip" before switching it back on, and is told why not.
    await engine.resume();
    expect(engine.getState().error).toBe(copy.START_BLOCKED);
    expect(engine.getState().blockers.map((row) => row.label)).toEqual([copy.READINESS.locationServices.label]);
    // Location is switched back on. The recorder was never switched off, so the phone
    // hands the app fixes again, and they are saved.
    device.capture.ready.locationServices = true;
    const saved = engine.getState().bufferedCount + engine.getState().syncedCount;
    await drive(device, runtime, 2);
    expect(engine.getState().bufferedCount + engine.getState().syncedCount).toBe(saved + 2);
    // The app says it is recording, and the refusal has gone with nothing to tap.
    expect(engine.getState()).toMatchObject({
      capture: "running",
      gps: "granted",
      error: undefined,
      blockers: [],
      // The gap stays on the trip: it can no longer be declared complete.
      faults: ["location_off"],
    });
    expect(device.capture.stops).toBe(0);
  });

  it("keeps a refused Resume on screen while no fix has come since", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    await drive(device, runtime, 3);
    device.capture.ready.locationServices = false;
    await runtime.onLocationError();
    device.clock.advance(20_000);
    await runtime.tick();
    await engine.resume();
    // The clock runs and the app is opened again with location still off.
    device.clock.advance(20_000);
    await runtime.tick();
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({ capture: "needs_resume", error: copy.START_BLOCKED });
    expect(engine.getState().blockers).toHaveLength(1);
  });

  it("stays stopped and sends nothing when the phone still can't save as the app is opened", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2); // two points saved, not sent yet
    device.store.failWrites = new Error("database or disk is full");
    await drive(device, runtime, 1); // this one can't be saved
    const stopped = {
      trip: { id: trip.id },
      storageReady: false,
      capture: "stopped",
      error: copy.CAPTURE_STORAGE_FAILED,
      bufferedCount: 2,
    };
    expect(engine.getState()).toMatchObject(stopped);
    expect(device.capture.running).toBe(false);
    // The driver opens the app while the disk is still full: the phone is tried again
    // and still can't save, so nothing changes and nothing leaves the phone.
    await runtime.foreground();
    await minuteLater(device, runtime);
    await drive(device, runtime, 2);
    await engine.flush(trip.id);
    expect(engine.getState()).toMatchObject(stopped);
    expect(engine.getState().faults).toEqual(["storage"]);
    expect(device.backend.callsTo("/pings")).toHaveLength(0);
    expect(device.capture.running).toBe(false);
    expect(device.capture.starts).toBe(1);
    // Space is freed. Opening the app finds that the phone can save again: the two
    // points are sent, the gap is on the trip's record, and "Resume trip" is offered.
    device.store.failWrites = null;
    await runtime.foreground();
    expect(engine.getState()).toMatchObject({
      storageReady: true,
      error: undefined,
      capture: "needs_resume",
      faults: ["storage"],
      bufferedCount: 0,
    });
    expect(device.backend.callsTo("/pings")).toHaveLength(1);
    const reopened = boot(device);
    await reopened.start();
    expect(engineOf(reopened).getState().faults).toEqual(["storage"]);
  });

  it("records that notifications were switched off, without an alert it could not show", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    device.capture.ready.notifications = false;
    await runtime.foreground();
    expect(engine.getState().faults).toEqual(["notifications_off"]);
    expect(device.alerts.shown).toEqual([]);
    expect(engine.getState().capture).toBe("running");
  });

  it("keeps recording, with no fault, while the notification settings can't be read mid-trip", async () => {
    const device = createDevice();
    const { runtime, engine } = await startedTrip(device);
    device.capture.ready.notificationsUnchecked = true;
    await runtime.foreground();
    await drive(device, runtime, 3);
    expect(engine.getState()).toMatchObject({ faults: [], capture: "running", bufferedCount: 0 });
    expect(device.alerts.shown).toEqual([]);
    // The open trip can also be resumed after the app was closed: only Start waits.
    const reopened = boot(device);
    await reopened.foreground();
    expect(engineOf(reopened).getState().capture).toBe("needs_resume");
    await engineOf(reopened).resume();
    expect(engineOf(reopened).getState()).toMatchObject({ capture: "running", faults: [], blockers: [] });
    // A notice known to be switched off is still recorded against the trip.
    device.capture.ready.notifications = false;
    await reopened.foreground();
    expect(engineOf(reopened).getState().faults).toEqual(["notifications_off"]);
  });

  it("holds back a frozen End once another device owns the trip", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await device.backend.uploadElsewhere(trip, 0, [point(device, 0)]);
    await drive(device, runtime, 3); // one renumbering, sent as 1
    // The last points can't be sent, and End is confirmed and frozen offline.
    device.backend.online = false;
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    expect(engine.getState()).toMatchObject({ authorityUncertain: true, captureStop: null });
    // Meanwhile another device writes the next number.
    await device.backend.uploadElsewhere(trip, 2, [point(device, 9)]);
    // Back online, the server's receipts are read before the End is sent again, and
    // they show the conflict.
    device.backend.online = true;
    await minuteLater(device, runtime);
    expect(engine.getState()).toMatchObject({ captureStop: "another_device", capture: "stopped" });
    const ends = device.backend.callsTo("/end").length;
    const uploads = device.backend.callsTo("/pings").length;
    // From here this phone sends no End, no reconcile and no update, restart or not.
    await minuteLater(device, runtime);
    await engine.requestEnd();
    const reopened = boot(device);
    await reopened.foreground();
    await minuteLater(device, reopened);
    expect(device.backend.callsTo("/end")).toHaveLength(ends);
    expect(device.backend.callsTo("/pings")).toHaveLength(uploads);
    expect(device.backend.callsTo("/reconcile")).toHaveLength(0);
    expect(trip.status).toBe("active");
  });
});
