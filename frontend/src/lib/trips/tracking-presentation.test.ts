import { expect, it } from "vitest";
import {
  AUTO_ENDED_NOTICE,
  FLUSH_AT_COUNT,
  FLUSH_INTERVAL_MS,
  GPS_RETRY_INTERVAL_MS,
  MAX_BATCH_PINGS,
  RECOVERY_INTERVAL_MS,
  REJECTION_LABELS,
  START_BLOCKED,
  trackingPresentation,
} from "./tracking-presentation";

const healthy = {
  authorityUncertain: false,
  bufferedCount: 0,
  health: "active",
  hasEvidenceIssue: false,
  isSending: false,
  online: true,
  queueHealthy: true,
  session: "valid",
  syncedCount: 0,
  waitingForGps: false,
} as const;

it.each([
  [{}, "Tracking"],
  [{ syncedCount: 3 }, "Sent"],
  [{ isSending: true }, "Sending"],
  [{ health: "degraded" }, "Paused"],
  [{ health: "stopped" }, "Paused"],
  [{ waitingForGps: true }, "Waiting for GPS"],
  [{ bufferedCount: 2, session: "offline" }, "Waiting to send"],
  [{ bufferedCount: 2, isSending: true }, "Sending"],
  [{ bufferedCount: 2, online: false }, "Saved on this phone"],
  // Never "everything has reached Cardvert" while an update still waits here.
  [{ bufferedCount: 1, syncedCount: 3 }, "Tracking"],
  [{ authorityUncertain: true, session: "invalid" }, "Check trip status"],
] as const)("says %j as %s", (changes, label) => {
  const shown = trackingPresentation({ ...healthy, ...changes });

  expect(shown.label).toBe(label);
  expect(shown.detail?.length).toBeGreaterThan(20);
  expect(shown.tone).toMatch(/^text-/);
  expect(shown.dot).toMatch(/^bg-/);
});

it.each([
  { error: "Could not reach the server. Try again." },
  { bufferedCount: 2, online: false, queueHealthy: false, error: "x" },
  { hasEvidenceIssue: true, syncedCount: 3 },
  { session: "invalid", bufferedCount: 2, online: false },
] as const)("leaves a problem to the message that says what is wrong: %j", (changes) => {
  expect(trackingPresentation({ ...healthy, ...changes })).toMatchObject({
    label: null,
    detail: null,
    tone: "text-coral",
  });
});

it("keeps the upload rhythm and trip notices the driver app must match", () => {
  expect([FLUSH_INTERVAL_MS, FLUSH_AT_COUNT, MAX_BATCH_PINGS]).toEqual([15_000, 20, 40]);
  expect([RECOVERY_INTERVAL_MS, GPS_RETRY_INTERVAL_MS]).toEqual([60_000, 30_000]);
  expect(START_BLOCKED).toBe("You can't start a trip yet. Fix this first:");
  expect(AUTO_ENDED_NOTICE).toBe(
    "Your last trip ended on its own after 2 hours with no location. Driving already sent still counts.",
  );
  expect(Object.keys(REJECTION_LABELS).sort()).toEqual([
    "INVALID_ACCURACY",
    "INVALID_ASSIGNMENT_AUTHORITY",
    "INVALID_RECORDED_AT",
    "INVALID_SPEED",
  ]);
});
