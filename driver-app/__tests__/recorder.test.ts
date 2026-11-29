import { RECORDER_WAIT_MS, serialRecorder } from "../src/engine/recorder";
import type { CaptureControl, CaptureReadiness } from "../src/engine/sync-engine";

/** The one way the app reaches the native recorder: calls in order, each wait bounded. */

const READY: CaptureReadiness = {
  preciseLocation: true,
  approximateOnly: false,
  notifications: true,
  locationServices: true,
};

/** A recorder whose calls end only when the test says so, in whatever order it likes. */
function slowPhone() {
  const calls: { name: "start" | "stop"; end(): void; fail(error: Error): void }[] = [];
  let on = false;
  const call = (name: "start" | "stop") =>
    new Promise<void>((resolve, reject) => {
      calls.push({
        name,
        end() {
          on = name === "start";
          resolve();
        },
        fail: reject,
      });
    });
  const phone: CaptureControl = {
    readiness: async () => READY,
    start: () => call("start"),
    stop: () => call("stop"),
  };
  return { phone, calls, isOn: () => on };
}

const turns = async () => {
  for (let round = 0; round < 10; round += 1) await new Promise((resolve) => setImmediate(resolve));
};

afterEach(() => jest.useRealTimers());

it("hands the phone one call at a time, in the order asked for", async () => {
  const { phone, calls, isOn } = slowPhone();
  const recorder = serialRecorder(phone);
  // A switch-off is under way when recording is asked for.
  const stopping = recorder.stop();
  await turns();
  const starting = recorder.start();
  await turns();
  // The start has not reached the phone: it can't end before the stop does.
  expect(calls.map((entry) => entry.name)).toEqual(["stop"]);
  calls[0]!.end();
  await stopping;
  await turns();
  expect(calls.map((entry) => entry.name)).toEqual(["stop", "start"]);
  calls[1]!.end();
  await starting;
  expect(isOn()).toBe(true);
});

it("does not make a switch-off that waited once recording has been asked for again", async () => {
  const { phone, calls, isOn } = slowPhone();
  const recorder = serialRecorder(phone);
  const first = recorder.start();
  await turns();
  // Both wait behind the start that is under way.
  const stopping = recorder.stop();
  const again = recorder.start();
  calls[0]!.end();
  await Promise.all([first, stopping]);
  await turns();
  // The stop's turn came after recording was asked for again: it was not made.
  expect(calls.map((entry) => entry.name)).toEqual(["start", "start"]);
  calls[1]!.end();
  await again;
  expect(isOn()).toBe(true);
  // A stop with nothing asked for after it is made.
  const last = recorder.stop();
  await turns();
  calls[2]!.end();
  await last;
  expect(calls.map((entry) => entry.name)).toEqual(["start", "start", "stop"]);
  expect(isOn()).toBe(false);
});

it("carries on after a call the phone refused", async () => {
  const { phone, calls } = slowPhone();
  const recorder = serialRecorder(phone);
  const refused = recorder.start();
  await turns();
  calls[0]!.fail(new Error("foreground service refused"));
  await expect(refused).rejects.toThrow("foreground service refused");
  const stopping = recorder.stop();
  await turns();
  calls[1]!.end();
  await stopping;
  expect(calls.map((entry) => entry.name)).toEqual(["start", "stop"]);
});

it("reports a call the phone does not answer in time as failed, and keeps its place in the order", async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  const { phone, calls, isOn } = slowPhone();
  let settings = 0;
  phone.readiness = () => {
    settings += 1;
    return settings === 1 ? new Promise<never>(() => {}) : Promise.resolve(READY);
  };
  const recorder = serialRecorder(phone);
  const unanswered = recorder.readiness();
  const starting = recorder.start();
  const failures = Promise.all([
    expect(unanswered).rejects.toThrow("did not answer in time"),
    expect(starting).rejects.toThrow("did not answer in time"),
  ]);
  await jest.advanceTimersByTimeAsync(RECORDER_WAIT_MS);
  await failures;
  // The caller switches off what it could not confirm. That waits for the start to end.
  const stopping = recorder.stop();
  await turns();
  expect(calls.map((entry) => entry.name)).toEqual(["start"]);
  calls[0]!.end();
  await turns();
  expect(calls.map((entry) => entry.name)).toEqual(["start", "stop"]);
  calls[1]!.end();
  await stopping;
  expect(isOn()).toBe(false);
  // The settings check takes no turn, and an answer in time is passed on.
  await expect(recorder.readiness()).resolves.toEqual(READY);
});

it("never makes a start whose caller was told it had failed before its turn came", async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  const { phone, calls, isOn } = slowPhone();
  const recorder = serialRecorder(phone);
  // A switch-off is under way, and slow, when recording is asked for.
  const stopping = recorder.stop();
  await turns();
  const starting = recorder.start();
  const failures = Promise.all([
    expect(stopping).rejects.toThrow("did not answer in time"),
    expect(starting).rejects.toThrow("did not answer in time"),
  ]);
  await jest.advanceTimersByTimeAsync(RECORDER_WAIT_MS);
  await failures;
  // The caller was told the start failed, and switches off what it could not confirm.
  const cleanup = recorder.stop();
  // The slow switch-off ends at last. The start behind it is stale: the driver may
  // have ended the trip since. It does not reach the phone; the switch-off does.
  calls[0]!.end();
  await turns();
  expect(calls.map((entry) => entry.name)).toEqual(["stop", "stop"]);
  calls[1]!.end();
  await cleanup;
  await turns();
  expect(calls.map((entry) => entry.name)).toEqual(["stop", "stop"]);
  expect(isOn()).toBe(false);
  // A start asked for afresh is made as usual.
  const again = recorder.start();
  await turns();
  calls[2]!.end();
  await again;
  expect(calls.map((entry) => entry.name)).toEqual(["stop", "stop", "start"]);
  expect(isOn()).toBe(true);
});

it("leaves a start that ends late as it is, and undoes it with the switch-off asked for once recording is no longer wanted", async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  const { phone, calls, isOn } = slowPhone();
  const recorder = serialRecorder(phone);
  // The phone is slow to make a start: its caller is told it failed.
  const starting = recorder.start();
  const failure = expect(starting).rejects.toThrow("did not answer in time");
  await jest.advanceTimersByTimeAsync(RECORDER_WAIT_MS);
  await failure;
  // Nothing is asked for after it while recording is still wanted. The start ends, and
  // the recorder is on: no switch-off follows of its own accord.
  calls[0]!.end();
  await turns();
  expect(calls.map((entry) => entry.name)).toEqual(["start"]);
  expect(isOn()).toBe(true);

  // Again, and this time recording stops being wanted while the start is under way.
  const late = recorder.start();
  const again = expect(late).rejects.toThrow("did not answer in time");
  await jest.advanceTimersByTimeAsync(RECORDER_WAIT_MS);
  await again;
  const stopping = recorder.stop();
  await turns();
  // The switch-off waits behind the start, and is made as soon as that has ended.
  expect(calls.map((entry) => entry.name)).toEqual(["start", "start"]);
  calls[1]!.end();
  await turns();
  expect(calls.map((entry) => entry.name)).toEqual(["start", "start", "stop"]);
  calls[2]!.end();
  await stopping;
  expect(isOn()).toBe(false);
});

it("reports a failure that is not an Error as one", async () => {
  const recorder = serialRecorder({
    readiness: () => Promise.reject("no"),
    start: async () => {},
    stop: async () => {},
  });
  await expect(recorder.readiness()).rejects.toThrow("The recorder call failed");
});
