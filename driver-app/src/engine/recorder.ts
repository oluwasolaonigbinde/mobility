/**
 * The one way the app reaches the native recorder. Two things are added to the phone's
 * own calls, for every caller in the process (the engine, the runtime):
 *
 *   - One at a time, in the order asked for. A start or stop is not handed to the phone
 *     until the one before it has ended there, so a slow stop can never finish after a
 *     newer start and leave the recorder off while the app says it is running. A stop
 *     that had to wait asks again when its turn comes: if recording has been asked for
 *     since, it is no longer wanted and is not made (the start behind it runs anyway).
 *   - A limit on how long the caller waits. A call the phone does not answer within
 *     `RECORDER_WAIT_MS` is reported as failed, so the engine's lane is never held by
 *     it. A call the phone already has is not abandoned: it keeps its place in the
 *     order, and the calls behind it reach the phone only once it has ended. A start
 *     that was still waiting for its turn when its caller was told it had failed is
 *     not made at all: the driver may have ended the trip by the time its turn comes.
 *
 * The engine asks for a switch-off only when recording stops being wanted, never
 * because a start failed (`TripEngine.wanted`). With the order kept here that gives:
 *
 *   - A start that ends late, after its caller was told it had failed, is left alone
 *     while the trip should still be recorded: it is what was asked for.
 *   - Once recording is no longer wanted, the switch-off asked for then waits behind
 *     that start and is made when it has ended, so the start is always undone.
 */

import type { CaptureControl } from "./sync-engine";

/** How long a caller waits for the recorder's settings check, start or stop. */
export const RECORDER_WAIT_MS = 10_000;

export function serialRecorder(
  capture: CaptureControl,
  waitMs: number = RECORDER_WAIT_MS,
): CaptureControl {
  let tail: Promise<void> = Promise.resolve();
  /** What was last asked for: true from a start until the next stop. */
  let wanted = false;

  const bounded = <T>(call: Promise<T>, onLate?: () => void): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        onLate?.();
        reject(new Error("The recorder did not answer in time"));
      }, waitMs);
      call.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error("The recorder call failed"));
        },
      );
    });

  /** `late` is true once the caller has been told that the call was not answered in time. */
  const inTurn = <T>(call: (late: () => boolean) => Promise<T>): Promise<T> => {
    let late = false;
    const done = tail.then(() => call(() => late));
    tail = done.then(
      () => undefined,
      () => undefined,
    );
    return bounded(done, () => {
      late = true;
    });
  };

  return {
    // Reads only, so it takes no turn; it is still given the time limit.
    readiness: () => bounded(capture.readiness()),
    start() {
      wanted = true;
      // Asked in the same step as the phone is called: a start whose caller has already
      // been told it failed never reaches the phone.
      return inTurn(async (late) => {
        if (!late()) await capture.start();
      });
    },
    stop() {
      wanted = false;
      return inTurn(async () => {
        if (!wanted) await capture.stop();
      });
    },
  };
}
