import type { ChipTone } from "@/components/staff/chips";
import type { components } from "@/lib/api/schema";
import { tripsStoppedBy } from "@/lib/assignments/start-message";
import { waitingFor } from "./format";

type Job = components["schemas"]["CampaignAssignmentRead"];
export type JobLook = { label: string; tone?: ChipTone };

/** A job's state in staff words, the same on Jobs, the campaign and the driver. */
export const JOB_STATES = {
  offered: { label: "Offer sent", tone: "gold" },
  toFit: { label: "To fit", tone: "gold" },
  late: { label: "Late", tone: "red" },
  accepted: { label: "Accepted", tone: "gold" },
  active: { label: "Running", tone: "quiet" },
  paused: { label: "Campaign paused", tone: "gold" },
  stopped: { label: "New trips stopped", tone: "red" },
  idle: { label: "Not driving 7+ days", tone: "red" },
  declined: { label: "Declined" },
  expired: { label: "Expired" },
  cancelled: { label: "Cancelled" },
  finished: { label: "Ended" },
} as const satisfies Record<string, JobLook>;

/** Whether a running job's car hasn't driven for 7 days. */
export const isIdle = (job: Pick<Job, "status" | "activity_flags">) =>
  job.status === "active" &&
  Boolean(
    job.activity_flags?.some((flag) => flag.flag_type === "inactivity" && flag.status === "open"),
  );

/** When an idle car last drove: "Last drove 39 days ago". */
export function lastDrove(job: Pick<Job, "activity_flags">, now: Date): string {
  const flag = job.activity_flags?.find((item) => item.flag_type === "inactivity");
  const drove = waitingFor(flag?.last_verified_activity_at, now);
  return drove ? `Last drove ${drove.toLowerCase()} ago` : "Not driven since the job started";
}

/**
 * The one chip of a job. An accepted one is to be fitted first, or late for it. A running job says what keeps it from running first: a paused
 * campaign (D187), trips stopped by money, then a car that isn't driving.
 */
export function jobLook(
  job: Pick<Job, "status" | "held_up_by" | "activity_flags" | "campaign" | "fitting">,
  campaignStatus: string | undefined = job.campaign?.status,
): JobLook {
  if (job.fitting?.fit_by) return job.fitting.late ? JOB_STATES.late : JOB_STATES.toFit;
  if (job.status !== "active") return JOB_STATES[job.status] ?? { label: "Unknown" };
  if (campaignStatus === "paused") return JOB_STATES.paused;
  if (tripsStoppedBy(job)) return JOB_STATES.stopped;
  return isIdle(job) ? JOB_STATES.idle : JOB_STATES.active;
}
