import * as copy from "../src/engine/copy";
import { boot, captureLogs, createDevice, drive, engineOf, fixAt, settle, startedTrip } from "./helpers/harness";
import type { FakeTrip } from "./helpers/fake-backend";

/**
 * Website tracker scenarios (trip-tracker.test.tsx) that apply to the app and had no
 * app test of their own (A-port table, /home/dev/req343/pr1-aport.md).
 */

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => {
  logs.restore();
  jest.restoreAllMocks();
});

const manifestBatches = (trip: FakeTrip) =>
  trip.batches.filter((batch) => batch.scope === "manifest").sort((a, b) => a.sequence - b.sequence);

describe("web: trip ended by the server after 2 hours with no location", () => {
  it("shows the notice only once per trip, however often the server says so", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    await device.backend.autoEnd(trip);
    await drive(device, runtime, 3);
    await settle(runtime);
    // The driver taps End afterwards and the app is opened again: still one notice.
    await engine.requestEnd();
    await engine.confirmEnd();
    await settle(runtime);
    const reopened = boot(device);
    await reopened.foreground();
    await settle(reopened);
    expect(engineOf(reopened).getState().notices).toEqual([
      { id: `auto-ended:${trip.id}`, kind: "auto_ended", text: copy.AUTO_ENDED_NOTICE },
    ]);
  });
});

describe("web: end watermark honesty", () => {
  it("waits for an upload already on its way before freezing End, and sends nothing twice", async () => {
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
    device.clock.advance(5_000);
    const delivery = runtime.onLocations([fixAt(device.clock)]); // 15 seconds in: upload starts
    await hanging;

    const ending = engine.requestEnd();
    await settle();
    // End has not declared anything while that batch's answer is unknown.
    expect(trip.manifest ?? null).toBeNull();
    release();
    await Promise.all([delivery, ending]);
    expect(engine.getState().endConfirmation?.complete).toBe(true);
    await engine.confirmEnd();
    await settle(runtime);

    expect(trip.status).toBe("sealed");
    expect(trip.manifest).toMatchObject({ complete: true, ping_count: 3 });
    expect(manifestBatches(trip)).toHaveLength(1);
    expect(device.backend.callsTo("/pings")).toHaveLength(1);
  });
});

describe("web: trip carried on after the app was closed", () => {
  it("does not ask the server for receipts when this phone already holds the trip's record", async () => {
    const device = createDevice();
    const { runtime, trip } = await startedTrip(device);
    await drive(device, runtime, 3);
    const reopened = boot(device);
    await reopened.foreground();
    await engineOf(reopened).resume();
    await drive(device, reopened, 3);
    expect(device.backend.callsTo(`/trips/${trip.id}/evidence`)).toHaveLength(0);
    expect(manifestBatches(trip).map((batch) => batch.sequence)).toEqual([0, 1]);
  });
});

describe("web: GPS hiccups", () => {
  it("keeps recording through a temporary location error while every permission is still on", async () => {
    const device = createDevice();
    const { runtime, engine, trip } = await startedTrip(device);
    await drive(device, runtime, 2);
    await runtime.onLocationError();
    expect(engine.getState()).toMatchObject({ gps: "unavailable", capture: "running", faults: [] });
    expect(device.capture.running).toBe(true);
    expect(device.alerts.shown).toEqual([]);
    // The next fix is recorded as usual.
    await drive(device, runtime, 1);
    expect(manifestBatches(trip).reduce((sum, batch) => sum + batch.submitted, 0)).toBe(3);
    expect(engine.getState().gps).not.toBe("unavailable");
  });
});
