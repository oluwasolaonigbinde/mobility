import { queueKeyName } from "../src/engine/crypto";
import { REQUEST_TIMEOUT_MS } from "../src/api/fetch-timeout";
import * as copy from "../src/engine/copy";
import { START_SETTLE_MS } from "../src/engine/sync-engine";
import { APPLICATION_LINK } from "../src/session/link-parser";
import { RESET_COPY } from "../src/session/password-reset";
import { SESSION_COPY } from "../src/session/session";
import { SITE_URL } from "./helpers/fake-backend";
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

/** Session and engine together, as the app runs them. */

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

const MINUTE = 60_000;

describe("session lapse mid-trip", () => {
  it("keeps recording, raises the alert, and resumes sending only when the same driver signs in", async () => {
    const device = createDevice();
    const { runtime, engine, trip, user } = await startedTrip(device);
    await drive(device, runtime, 3);
    user.sessionVersion += 1; // signed out everywhere, e.g. from the website
    await drive(device, runtime, 3);
    await settle(runtime);
    expect(runtime.getSnapshot().session).toMatchObject({ status: "lapsed", driverId: user.id });
    expect(device.alerts.shown).toEqual(["lapse"]);
    // Recording carries on; nothing is sent while signed out.
    const sentBefore = device.backend.callsTo("/pings").length;
    await drive(device, runtime, 12);
    expect(device.capture.running).toBe(true);
    expect(engine.getState()).toMatchObject({ capture: "running", bufferedCount: 15, sessionUsable: false });
    expect(device.backend.callsTo("/pings")).toHaveLength(sentBefore);
    expect(runtime.getEngine()).toBe(engine);

    await expect(runtime.login(user.email, user.password)).resolves.toEqual({ status: "signed_in" });
    await settle(runtime);
    expect(device.alerts.cleared).toContain("lapse");
    expect(engine.getState()).toMatchObject({ bufferedCount: 0, syncedCount: 18, sessionUsable: true });
    expect(trip.batches.reduce((sum, batch) => sum + batch.accepted, 0)).toBe(18);
    expect(device.capture.starts).toBe(1); // recording never stopped, so never restarted
  });

  it("keeps recording past the 12-hour cap and through a restart while signed out", async () => {
    const device = createDevice();
    const { runtime, trip, user } = await startedTrip(device);
    await drive(device, runtime, 3);
    device.clock.advance(12 * 60 * MINUTE);
    await runtime.tick();
    await settle(runtime);
    expect(runtime.getSnapshot().session).toMatchObject({ status: "lapsed", lapseReason: "expired" });
    expect(device.alerts.shown).toContain("lapse");

    const headless = boot(device);
    await drive(device, headless, 3);
    expect(headless.getSnapshot().session.status).toBe("lapsed");
    expect(engineOf(headless).getState()).toMatchObject({ trip: { id: trip.id }, bufferedCount: 3 });
    void user;
  });

  it("refreshes the token from the background task while the screen is off", async () => {
    const device = createDevice();
    const { runtime } = await startedTrip(device);
    device.clock.advance(41 * MINUTE);
    await drive(device, runtime, 1);
    expect(device.backend.callsTo("/auth/refresh")).toHaveLength(1);
    // And never more than once per 5 minutes, however many fixes arrive.
    device.backend.online = false;
    device.clock.advance(45 * MINUTE);
    await drive(device, runtime, 30);
    expect(device.backend.callsTo("/auth/refresh")).toHaveLength(2);
  });
});

describe("another driver on the same phone", () => {
  it("removes the other driver's unsent trip only after an explicit yes", async () => {
    const device = createDevice();
    const { runtime, trip, user: first } = await startedTrip(device);
    await drive(device, runtime, 3);
    first.sessionVersion += 1;
    await drive(device, runtime, 4);
    await settle(runtime);
    const second = device.backend.addUser({ email: "driver2@example.com" });

    await expect(runtime.login(second.email, second.password)).resolves.toEqual({ status: "confirm_removal" });
    expect(SESSION_COPY.removeOtherTrip).toContain("may not be paid");
    // Still the first driver's phone: still recording, data intact, no token stored.
    expect(runtime.getSnapshot().session).toMatchObject({ status: "lapsed", driverId: first.id, accountSwitchPending: true });
    expect(device.capture.running).toBe(true);
    expect(device.secrets.values.has("cardvert.session")).toBe(false);
    expect(device.store.dump().some((row) => row.ownerDriverId === first.id)).toBe(true);

    // Backing out changes nothing.
    await runtime.session.cancelAccountSwitch();
    await drive(device, runtime, 1);
    expect(engineOf(runtime).getState().bufferedCount).toBe(5);

    await runtime.login(second.email, second.password);
    await expect(runtime.confirmAccountSwitch()).resolves.toEqual({ status: "signed_in" });
    expect(runtime.getSnapshot().session).toMatchObject({ status: "active", driverId: second.id });
    expect(device.capture.running).toBe(false);
    expect(device.store.dump().some((row) => row.ownerDriverId === first.id)).toBe(false);
    expect(device.secrets.values.has(queueKeyName(first.id))).toBe(false);
    // The new driver sees no trip of the other driver, and nothing of it is ever sent.
    expect(engineOf(runtime).getState()).toMatchObject({ trip: null, bufferedCount: 0 });
    const sent = device.backend.callsTo("/pings").length;
    await runtime.onLocations([{ timestamp: device.clock.now(), coords: { latitude: 6.5, longitude: 3.4 } }]);
    expect(device.backend.callsTo("/pings")).toHaveLength(sent);
    expect(trip.batches.reduce((sum, batch) => sum + batch.submitted, 0)).toBe(3);
  });

  it("writes nothing for the removed driver, even from an upload that was still in flight", async () => {
    const device = createDevice();
    const { runtime, engine, user: first } = await startedTrip(device);
    await drive(device, runtime, 2);
    first.sessionVersion += 1;
    await drive(device, runtime, 1); // the lapse is noticed here
    await settle(runtime);
    const second = device.backend.addUser({ email: "driver2@example.com" });
    await runtime.login(second.email, second.password);
    await runtime.confirmAccountSwitch();
    // The old engine is closed: late calls into it do nothing.
    await engine.handleFixes([{ timestamp: device.clock.now(), coords: { latitude: 6.5, longitude: 3.4 } }]);
    await engine.flush("7d3f7a52-4b8e-4f43-9d1a-2f0c6f1b9a10");
    await engine.tick();
    await engine.refresh({ visible: true });
    await engine.start(ASSIGNMENT_ID);
    expect(device.store.dump().some((row) => row.ownerDriverId === first.id)).toBe(false);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(1);
  });

  it("waits for a fix that is still being recorded before deleting, so nothing is written back", async () => {
    const device = createDevice();
    const { runtime, engine, user: first } = await startedTrip(device);
    await drive(device, runtime, 2);
    first.sessionVersion += 1;
    await drive(device, runtime, 1); // the lapse is noticed here
    await settle(runtime);
    const second = device.backend.addUser({ email: "driver2@example.com" });
    await runtime.login(second.email, second.password);

    // The location task delivers three fixes; the first is held inside storage, so the
    // old driver's writer is mid-flight, with its key in memory, when removal starts.
    const list = device.store.list.bind(device.store);
    let release = () => {};
    const reached = new Promise<void>((arrived) => {
      jest.spyOn(device.store, "list").mockImplementationOnce(async (table, filter) => {
        arrived();
        await new Promise<void>((resolve) => (release = resolve));
        return list(table, filter);
      });
    });
    const fixes = [0, 1, 2].map((index) => ({
      timestamp: device.clock.now() + index,
      coords: { latitude: 6.5 + index / 1000, longitude: 3.4, accuracy: 6 },
    }));
    const recording = engine.handleFixes(fixes);
    await reached;
    const deleted = jest.spyOn(device.store, "deleteOwner");
    const switching = runtime.confirmAccountSwitch();
    await settle();
    // Removal has not touched the rows while that writer is still running.
    expect(deleted).not.toHaveBeenCalled();
    release();
    await expect(switching).resolves.toEqual({ status: "signed_in" });
    await recording;
    await settle(runtime);
    expect(deleted).toHaveBeenCalledWith(first.id);
    jest.restoreAllMocks();
    expect(device.store.dump().some((row) => row.ownerDriverId === first.id)).toBe(false);
    expect(device.secrets.values.has(queueKeyName(first.id))).toBe(false);
    // The closed writer stays closed, and the alert for a storage fault is not raised.
    await engine.handleFixes(fixes);
    expect(device.store.dump().some((row) => row.ownerDriverId === first.id)).toBe(false);
    expect(device.alerts.shown).not.toContain("storage");
  });

  it("asks too when the other driver's data can no longer be read", async () => {
    const device = createDevice();
    const { runtime, user: first } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engineOf(runtime).requestEnd();
    await engineOf(runtime).confirmEnd();
    device.backend.online = false;
    const reopened = boot(device);
    await reopened.start();
    device.secrets.values.delete(queueKeyName(first.id));
    device.secrets.values.delete("cardvert.session");
    // Leave a row behind so there is something unreadable.
    await device.store.commit([
      { type: "put", table: "records", record: { storageKey: "x", ownerDriverId: first.id, tripId: "t", kind: "pending", iv: new Uint8Array(12), ciphertext: new Uint8Array(20) } },
    ]);
    device.backend.online = true;
    const second = device.backend.addUser({ email: "driver2@example.com" });
    const fresh = boot(device);
    await expect(fresh.login(second.email, second.password)).resolves.toEqual({ status: "confirm_removal" });
    await expect(fresh.confirmAccountSwitch()).resolves.toEqual({ status: "signed_in" });
    expect(device.store.dump().some((row) => row.ownerDriverId === first.id)).toBe(false);
  });
});

describe("sign-out", () => {
  it("is blocked during a trip and while points are unsent, then allowed", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await expect(runtime.logout()).resolves.toEqual({
      status: "blocked",
      reason: "trip",
      error: SESSION_COPY.signOutDuringTrip,
    });
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);

    // The trip ends on the server while this phone still holds points it could not send.
    device.backend.online = false;
    await drive(device, runtime, 3);
    await device.backend.autoEnd(trip);
    device.backend.online = true;
    // Both passes on opening (session restored, then app on screen) fail to read the
    // trip's state, and nothing is sent or settled until it can be read.
    device.backend.failNext(new RegExp(`/trips/${trip.id}$`), "network");
    device.backend.failNext(new RegExp(`/trips/${trip.id}$`), "network");
    const uploads = device.backend.callsTo("/pings").length;
    const reopened = boot(device);
    await reopened.foreground();
    expect(engineOf(reopened).getState()).toMatchObject({ trip: null });
    expect(device.backend.callsTo("/pings").length).toBe(uploads);
    await expect(reopened.logout()).resolves.toEqual({
      status: "blocked",
      reason: "unsent",
      error: SESSION_COPY.signOutWithUnsent,
    });

    // Once the server's outcome is known the points are settled, and sign-out works.
    device.clock.advance(61_000);
    await reopened.tick();
    await settle(reopened);
    await expect(reopened.logout()).resolves.toEqual({ status: "signed_out", everywhere: true });
  });

  /** Holds every request to `fragment` back until released, as a slow connection would. */
  function holdRequests(device: Device, fragment: string) {
    const send = device.backend.fetch;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = 0;
    device.backend.fetch = async (input, init) => {
      if ((input instanceof Request ? input.url : String(input)).includes(fragment)) {
        held += 1;
        await gate;
      }
      return send(input, init);
    };
    return { release, held: () => held };
  }

  it("is refused while a Start has no answer, and finds the trip that Start opened", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    // The server opens the trip, but its reply and the look-up that follows are both lost.
    device.backend.failNext("/trips/start", "lost_reply");
    device.backend.failNext("/trips/current", "network");
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({ startUncertain: true, trip: null });
    expect(device.backend.activeTrip(user.id)).toBeDefined();
    // Sign-out asks the server first. While it still can't say, the driver stays signed in.
    device.backend.failNext("/trips/current", "network");
    await expect(runtime.logout()).resolves.toEqual({
      status: "blocked",
      reason: "starting",
      error: SESSION_COPY.signOutWhileStarting,
    });
    // The unanswered Start is remembered on the phone, so a restart changes nothing.
    const reopened = boot(device);
    await reopened.start();
    await settle(reopened);
    expect(engineOf(reopened).getState().trip).toBeNull();
    await expect(reopened.logout()).resolves.toEqual({
      status: "blocked",
      reason: "trip",
      error: SESSION_COPY.signOutDuringTrip,
    });
    expect(engineOf(reopened).getState()).toMatchObject({
      trip: { id: device.backend.activeTrip(user.id)!.id },
      startedElsewhere: false,
    });
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
    expect(reopened.getSnapshot().session.status).toBe("active");
    expect(device.capture.starts).toBe(0);
  });

  /**
   * A Start the phone gives up on after its 30 seconds while the server is still
   * working on it. The server commits the trip only once `lookups` look-ups have
   * found no open trip.
   */
  function slowStart(device: Device, driverId: string, lookups: number) {
    const send = device.backend.fetch;
    let metadata: Record<string, unknown> | null = null;
    let seen = 0;
    device.backend.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path.endsWith("/trips/start")) {
        metadata = ((await request.json()) as { metadata: Record<string, unknown> }).metadata;
        device.clock.advance(REQUEST_TIMEOUT_MS);
        throw new TypeError("Network request failed");
      }
      const response = await send(request);
      if (path.endsWith("/trips/current") && metadata && (seen += 1) === lookups) {
        device.backend.startTripElsewhere(driverId, metadata);
        metadata = null;
      }
      return response;
    };
  }

  it("stays refused while a Start the phone gave up on can still open a trip on the server", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    // Two look-ups read before the server commits: Start's own, then sign-out's.
    slowStart(device, user.id, 2);
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({ startUncertain: true, trip: null });
    // The server says "no open trip", but too soon after that Start to be believed.
    await expect(runtime.logout()).resolves.toEqual({
      status: "blocked",
      reason: "starting",
      error: SESSION_COPY.signOutWhileStarting,
    });
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
    expect(runtime.getSnapshot().session.status).toBe("active");
    // The server has now committed the trip. The phone still remembers its Start, so
    // the next look finds the trip and knows it as its own.
    const trip = device.backend.activeTrip(user.id);
    expect(trip).toBeDefined();
    device.clock.advance(START_SETTLE_MS);
    await expect(runtime.logout()).resolves.toEqual({
      status: "blocked",
      reason: "trip",
      error: SESSION_COPY.signOutDuringTrip,
    });
    expect(engineOf(runtime).getState()).toMatchObject({
      trip: { id: trip!.id },
      startedElsewhere: false,
      startUncertain: false,
    });
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
  });

  it("is allowed once the server still has no trip a minute after an unanswered Start, also after a restart", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    // Start never reaches the server, and neither does the look-up that follows.
    device.backend.failNext("/trips/start", "network");
    device.backend.failNext("/trips/current", "network");
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({ startUncertain: true, trip: null });
    const refused = { status: "blocked", reason: "starting", error: SESSION_COPY.signOutWhileStarting };
    // Inside the minute "no open trip" settles nothing, here or after a restart.
    device.clock.advance(START_SETTLE_MS - 1);
    await expect(runtime.logout()).resolves.toEqual(refused);
    const reopened = boot(device);
    await reopened.foreground();
    await expect(reopened.logout()).resolves.toEqual(refused);
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
    // After it, the same answer means that Start opened nothing.
    device.clock.advance(1);
    await expect(reopened.logout()).resolves.toEqual({ status: "signed_out", everywhere: true });
    expect(engineOf(reopened).getState()).toMatchObject({ startUncertain: false, trip: null });
    expect(device.backend.activeTrip(user.id)).toBeUndefined();
  });

  it("makes a Start tapped during sign-out wait, so it never reaches the server", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const signOutRequest = holdRequests(device, "/auth/logout");
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const signingOut = runtime.logout();
    await settle();
    expect(signOutRequest.held()).toBe(1);
    // Profile is still waiting for the server when Start is tapped on Track.
    const starting = engineOf(runtime).start(ASSIGNMENT_ID);
    await settle();
    expect(device.backend.callsTo("/trips/start")).toHaveLength(0);
    signOutRequest.release();
    await expect(signingOut).resolves.toEqual({ status: "signed_out", everywhere: true });
    await starting;
    await settle(runtime);
    // Signed out by the time its turn came: Start is refused on the phone.
    expect(device.backend.callsTo("/trips/start")).toHaveLength(0);
    expect(device.backend.activeTrip(user.id)).toBeUndefined();
    expect(engineOf(runtime).getState()).toMatchObject({ trip: null, error: copy.START_BLOCKED });
    expect(engineOf(runtime).getState().blockers.map((row) => row.label)).toEqual([
      copy.READINESS.session.label,
    ]);
  });

  it("waits for a Start already on its way, then refuses because the trip is open", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const startRequest = holdRequests(device, "/trips/start");
    const runtime = boot(device);
    await runtime.login(user.email, user.password);
    const starting = engineOf(runtime).start(ASSIGNMENT_ID);
    await settle();
    expect(startRequest.held()).toBe(1);
    const signingOut = runtime.logout();
    await settle();
    // Nothing is decided, and nothing is sent, until Start has its answer.
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
    startRequest.release();
    await starting;
    await expect(signingOut).resolves.toEqual({
      status: "blocked",
      reason: "trip",
      error: SESSION_COPY.signOutDuringTrip,
    });
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
    expect(engineOf(runtime).getState()).toMatchObject({
      trip: { id: device.backend.activeTrip(user.id)!.id },
      capture: "running",
    });
  });

  it("signs out everywhere once nothing is left on the phone, and keeps no engine for nobody", async () => {
    const device = createDevice();
    const { runtime, engine, user } = await startedTrip(device);
    await drive(device, runtime, 3);
    await engine.requestEnd();
    await engine.confirmEnd();
    await expect(runtime.logout()).resolves.toEqual({ status: "signed_out", everywhere: true });
    expect(runtime.getSnapshot().session).toMatchObject({ status: "signed_out", driverId: user.id });
    expect(device.secrets.values.has("cardvert.session")).toBe(false);
    // Signed out: a stray fix is not recorded.
    await runtime.onLocations([{ timestamp: device.clock.now(), coords: { latitude: 6.5, longitude: 3.4 } }]);
    expect(device.store.dump().filter((row) => row.kind === "pending")).toHaveLength(0);
  });

  it("switches the recorder off if a fix arrives on a phone nobody has used", async () => {
    const device = createDevice();
    const runtime = boot(device);
    device.capture.running = true;
    await runtime.onLocations([{ timestamp: device.clock.now(), coords: { latitude: 6.5, longitude: 3.4 } }]);
    expect(device.capture.running).toBe(false);
    expect(runtime.getEngine()).toBeNull();
    expect(runtime.getSnapshot().engine).toBeNull();
    await runtime.onLocationError();
    await runtime.tick();
    await runtime.foreground();
  });
});

describe("a location update after the app was killed", () => {
  const pendingRows = (device: Device) => device.store.dump().filter((row) => row.kind === "pending");
  /** Makes every request wait, as on a connection that does not answer, until `answer` is called. */
  function slowNetwork(device: Device) {
    const fetch = device.backend.fetch;
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    device.backend.fetch = async (input, init) => {
      await answered;
      return fetch(input, init);
    };
    return { answer: () => answer() };
  }

  it("saves the first fixes without waiting for the server, then lines the trip up with it", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    void runtime;
    // The app is killed mid-trip. A location update starts it again, with no screen
    // open, on a connection that does not answer.
    const network = slowNetwork(device);
    const reopened = boot(device);
    device.clock.advance(5_000);
    const delivered = reopened.onLocations([fixAt(device.clock)]);
    await settle();
    // The fix is on the phone already: only the saved session and the queue were read.
    expect(pendingRows(device)).toHaveLength(1);
    expect(device.backend.calls.filter((call) => call.path.includes("/trips/current"))).toHaveLength(1);
    await delivered;
    expect(engineOf(reopened).getState()).toMatchObject({ trip: { id: trip.id }, bufferedCount: 1 });
    // The server answers: the trip is lined up with it, in the lane, and the fix is sent.
    network.answer();
    await settle(reopened);
    expect(engineOf(reopened).getState()).toMatchObject({ serverTripVerified: true, bufferedCount: 0 });
    expect(trip.batches.reduce((sum, batch) => sum + batch.submitted, 0)).toBe(4);
  });

  it("decides whose trip it is from the saved record alone at that point: with none, the fix is dropped", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    void runtime;
    // The trip's own record is lost; the driver's saved state still names the trip.
    await device.store.commit(
      device.store
        .dump()
        .filter((row) => row.tripId === trip.id)
        .map((row) => ({ type: "delete" as const, table: "records" as const, storageKey: row.storageKey })),
    );
    const network = slowNetwork(device);
    const reopened = boot(device);
    device.clock.advance(5_000);
    const delivered = reopened.onLocations([fixAt(device.clock)]);
    await settle();
    expect(engineOf(reopened).getState()).toMatchObject({ trip: { id: trip.id }, startedElsewhere: true });
    expect(pendingRows(device)).toHaveLength(0);
    network.answer();
    await delivered;
    await settle(reopened);
    expect(pendingRows(device)).toHaveLength(0);
    expect(trip.batches).toHaveLength(0);
  });
});

describe("must change password", () => {
  it("locks uploads but keeps recording, then sends everything after the change", async () => {
    const device = createDevice();
    const { runtime, engine, trip, user } = await startedTrip(device);
    await drive(device, runtime, 3);
    user.mustChangePassword = true;
    await drive(device, runtime, 3);
    await settle(runtime);
    expect(runtime.getSnapshot().session.status).toBe("must_change_password");
    await drive(device, runtime, 6);
    expect(device.capture.running).toBe(true);
    expect(engine.getState().bufferedCount).toBe(9);
    // Nothing else is possible until the password is changed.
    await engine.requestEnd();
    expect(engine.getState().endConfirmation).toBeNull();

    await expect(
      runtime.changePassword({ currentPassword: user.password, newPassword: "a brand new password", confirmPassword: "a brand new password" }),
    ).resolves.toEqual({ status: "changed" });
    await settle(runtime);
    expect(runtime.getSnapshot().session.status).toBe("active");
    expect(engine.getState()).toMatchObject({ bufferedCount: 0, syncedCount: 12 });
    expect(trip.batches.reduce((sum, batch) => sum + batch.accepted, 0)).toBe(12);
  });

  it("goes straight to Change password on first sign-in, with no trip engine activity", async () => {
    const device = createDevice();
    const user = device.backend.addUser({ mustChangePassword: true });
    const runtime = boot(device);
    await expect(runtime.login(user.email, user.password)).resolves.toEqual({ status: "must_change_password" });
    await engineOf(runtime).start(ASSIGNMENT_ID);
    expect(engineOf(runtime).getState()).toMatchObject({ trip: null, error: copy.START_BLOCKED });
    expect(engineOf(runtime).getState().blockers.map((row) => row.label)).toEqual([copy.READINESS.session.label]);
    expect(device.backend.callsTo("/trips/start")).toHaveLength(0);
  });
});

describe("clock and screens", () => {
  it("publishes a new snapshot when the session or the trip changes", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    let changes = 0;
    const stop = runtime.subscribe(() => {
      changes += 1;
    });
    const before = runtime.getSnapshot();
    expect(before).toBe(runtime.getSnapshot());
    await runtime.login(user.email, user.password);
    expect(changes).toBeGreaterThan(0);
    expect(runtime.getSnapshot()).not.toBe(before);
    expect(runtime.getSnapshot().engine).toMatchObject({ storageReady: true, trip: null });
    stop();
    await runtime.settled();
  });

  it("ticks on a timer until stopped", async () => {
    jest.useFakeTimers();
    try {
      const device = createDevice();
      const runtime = boot(device);
      const tick = jest.spyOn(runtime, "tick").mockResolvedValue(undefined);
      runtime.startTicking();
      runtime.startTicking();
      jest.advanceTimersByTime(10_000);
      expect(tick).toHaveBeenCalledTimes(2);
      runtime.stopTicking();
      jest.advanceTimersByTime(10_000);
      expect(tick).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("hands the reset screen a flow bound to the configured site and the clipboard", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    device.backend.resetTokens.set("reset-token", { userId: user.id, used: false, expired: false });
    const runtime = boot(device);
    const flow = runtime.createPasswordResetFlow();
    const link = `${SITE_URL}/reset-password#token=reset-token`;
    device.clipboard.value = link;
    await flow.pasteLink(link);
    expect(device.clipboard.value).toBe("");
    await flow.complete("a brand new password", "a brand new password");
    expect(flow.getState().done).toBe(RESET_COPY.resetDone);
    await expect(runtime.login(user.email, "a brand new password")).resolves.toEqual({ status: "signed_in" });
  });

  it("reads a pasted application link against the configured site, and clears the clipboard", async () => {
    const device = createDevice();
    const runtime = boot(device);
    const link = `${SITE_URL}/apply?step=details#application_access_token=app-token`;
    device.clipboard.value = link;
    await expect(runtime.readEmailLink(link, APPLICATION_LINK)).resolves.toEqual({ ok: true, token: "app-token" });
    expect(device.clipboard.value).toBe("");
    await expect(
      runtime.readEmailLink("https://evil.example/apply#application_access_token=x", APPLICATION_LINK),
    ).resolves.toEqual({ ok: false, problem: "wrong_site" });
  });

  it("reports a phone whose storage can't be opened", async () => {
    const device = createDevice();
    const user = device.backend.addUser();
    const runtime = boot(device);
    (runtime as unknown as { deps: { openStore(): Promise<never> } }).deps.openStore = async () => {
      throw new Error("no database");
    };
    await runtime.login(user.email, user.password);
    expect(engineOf(runtime).getState()).toMatchObject({ storageReady: false, error: copy.STORAGE_UNAVAILABLE });
  });
});
