import type { CapabilitySnapshot } from "@/lib/pwa/capability-contract";

// What the Track screen says about a trip, and how often it uploads. No
// framework imports, so the website and the driver app share it.

export const REJECTION_LABELS: Record<string, string> = {
  INVALID_SPEED: "The recorded speed was too high",
  INVALID_ACCURACY: "The location wasn't accurate enough",
  INVALID_RECORDED_AT: "The location update was outside this trip's time",
  INVALID_ASSIGNMENT_AUTHORITY: "The job was no longer active",
};

export const FLUSH_INTERVAL_MS = 15_000;
export const FLUSH_AT_COUNT = 20;
export const MAX_BATCH_PINGS = 40;
export const RECOVERY_INTERVAL_MS = 60_000;
export const GPS_RETRY_INTERVAL_MS = 30_000;

/**
 * How the recording is doing. A problem has no words here: the message beside it says
 * what is wrong once.
 */
export function trackingPresentation({
  authorityUncertain,
  bufferedCount,
  error,
  health,
  hasEvidenceIssue,
  isSending,
  online,
  queueHealthy,
  session,
  syncedCount,
  waitingForGps,
}: {
  authorityUncertain: boolean;
  bufferedCount: number;
  error?: string;
  health: "active" | "degraded" | "stopped";
  hasEvidenceIssue: boolean;
  isSending: boolean;
  online: boolean;
  queueHealthy: boolean;
  session: CapabilitySnapshot["session"];
  syncedCount: number;
  waitingForGps: boolean;
}) {
  if (authorityUncertain) {
    return {
      label: "Check trip status",
      detail: "Tracking is paused while Cardvert checks whether this trip is still running.",
      tone: "text-terrax-gold-ink",
      dot: "bg-terrax-gold",
    } as const;
  }
  if (session === "invalid" || hasEvidenceIssue) {
    return {
      label: null,
      detail: null,
      tone: "text-coral",
      dot: "bg-coral",
    } as const;
  }
  if (bufferedCount > 0 && !online && queueHealthy) {
    return {
      label: "Saved on this phone",
      detail: "Trip updates are safe on this phone and will wait here until Cardvert is online.",
      tone: "text-terrax-gold-ink",
      dot: "bg-terrax-gold",
    } as const;
  }
  if (error) {
    return {
      label: null,
      detail: null,
      tone: "text-coral",
      dot: "bg-coral",
    } as const;
  }
  if (bufferedCount > 0 && isSending && session === "valid") {
    return {
      label: "Sending",
      detail: "Sending the trip updates saved on this phone.",
      tone: "text-cyan",
      dot: "bg-cyan",
    } as const;
  }
  if (bufferedCount > 0 && session !== "valid") {
    return {
      label: "Waiting to send",
      detail: "Trip updates are saved and waiting while Cardvert checks the connection.",
      tone: "text-terrax-gold-ink",
      dot: "bg-terrax-gold",
    } as const;
  }
  if (waitingForGps) {
    return {
      label: "Waiting for GPS",
      detail:
        "The phone has lost its location for now. Cardvert keeps trying and records again when GPS returns.",
      tone: "text-terrax-gold-ink",
      dot: "bg-terrax-gold",
    } as const;
  }
  if (health !== "active") {
    return {
      label: "Paused",
      detail: "No new locations are being recorded until the phone is ready to track again.",
      tone: "text-terrax-gold-ink",
      dot: "bg-terrax-gold",
    } as const;
  }
  if (isSending) {
    return {
      label: "Sending",
      detail: "Sending the trip updates saved on this phone.",
      tone: "text-cyan",
      dot: "bg-cyan",
    } as const;
  }
  if (syncedCount > 0 && bufferedCount === 0) {
    return {
      label: "Sent",
      detail: "Everything saved for this trip has reached Cardvert. Tracking continues on screen.",
      tone: "text-green",
      dot: "bg-green animate-pulse-dot",
    } as const;
  }
  return {
    label: "Tracking",
    detail: "Cardvert is recording this trip while the app stays open on screen.",
    tone: "text-green",
    dot: "bg-green animate-pulse-dot",
  } as const;
}

export const START_BLOCKED = "You can't start a trip yet. Fix this first:";
export const AUTO_ENDED_NOTICE =
  "Your last trip ended on its own after 2 hours with no location. Driving already sent still counts.";
