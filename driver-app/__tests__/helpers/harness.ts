import { MemoryQueueStore } from "../../src/engine/store";
import type { LocationFix } from "../../src/engine/fix-mapping";
import type { CaptureControl, CaptureReadiness, TripEngine } from "../../src/engine/sync-engine";
import { setLogSink, type LogFields } from "../../src/log/logger";
import { DriverRuntime, type RuntimeAlert } from "../../src/runtime/runtime";
import { BASE_URL, Clock, FakeBackend, MemorySecrets, SITE_URL, nodeRandom } from "./fake-backend";

export const ASSIGNMENT_ID = "3f0c2b1e-8d4a-4c1f-9b7e-5a6d7c8e9f01";
export const PASSWORD = "correct horse battery";

export class FakeCapture implements CaptureControl {
  /**
   * The location task is registered with Android, from a start until a stop, in
   * whichever run of the app.
   */
  running = false;
  /**
   * Android is asked for fixes. A start asks for them and a stop ends that. It is not
   * the same as `running`: a registration that Android restored into a new run of the
   * app while the phone's Location was off is registered, and delivers nothing
   * (`restartedWithLocationOff` in the lane tests).
   */
  delivering = false;
  /** Starts that reached the phone, the ones it refused included. */
  startCalls = 0;
  /** Starts the phone made. */
  starts = 0;
  stops = 0;
  failStart = false;
  ready: CaptureReadiness = {
    preciseLocation: true,
    approximateOnly: false,
    notifications: true,
    locationServices: true,
  };
  async readiness() {
    return { ...this.ready };
  }
  /** Refused before the recorder is touched, as Android does with the app off screen. */
  async start() {
    this.startCalls += 1;
    if (this.failStart) throw new Error("foreground service refused");
    this.starts += 1;
    this.running = true;
    this.delivering = true;
  }
  async stop() {
    this.stops += 1;
    this.running = false;
    this.delivering = false;
  }
}

export interface LoggedEntry {
  level: string;
  event: string;
  fields: LogFields;
}

/** Everything the phone keeps when the app process dies. */
export interface Device {
  clock: Clock;
  backend: FakeBackend;
  secrets: MemorySecrets;
  store: MemoryQueueStore;
  capture: FakeCapture;
  alerts: { shown: RuntimeAlert[]; cleared: RuntimeAlert[] };
  clipboard: { value: string };
}

export function createDevice(shared: Partial<Pick<Device, "clock" | "backend">> = {}): Device {
  const clock = shared.clock ?? new Clock();
  return {
    clock,
    backend: shared.backend ?? new FakeBackend(clock),
    secrets: new MemorySecrets(),
    store: new MemoryQueueStore(),
    capture: new FakeCapture(),
    alerts: { shown: [], cleared: [] },
    clipboard: { value: "" },
  };
}

/** A fresh app process on the same phone: new runtime, same storage. */
export function boot(device: Device): DriverRuntime {
  // The location service does not survive the process either.
  return new DriverRuntime({
    apiBaseUrl: BASE_URL,
    websiteBaseUrl: SITE_URL,
    secrets: device.secrets,
    openStore: async () => device.store,
    random: nodeRandom,
    capture: device.capture,
    alerts: {
      show: (kind) => device.alerts.shown.push(kind),
      clear: (kind) => device.alerts.cleared.push(kind),
    },
    clipboard: {
      getString: async () => device.clipboard.value,
      setString: async (value) => {
        device.clipboard.value = value;
      },
    },
    fetch: device.backend.fetch,
    now: device.clock.now,
  });
}

export function engineOf(runtime: DriverRuntime): TripEngine {
  const engine = runtime.getEngine();
  if (!engine) throw new Error("no engine");
  return engine;
}

let fixCounter = 0;
/** A fix at the device clock's current time, a little further along the road each call. */
export function fixAt(clock: Clock, overrides: Partial<LocationFix["coords"]> = {}): LocationFix {
  fixCounter += 1;
  return {
    timestamp: clock.now(),
    coords: {
      latitude: 6.45 + fixCounter * 0.0001,
      longitude: 3.39 + fixCounter * 0.0001,
      accuracy: 8.5,
      speed: 11.25,
      heading: 92.5,
      ...overrides,
    },
  };
}

/** Records `count` fixes 5 seconds apart, as the location task would deliver them. */
export async function drive(
  device: Device,
  runtime: DriverRuntime,
  count: number,
  overrides: Partial<LocationFix["coords"]> = {},
): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    device.clock.advance(5_000);
    await runtime.onLocations([fixAt(device.clock, overrides)]);
  }
}

/**
 * The next 5 seconds on the phone: the location service hands the app a fix only if
 * the recorder is asking for them. True when one was delivered.
 */
export async function nextFix(device: Device, runtime: DriverRuntime): Promise<boolean> {
  device.clock.advance(5_000);
  if (!device.capture.delivering) return false;
  await runtime.onLocations([fixAt(device.clock)]);
  return true;
}

/** Signs a driver in and starts a trip on this phone. */
export async function startedTrip(device: Device, email = "driver1@example.com") {
  const user =
    [...device.backend.users.values()].find((candidate) => candidate.email === email) ??
    device.backend.addUser({ email });
  const runtime = boot(device);
  expect((await runtime.login(email, user.password)).status).toBe("signed_in");
  const engine = engineOf(runtime);
  await engine.start(ASSIGNMENT_ID);
  const trip = device.backend.activeTrip(user.id);
  if (!trip) throw new Error("trip did not start");
  return { user, runtime, engine, trip };
}

/** Captures the app logger and silences the shared web module's own console line. */
export function captureLogs(): { entries: LoggedEntry[]; restore(): void } {
  const entries: LoggedEntry[] = [];
  setLogSink((level, event, fields) => entries.push({ level, event, fields }));
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  return {
    entries,
    restore() {
      setLogSink(null);
      warn.mockRestore();
    },
  };
}

/** Lets fire-and-forget work (session follow-ups, engine settles) finish. */
export async function settle(runtime?: DriverRuntime): Promise<void> {
  for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setImmediate(resolve));
  await runtime?.settled();
}
